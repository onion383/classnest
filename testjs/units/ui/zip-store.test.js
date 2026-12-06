// =========================================================================
// zip-store.test.js —— 渲染层的最小 zip 写入器（utils/zipStore.js）
//
// 用途：AI 一回合导出多个文件时打成一个 zip 一次保存。这里锁三件事：
//   ① 标准解压器（yauzl）能逐字节读回条目名与内容 —— 自己拼的包要能被别人解开
//   ② 中文文件名靠 UTF-8 标志位 0x0800，否则 Windows 解压是乱码
//   ③ 同名条目自动加序号，不能在包里出现两个同名条目（解压时后者覆盖前者=静默丢文件）
//
// 判据用真解压器读回，不自己解析自己：变异反证见最后一个用例（把 CRC 改坏必须报错）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')
const { createRequire } = require('node:module')
const { abs } = require('#testjs/paths')

const backendRequire = createRequire(abs('student-backend/package.json'))
const yauzl = backendRequire('yauzl')

const MOD = abs('student-frontend/src/utils/zipStore.js')
let mod = null
async function zipStore() {
  if (!mod) mod = await import(pathToFileURL(MOD).href)
  return mod
}

// 用真解压器把包读回来：[{ name, data }]，顺序与写入一致
function readZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err)
      const out = []
      zip.on('error', reject)
      zip.on('end', () => resolve(out))
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (e, stream) => {
          if (e) return reject(e)
          const chunks = []
          stream.on('error', reject)
          stream.on('data', (c) => chunks.push(c))
          stream.on('end', () => {
            out.push({ name: entry.fileName, data: Buffer.concat(chunks).toString('utf8') })
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

const enc = (s) => new Uint8Array(Buffer.from(s, 'utf8'))

test('两个条目（含中文名）能被标准解压器原样读回，顺序不变', async () => {
  const { buildStoreZip } = await zipStore()
  const zip = buildStoreZip([
    { name: '期中成绩.xlsx', data: enc('xlsx-bytes') },
    { name: '考勤.csv', data: enc('a,b\r\n1,2\r\n') },
  ], { now: new Date(2026, 11, 6, 4, 30, 0) })
  assert.equal(zip[0], 0x50, '第一个字节应是本地文件头签名 P')
  assert.equal(zip[1], 0x4b, '第二个字节应是 K')
  const entries = await readZip(Buffer.from(zip))
  assert.deepEqual(entries.map((e) => e.name), ['期中成绩.xlsx', '考勤.csv'], '中文名必须原样读回（靠 0x0800 标志位）')
  assert.equal(entries[0].data, 'xlsx-bytes')
  assert.equal(entries[1].data, 'a,b\r\n1,2\r\n')
})

test('同名条目自动改名，包里不留重复名', async () => {
  const { buildStoreZip } = await zipStore()
  const zip = buildStoreZip([
    { name: '成绩.xlsx', data: enc('one') },
    { name: '成绩.xlsx', data: enc('two') },
    { name: '成绩.xlsx', data: enc('three') },
  ])
  const names = (await readZip(Buffer.from(zip))).map((e) => e.name)
  assert.deepEqual(names, ['成绩.xlsx', '成绩 (2).xlsx', '成绩 (3).xlsx'])
})

test('空列表直接报错，不产出空包', async () => {
  const { buildStoreZip } = await zipStore()
  assert.throws(() => buildStoreZip([]), /没有文件/)
  assert.throws(() => buildStoreZip(null), /没有文件/)
})

// CRC 对账：拿 node 自带的 zlib.crc32（独立实现）比对我们写进中央目录的值。
// CRC 写错的包在部分解压器/校验工具里会被判「文件损坏」，不能只靠「能解开」蒙混。
test('中央目录里的 CRC-32 与 zlib.crc32 独立实现一致', async () => {
  const { buildStoreZip } = await zipStore()
  const dataA = enc('hello')
  const dataB = enc('姓名,分数\r\n张三,90\r\n')
  const zip = Buffer.from(buildStoreZip([
    { name: 'a.txt', data: dataA },
    { name: 'b.csv', data: dataB },
  ]))
  const entries = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(zip, { lazyEntries: true }, (err, zipFile) => {
      if (err) return reject(err)
      const list = []
      zipFile.on('error', reject)
      zipFile.on('end', () => resolve(list))
      zipFile.on('entry', (entry) => { list.push(entry); zipFile.readEntry() })
      zipFile.readEntry()
    })
  })
  assert.equal(entries.length, 2)
  assert.equal(entries[0].crc32, zlib.crc32(dataA))
  assert.equal(entries[1].crc32, zlib.crc32(dataB))
})

// 变异反证：把中央目录签名改坏，解压器必须拒绝打开——
// 证明上面「能原样读回」不是解压器太宽容（yauzl 读 store 条目不校验 CRC，所以这里改结构位）。
test('变异反证：中央目录签名被改坏后解压器拒绝打开', async () => {
  const { buildStoreZip } = await zipStore()
  const zip = Buffer.from(buildStoreZip([{ name: 'a.txt', data: enc('hello') }]))
  const cd = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  assert.ok(cd > 0, '应能在包内找到中央目录签名')
  zip[cd] = 0x00
  await assert.rejects(readZip(zip))
})
