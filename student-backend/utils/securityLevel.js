// 账号安全等级判定：plain 明文 / nopass 加密免密 / password 普通密码 / privacy 超级隐私。
//
// 口径必须单源：设置页（routes/account.js 的 /security-level 与 /security-level 返回）
// 和「本机信息恢复」（routes/auth.js 的 /db-recover）都走这里。各写一份迟早分叉 ——
// 恢复后后端按 A 处理、设置页显示 B，用户看到的就是一个自相矛盾的账号
// （典型症状：设置页写着「加密免密」，登录却要密码）。
const dbManager = require('../dbManager/dbManager');

// conn：已打开的该账号库连接（db 代理与 better-sqlite3 连接都实现了 prepare）。
// 不要在这里 require('../db') —— 那个代理依赖请求作用域，只有路由 handler 里才绑得上。
function resolveSecurityLevel(conn, { dbSlug, username, userId }) {
  // 账号级聚合（V11-INCR-33）：多班账号里只要有一个明文班，就按 plain 显示，
  // 不能因为当前打开的班是加密的就报「已加密」——那会让用户对别的班的明文裸存
  // 毫无察觉。单班账号的判定与原来完全一致。
  const all = dbManager.registryFindAllByUsername(username);
  const rec = dbManager.registryFindBySlug(dbSlug);
  // 明文库没有库钥匙，users.password 本来就不该有值（注册与切换等级都禁写）。
  // 这一条必须排在 password 判定之前：否则残留的哈希会把明文库顶成「普通密码」，
  // 而库本身仍是明文，等于给了个假密码。
  if ((all.length ? all : [rec]).some((r) => r && r.encrypted === 0)) return 'plain';
  if (dbManager.isProtected(username)) return 'privacy';
  const u = conn.prepare('SELECT password FROM users WHERE id = ?').get(userId);
  return u && u.password ? 'password' : 'nopass';
}

// 账号包（v5）的档位判定。导出写进 meta.account.level，恢复据此决定
// 「要不要强制设新登录密码」—— 两处必须用同一份口径：
// 明文 / 免密账号本来就没有登录密码，恢复时再逼用户设一个，就等于偷偷升级成密码模式。
// classes 是 meta.classes[]，hasPassword 取账号表权威哈希或库内 users.password。
// 解析不出（空包等）按 password 处理：宁可多问一句，不能把一个有密码的账号恢复成免密。
function securityLevelForBundle(classes, hasPassword) {
  const list = Array.isArray(classes) ? classes.filter(Boolean) : [];
  if (!list.length) return 'password';
  // 隐私班的钥匙由登录密码 + 恢复词包裹，优先级高于「当前有没有哈希」。
  // 判定不能只看 protect 这一个布尔：老包/被改过的包可能缺这个字段，
  // 而包裹字段还在 —— 缺 protect 就判成 nopass，等于把一个隐私账号恢复成免密
  // 加密库，用户以为还有密码保护（V11-INCR-05）。
  const isPrivacy = (c) => {
    const r = c.registry || {};
    return !!(r.protect || r.wrapped_by_password || r.wrapped_by_mnemonic);
  };
  if (list.some(isPrivacy)) return 'privacy';
  if (hasPassword) return 'password';
  const isEncrypted = (c) => !(c.encrypted === false || c.encrypted === 0 || c.encrypted === '0');
  return list.some(isEncrypted) ? 'nopass' : 'plain';
}

// 只有明文 / 免密两档不设新登录密码；其余（含缺失标记）一律要设。
function bundleNeedsNewPassword(level) {
  return !(level === 'plain' || level === 'nopass');
}

// 恢复端解析包内档位：level 字段只能「往严里纠」，不能往松里放。
//
// 为什么不能直接用 account.level：那是一个可被改写的字符串，改成 'plain' 就能让
// 隐私账号跳过「设新密码 + 用新密码重包裹钥匙」。为什么也不能完全丢掉它：
// 包内有意不带密码哈希（X-01），password 与 nopass 的区别只有 level 这一个线索 ——
// 一律按 classes 推导会把所有普通密码账号恢复成免密。
//
// 所以：level 必须在白名单里（未知按 password，宁可多问一句）；
// 而 classes 能**证明**是隐私班时，level 说什么都不认。
const RESTORE_LEVELS = new Set(['plain', 'nopass', 'password', 'privacy']);
function restoreLevelOf(account, classes) {
  const declared = String((account && account.level) || '');
  const base = RESTORE_LEVELS.has(declared) ? declared : 'password';
  const derived = securityLevelForBundle(classes, false);
  if (derived === 'privacy') return 'privacy';
  // level 说明文、包里有加密班 → 至少是「加密免密」，别再按明文落（V11-Q-03）
  if (base === 'plain' && derived === 'nopass') return 'nopass';
  return base;
}

module.exports = { resolveSecurityLevel, securityLevelForBundle, bundleNeedsNewPassword, restoreLevelOf };
