// =========================================================================
// retentionStore.js —— 账号数据「保留策略 + 占用统计 + 清除」的统一出口
//
// 铁律：**默认永久，系统绝不自己删数据**。
//   · 本文件没有任何定时器、启动钩子或写路径回调会调用 clear()；
//   · clear() 只由设置页「账号数据管理」弹窗的「清除」按钮触发（用户显式动作）；
//   · 策略值只是用户的偏好记录与 UI 显示，不驱动自动删除。
// 这样测试版发布后，未点清除前一条数据都不会少。
//
// 两类出口：
//   · SQL 表：ai_messages / domain_history / ai_conversations（按 created_at 判超期）；
//   · 文件目录：album-trash / receipt-trash（按 mtime 判超期，见下方 collectFiles）。
// 会话壳（conversations）只清「没有消息的空壳」：ai_messages 外键 CASCADE 到
// ai_conversations，若按会话删掉有消息的会话，会把用户想留的消息一起带走
// （messages 档位可能是 forever）。空壳来自消息被清后遗留的会话行。
// 回收站是撤销删除的还原源，所以**不接写入路径自动清理**——只按用户在弹窗点
// 「确定 / 删除全部」时清。相册归档一旦被删掉，指向它的待撤销记录也一并清掉，
// 否则该记录永远不可能成功，还会把同 key 更早的撤销全都堵在它后面（见 dropPhotoUndoRecords）。
// =========================================================================
const fs = require('fs')
const path = require('path')
const { db } = require('../db')
const { safeJson, packJson } = require('../utils/json')
const dbManager = require('../dbManager/dbManager')

// kind → SQL 表名（受信任常量，绝不接受前端传表名）。
// conversations 映射到 ai_conversations，但删除额外限定「空壳」，见 sqlWhere。
const SQL_TABLES = {
  messages: 'ai_messages', history: 'domain_history', conversations: 'ai_conversations',
  undo: 'undo_history',
}
// 时间列：undo_history 用 ts，其余 SQL 表用 created_at。判超期的 WHERE 要按列来，
// 不能统一写 created_at（undo 表没这列）。
const SQL_TIME_COL = { undo: 'ts' }
const timeColOf = (kind) => SQL_TIME_COL[kind] || 'created_at'
const SQL_KINDS = Object.keys(SQL_TABLES)
const FILE_KINDS = ['albumTrash', 'receiptTrash']
const KINDS = [...SQL_KINDS, ...FILE_KINDS]
// 策略只是显示/偏好；'forever' 是唯一默认值。新增的 undo 同样默认永久，
// 系统绝不自己删撤销记录（撤销是后悔药，删了就退不回去了）。
const POLICIES = ['forever', '7d', '30d', '180d']
const DEFAULTS = {
  messages: 'forever', history: 'forever', conversations: 'forever', undo: 'forever',
  albumTrash: 'forever', receiptTrash: 'forever'
}

// 会话删除的额外条件：只认没有消息的空壳，避免 CASCADE 带走用户消息。
// 必须是常量 SQL 片段拼接，不接任何用户输入。
const SHELL_ONLY = ' AND NOT EXISTS (SELECT 1 FROM ai_messages m WHERE m.conversation_id = ai_conversations.id)'
function sqlWhere(kind) {
  return kind === 'conversations' ? SHELL_ONLY : ''
}

// 目录只从 dbManager 的受信任常量取，绝不接受前端传来的路径。
function fileDir(kind) {
  if (kind === 'albumTrash') return dbManager.trashDir
  if (kind === 'receiptTrash') return dbManager.receiptTrashDir
  return null
}

const DEFAULT_SLUG = 'default'
const slugOf = (slug) => (slug == null || slug === '' ? DEFAULT_SLUG : String(slug))

// 当前班的回收站桶。与写入侧（app.js 的 *DirFor(slug)）同一套目录函数与 slug 白名单，
// 非法 slug 由 dbManager.paths.safeSlug 抛错，这里吞成 null → 调用方当作空回收站，
// 绝不让非法值落到 path.join 里（V11-P-01）。
function bucketDir(kind, slug) {
  try {
    if (kind === 'albumTrash') return dbManager.trashDirFor(slugOf(slug))
    if (kind === 'receiptTrash') return dbManager.receiptTrashDirFor(slugOf(slug))
  } catch (_) { return null }
  return null
}

// 枚举「当前班」回收站里的普通文件。cutoffMs 传数字时只保留 mtime 早于它的（= 超期）。
// 只遍历 <根>/<slug> 桶，不递归全局根 —— 否则 A 班能列举/清空/预览 B 班的归档（V11-P-01）。
// key 仍相对回收站「根」计算，保持 `<slug>/<文件名>` 格式（V9-K04-01 的预览契约不变）。
// 符号链接不跟随也不删 —— 回收站里若被放了链接，绝不能顺着它删到 dataDir 外面去。
function collectFiles(kind, cutoffMs = null, slug = DEFAULT_SLUG) {
  const root = fileDir(kind)
  const bucket = bucketDir(kind, slug)
  if (!root || !bucket) return []
  const found = []
  const walk = (d) => {
    let entries
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch (_) { return }
    for (const entry of entries) {
      const p = path.join(d, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.isFile()) {
        let st
        try { st = fs.lstatSync(p) } catch (_) { continue }
        if (!st.isFile()) continue // 符号链接等不收
        if (cutoffMs != null && st.mtimeMs >= cutoffMs) continue
        // key = 相对回收站根的路径（相册按 slug 分桶，单靠 name 会重名）
        const key = path.relative(root, p).split(path.sep).join('/')
        found.push({ path: p, key, name: entry.name, bytes: st.size, mtime: st.mtimeMs })
      }
    }
  }
  walk(bucket)
  return found
}

// 按 key 在回收站里安全定位单个文件。key 来自 list() 返回的相对路径 `<slug>/<文件名>`。
// 四重防线：key 首段必须是当前班 slug + 只接受相对路径 + 解析后仍在根目录内 +
// 每段都 lstat 拒绝符号链接。
// 返回 null 表示拒绝（调用方回 400/403/404，绝不让路径出到 dataDir 之外，也绝不准跨班）。
function findTrashFile(kind, rawKey, slug = DEFAULT_SLUG) {
  const root = fileDir(kind)
  if (!root || typeof rawKey !== 'string' || !rawKey) return null
  if (path.isAbsolute(rawKey) || rawKey.includes('\\')) return null
  const parts = rawKey.split('/').filter(Boolean)
  if (!parts.length || parts.some(p => p === '.' || p === '..' || p !== path.basename(p))) return null
  // 跨班守卫：list 只在当前班桶里出 key，这里再挡一次手工拼出的别班 key（V11-P-01）。
  if (parts[0] !== slugOf(slug)) return null
  const abs = path.resolve(root, ...parts)
  const base = path.resolve(root) + path.sep
  if (!abs.startsWith(base)) return null
  // 逐级检查，任一环节是符号链接就拒绝（含最终文件本身）
  let cur = path.resolve(root)
  for (const part of parts) {
    cur = path.join(cur, part)
    let st
    try { st = fs.lstatSync(cur) } catch (_) { return null }
    if (st.isSymbolicLink()) return null
  }
  try {
    const st = fs.lstatSync(abs)
    if (!st.isFile()) return null
    return { path: abs, name: parts[parts.length - 1], bytes: st.size }
  } catch (_) {
    return null
  }
}

// 收据原文件名：移入时命名 `{timestamp}-{random}-{originalName}`。
// 严格按正则拆前两段，拆不出就拒绝恢复（不猜、不猜错覆盖别的文件）。
function receiptOriginalName(archived) {
  const m = /^\d+-\d+-(.+)$/.exec(archived)
  return m ? m[1] : null
}

// 相册归档名：{photoId}_{原名}（写侧见 albumOps.trashPathFor）。
// 拆不出正整数 id + 非空原名就拒绝恢复 —— 不猜原目录，也不猜是哪张照片。
// id 用来定位删除时的撤销记录，完整 file_path 只在那条记录的 payload 里。
function albumArchiveInfo(archived) {
  const m = /^(\d+)_(.+)$/.exec(String(archived || ''))
  if (!m) return null
  const photoId = Number(m[1])
  if (!Number.isSafeInteger(photoId) || photoId <= 0) return null
  return { photoId, name: m[2] }
}

function daysFromPolicy(p) {
  if (!POLICIES.includes(p) || p === 'forever') return null
  const days = Number(String(p).replace('d', ''))
  return Number.isInteger(days) && days > 0 ? days : null
}

function cutoffFor(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ')
}

function removeFiles(files) {
  let deleted = 0
  let failed = 0
  const removed = []
  for (const f of files) {
    try { fs.unlinkSync(f.path); deleted++; removed.push(f.name) }
    catch (_) { failed++ /* best-effort: 单文件占用不影响其它文件，但失败数要回传，不能假装全清成功 */ }
  }
  return { deleted, failed, removed }
}

function readPolicy() {
  const row = db.prepare('SELECT retention_json FROM ai_settings WHERE id = 1').get() || {}
  const v = safeJson(row.retention_json, {}, 'ai_settings.retention_json')
  const out = { ...DEFAULTS }
  for (const k of KINDS) {
    if (POLICIES.includes(v && v[k])) out[k] = v[k]
  }
  return out
}

function writePolicy(patch) {
  const next = { ...readPolicy() }
  for (const k of KINDS) {
    if (patch && POLICIES.includes(patch[k])) next[k] = patch[k]
  }
  db.prepare('UPDATE ai_settings SET retention_json = ? WHERE id = 1').run(packJson(next, 'retention_json'))
  return next
}

// 占用统计：条数 + 估算字节。消息按 content + process_json + attachments_json 的实际长度算，
// 历史快照按 payload 长度算；都是 SQLite 里 TEXT 的真实长度，不含索引开销。
function stats(slug = DEFAULT_SLUG) {
  const messages = db.prepare(`
    SELECT COUNT(*) AS n,
           COALESCE(SUM(LENGTH(content) + LENGTH(process_json) + LENGTH(attachments_json)), 0) AS bytes
    FROM ai_messages
  `).get()
  const history = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)), 0) AS bytes
    FROM domain_history
  `).get()
  // 会话只统计空壳：显示的数量要和「能清掉多少」一致，不能把有消息的会话算进去吓人。
  const shells = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(title) + LENGTH(summary)), 0) AS bytes
    FROM ai_conversations
    WHERE 1 = 1 ${SHELL_ONLY}
  `).get()
  const undo = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload) + LENGTH(label)), 0) AS bytes
    FROM undo_history
  `).get()
  const out = {
    messages: { count: messages.n, bytes: messages.bytes },
    history: { count: history.n, bytes: history.bytes },
    conversations: { count: shells.n, bytes: shells.bytes },
    undo: { count: undo.n, bytes: undo.bytes },
  }
  for (const k of FILE_KINDS) {
    const files = collectFiles(k, null, slug)
    out[k] = { count: files.length, bytes: files.reduce((sum, f) => sum + f.bytes, 0) }
  }
  return out
}

// 明细：给「查看」按钮用。只回最近 limit 条，避免一次把整张表拉进渲染层。
function list(kind, limit = 50, slug = DEFAULT_SLUG) {
  const n = Math.max(1, Math.min(200, Number(limit) || 50))
  if (kind === 'messages') {
    return db.prepare(`
      SELECT m.id, m.conversation_id AS conversationId, m.role, m.created_at AS createdAt,
             LENGTH(m.content) + LENGTH(m.process_json) + LENGTH(m.attachments_json) AS bytes,
             SUBSTR(m.content, 1, 120) AS preview
      FROM ai_messages m ORDER BY m.id DESC LIMIT ?
    `).all(n)
  }
  if (kind === 'history') {
    return db.prepare(`
      SELECT id, domain, week_start AS weekStart, snap_date AS snapDate, mode,
             LENGTH(payload) AS bytes, created_at AS createdAt
      FROM domain_history ORDER BY id DESC LIMIT ?
    `).all(n)
  }
  if (kind === 'conversations') {
    return db.prepare(`
      SELECT id, title, LENGTH(title) + LENGTH(summary) AS bytes,
             created_at AS createdAt, updated_at AS updatedAt
      FROM ai_conversations WHERE 1 = 1 ${SHELL_ONLY}
      ORDER BY id DESC LIMIT ?
    `).all(n)
  }
  if (kind === 'undo') {
    return db.prepare(`
      SELECT id, key, type, label, source, dir,
             LENGTH(payload) AS bytes, ts AS createdAt
      FROM undo_history ORDER BY id DESC LIMIT ?
    `).all(n)
  }
  if (FILE_KINDS.includes(kind)) {
    return collectFiles(kind, null, slug)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, n)
      .map(f => ({ key: f.key, name: f.name, bytes: f.bytes, deletedAt: new Date(f.mtime).toISOString() }))
  }
  return []
}

// 归档删掉以后，指向它的 photo_trash 撤销记录永远不可能成功；而撤销接口取的是
// 「该 key 最新的一条」，留着它会让这个 key 的每一次 Ctrl+Z 都命中它、必然失败，
// 更早的记录全都退不回去（2026-12-11 审查 DS-02）。
// 所以凡是删掉相册归档的路径（单文件删除 / 删除全部 / 按策略清理）都要顺手清掉记录。
// 收据不走撤销记录（恢复只搬文件），不在此列。
// 延迟 require：两个 store 都不需要在加载期依赖对方。
function dropPhotoUndoRecords(names) {
  if (!Array.isArray(names) || !names.length) return
  const undo = require('./undoStore')
  for (const name of names) {
    const info = albumArchiveInfo(name)
    if (!info) continue
    const id = undo.findPendingPhotoTrash(info.photoId, info.name)
    if (id) undo.drop(id)
  }
}

// 删除某类全部记录。只由「删除全部」按钮触发，调用方必须二次确认。
function deleteAll(kind, slug = DEFAULT_SLUG) {
  if (Object.prototype.hasOwnProperty.call(SQL_TABLES, kind)) {
    // 会话走 SHELL_ONLY，只清空壳；有消息的会话保持原样，消息不会被 CASCADE 带走。
    return { deleted: db.prepare(`DELETE FROM ${SQL_TABLES[kind]} WHERE 1 = 1 ${sqlWhere(kind)}`).run().changes }
  }
  if (FILE_KINDS.includes(kind)) {
    const files = collectFiles(kind, null, slug)
    const r = removeFiles(files)
    if (kind === 'albumTrash') dropPhotoUndoRecords(r.removed)
    return { deleted: r.deleted, failed: r.failed }
  }
  return { deleted: 0, failed: 0 }
}

// 预览：按给定策略（不一定已保存）算每类会删掉多少行，纯读不写。
// 用于设置页点「确定」前提示"已有数据需要被删除"。
function preview(patch, slug = DEFAULT_SLUG) {
  const out = {}
  for (const k of KINDS) {
    const days = daysFromPolicy(patch && patch[k])
    if (days == null) { out[k] = 0; continue }
    if (FILE_KINDS.includes(k)) {
      out[k] = collectFiles(k, Date.now() - days * 86400000, slug).length
      continue
    }
    out[k] = db.prepare(
      `SELECT COUNT(*) AS n FROM ${SQL_TABLES[k]} WHERE ${timeColOf(k)} < ? ${sqlWhere(k)}`
    ).get(cutoffFor(days)).n
  }
  return out
}

// 按给定策略立即清一次（点「确定」且用户确认删除后调用）。
// 两类 SQL 删除必须在同一事务：以前逐条 DELETE 各自提交，中途失败会留下
// 「ai_messages 清了、domain_history 没清」的半截状态，而 UI 以为全清完了（V9-K04-03）。
// 文件类没有事务可包，逐文件 best-effort，失败数累计到 out.failed（顶层，不改各类 deleted 数字契约）。
function applyNow(patch, slug = DEFAULT_SLUG) {
  const out = { failed: 0 }
  const sqlWork = []
  const fileWork = []
  for (const k of KINDS) {
    const days = daysFromPolicy(patch && patch[k])
    if (days == null) { out[k] = 0; continue }
    if (FILE_KINDS.includes(k)) {
      fileWork.push({ k, cutoff: Date.now() - days * 86400000 })
    } else {
      sqlWork.push({ k, table: SQL_TABLES[k], col: timeColOf(k), where: sqlWhere(k), cutoff: cutoffFor(days) })
    }
  }
  db.transaction(() => {
    for (const w of sqlWork) {
      out[w.k] = db.prepare(`DELETE FROM ${w.table} WHERE ${w.col} < ? ${w.where}`).run(w.cutoff).changes
    }
  })()
  for (const w of fileWork) {
    const r = removeFiles(collectFiles(w.k, w.cutoff, slug))
    out[w.k] = r.deleted
    out.failed += r.failed
    if (w.k === 'albumTrash') dropPhotoUndoRecords(r.removed)
  }
  return out
}

// 恢复收据：从 receipt-trash 搬回 uploads 根目录，并去掉归档前缀还原原名。
// 相册不走这里：归档名只含 {id}_{原名}，完整原路径在 photo_trash 撤销记录里，
// 由 /restore-album-file 复用撤销执行器还原，不靠猜目录（见 routes/retention.js）。
function restoreReceipt(key, slug = DEFAULT_SLUG) {
  // 回收站按班分桶：key 形如 "@班/归档名"，搬回该班的 uploads 子目录。
  // 没有班级号的老路径直接拒绝（无正式用户，不做兼容）。
  const parts = String(key || '').split('/').filter(Boolean)
  if (parts.length < 2) return { ok: false, error: '归档路径缺少班级号' }
  // 跨班守卫放在定位之前：别班 key 明确标 crossClass，路由回 403（V11-P-01）。
  if (parts[0] !== slugOf(slug)) return { ok: false, crossClass: true, error: '归档文件不属于当前班级' }
  const found = findTrashFile('receiptTrash', key, slug)
  if (!found) return { ok: false, error: '文件不存在或路径无效' }
  const original = receiptOriginalName(found.name)
  if (!original) return { ok: false, error: '归档文件名无法还原' }
  let uploads
  try {
    uploads = dbManager.uploadsDirFor(parts[0])
  } catch (_) {
    return { ok: false, error: '归档班级号无效' }
  }
  const target = path.resolve(uploads, path.basename(original))
  if (!target.startsWith(path.resolve(uploads) + path.sep)) return { ok: false, error: '目标路径无效' }
  if (fs.existsSync(target)) return { ok: false, error: '原位置已有同名文件，未覆盖' }
  try {
    fs.mkdirSync(uploads, { recursive: true })
    // 硬链接创建是排他的：目标已存在时 EEXIST 直接失败，不像 rename 那样静默覆盖。
    // 预检 existsSync 与落盘之间若有并发同名到达，这里会挡住（V10-K04-02 的 TOCTOU）。
    fs.linkSync(found.path, target)
    try {
      fs.unlinkSync(found.path)
    } catch (srcErr) {
      // 硬链接已建成但删源失败：目标与源指向同一 inode，若就此返回成功会留
      // 「回收站 + uploads」双份。回滚本次新建的目标，让下次还能干净重试。
      // 只删 target，不碰 found.path（删它失败的正是这一步）（V9-K04-02）。
      try { fs.unlinkSync(target) } catch (_) { /* best-effort: 目标可能已被并发搬走 */ }
      // leftover：源归档还留在回收站，用户可以稍后重试（V9-K04-02 的「结果标注」）。
      return {
        ok: false,
        leftover: true,
        error: '恢复失败（源文件无法移除）：' + (srcErr && srcErr.message) + '；文件仍在回收站，可稍后重试',
      }
    }
  } catch (e) {
    // 跨盘（link 不能跨文件系统）或源已被搬走：退回复制后删源，
    // 但用 'wx' 排他创建目标，仍然不会覆盖并发到达的同名文件。
    try {
      fs.writeFileSync(target, fs.readFileSync(found.path), { flag: 'wx' })
      fs.unlinkSync(found.path)
    } catch (back) {
      // EEXIST 说明并发同名已落盘，目标不是我们建的，绝不能 unlink 掉它。
      if (back.code !== 'EEXIST') {
        try { fs.unlinkSync(target) } catch (_) { /* best-effort: 目标没建成，忽略 */ }
      }
      return {
        ok: false,
        leftover: true,
        error: '恢复失败：' + (back.code === 'EEXIST' ? '原位置已有同名文件，未覆盖' : back.message)
          + '；文件仍在回收站，可稍后重试',
      }
    }
  }
  return { ok: true, name: original }
}

// 自动清理：只供 SQL 写入路径调用（无定时器、无后台任务）。
// 'forever' 直接返回、不删任何东西；文件类没有写入路径钩子（撤销还原源）。
function autoClean(kind) {
  const days = daysFromPolicy(readPolicy()[kind])
  // 会话空壳不接写入路径自动清理：用户明确「AI 数据不要自己清理」，
  // 它只能在账号数据管理弹窗里由用户点「确定 / 删除全部」触发。
  if (days == null || FILE_KINDS.includes(kind) || kind === 'conversations') return { deleted: 0, days: null }
  const table = SQL_TABLES[kind]
  if (!table) return { deleted: 0, days: null }
  // 与 preview/applyNow 同一口径：undo_history 的时间列是 ts，不是 created_at
  return { deleted: db.prepare(`DELETE FROM ${table} WHERE ${timeColOf(kind)} < ? ${sqlWhere(kind)}`).run(cutoffFor(days)).changes, days }
}

// 打包下载用：回收站里**全部**文件的绝对路径（不走 list 的 200 条展示上限 ——
// 「下载全部」就是全部）。只给两个文件类回收站用。
function trashFilesForZip(kind, slug = DEFAULT_SLUG) {
  if (!FILE_KINDS.includes(kind)) return []
  return collectFiles(kind, null, slug)
}

// 永久删除回收站里的单个文件：回收站本身就是「已删除」的终点，这里不再进二次回收。
// 路径校验复用 findTrashFile（basename + 班桶 + 拒绝符号链接），不另写一份。
function deleteTrashFile(kind, key, slug = DEFAULT_SLUG) {
  if (!FILE_KINDS.includes(kind)) return { ok: false, error: '该类型不支持删除单个文件' }
  const parts = String(key || '').split('/').filter(Boolean)
  // 空 key 是「文件不存在」，不是跨班：必须先于跨班守卫判断，否则 parts[0]=undefined
  // 会被判成别班 → 路由回 403，语义错位（路由层 keyFirst 对空串也是 falsy 跳过）。
  if (!parts.length) return { ok: false, error: '文件不存在或路径无效' }
  // 跨班守卫与 restoreReceipt 同口径：别班 key 明确标 crossClass，路由回 403（V11-P-01）
  if (parts[0] !== slugOf(slug)) return { ok: false, crossClass: true, error: '归档文件不属于当前班级' }
  const found = findTrashFile(kind, key, slug)
  if (!found) return { ok: false, error: '文件不存在或路径无效' }
  try {
    fs.unlinkSync(found.path)
    // 归档已经不可恢复：指向它的待撤销记录必须同时清掉，否则会把该 key 的撤销栈堵死
    if (kind === 'albumTrash') dropPhotoUndoRecords([found.name])
    return { ok: true, name: found.name }
  } catch (err) {
    return { ok: false, error: '删除失败：' + ((err && err.message) || '未知错误') }
  }
}

module.exports = {
  KINDS, POLICIES, readPolicy, writePolicy, stats, list, deleteAll, preview, applyNow, autoClean,
  findTrashFile, restoreReceipt, trashFilesForZip, deleteTrashFile, receiptOriginalName, albumArchiveInfo,
}
