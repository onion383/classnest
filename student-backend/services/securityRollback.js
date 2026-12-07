// =========================================================================
// securityRollback.js —— 安全等级切换的「整笔回滚」执行器（prepare/commit 的回滚侧）
//
// 输入是 securityTransition 落盘的老状态快照。做三件事，全部幂等：
//   1) 每班：库文件从 .security-txn-<slug>.db 拷回（先 evictConn + 清 WAL/SHM），
//      registry 行用 registryImportRow 整行还原（含 protect / 两份包裹 / 参数）。
//   2) 账号：users.password 与 accounts.password_hash 还原到切换前的哈希。
//   3) 会话：吊销该账号所有 old session + MCP 令牌，避免回滚后旧凭证仍有效。
// 最后清掉事务标记（意图 + 备份 + 完成标记）。
//
// 幂等要求来自「回滚本身也可能被强杀」：下次启动看到意图还在会再跑一遍，
// 每一步都必须能重复执行而不二次破坏（备份已不存在就跳过、哈希已是老值就照写）。
// =========================================================================

const fs = require('fs');
const path = require('path');
const dbManager = require('../dbManager/dbManager');
const { unwrapKey } = require('../dbManager/dbManager.base');
const conn = require('../dbManager/dbManager.conn');
const userStore = require('./userStore');
const { revokeAccountSessions } = require('./credentialChange');
const txn = require('./securityTransition');

function restoreDb(slug, cls) {
  const file = dbManager.dbFilePath(slug);
  const backup = cls.backupPath || txn.backupPathFor(slug);
  dbManager.evictConn(slug, { force: true });
  if (fs.existsSync(backup)) {
    fs.copyFileSync(backup, file);
    // 备份时留底的 WAL/SHM 按同 basename 放回，由 SQLite 重放最近提交（D-027）。
    // 库当前残留的侧车必须先删，否则会跟放回的混在一起。
    for (const suffix of ['-wal', '-shm']) {
      try {
        fs.rmSync(file + suffix, { force: true });
        if (fs.existsSync(backup + suffix)) fs.copyFileSync(backup + suffix, file + suffix);
      } catch (_) { /* best-effort: 侧车放回失败不阻断主库回滚 */ }
    }
  }
  if (cls.registryBefore) dbManager.registryImportRow(cls.registryBefore);
}

// users.password 在库文件里，不是 accounts 表。回滚发生在启动期（无登录态、ALS 未绑定），
// 不能走 userStore.updatePassword（它经 db 代理，必须 withDb 绑连接）。
// 用快照里老 registry 行的 wrapped_key 解出老库钥匙，显式开库写回。
function restoreAccount(acc, classes) {
  if (!acc) return;
  if (acc.userId != null) {
    for (const cls of classes || []) {
      const before = cls.registryBefore;
      if (!before) continue;
      const encrypted = before.encrypted !== 0;
      const key = encrypted && before.wrapped_key ? unwrapKey(before.wrapped_key) : null;
      const db = conn.getConn(cls.slug, key, encrypted);
      try { userStore.setPasswordByName(db, acc.username, acc.password); }
      finally { conn.evictConn(cls.slug, { force: true }); }
    }
  }
  if (acc.accountId != null) dbManager.accountSetPassword(acc.accountId, acc.passwordHash);
}

function revokeSessions(intent) {
  const slugs = (intent.classes || []).map((c) => c.slug).filter(Boolean);
  if (!slugs.length || intent.accountBefore == null) return;
  try { revokeAccountSessions(intent.accountBefore.userId, slugs); }
  catch (err) { console.error('[security-transition] 回滚时吊销会话失败：', err.message); }
}

// 真正执行回滚。返回 { rolledBack: bool, errors: [] }，不抛——
// 启动自愈里一次回滚失败不能把整个后端带崩；错误汇总给调用方记日志。
function rollback(intentOrNull) {
  const intent = intentOrNull || txn.load();
  if (!intent) return { rolledBack: false, errors: ['没有可回滚的意图标记'] };
  const errors = [];
  for (const cls of intent.classes || []) {
    try { restoreDb(cls.slug, cls); }
    catch (err) { errors.push(`${cls.slug}：${err.message}`); }
  }
  try { restoreAccount(intent.accountBefore, intent.classes); }
  catch (err) { errors.push(`账号凭证：${err.message}`); }
  revokeSessions(intent);
  // 标记清理：备份文件在每班 restoreDb 里已删；意图/完成标记在这里统一删。
  // 有错误时**保留意图**，下次启动再试——删了就再也没有回滚锚点。
  if (!errors.length) {
    txn.clear();
    for (const cls of intent.classes || []) {
      try { fs.rmSync(cls.backupPath || txn.backupPathFor(cls.slug), { force: true }); }
      catch (_) { /* best-effort: 备份清理失败下次启动再试 */ }
    }
  }
  return { rolledBack: errors.length === 0, errors };
}

module.exports = { rollback, restoreDb, restoreAccount };
