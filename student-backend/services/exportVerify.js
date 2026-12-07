// =========================================================================
// exportVerify.js —— 导出转正闸
//
// 用户拿到的备份往往是唯一副本：导出期产出坏包、换机后才发现，原来的数据
// 早已删掉。所以导出的最后一步必须**回读自己刚写出的包**，按恢复端同一套
// 判据验过，才允许把字节推给浏览器。
//
// 这里只复用既有实现，不写第二套校验：
//   · 包结构 / manifest 逐项 sha256 → backupArchive.extractAndVerify（与恢复预检同源）
//   · 整包加密容器 → filesContainer.extractBundleContainer（解前先空跑验 GCM tag）
//   · 用户文件加密容器 → filesContainer.verifyFilesContainer（只验 tag，不落明文）
//   · 每个班的库 → SQLite integrity_check（与 restoreBundle 覆盖旧库前的校验同源）
//
// 全程在临时目录做，不碰 live 数据；失败时路由返回 JSON 错误且不推包。
// =========================================================================
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { extractAndVerify } = require('./backupArchive')
const { extractBundleContainer, verifyFilesContainer } = require('./filesContainer')
const { getDatabase, sqlKey } = require('../dbManager/dbManager.base')

function randName(prefix) {
  return `${prefix}-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
}

/** 对解包出来的单个库跑 integrity_check；有问题返回文案，没问题返回 null。 */
function dbProblem(file, key) {
  if (!fs.existsSync(file)) return '备份包缺少数据库文件'
  const Database = getDatabase()
  let conn = null
  try {
    conn = new Database(file)
    if (key) conn.pragma(`key = '${sqlKey(key)}'`)
    // 包里带着 -wal 时先合并尾页：否则 integrity_check 只覆盖主库页，
    // WAL 里的提交既没验到、恢复时又会被重放（与 restoreBundle 同一口径）。
    try { conn.pragma('wal_checkpoint(TRUNCATE)') } catch (_) { /* best-effort: 非 WAL 库没有可合并的尾页，照常跑 integrity_check */ }
    let first
    try {
      const r = conn.pragma('integrity_check')
      first = Array.isArray(r) ? (r[0] && (r[0].integrity_check || Object.values(r[0])[0])) : r
    } catch (_) {
      return '数据库无法打开（不是有效的数据库文件或密钥不正确）'
    }
    return String(first).toLowerCase() === 'ok' ? null : '数据库完整性校验未通过'
  } catch (err) {
    return `数据库无法打开：${err && err.message ? err.message : '未知错误'}`
  } finally {
    if (conn) { try { conn.close() } catch (_) { /* best-effort: 连接已被上游关闭时重复关闭可忽略，不影响校验结论 */ } }
  }
}

/**
 * 回读刚写出的导出包并校验。
 * @param {string} p.bundlePath 内层 zip（临时文件）
 * @param {string|null} p.containerPath 整包加密容器（没有就是 null）
 * @param {string|null} p.exportPwd 导出密码：验 files.bin / 整包容器用
 * @param {Array<{slug:string, key:string|null}>} p.classes 每班的库钥匙（只在内存里，不进包）
 * @param {string} [p.tmpRoot] 临时解包根目录
 * @returns {Promise<{meta:object, manifest:object, entries:number}>}
 */
async function verifyExportedBundle({ bundlePath, containerPath = null, exportPwd = null, classes = [], tmpRoot = require('node:os').tmpdir() }) {
  if (!bundlePath || !fs.existsSync(bundlePath)) throw new Error('导出包写入失败')
  const cleanups = []
  try {
    let zipPath = bundlePath
    if (containerPath) {
      if (!exportPwd) throw new Error('缺少导出密码，无法校验加密包')
      zipPath = path.join(tmpRoot, randName('export-verify') + '.zip')
      cleanups.push(() => fs.rmSync(zipPath, { force: true }))
      // extractBundleContainer 在写明文前先空跑一遍验 tag，口令错/密文被改不会落盘
      await extractBundleContainer(containerPath, exportPwd, zipPath)
    }

    const unpackDir = path.join(tmpRoot, randName('export-verify'))
    cleanups.push(() => fs.rmSync(unpackDir, { recursive: true, force: true }))
    const verified = await extractAndVerify(zipPath, unpackDir)
    const meta = verified.meta || {}

    // 加密班的文件容器也要验：manifest sha256 只能证明「写进去的字节没变」，
    // 证明不了容器本身加密正确。tag 错就说明这个包在别人机器上解不开。
    for (const c of (Array.isArray(meta.classes) ? meta.classes : [])) {
      if (!c || c.filesMode !== 'encrypted') continue
      const slug = String(c.slug || '')
      const file = path.join(unpackDir, 'classes', slug, 'files.bin')
      if (!fs.existsSync(file)) throw new Error(`备份包缺少 ${slug} 的加密文件容器`)
      await verifyFilesContainer(file, exportPwd)
    }

    // 逐班验库内容：sha256 对得上但库本身逻辑损坏时，只有 integrity_check 能发现。
    for (const c of classes) {
      const slug = String(c && c.slug || '')
      const file = path.join(unpackDir, 'classes', slug, 'db', `${slug}.db`)
      const problem = dbProblem(file, c && c.key ? c.key : null)
      if (problem) throw new Error(`${slug}：${problem}`)
    }
    return verified
  } finally {
    for (const cleanup of cleanups) { try { cleanup() } catch (_) { /* best-effort */ } }
  }
}

module.exports = { verifyExportedBundle, dbProblem }
