// =========================================================================
// text-file-decode.test.js —— 5-7 残留：AI 上传文本文件的 GBK 乱码
//
// 行为测试：真 import 前端纯函数 decodeTextBuffer（零依赖，Node 可直跑），
// 喂真实的 UTF-8 / GBK 字节，断言解码结果正确；不是源码正则。
// 变异反证：真编译「改坏后」的源码（data URL import），确认判据会红——
// 变异的是真源码文本，不是测试里另造的函数。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { abs, read } = require('#testjs/paths')

const FILE = 'student-frontend/src/utils/textDecode.js'
const loadDecode = () => import(pathToFileURL(abs(FILE)).href)
// 真编译变异版源码：与被测文件同源，只改目标那一行，绝不另造函数。
const loadMutant = (src) => import('data:text/javascript,' + encodeURIComponent(src))

// '你好，世界' 的两种真实字节表示。
// 注意：Node 的 Buffer.from 不认 'gbk' 编码（只有 TextDecoder 认），故 GBK 字节手写。
const UTF8_BYTES = new Uint8Array(Buffer.from('你好，世界', 'utf8'))
const GBK_BYTES = new Uint8Array([0xC4, 0xE3, 0xBA, 0xC3, 0xA3, 0xAC, 0xCA, 0xC0, 0xBD, 0xE7])

test('UTF-8 文件：严格解码正常读出中文', async () => {
  const { decodeTextBuffer } = await loadDecode()
  assert.equal(decodeTextBuffer(UTF8_BYTES), '你好，世界')
})

test('GBK 文件：UTF-8 严格解码失败后回退 GBK，中文正常（不再乱码）', async () => {
  const { decodeTextBuffer } = await loadDecode()
  // 前提：这批字节按 UTF-8 fatal 确实会抛错（否则这个测试没了意义）
  assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(GBK_BYTES))
  assert.equal(decodeTextBuffer(GBK_BYTES), '你好，世界')
})

test('纯 ASCII 文件：两种编码字节相同，也能正常读出', async () => {
  const { decodeTextBuffer } = await loadDecode()
  assert.equal(decodeTextBuffer(new Uint8Array(Buffer.from('hello 123', 'utf8'))), 'hello 123')
})

test('变异反证一：真源码删掉 GBK 回退后，GBK 文件读不出正确中文', async () => {
  const src = read(FILE)
  const mutant = src.replace("return new TextDecoder('gbk').decode(buffer)", "return ''")
  assert.notEqual(mutant, src, '变异没匹配到回退行')
  const { decodeTextBuffer } = await loadMutant(mutant)
  assert.notEqual(decodeTextBuffer(GBK_BYTES), '你好，世界', '删了回退还能读出 GBK 中文 = 假绿')
})

test('变异反证二：真源码把 fatal 关掉后，GBK 字节静默替换、不再触发回退', async () => {
  const src = read(FILE)
  const mutant = src.replace("{ fatal: true }", "{}")
  assert.notEqual(mutant, src, '变异没匹配到 fatal 开关')
  const { decodeTextBuffer } = await loadMutant(mutant)
  // fatal 关掉后 UTF-8 解码不抛错、返回替换字符，于是不会走 GBK 回退 → 结果错误。
  assert.notEqual(decodeTextBuffer(GBK_BYTES), '你好，世界', '关掉 fatal 还能读出 GBK 中文 = 判据不敏感')
})
