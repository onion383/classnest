// =========================================================================
// main.backend-fail.js —— 「后端起不来」原因归一化（纯函数，不 require electron）
//
// 失败页要回答用户两个问题：怎么了、我该做什么。原始 message（spawn ... ENOENT）对
// 用户毫无意义，但直接丢掉又只剩一句「启动失败」。所以这里只做一件事：
// 把杂乱的错误归一成**一个可枚举的 kind** + 一行可读 message，交给渲染层做文案映射。
//
// 复用边界（2026-12-04 定）：
//   · 主进程负责「判定」：kind 枚举 + 脱敏后的单行 message（白名单字段，别的一律不传）；
//   · 渲染层负责「措辞」：kind → 标题/建议/是否需要看日志。
//   两边不共享文案，避免主进程里出现用户界面语言。
//
// 安全：错误串里可能带绝对路径（含 Windows 用户名）、SQL、甚至整段栈。这里统一
// 只取第一行、剥掉栈帧、把用户目录替换成 %USERPROFILE%，再截断到 200 字——
// 因为这些字段会进渲染层、也会进「复制诊断信息」。
// =========================================================================

// kind 的完整枚举。新增一类必须同时：① 这里加一项 ② 渲染层 utils/backendFail.js 补文案
const KNOWN_KINDS = new Set([
  'spawn_missing', // 可执行文件不存在（安装不完整 / 被安全软件隔离）
  'port_in_use', // 端口被占用
  'file_locked', // 数据文件被占用 / 被锁
  'disk_full', // 磁盘写满
  'startup_timeout', // 看门狗超时（进程在，但迟迟不 ready）
  'crash_loop', // 启动阶段连续崩溃，自动重启次数用尽
  'backend_exit', // 起来就退出（非信号、非零退出码）
  'master_key_unavailable', // DB 主密钥解不开/缺失：换用户、重置系统、网盘没同步完、手滑删了 core 里的 key
  // 迁移失败的三种，用户该做的事完全不同，不能共用一句「数据升级未完成」：
  'db_too_new', // 库比程序新（装过新版又回退了 exe）→ 装回最新版即可，重试与备份都多余
  'migration_schema_mismatch', // 结构与程序声明对不上（缺列/缺表，终检拦下）→ 只能从备份恢复
  'migration_failed', // 兜底：账本漂移 / 步骤执行失败 / 声明做不了
  'unknown', // 兜底
])

const MAX_MESSAGE_CHARS = 200

// 专用异常类 / 错误码 → kind 的主判据（V12.1-42）。调用点知道语义时传 err.name / err.code，
// 比裸文本可靠：一条「open ...\core\db-master.key: EBUSY」只是文件被占用，
// 不能被 db-master.key 字样带偏成「密钥失效」而误导用户去动 core 目录。
const CODE_KIND_MAP = {
  DbMasterKeyUnavailableError: 'master_key_unavailable',
  ERR_MASTER_KEY_UNAVAILABLE: 'master_key_unavailable',
  // 迁移失败的统一 code（student-backend/migrations/index.js 的 MIGRATION_FAILED）。
  // 调用点知道语义时直接传它，别让文本规则去猜。
  MIGRATION_FAILED: 'migration_failed',
}

// 文本 → kind 的判定规则。顺序有意义：ENOENT 最具体，先判。
const TEXT_RULES = [
  // 主密钥错误必须排在 spawn_missing 之前：它的 message 里可能带「恢复」等词但不含 ENOENT，
  // 而「主密钥缺失」若被误判成 spawn_missing，失败页会误导用户去重装软件。
  // skipWhen：文本同时带占用/权限/端口错误码时，真因是那个 OS 错误，不是密钥失效（V12.1-42）。
  { kind: 'master_key_unavailable', re: /主密钥|db-master\.key|DbMasterKeyUnavailable/i, skipWhen: /\b(EBUSY|EACCES|EPERM|EADDRINUSE)\b/i },
  { kind: 'spawn_missing', re: /ENOENT|not recognized as an internal|cannot find the file/i },
  { kind: 'port_in_use', re: /EADDRINUSE|address already in use|EACCES[\s\S]*bind/i },
  { kind: 'file_locked', re: /EBUSY|SQLITE_BUSY|database is locked|EPERM[\s\S]*(rename|unlink)/i },
  { kind: 'disk_full', re: /ENOSPC|no space left/i },
  // 迁移失败**必须排最后**：升级途中撞上「另一个窗口占着库」时，message 里会同时出现
  // 「迁移执行失败」和「database is locked」—— 用户该做的是关掉那个窗口（file_locked 的提示），
  // 不是去检查版本。反过来排就会给出没法执行的建议。
  //
  // 同一组里按「用户该做什么」从具体到笼统排（2026-12-11 实机事故后拆的）：
  //   ① 库比程序新 —— 装回最新版就能开，重试和恢复备份都是白做；
  //   ② 结构对不上 —— 程序自己补不齐，只能从备份恢复；
  //   ③ 其余（账本漂移、步骤执行失败、声明做不了）—— 落兜底，让用户重试 + 发日志。
  // 三类的文案在渲染层 utils/backendFail.js，拆 kind 不拆文案就等于没拆。
  { kind: 'db_too_new', re: /高于当前程序支持的|结构版本是\s*\d+[^\n]*高于/i },
  { kind: 'migration_schema_mismatch', re: /库结构与声明不一致|自愈后仍然缺失|结构校验未通过/i },
  { kind: 'migration_failed', re: /结构版本|迁移账本|schema_migrations|结构声明无法自动执行|迁移执行失败|库结构与声明不一致/i },
]

/**
 * 单行化 + 去栈 + 脱敏 + 截断。
 * 只保留第一行：Node 的 spawn 错误第一行就够解释问题，后面全是栈。
 */
function sanitizeBackendFailMessage(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  let text = raw.split(/\r?\n/)[0]
  // 有些路径会把整段栈塞进同一行（`Error: x    at foo (...)`），一并砍掉
  text = text.split(/\s+at\s+\S/)[0]
  // 用户目录脱敏：C:\Users\张三\... → %USERPROFILE%\...
  text = text.replace(/[A-Za-z]:\\Users\\[^\\\s]+/gi, '%USERPROFILE%')
  // POSIX 家目录：/home/alice/... → ~/...
  text = text.replace(/\/home\/[^/\s]+/g, '~')
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > MAX_MESSAGE_CHARS) text = `${text.slice(0, MAX_MESSAGE_CHARS - 1)}…`
  return text
}

/** 只看文本判定 kind（message 已脱敏或原始都行）。 */
function classifyBackendFailMessage(message) {
  const text = typeof message === 'string' ? message : ''
  if (!text) return 'unknown'
  for (const rule of TEXT_RULES) {
    if (rule.skipWhen && rule.skipWhen.test(text)) continue
    if (rule.re.test(text)) return rule.kind
  }
  return 'unknown'
}

/**
 * 后端进程自己的致命输出（stderr）→ kind。
 * 只认明确的致命标记，不复用 TEXT_RULES 全量匹配：stderr 里的普通日志也可能提到
 * db-master.key，全量匹配会误报。典型场景（V12.1-43）：dbManager.base.js 顶层抛
 * 「未配置主密钥 DB_MASTER_KEY」，子进程在 require 阶段就退出，主进程 fork catch
 * 拿不到（错误发生在子进程），只有这行 stderr 能把真因带出来。
 * @returns {string|null} 命中的 kind，否则 null
 */
function classifyFatalBackendOutput(text) {
  const s = typeof text === 'string' ? text : ''
  if (/未配置主密钥|主密钥\s*(?:缺失|不可用)|DB_MASTER_KEY\s*(?:缺失|未配置|not configured)/i.test(s)) {
    return 'master_key_unavailable'
  }
  // 索引库在 listen 之前打开失败：app.js 打这一行后 exit(1)（见 app.js 的启动前置段）。
  // **只认 `[fatal]` 前缀**：班级库预热失败打的是 `[migrate] ... 升级失败`，那是「某个班打不开」，
  // 应用还能用别的班 —— 把它判成启动失败会让失败页盖住一个本来可用的程序。
  //
  // 这里只「确认是迁移失败」，具体是哪一类交给 TEXT_RULES 细分（单一规则源）：
  // 同一个「[fatal] 索引库…失败」头，后面可能是「库比程序新」也可能是「缺表」，
  // 一律返回 migration_failed 等于把刚拆开的三类又合并回去。
  if (/\[fatal\]\s*索引库[^\n]*失败/i.test(s)) {
    const detailed = classifyBackendFailMessage(s)
    return detailed === 'unknown' ? 'migration_failed' : detailed
  }
  return null
}

/**
 * 归一化一条失败原因。
 * @param {{ code?: string, message?: string, at?: string }} input
 *        code 传已知 kind 时直接采信（调用点知道语义，如看门狗超时）；
 *        否则按 message 文本判定。
 * @returns {{ kind: string, message: string, at: string } | null}
 */
function normalizeBackendFail(input) {
  if (!input || typeof input !== 'object') return null
  const rawCode = typeof input.code === 'string' ? input.code.trim() : ''
  const message = sanitizeBackendFailMessage(input.message)
  // 专用异常类/错误码是主判据（V12.1-42）：先于文本匹配，且不受 skipWhen 影响——
  // 调用点明确说是 DbMasterKeyUnavailableError 就采信，别被 message 里的路径带偏。
  const codeKind = KNOWN_KINDS.has(rawCode) ? rawCode : CODE_KIND_MAP[rawCode]
  // migration_failed 是「大类」不是终点：调用点只可能知道「迁移失败了」，
  // 具体是「库太新」还是「结构对不上」只有 message 说得清。这里允许文本细分它，
  // 但白名单之外的细分一律回落大类 —— 不能让文本把 kind 带出已知集合。
  const refined = codeKind === 'migration_failed' ? classifyBackendFailMessage(message) : ''
  // 必须排除 unknown：unknown 也在 KNOWN_KINDS 里，直接采信会把「迁移失败」降成兜底
  const kind = refined && refined !== 'unknown' && KNOWN_KINDS.has(refined)
    ? refined
    : (codeKind || classifyBackendFailMessage(message))
  const at = typeof input.at === 'string' && input.at ? input.at : new Date().toISOString()
  return { kind, message, at }
}

module.exports = {
  KNOWN_KINDS,
  CODE_KIND_MAP,
  MAX_MESSAGE_CHARS,
  sanitizeBackendFailMessage,
  classifyBackendFailMessage,
  classifyFatalBackendOutput,
  normalizeBackendFail,
}
