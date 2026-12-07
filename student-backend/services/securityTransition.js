// =========================================================================
// securityTransition.js —— 安全等级切换的「整笔事务」意图标记
//
// 背景：切等级要同时改三处 —— 库文件加密态、index 的 registry 行、两处密码哈希。
// 原来的 catch 回滚只在「抛异常」时跑，进程被强杀时 catch 根本不执行，于是留下
// 半截状态：库换了但登记没换（打不开）/ 密码写了但库没转 / 隐私开了一半。
//
// 做法（用户拍板 2026-12-07）： prepare/commit 两阶段 + 意图标记。
//   prepare：先把老状态快照加密落盘（本模块），此时**一个字节都还没改**。
//   commit：逐步执行，全部成功后写「已完成」标记。
//   强杀后下次启动：没有完成标记 → 读快照整笔回滚，用户用老凭证登录。
//
// 快照里**不存恢复词明文，也不存新词**：回滚等于没切过，新词作废，老凭证照旧可用。
// 完成标记写对之前，即便词已经生成、也已经用新词包了钥匙，只要没有完成标记，
// 启动时都会把 registry 行还原，那次的新包裹连同新词一起失效。
//
// 标记用主密钥包裹（wrapKey）—— 它是 AES-GCM，密文里不含明文口令哈希；
// 且和 db-master.key 同生命周期：主密钥丢了本来就什么都打不开，不额外扩大暴露面。
// 写盘一律 tmp + rename 原子替换，杜绝半截 JSON 被下次启动读到。
// =========================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { coreDir, dbFilePath, wrapKey, unwrapKey } = require('../dbManager/dbManager.base');

const INTENT_PATH = path.join(coreDir, '.security-transition.json');
const DONE_PATH = path.join(coreDir, '.security-transition.done');

// 每班的原库备份：与库同目录（core），rename 同盘原子。
function backupPathFor(slug) {
  return path.join(coreDir, `.security-txn-${slug}.db`);
}

// prepare 阶段只读拷贝原库，不 evictConn —— 路由还要用当前连接写 users.password。
// 但 WAL 尾页必须在：只拷主 .db 会让回滚壳缺最近提交（同 restoreBundle 的 D-027）。
// 侧车按「备份 basename + 后缀」落位，回滚时再按同 basename 放回库旁由 SQLite 重放。
function backupDb(slug) {
  const file = dbFilePath(slug);
  const backup = backupPathFor(slug);
  if (!fs.existsSync(file)) throw new Error(`数据库文件不存在：${slug}`);
  fs.copyFileSync(file, backup);
  for (const suffix of ['-wal', '-shm']) {
    const side = file + suffix;
    try {
      if (fs.existsSync(side) && fs.statSync(side).size > 0) fs.copyFileSync(side, backup + suffix);
      else fs.rmSync(backup + suffix, { force: true });
    } catch (_) { /* best-effort: 侧车留底失败不阻断，主库仍可回滚到 checkpoint 点 */ }
  }
  return backup;
}

function atomicWrite(filePath, text) {
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch (_) { /* best-effort: 临时文件清理失败可忽略 */ }
  }
}

// 老状态快照的字段：
//   username, from, target,
//   classes: [{ slug, registryBefore, backupPath }],
//   accountBefore: { userId, password, accountId, passwordHash } | null
// 写之前必须先删完成标记：否则上一轮的成功标记会让这轮的中断被误判为完成。
function begin(snapshot) {
  if (!snapshot || !snapshot.username || !Array.isArray(snapshot.classes)) {
    throw new Error('切换意图缺少必要字段');
  }
  clearDone();
  atomicWrite(INTENT_PATH, wrapKey(JSON.stringify({ version: 1, startedAt: Date.now(), ...snapshot })));
}

// 读快照。密文损坏/密钥不对时返回 null 并记日志——此时不敢回滚（不知道老状态是什么），
// 但也不敢继续当成功（没有完成标记），由调用方决定是否拒绝启动。
function load() {
  if (!fs.existsSync(INTENT_PATH)) return null;
  try {
    const obj = JSON.parse(unwrapKey(fs.readFileSync(INTENT_PATH, 'utf8')));
    return obj && obj.version === 1 ? obj : null;
  } catch (err) {
    console.error('[security-transition] 意图标记无法解密：', err.message);
    return null;
  }
}

function hasIntent() {
  return fs.existsSync(INTENT_PATH);
}

function isDone() {
  return fs.existsSync(DONE_PATH);
}

// 全部步骤成功后的最后一步：写完成标记。之后启动自愈看到它就知道这次切换已提交。
function markDone() {
  atomicWrite(DONE_PATH, String(Date.now()));
}

// 收尾：删意图与完成标记。正常切换完成后由启动自愈/显式清理调用，
// 让磁盘不长期留着口令哈希快照（虽然已加密）。
function clear() {
  for (const p of [INTENT_PATH, DONE_PATH]) {
    try { fs.rmSync(p, { force: true }); } catch (_) { /* best-effort: 标记清理失败可忽略 */ }
  }
}

function clearDone() {
  try { fs.rmSync(DONE_PATH, { force: true }); } catch (_) { /* best-effort: 完成标记清理失败可忽略 */ }
}

module.exports = {
  INTENT_PATH, DONE_PATH, backupPathFor, backupDb,
  begin, load, hasIntent, isDone, markDone, clear, clearDone, atomicWrite,
};
