// securityTransition 判据：意图标记真加密落盘 + 完成标记 + 变异反证。
// 用固定临时 DATA_DIR（coreDir 在模块加载时取环境，故全程只设一次），不碰真实数据目录。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const MODULE = 'student-backend/services/securityTransition.js'
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-trans-'))
process.env.DB_MASTER_KEY = 'security-transition-test-key'
process.env.DATA_DIR = DIR
const MOD_PATH = require.resolve(path.resolve(process.cwd(), MODULE))
const m = require(MOD_PATH)

test.after(() => { fs.rmSync(DIR, { recursive: true, force: true }) })

function reset() {
  m.clear()
  for (const f of fs.readdirSync(path.join(DIR, 'core'))) {
    if (f.startsWith('.security-transition')) fs.rmSync(path.join(DIR, 'core', f), { force: true })
  }
}

const SNAP = {
  username: '张老师', from: 'password', target: 'privacy',
  classes: [
    { slug: '@abcdef123456', registryBefore: { slug: '@abcdef123456', encrypted: 1 }, backupPath: 'x.db' },
  ],
  accountBefore: { userId: 7, password: 'old-hash', accountId: 3, passwordHash: 'old-hash' },
}

test('begin 落盘的是密文：明文口令哈希与用户名都搜不到', () => {
  reset(); m.begin(SNAP)
  const raw = fs.readFileSync(path.join(DIR, 'core', '.security-transition.json'), 'utf8')
  // @pin student-backend/services/securityTransition.js#begin
  assert.ok(!raw.includes('old-hash'), '口令哈希不能明文落盘')
  // @pin student-backend/services/securityTransition.js#begin
  assert.ok(!raw.includes('张老师'), '用户名不能明文落盘')
  // @pin student-backend/services/securityTransition.js#begin
  assert.ok(raw.includes('.'), '应是 wrapKey 的 iv.tag.ciphertext 三段式')
})

test('load 能取回完整快照（含每班登记行与账号哈希）', () => {
  reset(); m.begin(SNAP)
  const got = m.load()
  assert.equal(got.username, '张老师')
  assert.equal(got.from, 'password')
  assert.equal(got.target, 'privacy')
  assert.equal(got.classes[0].slug, '@abcdef123456')
  assert.deepEqual(got.classes[0].registryBefore, SNAP.classes[0].registryBefore)
  assert.equal(got.accountBefore.passwordHash, 'old-hash')
})

test('begin 会先清掉上一轮的完成标记（否则中断会被误判为完成）', () => {
  reset(); m.markDone()
  assert.equal(m.isDone(), true)
  m.begin(SNAP)
  assert.equal(m.hasIntent(), true)
  assert.equal(m.isDone(), false, '新一轮 begin 必须让完成标记失效')
})

test('markDone 只写完成标记，不动意图（回滚方靠两者判断）', () => {
  reset(); m.begin(SNAP); m.markDone()
  assert.equal(m.hasIntent(), true)
  assert.equal(m.isDone(), true)
})

test('clear 把两个标记都删干净', () => {
  reset(); m.begin(SNAP); m.markDone(); m.clear()
  assert.equal(m.hasIntent(), false)
  assert.equal(m.isDone(), false)
})

test('损坏的密文 load 返回 null 而不抛（调用方据此拒绝回滚，不误伤）', () => {
  reset(); m.begin(SNAP)
  fs.writeFileSync(path.join(DIR, 'core', '.security-transition.json'), 'garbage')
  assert.equal(m.load(), null)
})

test('backupPathFor 落在 core 下且与 slug 一一对应', () => {
  assert.equal(m.backupPathFor('@abc123def456'), path.join(DIR, 'core', '.security-txn-@abc123def456.db'))
})

test('变异反证：把加密写入换成明文写入 → 明文泄漏判据必须红', () => {
  reset()
  const broken = loadMutated(MODULE, (s) => s.replace(
    'atomicWrite(INTENT_PATH, wrapKey(JSON.stringify({ version: 1, startedAt: Date.now(), ...snapshot })));',
    'atomicWrite(INTENT_PATH, JSON.stringify({ version: 1, startedAt: Date.now(), ...snapshot }));'))
  broken.begin(SNAP)
  const raw = fs.readFileSync(path.join(DIR, 'core', '.security-transition.json'), 'utf8')
  assert.throws(
    // @pin student-backend/services/securityTransition.js#begin
    () => assert.ok(!raw.includes('old-hash'), '口令哈希不能明文落盘'),
    /口令哈希不能明文落盘/,
    '去掉加密还判绿 = 判据假绿')
})

test('变异反证：begin 不清完成标记 → 中断误判判据必须红', () => {
  reset()
  const broken = loadMutated(MODULE, (s) => s.replace('  clearDone();\n  atomicWrite(INTENT_PATH', '  atomicWrite(INTENT_PATH'))
  broken.markDone()
  broken.begin(SNAP)
  assert.throws(
    () => assert.equal(broken.isDone(), false, '新一轮 begin 必须让完成标记失效'),
    /完成标记失效/,
    '不清完成标记还判绿 = 判据假绿')
})
