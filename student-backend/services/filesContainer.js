// =========================================================================
// filesContainer.js —— 备份包里的用户文件加密容器（X-07 方案 B）
//
// 普通加密导出只包裹库钥匙，uploads/、收据、回收站、快照、技能文件仍是明文 ZIP 条目，
// 包一流出去照片就裸奔。这里把上述目录先打成**内层 zip**，再用导出密码做
// AES-256-GCM 加密，外层包里只出现一个 files.bin。
// AI 长期记忆（memory.md）也走这个容器：它不是目录、原先作为文本条目明文入包，
// 而里面就有学生姓名与班级要点 —— 只加密技能目录却不加密它，是同一类漏（V11-Q-07）。
//
// 刻意不用标准 ZIP 口令：ZipCrypto 已被攻破，等于假安全。
// 口令派生复用与隐私库同一套 scrypt 参数（salt + N/r/p 写进容器头），
// 不落盘、不写进 bundle.json。日常运行路径完全不动，只有「包离开这台电脑」时才加密。
// =========================================================================
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { finished } = require('node:stream/promises')
const { pipeline } = require('node:stream/promises')
const { Writable } = require('node:stream')
const dbManager = require('../dbManager/dbManager')
const { createZipWriter } = require('./zipStream')
const { listFiles, extractZip } = require('./backupArchive')

const MAGIC = Buffer.from('CNFC', 'ascii')
const HEADER_VERSION = 1
const TAG_BYTES = 16

function tempPath(prefix) {
  return path.join(os.tmpdir(), `classnest-files-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${prefix}`)
}

function headerBuffer(header) {
  const json = Buffer.from(JSON.stringify(header), 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(json.length, 0)
  return Buffer.concat([MAGIC, len, json])
}

function parseHeader(buf) {
  if (buf.length < 8 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error('照片加密容器格式不正确')
  const len = buf.readUInt32BE(4)
  const json = buf.subarray(8, 8 + len)
  if (json.length !== len) throw new Error('照片加密容器头部不完整')
  const header = JSON.parse(json.toString('utf8'))
  if (header.version !== HEADER_VERSION || !header.salt || !header.iv) {
    throw new Error('照片加密容器版本不支持')
  }
  return { header, bytes: 8 + len }
}

function keyFor(password, header) {
  if (!password) throw new Error('备份包内的照片需要导出密码')
  return dbManager.derivePrivacyKey(password, header.salt, header.kdf)
}

// GCM 解密「空跑一遍」：把明文直接丢弃，只让 decipher 在流结束时验 tag（V11-INCR-04）。
// 为什么要多跑一遍：Node 的 decipher 只在 payload 读完才抛
// 「Unsupported state or unable to authenticate data」，而静态文件解密只能边解边写 ——
// 单遍的写法在「口令错 / 密文被改」时已经把**未认证的明文**写进临时盘，再在 finally 删掉。
// 那段时间里同机进程读得到、崩溃时会留在磁盘上。先空跑一遍验 tag，通过后才真正写盘：
// 代价是 AES 跑两遍（scrypt 只算一次，几百 MB 也就多几百毫秒），换来「落过盘的明文一定是已认证的」。
async function drainDecrypt(containerPath, start, end, key, iv, tag) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  await pipeline(
    fs.createReadStream(containerPath, { start, end }),
    decipher,
    new Writable({ write(_chunk, _enc, cb) { cb() } })
  )
}

/**
 * 把若干目录打成一个内层 zip 并用导出密码加密成临时文件。
 * @param {Array<{prefix:string, dir:string}>} dirs prefix 用外层包内的完整路径
 * @param {string} password 与 X-04 共用的独立导出密码
 * @param {Array<{name:string, data:string}>} extraFiles 目录之外还要塞进容器的文本条目
 *   （目前只有 AI 长期记忆 memory.md：它里面有学生姓名与班级要点，不能只加密技能目录、
 *    把它落在明文条目上 —— V11-Q-07）
 * @returns {Promise<{file:string, cleanup:()=>void}>}
 */
async function createFilesContainer(dirs, password, extraFiles = []) {
  if (!password) throw new Error('缺少导出密码，无法加密用户文件')
  const zipFile = tempPath('inner.zip')
  const encFile = tempPath('files.bin')
  const cleanup = () => {
    try { fs.rmSync(zipFile, { force: true }) } catch (_) { /* best-effort */ }
    try { fs.rmSync(encFile, { force: true }) } catch (_) { /* best-effort */ }
  }
  try {
    const ws = fs.createWriteStream(zipFile)
    const zip = createZipWriter(ws)
    for (const it of dirs || []) {
      for (const f of listFiles(it.dir)) await zip.add({ name: `${it.prefix}/${f.rel}`, path: f.abs })
    }
    // 文本条目（AI 长期记忆）与目录同一层：条目名沿用外层包里的路径，
    // 恢复端解出来后就落在 <filesRoot>/classes/<slug>/memory.md，与原来的位置对得上。
    for (const f of extraFiles || []) {
      if (!f || !f.name || typeof f.data !== 'string') continue
      await zip.add({ name: f.name, data: f.data })
    }
    await zip.close()
    ws.end()
    await finished(ws)

    const { N, r, p } = dbManager.SCRYPT_PARAMS
    const header = {
      version: HEADER_VERSION,
      salt: dbManager.newPrivacySalt(),
      iv: crypto.randomBytes(12).toString('base64'),
      kdf: { N, r, p },
    }
    const key = keyFor(password, header)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'))
    fs.writeFileSync(encFile, headerBuffer(header))
    await pipeline(
      fs.createReadStream(zipFile),
      cipher,
      fs.createWriteStream(encFile, { flags: 'a' })
    )
    // GCM tag 必须写入：没有它，解密端的 getAuthTag 校验就失去意义。
    const tag = cipher.getAuthTag()
    fs.appendFileSync(encFile, tag)
    return { file: encFile, cleanup }
  } catch (err) {
    cleanup()
    throw err
  }
}

// 导出转正闸专用：只验 GCM tag，不解出明文、不落盘。
// 与 extractFilesContainer 共用同一套 keyFor + drainDecrypt，绝不另写第二套认证实现。
async function verifyFilesContainer(containerPath, password) {
  const info = readContainerHeader(containerPath)
  if (!info) throw new Error('备份包内的加密文件容器格式不正确')
  const fd = fs.openSync(containerPath, 'r')
  try {
    const key = keyFor(password, info.header)
    const tail = Buffer.alloc(TAG_BYTES)
    fs.readSync(fd, tail, 0, TAG_BYTES, info.size - TAG_BYTES)
    await drainDecrypt(containerPath, info.bytes, info.size - TAG_BYTES - 1, key, Buffer.from(info.header.iv, 'base64'), tail)
  } finally {
    fs.closeSync(fd)
  }
  return true
}

/**
 * 解密 files.bin → 内层 zip → 解到 destDir。路径安全由 extractZip 统一把关。
 * 口令错误 / 密文被改都会因 GCM tag 校验失败而抛错，绝不静默恢复出残缺照片。
 */
async function extractFilesContainer(containerPath, password, destDir) {
  if (!fs.existsSync(containerPath)) throw new Error('备份包缺少照片加密容器')
  const fd = fs.openSync(containerPath, 'r')
  let head
  try {
    const size = fs.fstatSync(fd).size
    if (size < 128) throw new Error('照片加密容器过小')
    head = Buffer.alloc(Math.min(size, 4096))
    fs.readSync(fd, head, 0, head.length, 0)
    const { header, bytes } = parseHeader(head)
    const key = keyFor(password, header)
    const tail = Buffer.alloc(TAG_BYTES)
    fs.readSync(fd, tail, 0, TAG_BYTES, size - TAG_BYTES)
    // 认证通过之前不往磁盘写任何明文（V11-INCR-04）
    await drainDecrypt(containerPath, bytes, size - TAG_BYTES - 1, key, Buffer.from(header.iv, 'base64'), tail)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'))
    decipher.setAuthTag(tail)
    const zipFile = tempPath('decrypted.zip')
    try {
      await pipeline(
        fs.createReadStream(containerPath, { start: bytes, end: size - TAG_BYTES - 1 }),
        decipher,
        // 明文临时 zip 只给当前用户读：同机其他账户不该在窗口期读到解出来的照片
        fs.createWriteStream(zipFile, { mode: 0o600 })
      )
      fs.mkdirSync(destDir, { recursive: true })
      await extractZip(zipFile, destDir)
    } finally {
      try { fs.rmSync(zipFile, { force: true }) } catch (_) { /* best-effort */ }
    }
  } finally {
    fs.closeSync(fd)
  }
}

// ---------------------------------------------------------------------------
// 明文库整包加密：库没有钥匙可包裹，但备份包本身仍可以用独立口令整体加密。
// 和 files.bin 共用同一套 CNFC 头/KDF/AES-GCM，只是 payload 换成整个 bundle.zip。
// 头部明文带账号名与档位（都不是秘密）：前端选包时只读头部就知道该显示哪个口令框、
// 恢复后要不要设新登录密码 —— 读不到档位就会误把免密账号升级成密码模式。
// ---------------------------------------------------------------------------
async function createBundleContainer(srcPath, password, account = null) {
  if (!password) throw new Error('缺少导出密码，无法加密备份包')
  const encFile = tempPath('bundle.enc')
  const cleanup = () => { try { fs.rmSync(encFile, { force: true }) } catch (_) { /* best-effort */ } }
  try {
    const { N, r, p } = dbManager.SCRYPT_PARAMS
    const header = {
      version: HEADER_VERSION,
      kind: 'bundle',
      salt: dbManager.newPrivacySalt(),
      iv: crypto.randomBytes(12).toString('base64'),
      kdf: { N, r, p },
      // 账号名/档位不是秘密（登录页本来就要显示账号名），放在明文头部供 peek 使用。
      account: account
        ? { username: String(account.username || ''), level: String(account.level || '') }
        : null,
    }
    const key = keyFor(password, header)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'))
    fs.writeFileSync(encFile, headerBuffer(header))
    await pipeline(fs.createReadStream(srcPath), cipher, fs.createWriteStream(encFile, { flags: 'a' }))
    fs.appendFileSync(encFile, cipher.getAuthTag())
    return { file: encFile, cleanup }
  } catch (err) {
    cleanup()
    throw err
  }
}

// 只读容器头：不是 CNFC / 头损坏返回 null（普通 zip 走原来的解包路径）。
function readContainerHeader(filePath) {
  let fd
  try {
    fd = fs.openSync(filePath, 'r')
    const size = fs.fstatSync(fd).size
    if (size < 128) return null
    const head = Buffer.alloc(Math.min(size, 4096))
    fs.readSync(fd, head, 0, head.length, 0)
    const { header, bytes } = parseHeader(head)
    return { header, bytes, size }
  } catch (_) {
    return null
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch (_) { /* best-effort */ } }
  }
}

async function extractBundleContainer(containerPath, password, destPath) {
  const info = readContainerHeader(containerPath)
  if (!info) throw new Error('备份包格式不正确')
  if (info.header.kind !== 'bundle') throw new Error('不是账号备份包加密容器')
  const fd = fs.openSync(containerPath, 'r')
  try {
    const key = keyFor(password, info.header)
    const tail = Buffer.alloc(TAG_BYTES)
    fs.readSync(fd, tail, 0, TAG_BYTES, info.size - TAG_BYTES)
    // 与照片容器同一条纪律：认证通过之前不把明文包写到磁盘（V11-INCR-04）
    await drainDecrypt(containerPath, info.bytes, info.size - TAG_BYTES - 1, key, Buffer.from(info.header.iv, 'base64'), tail)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(info.header.iv, 'base64'))
    decipher.setAuthTag(tail)
    await pipeline(
      fs.createReadStream(containerPath, { start: info.bytes, end: info.size - TAG_BYTES - 1 }),
      decipher,
      fs.createWriteStream(destPath, { mode: 0o600 })
    )
  } finally {
    fs.closeSync(fd)
  }
}

module.exports = {
  createFilesContainer, extractFilesContainer,
  createBundleContainer, extractBundleContainer, readContainerHeader,
  verifyFilesContainer,
  MAGIC, HEADER_VERSION,
}
