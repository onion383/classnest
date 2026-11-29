// =========================================================================
// unzip-actual-total.test.js —— V9-K05-02 / D-033：解压「实际流出字节」的跨条目总量闸
//
// 背景：unzipSafe 原有两道闸——① 声明体积按条目累计（ZIP 头里的 uncompressedSize）；
// ② 实际流出字节的**单条目**闸。声明体积可以伪造为小值，① 永不触发；N 个条目各解出
// <512MB 但合计 >>2GB 时，② 每条重置、也拦不住 → 写爆磁盘。
// 修法：实际流出字节跨条目累计，超 MAX_TOTAL_BYTES 立即中止。
//
// 判据真跑：loadMutated 把 MAX_TOTAL_BYTES 调小到 10 字节，**只去掉声明体积闸**
// （模拟头被伪造），保留实际单条目闸与新增的跨条目总量闸；造三个各 6 字节的条目，
// 第三个必须被总量闸拒绝。变异反证：删掉实际累计那行 → 三条目全过 → 红。
// 正常路径（总量以内）另行验证不被误伤。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { abs } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const backendRequire = createRequire(abs('student-backend/package.json'))
backendRequire('yauzl') // 确保依赖可用
const UNZIP_REL = 'student-backend/services/unzipSafe.js'

function crc32(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1))
  }
  return (~c) >>> 0
}

// 最小 store ZIP 生成器，size 字段可被覆写（模拟伪造声明体积）
function makeStoreZip(entries) {
  const locals = []
  const central = []
  let offset = 0
  for (const { name, content, declared } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8')
    const size = declared === undefined ? data.length : declared
    const crc = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(size, 18); lh.writeUInt32LE(size, 22)
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28)
    locals.push(lh, nameBuf, data)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6)
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(size, 20); ch.writeUInt32LE(size, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE(offset, 42)
    central.push(ch, nameBuf)
    offset += lh.length + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, eocd])
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unzip-actual-total-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {} })

function withSmallTotal(src) {
  // 仓库老 checkout 是 CRLF（见 2026-11-29 日志的坑），先归一再按 \n 做锚
  let out = src.replace(/\r\n/g, '\n')
  out = out.replace('const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024', 'const MAX_TOTAL_BYTES = 10')
  if (out === src) throw new Error('MAX_TOTAL_BYTES 锚点没找到')
  // 去掉声明体积闸（模拟 ZIP 头被伪造为 0）：只删「按声明累计 + 声明总量拒绝」两处。
  // 注意实际闸里的 `actualTotalBytes > MAX_TOTAL_BYTES` 也含同名子串，锚要带行首缩进区分。
  out = out.replace('        totalBytes += declared\n', '')
  const lines = out.split('\n')
  const start = lines.findIndex((l) => l === '        if (totalBytes > MAX_TOTAL_BYTES) {')
  if (start < 0) throw new Error('声明总量闸块没找到（源码改过？）')
  let end = start
  while (end < lines.length && lines[end] !== '        }') end += 1
  if (end >= lines.length) throw new Error('声明总量闸块没闭合')
  lines.splice(start, end - start + 1)
  out = lines.join('\n')
  return out
}

test('真跑：去掉声明闸模拟伪造头，三条目各 6B → 累计 18B 超 10B 总量闸，被拒', async () => {
  const { unzipSafe } = loadMutated(UNZIP_REL, withSmallTotal)
  const zipPath = path.join(tmp, 'fake-declared.zip')
  fs.writeFileSync(zipPath, makeStoreZip([
    { name: 'a.txt', content: '123456' },
    { name: 'b.txt', content: '123456' },
    { name: 'c.txt', content: '123456' },
  ]))
  const dest = path.join(tmp, 'dest-reject')
  let err = null
  try { await unzipSafe(zipPath, dest) } catch (e) { err = e }
  assert.ok(err, '实际累计超总量必须被拒')
  assert.match(String(err && err.message), /实际解压总量超过/, '要报实际总量，不是单条目')
})

test('真跑：一条 6B 在总量闸内 → 正常解压不误伤', async () => {
  const { unzipSafe } = loadMutated(UNZIP_REL, withSmallTotal)
  const zipPath = path.join(tmp, 'ok-one.zip')
  fs.writeFileSync(zipPath, makeStoreZip([{ name: 'ok.txt', content: '123456' }]))
  const dest = path.join(tmp, 'dest-ok')
  await unzipSafe(zipPath, dest)
  assert.equal(fs.readFileSync(path.join(dest, 'ok.txt'), 'utf8'), '123456')
})

test('变异反证：删掉实际累计行，超总量包会被放过 -> 上一条拒绝用例变红', async () => {
  const dropAccumulate = (src) => {
    const out = withSmallTotal(src).replace('              actualTotalBytes += chunk.length\n', '')
    if (out === withSmallTotal(src)) throw new Error('累计行锚点没找到')
    return out
  }
  const { unzipSafe } = loadMutated(UNZIP_REL, dropAccumulate)
  const zipPath = path.join(tmp, 'fake-allowed.zip')
  fs.writeFileSync(zipPath, makeStoreZip([
    { name: 'a.txt', content: '123456' },
    { name: 'b.txt', content: '123456' },
    { name: 'c.txt', content: '123456' },
  ]))
  let err = null
  try { await unzipSafe(zipPath, path.join(tmp, 'dest-allowed')) } catch (e) { err = e }
  assert.equal(err, null, '变异体（不累计实际字节）应放过超总量包——证明判据锁的就是累计闸')
})
