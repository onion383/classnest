// =========================================================================
// history-verify.test.js —— 历史目录两级校验的真跑判据
//   ①快检文件齐全 / 缺任一文件 / 班级库正则不误判
//   ②真检解密成功 / 跨用户解不开 / 空 key
//   ③串联：快检不过不做真检
//   ④变异反证：摘掉快检 / 摘掉 key 校验，对应用例必须红
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')
const P = require('node:path').win32

const MOD = abs('electron/main/main.history-verify.js')
const V = require(MOD)
const DIR = 'C:\\Users\\x\\Downloads\\新建文件夹'
const CORE = P.join(DIR, 'core')

function ioWith(files) {
  const set = new Set(files.map((f) => P.join(CORE, f)))
  return {
    existsSync: (p) => p === CORE || set.has(p),
    readdirSync: (p) => (p === CORE ? files : (() => { throw new Error('ENOENT') })()),
    readFileSync: (p) => { if (!set.has(p)) throw new Error('ENOENT'); return Buffer.from('blob') },
  }
}
const GOOD = ['index.db', 'db-master.key', '@a.db']
const decryptOk = () => 'plain-master-key'
const decryptFail = () => { throw new Error('DPAPI: key does not match') }

test('快检：文件齐全 → ok', () => {
  assert.deepEqual(V.quickCheck(DIR, ioWith(GOOD), P), { ok: true, reason: '' })
})

test('快检：缺 index.db / db-master.key / 班级库 → 各自失败并给原因', () => {
  for (const files of [['db-master.key', '@a.db'], ['index.db', '@a.db'], ['index.db', 'db-master.key'], []]) {
    const r = V.quickCheck(DIR, ioWith(files), P)
    assert.equal(r.ok, false, `files=${files.join(',')}`)
    assert.ok(r.reason, '失败要有原因')
  }
})

test('快检：index.db-wal / .bak 不算班级库', () => {
  const r = V.quickCheck(DIR, ioWith(['index.db', 'db-master.key', '@a.db-wal', '@a.db.bak-123']), P)
  assert.equal(r.ok, false)
  assert.match(r.reason, /班级数据库/)
})

test('真检：解密成功 → ok 且带 key', () => {
  const r = V.keyCheck(DIR, decryptOk, ioWith(GOOD), P)
  assert.equal(r.ok, true)
  assert.equal(r.key, 'plain-master-key')
})

test('真检：跨用户解不开 / 空 key → 失败', () => {
  assert.equal(V.keyCheck(DIR, decryptFail, ioWith(GOOD), P).ok, false)
  assert.equal(V.keyCheck(DIR, () => '', ioWith(GOOD), P).ok, false)
  assert.equal(V.keyCheck(DIR, () => ({ result: null }), ioWith(GOOD), P).ok, false)
})

test('真检：兼容 encryptStringAsync 的 {result, shouldReEncrypt} 返回', () => {
  const r = V.keyCheck(DIR, () => ({ result: 'plain', shouldReEncrypt: false }), ioWith(GOOD), P)
  assert.deepEqual(r, { ok: true, reason: '', key: 'plain' })
})

test('串联：快检不过不做真检（decrypt 不该被调用）', () => {
  let called = false
  const r = V.verifyHistoryDir(DIR, { io: ioWith([]), decrypt: () => { called = true; return 'k' }, pathApi: P })
  assert.equal(r.ok, false)
  assert.equal(called, false, '快检失败时绝不能调解密器')
})

test('串联：快检过 + 真检过 → ok', () => {
  const r = V.verifyHistoryDir(DIR, { io: ioWith(GOOD), decrypt: decryptOk, pathApi: P })
  assert.equal(r.ok, true)
})

test('变异反证：摘掉 key 真检 → 跨用户目录被判通过', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace('return keyCheck(targetDir, decrypt, io, pathApi)', 'return { ok: true, reason: "" }')
  assert.notEqual(mutant, src, '变异必须命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const r = box.exports.verifyHistoryDir(DIR, { io: ioWith(GOOD), decrypt: decryptFail, pathApi: P })
  assert.equal(r.ok, true, '摘掉真检后解不开的库也被放行')
  assert.equal(V.verifyHistoryDir(DIR, { io: ioWith(GOOD), decrypt: decryptFail, pathApi: P }).ok, false)
})

test('变异反证：摘掉快检拦截 → 空的坏目录不再透传快检失败原因', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace('if (!q.ok) return q', 'if (false) return q')
  assert.notEqual(mutant, src, '变异必须命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const bad = ioWith([])
  const mutated = box.exports.verifyHistoryDir(DIR, { io: bad, decrypt: decryptOk, pathApi: P })
  const original = V.verifyHistoryDir(DIR, { io: bad, decrypt: decryptOk, pathApi: P })
  assert.match(original.reason, /core/, '原实现透传快检的失败原因')
  assert.notEqual(mutated.reason, original.reason, '摘掉快检拦截后失败原因变了（说明快检没被短路）')
})
