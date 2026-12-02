// =========================================================================
// tmpSweep.js —— 启动后回收崩溃遗留的临时文件（v8 审查 P2-08 · RC-TMP）
//
// 六条临时链路（AI 附件 / 备份还原上传 / 还原解包目录 / OCR 中转文件 /
// 文件容器明文中间件 / 账号包加密导出中间件）正常路径
// 都有 finally 清理；缺的是「进程被强杀 / 断电」后的兜底：tmp 里的半截文件会
// 逐次累积，空间面板也看不到。
//
// 由 app.js 在监听成功 8 秒后调用（不是启动关键路径），且全部走 fs.promises：
// 每删一个条目都会让出事件循环，临时目录里条目很多时也不会把后端请求卡住。
// 只删「超过 24 小时」的条目 —— 正常在途文件都是本次启动后新写的，不会被误删；
// 同机其它实例（理论上单实例锁保证没有）留下的旧件也能顺手清掉。
// 失败一律静默：清理临时文件不能影响启动。
// =========================================================================
const fs = require('fs')
const os = require('os')
const path = require('path')

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000

async function removeIfOld(fullPath, now, maxAgeMs) {
  try {
    const st = await fs.promises.lstat(fullPath)
    if (now - st.mtimeMs <= maxAgeMs) return 0
    await fs.promises.rm(fullPath, { recursive: true, force: true })
    return 1
  } catch (_) {
    return 0
  }
}

// 扫描一个目录里匹配的条目；match 收 name + isDirectory。
async function sweepDir(dir, match, { now, maxAgeMs, dirsOnly = false }) {
  let entries
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch (_) { return 0 }
  let removed = 0
  for (const ent of entries) {
    if (dirsOnly && !ent.isDirectory()) continue
    if (!match(ent.name, ent.isDirectory())) continue
    removed += await removeIfOld(path.join(dir, ent.name), now, maxAgeMs)
  }
  return removed
}

// 返回被清理的条目数（供日志/单测）。
async function sweepTempOrphans({
  dataDir = '',
  now = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  tmpRoot = os.tmpdir(),
} = {}) {
  let removed = 0
  // AI 附件 / 备份还原上传：整目录里的文件都是本应用写的
  for (const name of ['ai-uploads', 'classnest-restore']) {
    removed += await sweepDir(path.join(tmpRoot, name), () => true, { now, maxAgeMs })
  }
  // OCR 中转：src 是输入临时件、out 是识别结果
  removed += await sweepDir(tmpRoot, (name) => /^ocr-(src|out)-/.test(name), { now, maxAgeMs })
  // 文件容器 / 账号包加密导出：直接落在 tmp 根，正常路径 finally 删除，
  // 强杀时留下的明文中间件无人清扫（V11-INCR-01）。前缀严格匹配本应用命名。
  removed += await sweepDir(tmpRoot, (name, isDir) => !isDir && /^classnest-(files|export)-\d+-/.test(name), { now, maxAgeMs })
  // 还原解包目录：<dataDir>/.restore-<ts>（只清目录，别碰同目录的业务文件）
  if (dataDir) {
    removed += await sweepDir(dataDir, (name) => name.startsWith('.restore-'), { now, maxAgeMs, dirsOnly: true })
    // 缩略图半成品：<dataDir>/cache/album-thumbs/<slug>/{id}.{ts}{rand}.jpg
    // 正常文件只有 {id}.jpg 一个点；多于一个点的是 rename 前被强杀留下的（K01-04）。
    const thumbRoot = path.join(dataDir, 'cache', 'album-thumbs')
    let slugs = []
    try {
      slugs = (await fs.promises.readdir(thumbRoot, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    } catch (_) { /* best-effort: 未启用相册 */ }
    for (const s of slugs) {
      removed += await sweepDir(path.join(thumbRoot, s), (name, isDir) => !isDir && name.split('.').length > 2, { now, maxAgeMs })
    }
  }
  return removed
}

module.exports = { sweepTempOrphans, DEFAULT_MAX_AGE_MS }
