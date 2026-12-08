// =========================================================================
// main.history-dirs.js —— 历史数据目录列表的纯逻辑（记录 / 去重 / 排序 / 上限）
//
// app-config.json 增加 historyDirs 字段：[{ path, name, at }]。
// 口径：
//   - 每次切换数据目录时把「旧目录」记一笔（成功后才记，失败不记）
//   - 按路径去重（大小写不敏感，Windows 路径），已存在则更新 at / name，不新增条目
//   - 按 at 倒序（最近用的在前）
//   - 上限 20 条，超出丢最旧的
//   - 只记录，不自动删除：目录被移走也不从列表消失，用户想移回来还得能选到
//
// 叶子模块：只依赖 node:path，不碰 fs / electron，IO 由调用方注入，判据可真跑。
// =========================================================================

const path = require('path')

const HISTORY_LIMIT = 20

function normKey(p, pathApi = path) {
  return String(p || '').trim().replace(/[\\/]+$/, '').toLowerCase()
}

function folderNameOf(p, pathApi = path) {
  try { return pathApi.basename(String(p || '').replace(/[\\/]+$/, '')) || String(p) } catch (_) { return String(p || '') }
}

// 把一条目录记录进列表：返回新数组，不改入参。
// name 缺省时从路径取文件夹名；at 缺省用 now。
function recordHistoryDir(list, dir, { now = Date.now(), pathApi = path, limit = HISTORY_LIMIT } = {}) {
  const raw = String(dir || '').trim()
  if (!raw) return Array.isArray(list) ? list.slice() : []
  const key = normKey(raw, pathApi)
  const cleanPath = raw.replace(/[\\/]+$/, '')
  const name = folderNameOf(cleanPath, pathApi)
  const base = Array.isArray(list) ? list.filter((e) => e && normKey(e.path, pathApi) !== key) : []
  const next = [{ path: cleanPath, name, at: now }, ...base]
  next.sort((a, b) => (b.at || 0) - (a.at || 0))
  return next.slice(0, limit)
}

// 读取时做防御性清洗：坏条目（无 path / 非对象）直接丢，避免界面渲染崩。
function sanitizeHistoryList(list, pathApi = path) {
  if (!Array.isArray(list)) return []
  const byKey = new Map()
  for (const e of list) {
    if (!e || typeof e !== 'object' || typeof e.path !== 'string' || !e.path.trim()) continue
    const key = normKey(e.path, pathApi)
    const cleanPath = e.path.trim().replace(/[\\/]+$/, '')
    const item = {
      path: cleanPath,
      name: typeof e.name === 'string' && e.name.trim() ? e.name : folderNameOf(cleanPath, pathApi),
      at: Number.isFinite(e.at) ? e.at : 0,
    }
    // 重复项保留 at 较新的那条，而不是先出现的旧条目
    const prev = byKey.get(key)
    if (!prev || item.at > prev.at) byKey.set(key, item)
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, HISTORY_LIMIT)
}

// 切换 dataDir 时的统一入口：先把传入列表洗干净，再在目录真变化时记下旧目录与新目录。
// 两个都要记：离开的目录要能找回，刚切过去的目录也要持久化——
// 否则首次切到新目录后直接退出，新目录不在持久列表；一旦它被搬空/损坏，
// 启动恢复列表里只剩旧目录，用户找不到它（V12.1-39）。GET_DATA_DIRECTORIES 的
// 动态并入只覆盖「正在用」，覆盖不了「曾经用过但现在不是」。
// 返回新数组，不改入参；newDir 为空（移除配置）时只记 oldDir。
function applyDirChange(list, oldDir, newDir, opts = {}) {
  const pathApi = opts.pathApi || path
  const base = sanitizeHistoryList(list, pathApi)
  if (!oldDir || normKey(oldDir, pathApi) === normKey(newDir, pathApi)) return base
  const withOld = recordHistoryDir(base, oldDir, opts)
  return newDir ? recordHistoryDir(withOld, newDir, opts) : withOld
}

// 从列表移除一条目录（按路径、大小写不敏感）。返回新数组，不改入参；
// 没有匹配项时原样返回清洗后的列表（幂等）。
function removeHistoryDir(list, dir, { pathApi = path } = {}) {
  const base = sanitizeHistoryList(list, pathApi)
  const key = normKey(dir, pathApi)
  return base.filter((e) => normKey(e.path, pathApi) !== key)
}

module.exports = {
  HISTORY_LIMIT,
  normKey,
  folderNameOf,
  recordHistoryDir,
  sanitizeHistoryList,
  applyDirChange,
  removeHistoryDir,
}
