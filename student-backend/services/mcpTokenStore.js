// =========================================================================
// mcpTokenStore.js —— MCP 服务端访问令牌（方向 B）
//
// 令牌是「应用级」配置，不是某个班级库里的数据，所以存在 core/.mcp-tokens.json，
// 与 .jwt-secret / .sessions.json 同级：打包后随 userData 持久化、不进 asar。
//
// 设计要点：
//   1. core/.mcp-tokens.json 只存 hash→slug 索引，不存明文。鉴权 verify() 只读这个文件，
//      不需要打开加密班级库——外网请求进来第一时间就能判 token 真假/绑定哪个库。
//   2. 令牌明文存在**它绑定的那个加密班级库**的 mcp_tokens 表（主密钥保护）。core 文件
//      打不开班级库，所以「复制令牌」必须 withDb(slug) 读库。这样刷新页面后仍能复制，
//      而不是像以前那样只在创建瞬间展示一次、丢了只能撤销重建。
//   3. 每个 token 绑定一个 dbSlug——MCP 工具执行时用 withDb(slug) 打开对应加密库，
//      这样外部 MCP 客户端拿不到主密钥，也碰不到别的班级。
//   4. 与 JWT 体系完全隔离：MCP token 不走 secureChannel，也不签 JWT。
//      它是「本地进程拿 URL+token 直连」的独立入口，权限由工具白名单 + 绑定 slug 约束。
//   5. 文件名带随机后缀无意义（路径固定），靠 mode 0o600 + core 目录权限保护。
//   6. 令牌可设有效期：validDays → core 索引里的 expires_at。verify 只读 core 就能判
//      过期，不开库；老令牌没有 expires_at，一律视为不过期（向后兼容）。
//
// 一致性：core 索引与 DB 明文是跨库两写，无单一事务。create 先写 DB 明文再写索引，
// 索引写失败则补偿删 DB；getPlain 只认「core 索引存在且未撤销 + DB 有明文」的交集。
// =========================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dbManager = require('../dbManager/dbManager');
const { db } = require('../db');

const FILE = path.join(dbManager.coreDir, '.mcp-tokens.json')

// 孤儿明文清理的宽限期：这段时间内新建的行不判孤儿。
// create 是「先写 DB 明文、再写 core 索引」的两步，中间窗口里的行一旦被当孤儿删掉，
// 索引随后写成功 → 鉴权可用但「复制令牌」永远读不到明文（V11-E-03）。
const ORPHAN_GRACE_MS = 5 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// 读索引要区分「文件不存在/损坏」与「索引真的为空」：sweep 会把「DB 有、core 无」
// 当孤儿删，前者若被当成空集就会误删全量明文令牌（V11-P-04）。
function readAllWithStatus() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { ok: true, list: Array.isArray(data) ? data : [] };
  } catch (_) {
    return { ok: false, list: [] };
  }
}

function readAll() {
  return readAllWithStatus().list;
}

// core 索引写盘必须原子：直接 writeFileSync 会先截断目标，断电/崩溃时留下半截 JSON，
// readAll 解析失败兜底 [] → 所有令牌瞬间不可用（K04-03）。写临时文件再同卷 rename 原子替换。
function writeAll(list) {
  const tmp = `${FILE}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) { /* best-effort: 清理失败不掩盖原始错误 */ }
    throw e;
  }
}

// 有效期只认界面给的五档，别的（缺省/负数/乱填）一律按「不过期」处理。
const VALID_DAYS = [1, 2, 30, 180, 365];
function expiryFromDays(validDays) {
  const days = Number(validDays);
  if (!VALID_DAYS.includes(days)) return null;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

// 过期判定：expires_at 缺失/不可解析都当不过期，避免老令牌或脏数据被误杀。
function expired(item, now = Date.now()) {
  if (!item.expires_at) return false;
  const t = Date.parse(item.expires_at);
  return !Number.isNaN(t) && t <= now;
}

// 生成新 token：core 索引只写 hash→slug；明文写进绑定库的 mcp_tokens。
// 两步跨库无单一事务：先写 DB 明文，索引写失败就补偿删 DB，避免留下「鉴权认、却复制不出」的半吊子令牌。
// slug 必须存在——令牌绑定的班级库必须真实存在，否则工具执行时会开库失败。
function create({ slug, label = '', validDays = 0 } = {}) {
  if (!slug || typeof slug !== 'string') throw new Error('缺少 slug');
  // 校验 slug 对应库确实登记过，避免生成永远用不了的 token
  const rec = dbManager.registryFindBySlug(slug);
  if (!rec) throw new Error('班级库不存在: ' + slug);

  const token = 'mcp_' + crypto.randomBytes(32).toString('hex');
  const item = {
    hash: hashToken(token),
    slug,
    label: String(label).slice(0, 80),
    created_at: new Date().toISOString(),
    expires_at: expiryFromDays(validDays),
    revoked_at: null,
  };
  // 第 1 步：明文副本写进加密班级库（db Proxy 在 withDb 上下文里指向该库）。
  dbManager.withDb(slug, () => {
    db.prepare(`INSERT OR REPLACE INTO mcp_tokens (hash, token_plain, slug, label, created_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`).run(item.hash, token, slug, item.label, item.created_at, item.expires_at);
  });
  // 第 2 步：core 索引。失败则补偿删掉刚写的明文副本。
  try {
    const list = readAll().filter((x) => x.hash !== item.hash);
    list.push(item);
    writeAll(list);
  } catch (e) {
    try { dbManager.withDb(slug, () => db.prepare('DELETE FROM mcp_tokens WHERE hash = ?').run(item.hash)); }
    catch (_) { /* best-effort: 补偿也失败时留给下次清理，不能吞掉原始错误 */ }
    throw e;
  }
  return { token, id: item.hash.slice(0, 12), slug, label: item.label, created_at: item.created_at, expires_at: item.expires_at };
}

// 取明文供「复制令牌」。必须同时满足：core 索引里该 id 未撤销、且绑定 slug 与调用方一致
// （防止拿 A 班的 id 读 B 班明文），再从班级库读 token_plain。老的、没有明文副本的令牌返回 null。
function getPlain(id, slug) {
  if (!id || typeof id !== 'string') return null;
  const item = readAll().find((x) => (x.hash.slice(0, 12) === id || x.hash === id));
  if (!item || item.revoked_at || expired(item)) return null;
  if (slug && item.slug !== slug) return null;
  try {
    const row = dbManager.withDb(item.slug, () => db.prepare('SELECT token_plain FROM mcp_tokens WHERE hash = ?').get(item.hash));
    return row && row.token_plain ? row.token_plain : null;
  } catch (_) {
    return null; // 库打不开 / 老库没这张表：没有明文可复制
  }
}

// 验证 token → { ok, slug, id }。撤销的 / 不存在的都返回 ok:false。
function verify(token) {
  if (!token || typeof token !== 'string' || token.length < 16) return { ok: false };
  const hash = hashToken(token);
  const item = readAll().find((x) => x.hash === hash && !x.revoked_at);
  if (!item || expired(item)) return { ok: false };
  // 登出后暂时失效：挂起不是撤销，重新登录会清 suspended_at 自动恢复。
  // 外部客户端不需重新配置 token，但网页登出期间凭据确实不能用。
  if (item.suspended_at) return { ok: false, suspended: true };
  return { ok: true, slug: item.slug, id: item.hash.slice(0, 12), label: item.label };
}

// 按账号挂起/恢复 MCP 令牌（V9-I-22）：core 索引里只加一个时间戳字段，
// 不动班级库明文、不标 revoked —— 登出后「暂时失效」，登录即恢复。
// core 索引不加密，超级隐私模式 lockDb 后仍可写，不依赖班级库钥匙。
// 账号可持多个班级库，按 username 从 registry 查出全部 slug 一起处理。
function setSuspendedByAccount(username, suspended) {
  if (!username || typeof username !== 'string') return 0;
  let slugs = [];
  try {
    slugs = (dbManager.registryFindAllByUsername(username) || [])
      .map((r) => r && r.slug).filter((s) => typeof s === 'string' && s);
  } catch (_) { return 0; }
  if (!slugs.length) return 0;
  const slugSet = new Set(slugs);
  const list = readAll();
  const at = suspended ? new Date().toISOString() : null;
  let changed = 0;
  for (const item of list) {
    if (!slugSet.has(item.slug)) continue;
    if (suspended && !item.suspended_at) { item.suspended_at = at; changed++; }
    else if (!suspended && item.suspended_at) { delete item.suspended_at; changed++; }
  }
  if (changed) writeAll(list);
  return changed;
}

function list() {
  return readAll().map((x) => ({
    id: x.hash.slice(0, 12),
    slug: x.slug,
    label: x.label,
    created_at: x.created_at,
    expires_at: x.expires_at || null,
    revoked: !!x.revoked_at,
    suspended: !!x.suspended_at,
  }));
}

// 撤销：按短 id 或完整 hash 前缀匹配，避免明文出现在调用侧。
// core 索引标 revoked 后 verify 会拒；同时清掉班级库里的明文，撤销了就不该还能复制出来。
// 记录仍留在 core 索引里（revoked 标记），界面据此显示「已失效」。
function revoke(id, slug) {
  if (!id || typeof id !== 'string') return false;
  const list = readAll();
  let changed = false;
  for (const x of list) {
    // 必须限定当前班级：令牌短 id 是 hash 前缀，其它班持有者也能猜到/看到 id，
    // 不限 slug 就能撤销别的班的令牌（跨班越权）。与 getPlain 同口径。
    if (slug && x.slug !== slug) continue;
    if ((x.hash.slice(0, 12) === id || x.hash === id) && !x.revoked_at) {
      x.revoked_at = new Date().toISOString();
      changed = true;
      try { dbManager.withDb(x.slug, () => db.prepare('DELETE FROM mcp_tokens WHERE hash = ?').run(x.hash)); }
      catch (_) { /* best-effort: 班级库暂时打不开不阻断撤销：core 已 revoked，鉴权层已生效 */ }
    }
  }
  if (changed) writeAll(list);
  return changed;
}

// 按班级整批撤销：改密 / 恢复词重置 / 删账号这类「凭证变更」必须让该班所有
// MCP 集成凭据一起失效（N3-04）。普通登出是否联动属产品取舍，不在本函数里替调用方决定。
// 返回实际撤销条数；没有可撤销的令牌返回 0（幂等）。
function revokeBySlug(slug) {
  if (!slug || typeof slug !== 'string') return 0;
  const list = readAll();
  let changed = 0;
  const now = new Date().toISOString();
  for (const x of list) {
    if (x.slug !== slug || x.revoked_at) continue;
    x.revoked_at = now;
    changed += 1;
    try { dbManager.withDb(x.slug, () => db.prepare('DELETE FROM mcp_tokens WHERE hash = ?').run(x.hash)); }
    catch (_) { /* best-effort: 班级库暂时打不开不阻断撤销：core 已 revoked，鉴权层已生效 */ }
  }
  if (changed) writeAll(list);
  return changed;
}

// 彻底删除记录：从 core 索引里整条抹掉，界面列表不再显示。
// 与 revoke 的区别：revoke 只标记失效、留条目供追溯；remove 是「去除记录」。
// 只允许删已经撤销/过期的令牌，活着的有效令牌要先走 revoke，避免误删后失去追溯。
function remove(id, slug) {
  if (!id || typeof id !== 'string') return false;
  const all = readAll();
  const hit = all.find((x) => (x.hash.slice(0, 12) === id || x.hash === id) && (!slug || x.slug === slug));
  if (!hit || (!hit.revoked_at && !expired(hit))) return false;
  writeAll(all.filter((x) => x !== hit));
  // 明文行一般已在 revoke 时清掉；这里再兜一次，幂等无副作用。
  try { dbManager.withDb(hit.slug, () => db.prepare('DELETE FROM mcp_tokens WHERE hash = ?').run(hit.hash)); }
  catch (_) { /* best-effort: 班级库打不开不阻断：core 条目已删，鉴权层已彻底不认 */ }
  return true;
}

// 清理跨库两写崩溃遗留的孤儿明文（V9-I-45 / B-006，2026-12-01 用户拍板 A）。
// create 的第 1 步写 DB 明文、第 2 步写 core 索引；进程若在两步之间被强杀，
// DB 里会留一条 core 索引不存在的明文行 —— 没人能鉴权它，却一直占着明文副本。
// 判据只认「DB 有、core 无」这一个方向：反过来「core 有、DB 无」是合法状态
// （老令牌没明文副本，verify 仍可用），绝不能删 core 索引。
// 由启动钩子延迟 4 秒异步调用，不拖慢启动；失败静默，绝不影响运行。
//
// 两个口径要守住：
//   · 宽限期：刚建的令牌可能正处在「DB 已写、索引还没落盘」的两步之间（create 的
//     这两步虽都在同步段内，但跨进程 / 未来加了 await 都会重现）。误删的后果是
//     「鉴权能用、复制令牌永远读不到」，只能撤销重建；多留 5 分钟明文没有代价（V11-E-03）。
//   · onlySlugs：隐私库启动时没有钥匙、被跳过，用户本次会话解锁后要能补扫那一个库（V11-P-05）。
function sweepOrphanPlain(deps = {}) {
  // 依赖可注入：生产走真 dbManager / db；单测用假依赖真跑逻辑，不依赖夹具缓存的模块实例。
  const mgr = deps.dbManager || dbManager
  const database = deps.db || db
  // 注入兼容：老用例只给 readAll；新用例可给 readAllStatus 模拟文件损坏/缺失。
  const readStatus = deps.readAllStatus || (deps.readAll
    ? () => ({ ok: true, list: deps.readAll() })
    : readAllWithStatus)
  const graceMs = Number.isFinite(deps.graceMs) ? deps.graceMs : ORPHAN_GRACE_MS
  const onlySlugs = Array.isArray(deps.onlySlugs) ? new Set(deps.onlySlugs.filter(Boolean)) : null
  let removed = 0
  let classes = []
  try {
    classes = mgr.registryListValid() || []
  } catch (_) { return 0 }
  // 索引读不出来时 known 不可信：宁可留下孤儿明文，也不能把所有令牌当孤儿删光。
  const status = readStatus()
  if (!status || status.ok === false) return 0
  const known = new Set((status.list || []).map((x) => x && x.hash).filter(Boolean))
  const cutoff = Date.now() - graceMs
  for (const c of classes) {
    const slug = c && c.slug
    if (!slug) continue
    if (onlySlugs && !onlySlugs.has(slug)) continue
    try {
      // 用 withDb 进对应库；超级隐私库此时没有钥匙，跳过（下次解锁后再清）。
      mgr.withDb(slug, () => {
        const rows = database.prepare('SELECT hash, created_at FROM mcp_tokens').all()
        let removedHere = 0
        for (const r of rows) {
          if (known.has(r.hash)) continue
          // 宽限期内新建的：索引可能还没写，别急着当孤儿删（V11-E-03）
          const created = Date.parse(r.created_at)
          if (!Number.isNaN(created) && created > cutoff) continue
          try {
            removedHere += database.prepare('DELETE FROM mcp_tokens WHERE hash = ?').run(r.hash).changes || 0
          } catch (_) { /* best-effort: 单条删失败不阻断其它条目 */ }
        }
        removed += removedHere
        // 明文库的 WAL 页没有加密：删掉的行会一直留在 -wal 里，直到下次 checkpoint。
        // 备份导出会 checkpoint，但手动拷贝 / 磁盘镜像不会 —— 这里主动收尾（V11-P-06）。
        // 加密库同样无害：多一次 fsync，只在真删过行时做。
        if (removedHere) {
          try { database.pragma('wal_checkpoint(TRUNCATE)') }
          catch (_) { /* best-effort: checkpoint 失败只影响残页回收，不影响删除本身 */ }
        }
      })
    } catch (_) { /* best-effort: 库打不开/无此表时跳过，不影响其它库 */ }
  }
  return removed
}

module.exports = {
  create, verify, list, getPlain, revoke, revokeBySlug, remove,
  setSuspendedByAccount, sweepOrphanPlain, hashToken, FILE,
};
