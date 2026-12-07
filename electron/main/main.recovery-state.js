// =========================================================================
// main.recovery-state.js —— 启动状态三分支判定（setup / normal / recover）
//
// 背景：旧的 setup-incomplete 标记把「引导没走完」和「全新安装」混成一件事，
// 用户把数据目录移走再移回后，标记残留导致每次都弹引导向导，看起来像数据被清空。
// 新口径把两件事分开：
//   1. 曾经是否成功注册过账号（持久标记，写在 userData 根，不随数据目录移动）
//   2. 当前数据目录是否完好（只读快检关键文件）
// 两者交叉得出三种状态：
//   - 无标记            → setup：全新安装，走引导向导
//   - 有标记 + 数据完好  → normal：直接进主窗口
//   - 有标记 + 数据缺失  → recover：弹恢复提示，让用户指回旧目录
//
// 本模块是叶子：只依赖 fs / path，不 require electron，模块加载无副作用。
// IO 全部可注入，判据能真跑三分支 + 变异反证，而不是只做静态正则。
// =========================================================================

const path = require('path')
const fs = require('fs')

// 标记名：成功注册过账号后写。放在 userData 根，与可搬迁的数据目录分离。
const EVER_ACCOUNT_MARKER = 'account-ever-created'

function everAccountMarkerPath(userDataDir, pathApi = path) {
  return pathApi.join(userDataDir, EVER_ACCOUNT_MARKER)
}

function markAccountCreated(userDataDir, io = fs, pathApi = path) {
  try {
    io.writeFileSync(everAccountMarkerPath(userDataDir, pathApi), '1')
  } catch (_) { /* best-effort: 标记写失败不阻塞引导完成 */ }
}

function hasEverAccount(userDataDir, io = fs, pathApi = path) {
  try {
    return io.existsSync(everAccountMarkerPath(userDataDir, pathApi))
  } catch (_) { return false }
}

// 班级库文件名口径与 dbManager.paths.js#dbFilePath 一致：core/@<slug>.db。
// 用白名单正则而非 endsWith('.db')，避开 index.db / *.db-wal / *.db.bak-* 误计。
const CLASS_DB_RE = /^@[A-Za-z0-9_@-]+\.db$/

// 只读快检：不打开任何库，只确认关键文件在不在。用于启动阶段的同步判定，
// 必须快（模块加载时调用）。真正的"能否打开"校验留给恢复流程的二级真检。
function dataDirLooksIntact(dataDir, io = fs, pathApi = path) {
  try {
    const core = pathApi.join(dataDir, 'core')
    if (!io.existsSync(pathApi.join(core, 'index.db'))) return false
    if (!io.existsSync(pathApi.join(core, 'db-master.key'))) return false
    const names = io.readdirSync(core)
    return Array.isArray(names) && names.some((n) => CLASS_DB_RE.test(n))
  } catch (_) { return false }
}

// 三分支判定：注入 io / pathApi 后可完全离线真跑。
//   - 无「曾经注册过账号」标记 → setup（全新安装）
//   - 有标记 + 数据完好 → normal
//   - 有标记 + 数据缺失 → recover（数据被移走/丢了）
// 标记是 setup 的唯一权威：没有标记就是没建过账号，不额外做「数据齐全但没标记」的
// 推断（产品没有对外发布过，不存在需要兼容的老用户）。
function classifyStartupState({ userDataDir, dataDir }, io = fs, pathApi = path) {
  if (!hasEverAccount(userDataDir, io, pathApi)) return 'setup'
  if (!dataDirLooksIntact(dataDir, io, pathApi)) return 'recover'
  return 'normal'
}

module.exports = {
  EVER_ACCOUNT_MARKER,
  everAccountMarkerPath,
  markAccountCreated,
  hasEverAccount,
  dataDirLooksIntact,
  classifyStartupState,
}
