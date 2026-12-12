// =========================================================================
// 账号数据管理路由（设置页「空间管理 → 管理」弹窗）
// 默认永久保留；本路由的 clear 只由用户显式点击触发，无任何自动清理。
// 五类：messages / history / conversations（SQL 表）+ albumTrash / receiptTrash（文件目录）。
// conversations 只清空壳（无消息的会话），避免 CASCADE 删掉用户消息。
// =========================================================================
const express = require('express')
const fs = require('fs')
const path = require('path')
const router = express.Router()
const retention = require('../services/retentionStore')
const undoStore = require('../services/undoStore')
const { flip } = require('./undo/undo.records')
const { userError } = require('../utils/sendError')
const { writeZip } = require('../services/zipStream')
const { EXPORT_TMP_DIR, sweepExportTmp } = require('../services/exportCleanup')

// 回收站文件预览的 Content-Type：按扩展名推断。未知的按二进制下载处理，
// 绝不按 HTML 之类可被浏览器执行/解析的类型返回（回收站内容不可信）。
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp',
  // svg 故意不列：回收站内容不可信，内联返回可执行 SVG 会 XSS（V9-K03-02）。
  // 缺项由 mimeOf 回落 application/octet-stream，浏览器当附件下载而非内联执行。
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/plain', json: 'application/json',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime',
}
function mimeOf(name) {
  return MIME[path.extname(String(name || '')).slice(1).toLowerCase()] || 'application/octet-stream'
}

// 打包时包内显示名：收据还原 `{ts}-{random}-原名` 里的原名，拆不出就用归档名。
// 与前端 displayName / restoreReceipt 同一口径（都走 receiptOriginalName），避免三处各写一份正则。
function receiptDisplayName(archived) {
  return retention.receiptOriginalName(archived) || archived
}

// 所有文件类出口都按当前登录班的桶取数；别班 key 一律 403（V11-P-01）。
// 与 ai.dataRoutes 的 currentSlug 同口径：无登录态时落 'default'，绝不落全局根。
const slugOf = (req) => (req.user && req.user.dbSlug) || 'default'
const keyFirst = (key) => String(key || '').split('/').filter(Boolean)[0] || ''

// 总览：五类占用 + 当前策略
router.get('/', (req, res) => {
  res.json({ ok: true, policy: retention.readPolicy(), stats: retention.stats(slugOf(req)) })
})

// 预览：按拟选档位算会删多少条/个文件，纯读（点确定前提示用）
router.post('/preview', (req, res) => {
  const patch = req.body || {}
  const picked = {}
  for (const k of retention.KINDS) picked[k] = patch[k]
  res.json({ ok: true, willDelete: retention.preview(picked, slugOf(req)) })
})

// 改保留策略。applyNow=true 时先按新档位清一次超期数据，再保存策略。
router.put('/', (req, res) => {
  const patch = req.body && typeof req.body === 'object' ? req.body : {}
  const picked = {}
  for (const k of retention.KINDS) picked[k] = patch[k]
  const slug = slugOf(req)
  const deleted = patch.applyNow ? retention.applyNow(picked, slug) : null
  const next = retention.writePolicy(picked)
  res.json({ ok: true, policy: next, deleted, stats: retention.stats(slug) })
})

// 查看明细：?kind=messages|history|conversations|albumTrash|receiptTrash&limit=50
router.get('/list', (req, res) => {
  const kind = String(req.query.kind || '')
  if (!retention.KINDS.includes(kind)) return res.status(400).json({ error: '未知的数据类型' })
  res.json({ ok: true, items: retention.list(kind, req.query.limit, slugOf(req)) })
})

// 预览回收站里的单个文件：?kind=albumTrash|receiptTrash&key=<list 返回的相对路径>
// 路径校验全在 retentionStore.findTrashFile（basename + 范围内 + 拒绝符号链接）。
router.get('/trash-file', (req, res) => {
  const kind = String(req.query.kind || '')
  if (!['albumTrash', 'receiptTrash'].includes(kind)) return res.status(400).json({ error: '未知的数据类型' })
  const slug = slugOf(req)
  if (keyFirst(req.query.key) && keyFirst(req.query.key) !== slug) {
    return res.status(403).json({ error: '文件不属于当前班级' })
  }
  const found = retention.findTrashFile(kind, req.query.key, slug)
  if (!found) return res.status(404).json({ error: '文件不存在或路径无效' })
  res.setHeader('Content-Type', mimeOf(found.name))
  res.setHeader('Content-Length', found.bytes)
  res.setHeader('Cache-Control', 'no-store')
  const stream = fs.createReadStream(found.path)
  stream.on('error', () => { if (!res.headersSent) res.status(500).json({ error: '读取失败' }); else res.destroy() })
  stream.pipe(res)
})

// 恢复收据：{ key: list 返回的相对路径 }，搬回 uploads 并还原原名。
// 相册走下面的 /restore-album-file：归档名没记原目录，要靠撤销记录里的完整 photo 行。
router.post('/restore-receipt', (req, res) => {
  const r = retention.restoreReceipt((req.body || {}).key, slugOf(req))
  if (r.crossClass) return res.status(403).json({ error: r.error })
  // leftover：源归档还留在回收站 → 前端提示「可稍后重试」，而不是让用户以为文件丢了。
  if (!r.ok) return res.status(400).json({ error: r.error, leftover: !!r.leftover })
  res.json({ ok: true, name: r.name, stats: retention.stats(slugOf(req)) })
})

// 恢复相册文件：{ kind: 'albumTrash', key }。
// 归档名只带 photoId + 原名，原路径在 photo_trash 撤销记录的 payload 里 —— 按 id 找到
// 仍可撤销的那条，复用 flip（= 用户点 Ctrl+Z 的同一条路）搬回文件 + 插回索引，不猜目录。
// 撤销记录已被用户清除/老数据没有记录时明确拒绝，不能凭文件名造一条指向错位置的索引。
router.post('/restore-album-file', async (req, res) => {
  const body = req.body || {}
  if (String(body.kind || '') !== 'albumTrash') {
    return res.status(400).json({ error: '只有相册回收站支持恢复' })
  }
  const slug = slugOf(req)
  if (keyFirst(body.key) && keyFirst(body.key) !== slug) {
    return res.status(403).json({ error: '文件不属于当前班级' })
  }
  const found = retention.findTrashFile('albumTrash', body.key, slug)
  if (!found) return res.status(404).json({ error: '文件不存在或路径无效' })
  const info = retention.albumArchiveInfo(found.name)
  if (!info) return res.status(400).json({ error: '归档文件名无法识别，无法恢复' })
  const undoId = undoStore.findPendingPhotoTrash(info.photoId, info.name)
  if (!undoId) {
    return res.status(400).json({ error: '找不到对应的撤销记录，无法恢复（记录可能已清除）' })
  }
  try {
    const r = await flip(undoId, 1, 0, 'undo')
    if (r.error) return res.status(400).json({ error: r.error })
    res.json({ ok: true, name: info.name, stats: retention.stats(slug) })
  } catch (err) {
    res.status(400).json({ error: userError(err, '恢复失败，详情见应用日志'), leftover: !!err.leftover })
  }
})

// 删除全部：{ kind: 五类之一 }。前端必须二次确认。
router.post('/clear', (req, res) => {
  const kind = String((req.body || {}).kind || '')
  if (!retention.KINDS.includes(kind)) return res.status(400).json({ error: '未知的数据类型' })
  const slug = slugOf(req)
  const r = retention.deleteAll(kind, slug)
  res.json({ ok: true, deleted: r.deleted, stats: retention.stats(slug) })
})

// 永久删除回收站里的单个文件：{ kind: albumTrash|receiptTrash, key }。前端必须二次确认。
// 相册归档删除时，指向它的撤销记录由存储层一并清掉（否则该 key 的撤销栈被封死，见 DS-02）。
router.post('/delete-trash-file', (req, res) => {
  const body = req.body || {}
  const kind = String(body.kind || '')
  if (!['albumTrash', 'receiptTrash'].includes(kind)) return res.status(400).json({ error: '未知的数据类型' })
  if (keyFirst(body.key) && keyFirst(body.key) !== slugOf(req)) {
    return res.status(403).json({ error: '文件不属于当前班级' })
  }
  const r = retention.deleteTrashFile(kind, body.key, slugOf(req))
  if (r.crossClass) return res.status(403).json({ error: r.error })
  if (!r.ok) return res.status(400).json({ error: r.error })
  res.json({ ok: true, name: r.name, stats: retention.stats(slugOf(req)) })
})

// 打包下载整个回收站：{ kind }。契约与 /api/data/zip-to-file 完全一致
// （后端落到导出临时目录，前端再走 SAVE_FILE_FROM_PATH 搬走），所以前端复用同一套保存流程。
// 条目只给磁盘路径，由写入器流式读 —— 回收站里可能有几百 MB 的收据原件。
router.post('/zip-to-file', async (req, res) => {
  const kind = String((req.body || {}).kind || '')
  if (!['albumTrash', 'receiptTrash'].includes(kind)) return res.status(400).json({ error: '未知的数据类型' })
  const slug = slugOf(req)
  const files = retention.trashFilesForZip(kind, slug)
  if (!files.length) return res.status(400).json({ error: '回收站里没有文件' })

  // 包内文件名：收据还原原名（去掉归档前缀），相册保留归档名；重名补 (2)(3)…
  const used = new Set()
  const items = []
  for (const f of files) {
    const display = (kind === 'receiptTrash' ? receiptDisplayName(f.name) : f.name) || f.name
    let name = display
    let i = 2
    while (used.has(name)) {
      const dot = display.lastIndexOf('.')
      name = dot > 0 ? `${display.slice(0, dot)} (${i})${display.slice(dot)}` : `${display} (${i})`
      i += 1
    }
    used.add(name)
    items.push({ name, path: f.path })
  }

  const base = kind === 'receiptTrash' ? '收据回收站' : '相册回收站'
  const outName = `${base}.zip`
  const fileName = `trash_${Date.now()}_${process.pid}.zip`
  const tmpPath = path.join(EXPORT_TMP_DIR, fileName)
  try {
    fs.mkdirSync(EXPORT_TMP_DIR, { recursive: true })
    sweepExportTmp()
  } catch (_) {
    return res.status(500).json({ error: '无法创建导出临时目录' })
  }
  let finished = false
  try {
    const out = fs.createWriteStream(tmpPath)
    const closed = new Promise((resolve, reject) => {
      out.on('close', resolve)
      out.on('error', reject)
    })
    await writeZip(items, out, {})
    out.end()
    await closed
    const { size } = fs.statSync(tmpPath)
    finished = true
    res.json({ path: tmpPath, filename: outName, bytes: size })
  } catch (err) {
    console.error('[retention] 回收站打包失败:', err && err.message)
    try { fs.unlinkSync(tmpPath) } catch (_) { /* best-effort: 没写出来就算了 */ }
    res.status(500).json({ error: '打包失败' })
  } finally {
    if (!finished) { /* 失败时临时文件已在上面清掉 */ }
  }
})

module.exports = router
