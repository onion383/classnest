import axios from 'axios'
import { useNotification } from '../useNotification.js'
import { saveBlobWithDialog } from '../../utils/saveFile.js'
import { csvCell } from '../../utils/csvCell.js'
import { decodeTextBuffer } from '../../utils/textDecode.js'
import { AI_LOCAL_TEXT_EXTS } from '../../utils/aiFileTypes.js'
import { buildStoreZip } from '../../utils/zipStore.js'

export function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => resolve(e.target.result)
    // 原实现只有 onload：读盘失败/取消时 Promise 永远不 resolve，调用方一直卡在 await
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.onabort = () => reject(new Error('读取已取消'))
    reader.readAsDataURL(file)
  })
}

function readAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    // 读原始字节再解码：readAsText 只按 UTF-8 硬解，GBK 文件会乱码。
    // decodeTextBuffer 先 UTF-8 严格解、失败回退 GBK，老师无感知。
    reader.onload = (e) => resolve(decodeTextBuffer(e.target.result))
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.onabort = () => reject(new Error('读取已取消'))
    reader.readAsArrayBuffer(file)
  })
}

// ===== 图片瘦身：vision 接口按图计费，消息还要整条落库 =====
// 手机原图几 MB，base64 后进消息是几百万字符：又贵又慢，还可能撞上消息长度上限
// （落库一失败，下一轮模型就完全看不到这张图）。长边压到 1600 足够认板书、表格、截图。
const IMG_MAX_EDGE = 1600
const IMG_QUALITY = 0.85
// 小于约 300KB 的图原样返回：小截图压了没收益，白多一次解码
const IMG_SHRINK_ABOVE = 400 * 1024

export function needsImageShrink(dataUrl) {
  return typeof dataUrl === 'string' && dataUrl.length >= IMG_SHRINK_ABOVE
}

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = src
  })
}

// 失败一律返回原图：压缩是优化，不能因为它把用户要发的图弄丢
export async function shrinkImage(dataUrl) {
  if (!needsImageShrink(dataUrl)) return dataUrl
  try {
    const img = await loadImageEl(dataUrl)
    const w = img.naturalWidth || img.width
    const h = img.naturalHeight || img.height
    if (!w || !h) return dataUrl
    const scale = Math.min(1, IMG_MAX_EDGE / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return dataUrl
    // PNG 的透明区转 JPEG 会变黑，先铺白底
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const out = canvas.toDataURL('image/jpeg', IMG_QUALITY)
    return out.length < dataUrl.length ? out : dataUrl
  } catch (_) {
    return dataUrl
  }
}

async function uploadAndParse(file) {
  const form = new FormData()
  form.append('file', file)
  try {
    const { data } = await axios.post('/api/ai/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    if (data.success) return data.data
    return { text: `文件名：${file.name}\n\n错误：${data.error || '解析失败'}` }
  } catch (err) {
    // 后端拒绝上传（类型/大小）时会带回具体的中文原因，优先展示
    const msg = err.response?.data?.error || err.message || '上传失败'
    return { text: `文件名：${file.name}\n\n错误：${msg}` }
  }
}

// 读取文件提取文本内容。
// 外层兜底：FileReader 失败被转成「错误文本附件」，避免调用方拿到未处理的拒绝。
export async function readFile(file) {
  try {
    return await readFileInner(file)
  } catch (e) {
    return {
      name: file.name || '文件',
      isImage: false,
      dataUrl: '',
      textContent: `文件名：${file.name || ''}\n\n错误：读取文件失败（${e.message || '未知错误'}）`,
      sizeLabel: '',
      // 原件留着：附件行要能「下载」和按类型预览（office/pdf 没有二进制就什么都做不了）
      sourceFile: file
    }
  }
}

async function readFileInner(file) {
  const name = file.name
  const ext = name.split('.').pop().toLowerCase()
  const sizeLabel = file.size > 1048576
    ? (file.size / 1048576).toFixed(1) + ' MB'
    : (file.size / 1024).toFixed(0) + ' KB'

  // 图片：保持 data URL，用于 vision API（大图先压到长边 1600，见 shrinkImage）
  if (file.type.startsWith('image/')) {
    const dataUrl = await shrinkImage(await readAsDataURL(file))
    return { name, isImage: true, dataUrl, textContent: '', sizeLabel, sourceFile: file }
  }

  // 文本类文件：直接在前端读取（清单与类型入口校验同源于 utils/aiFileTypes.js）
  if (AI_LOCAL_TEXT_EXTS.includes(ext)) {
    const text = await readAsText(file)
    const truncated = text.length > 100000 ? text.slice(0, 100000) + '\n\n...（文件太长，已截断）' : text
    return { name, isImage: false, dataUrl: '', textContent: truncated, sizeLabel, sourceFile: file }
  }

  // PDF / Excel / Word：上传到后端解析
  const result = await uploadAndParse(file)
  return { name, isImage: false, dataUrl: '', textContent: result.text, sizeLabel, sourceFile: file }
}

// ===== AI 导出：由 export_file / export_image 工具下发规格，用户确认后前端生成字节并保存 =====
// 保存走 utils/saveFile 的统一出口（saveBlobWithDialog），返回保存到的路径（取消/失败为空串）
//
// 为什么不自动存：AI 主动弹系统保存框会抢焦点，且用户不知道文件是谁给的、里面是什么。
// 流程是「挂起待办 → 输入框上方出卡片 → 用户点保存才真正生成并弹框」，
// 见 describePendingExport / savePendingExport。
//
// 一回合可能调用多次导出（「成绩导成 Excel、请假导成 CSV」）：规格全部挂在消息上，
// 卡片聚合显示；保存时 1 个直接存，多个打成一个 zip 一次存完（utils/zipStore.js）。

// 卡片上的格式名（中文，短一点；未知格式回退大写后缀）
const FORMAT_LABEL = {
  xlsx: 'Excel 表格', csv: 'CSV 表格', md: 'Markdown', txt: '纯文本', json: 'JSON',
}

// 按规格生成字节（不落盘）：返回 { name, blob }；规格缺列时返回 null。
// xlsx 用 ExcelJS，其余为纯文本序列化。
async function buildAiExportFile(spec) {
  if (!spec || !Array.isArray(spec.columns) || !spec.columns.length) return null
  const { format, filename, columns, title } = spec
  const name = filename || 'AI导出'
  const dataRows = Array.isArray(spec.rows) ? spec.rows : []
  let blob
  let ext = format
  if (format === 'xlsx') {
    const { default: ExcelJS } = await import('exceljs')
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Sheet1')
    if (title) {
      const tRow = ws.addRow([title])
      ws.mergeCells(1, 1, 1, columns.length)
      tRow.font = { bold: true, size: 14 }
      tRow.alignment = { horizontal: 'center', vertical: 'middle' }
      tRow.height = 22
    }
    const headRow = ws.addRow(columns)
    headRow.eachCell((c) => {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } }
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4CAF50' } }
      c.alignment = { horizontal: 'center', vertical: 'middle' }
      c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }
    })
    dataRows.forEach((row) => {
      const dr = ws.addRow(row)
      // 逐列取单元格写样式：eachCell 会跳过空值/null 单元格，这些格子会缺边框
      for (let i = 1; i <= columns.length; i++) {
        ws.getCell(dr.number, i).border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }
      }
    })
    for (let i = 1; i <= columns.length; i++) ws.getColumn(i).width = 18
    const buf = await wb.xlsx.writeBuffer()
    blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  } else if (format === 'csv') {
    const csv = '\uFEFF' + [columns, ...dataRows].map((row) => row.map(csvCell).join(',')).join('\r\n')
    blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  } else if (format === 'md') {
    const esc = (v) => String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
    const line = (cells) => `| ${cells.map(esc).join(' | ')} |`
    const md = [`# ${esc(title || name)}`, '', line(columns), `| ${columns.map(() => '---').join(' | ')} |`, ...dataRows.map(line)].join('\n') + '\n'
    blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' })
  } else if (format === 'json') {
    const obj = dataRows.map((row) => { const o = {}; columns.forEach((c, i) => { o[c] = row[i] == null ? '' : row[i] }); return o })
    blob = new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json;charset=utf-8;' })
  } else {
    ext = 'txt'
    const line = (cells) => cells.map((c) => String(c == null ? '' : c).replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t')
    blob = new Blob([line(columns) + '\r\n' + dataRows.map(line).join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8;' })
  }
  return { name: `${name}.${ext}`, blob }
}

// ===== AI 导出图片：由 export_image 工具下发规格，前端用 html2canvas 渲染成 PNG =====
// 规格 items 内每项含 title + columns + rows（行是字符串数组），可多项纵向堆叠为一张图
async function buildAiImageFile(spec) {
  if (!spec || !Array.isArray(spec.items) || !spec.items.length) return null
  const esc = (str) => {
    const s = str == null ? '' : String(str)
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;')
  }
  const cellStyle = 'border:1px solid #ccc; padding:6px 12px; text-align:center; vertical-align:middle;'
  const blocks = []
  for (const it of spec.items) {
    const columns = Array.isArray(it.columns) ? it.columns : []
    const rows = Array.isArray(it.rows) ? it.rows : []
    let html = `<div style="text-align:center; font-size:20px; font-weight:bold; margin:16px 0 12px;">${esc(it.title || '')}</div>`
    html += '<table style="border-collapse:collapse; margin:0 auto;">'
    if (columns.length) {
      html += '<thead><tr style="background-color:#4CAF50; color:white;">'
        + columns.map((h) => `<th style="${cellStyle}">${esc(h)}</th>`).join('') + '</tr></thead>'
    }
    html += '<tbody>'
    if (it.headnote) {
      html += `<tr><td colspan="${Math.max(columns.length, 1)}" style="${cellStyle} font-weight:bold; background-color:#FFF9C4;">${esc(it.headnote)}</td></tr>`
    }
    for (const row of rows) {
      const cells = Array.isArray(row) ? row : columns.map((c) => row[c])
      html += '<tr>' + cells.map((v) => `<td style="${cellStyle}">${esc(v)}</td>`).join('') + '</tr>'
    }
    html += '</tbody></table>'
    blocks.push(html)
  }
  const wrap = document.createElement('div')
  wrap.style.cssText = 'position:absolute; left:-9999px; top:0; padding:24px; background:#ffffff;'
  wrap.innerHTML = blocks.join('<div style="height:24px;"></div>')
  document.body.appendChild(wrap)
  try {
    const { default: html2canvas } = await import('html2canvas')
    const canvas = await html2canvas(wrap, { scale: 2, backgroundColor: '#ffffff' })
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('生成图片失败')
    return { name: `${spec.filename || 'AI导出'}.png`, blob }
  } finally {
    document.body.removeChild(wrap)
  }
}

// 消息上还没处理的导出（保存/取消过的跳过）。坏规格直接忽略：
// 一个缺列的规格不该让整批文件都存不出来。
function collectPendingExports(m) {
  const out = []
  const files = m && Array.isArray(m.exportFiles) ? m.exportFiles : []
  for (const spec of files) {
    if (spec && !spec.saved && !spec.dismissed && Array.isArray(spec.columns) && spec.columns.length) {
      out.push({ kind: 'file', spec })
    }
  }
  const images = m && Array.isArray(m.exportImages) ? m.exportImages : []
  for (const spec of images) {
    if (spec && !spec.saved && !spec.dismissed && Array.isArray(spec.items) && spec.items.length) {
      out.push({ kind: 'image', spec })
    }
  }
  return out
}

function exportItemName({ kind, spec }) {
  if (kind === 'image') return `${spec.filename || 'AI导出'}.png`
  return `${spec.filename || 'AI导出'}.${spec.format || 'txt'}`
}

function exportItemMeta({ kind, spec }) {
  if (kind === 'image') {
    const rows = spec.items.reduce((n, it) => n + ((it && Array.isArray(it.rows)) ? it.rows.length : 0), 0)
    return `PNG 图片 · ${spec.items.length} 块 · ${rows} 行`
  }
  const ext = spec.format || 'txt'
  const rows = Array.isArray(spec.rows) ? spec.rows.length : 0
  return `${FORMAT_LABEL[ext] || ext.toUpperCase()} · ${rows} 行 · ${spec.columns.length} 列`
}

// 待确认的导出：把消息上挂的规格整理成卡片要显示的样子。
// 返回 null = 没有待办（没导出 / 全保存完 / 全取消）；只有最后一条助手消息会用到它。
// 多个文件时聚合成一张卡（不排队逐个弹），保存时打成一个 zip。
export function describePendingExport(m) {
  const items = collectPendingExports(m).map((it) => ({
    kind: it.kind, spec: it.spec, name: exportItemName(it), meta: exportItemMeta(it),
  }))
  if (!items.length) return null
  const zipped = items.length > 1
  return {
    count: items.length,
    zipped,
    items,
    name: zipped ? `AI导出-${items.length}个文件.zip` : items[0].name,
    meta: zipped ? '打包成一个 ZIP，解压后逐个查看' : items[0].meta,
    saving: items.some((it) => it.spec.saving),
  }
}

// 用户点「保存」：生成字节 → 1 个直接存，多个打成 zip 一次存 → 弹系统保存对话框。
// 成功才置 saved（卡片随之消失）；取消/失败保持待办，点了还能再试。
export async function savePendingExport(m) {
  const pending = collectPendingExports(m)
  if (!pending.length || pending.some((it) => it.spec.saving)) return false
  const { success: notify, error: notifyError } = useNotification()
  pending.forEach((it) => { it.spec.saving = true })
  try {
    const built = []
    for (const it of pending) {
      const one = it.kind === 'image' ? await buildAiImageFile(it.spec) : await buildAiExportFile(it.spec)
      if (one) built.push(one)
    }
    if (!built.length) {
      notifyError('导出失败：没有可保存的内容')
      return false
    }
    let savedPath
    let label
    if (built.length === 1) {
      label = built[0].name
      savedPath = await saveBlobWithDialog(label, built[0].blob)
    } else {
      const entries = []
      for (const f of built) {
        entries.push({ name: f.name, data: new Uint8Array(await f.blob.arrayBuffer()) })
      }
      label = `AI导出-${built.length}个文件.zip`
      savedPath = await saveBlobWithDialog(label, new Blob([buildStoreZip(entries)], { type: 'application/zip' }))
    }
    // 用户在保存对话框点了取消：保持待办，不弹错误
    if (!savedPath) return false
    pending.forEach((it) => { it.spec.saved = true })
    notify(built.length === 1 ? `已导出文件：${label}` : `已导出 ${built.length} 个文件（ZIP）`)
    return true
  } catch (err) {
    notifyError('导出失败：' + (err.message || '未知错误'))
    return false
  } finally {
    pending.forEach((it) => { it.spec.saving = false })
  }
}

// 用户点「取消」：把这一轮所有待办一起收掉，不打扰 AI（导出没有后端待办，不需要续跑反馈）
export function dismissPendingExport(m) {
  for (const it of collectPendingExports(m)) it.spec.dismissed = true
}
