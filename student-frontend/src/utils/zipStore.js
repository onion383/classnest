// =========================================================================
// zipStore.js —— 最小 ZIP 写入器（store 方式，不压缩）
//
// 用途：AI 一回合导出多个文件时打成一个 zip，一次保存（见 composables/ai/aiFiles.js）。
// 字节都在渲染层（xlsx 走 ExcelJS、png 走 html2canvas），交给后端再打包是白跑一趟本机 HTTP，
// 所以这里直接在渲染层拼包。
//
// 为什么用 store（method 0）而不是 deflate：xlsx / png 本身已压缩，csv/txt/json 体量很小，
// 换来的是零依赖、无异步、可当纯函数单测。真要压缩再说，不要为此引第三方库
// （打包体积与许可清单都会跟着变）。
//
// 文件名按 UTF-8 写入并置通用标志位 0x0800 —— 不置位的话 Windows 资源管理器解压
// 中文名会变乱码。
// =========================================================================

// CRC-32（IEEE 802.3，与 zip 规范一致）；查表法，包不大够用
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

export function crc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// DOS 时间戳（zip 头里的 2×16 位）：秒只能存偶数，年份从 1980 起算
function dosDateTime(d) {
  const year = Math.max(d.getFullYear(), 1980)
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f)
  const date = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f)
  return { time, date }
}

// 条目名去重：同名导出（两轮都叫「成绩.xlsx」）在 zip 里会变两个同名条目，
// 解压时后者覆盖前者 → 静默丢文件。改成「成绩.xlsx」「成绩 (2).xlsx」。
function uniqueName(name, used) {
  if (!used.has(name)) return name
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let i = 2
  let next = `${base} (${i})${ext}`
  while (used.has(next)) { i++; next = `${base} (${i})${ext}` }
  return next
}

// entries: [{ name: '成绩.xlsx', data: Uint8Array }] → Uint8Array（完整 zip 字节）
// opts.now 只给单测用，让时间戳可预期
export function buildStoreZip(entries, opts = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.name && e.data) : []
  if (!list.length) throw new Error('zip 里没有文件')
  if (list.length > 0xffff) throw new Error('zip 条目过多（上限 65535）')
  const enc = new TextEncoder()
  const { time, date } = dosDateTime(opts.now instanceof Date ? opts.now : new Date())
  const local = []
  const central = []
  const used = new Set()
  let offset = 0

  for (const entry of list) {
    const entryName = uniqueName(String(entry.name), used)
    used.add(entryName)
    const nameBytes = enc.encode(entryName)
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data)
    if (data.length > 0xffffffff) throw new Error('单个文件超过 4GB，不支持')
    const crc = crc32(data)

    // 本地文件头（30 字节 + 文件名）
    const lh = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(lh.buffer)
    lv.setUint32(0, 0x04034b50, true) // 签名
    lv.setUint16(4, 20, true)         // 解压所需版本
    lv.setUint16(6, 0x0800, true)     // 通用标志：文件名 UTF-8
    lv.setUint16(8, 0, true)          // 压缩方式：store
    lv.setUint16(10, time, true)
    lv.setUint16(12, date, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, data.length, true) // 压缩后大小
    lv.setUint32(22, data.length, true) // 原始大小
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)         // 扩展字段长度
    lh.set(nameBytes, 30)

    // 中央目录项（46 字节 + 文件名）
    const cd = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)         // 打包程序版本
    cv.setUint16(6, 20, true)         // 解压所需版本
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, time, true)
    cv.setUint16(14, date, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true)         // 扩展字段
    cv.setUint16(32, 0, true)         // 注释
    cv.setUint16(34, 0, true)         // 起始磁盘号
    cv.setUint16(36, 0, true)         // 内部属性
    cv.setUint32(38, 0, true)         // 外部属性
    cv.setUint32(42, offset, true)    // 本地头在本包内的偏移
    cd.set(nameBytes, 46)

    local.push(lh, data)
    central.push(cd)
    offset += lh.length + data.length
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)                    // 本磁盘号
  ev.setUint16(6, 0, true)                    // 中央目录起始磁盘
  ev.setUint16(8, list.length, true)          // 本磁盘条目数
  ev.setUint16(10, list.length, true)         // 总条目数
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)              // 中央目录偏移
  ev.setUint16(20, 0, true)                   // 注释长度

  const out = new Uint8Array(offset + cdSize + eocd.length)
  let p = 0
  for (const chunk of [...local, ...central, eocd]) { out.set(chunk, p); p += chunk.length }
  return out
}
