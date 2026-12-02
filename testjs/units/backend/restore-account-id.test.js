// =========================================================================
// restore-account-id.test.js —— 离线恢复后签发登录态用的 userId（v11 · INCR-09）
//
// 原缺陷：恢复路由在**动数据之前**查 accounts 拿 id，查不到就兜底成 1：
//   const userId = Number(acc0 && acc0.id) || 1;
// 新机器上 accounts 表通常只有这一行，写死 1 恰好对；但只要本机已经有别的账号
// （第二个账号被删后新建、或恢复发生在已有数据的机器上），恢复后 linkAccount
// 新建的那一行就不是 1 —— 拿 1 签 token 会把会话绑到别人身上。
//
// 判据两层：
//   ① 行为：真跑 dbManager 证明「账号 id 不是 1」真的会发生；真跑 pickRestoreUserId
//      证明取值口径是「落库后优先、快照兜底、都没有返回 0」；
//   ② 接线：路由必须调用这个函数（抽了没人用等于没修）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { abs, read } = require('#testjs/paths')

const BACKEND = abs('student-backend')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-restore-id-'))
process.on('exit', () => {
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* 占用则留给系统清理 */ }
})
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'restore-id-test-key'
process.env.DATA_DIR = DATA_DIR
const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
assert.strictEqual(dbManager.dataDir, DATA_DIR, '隔离目录没生效，测试会写真实数据')

const { pickRestoreUserId } = require(path.join(BACKEND, 'services', 'bundleRestore'))

test('行为前提：accounts 表里已有账号时，新建账号的 id 就不是 1', () => {
  const a = dbManager.createTeacher('restore-first', 'h1', 'teacher', false, '一班')
  const b = dbManager.createTeacher('restore-second', 'h2', 'teacher', false, '二班')
  assert.ok(a.accountId > 0, '第一个账号必须有 id')
  assert.notEqual(b.accountId, a.accountId)
  // 这条断言就是 INCR-09 的立论：不能假设「恢复出来的账号 id 是 1」
  assert.ok(b.accountId > a.accountId, `第二个账号 id 应更大，实际 ${b.accountId} vs ${a.accountId}`)
  assert.ok(b.accountId !== 1 || a.accountId !== 1, '至少有一个不是 1 —— 写死 1 会把会话绑错')
})

test('行为：userId 取落库后的行，回查不到才退回恢复前快照，都没有返回 0', () => {
  assert.equal(pickRestoreUserId({ id: 7 }, { id: 3 }), 7, '落库后的行为准 —— 恢复前的 id 可能已过期')
  assert.equal(pickRestoreUserId(undefined, { id: 3 }), 3, '回查不到时才用恢复前快照')
  assert.equal(pickRestoreUserId(null, null), 0, '都拿不到返回 0，由调用方报 500 而不是继续签发')
  // 关键反例：本机已有 id=5 的账号，恢复出来的新行 id=9 —— 绝不能是 1
  const got = pickRestoreUserId({ id: 9 }, { id: 5 })
  assert.equal(got, 9)
  assert.notEqual(got, 1, '写死 1 时这个反例会把会话绑到别人身上')
})

test('[变异反证] 兜底改回字面量 1：都查不到时给出 1 → 判据必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/services/bundleRestore.js'
  const anchor = 'return Number(accAfter && accAfter.id) || Number(accBefore && accBefore.id) || 0'
  assert.ok(fs.readFileSync(abs(REL), 'utf8').includes(anchor), 'userId 兜底锚点变了，同步改变异')
  const mut = loadMutated(REL, (x) => x.replace(anchor, anchor.replace('|| 0', '|| 1')))
  assert.equal(mut.pickRestoreUserId(null, null), 1, '变异体在「都查不到」时给出 1 —— 正是原来的 bug')
})

test('接线：恢复路由用 pickRestoreUserId 取值，路由里不再有字面量 1 兜底', () => {
  const src = read('student-backend/routes/account.js').replace(/\r\n/g, '\n')
  const start = src.indexOf("router.post('/restore-zip-offline'")
  const end = src.indexOf("router.post('/db-encryption'", start)
  assert.ok(start > 0 && end > start, '恢复路由段变了，同步改测试')
  const block = src.slice(start, end)
  // @pin student-backend/routes/account.js#pickRestoreUserId
  assert.match(block, /pickRestoreUserId\(dbManager\.accountFindByUsername\(/, '必须回查落库后的账号行再取值')
  // @pin student-backend/routes/account.js#pickRestoreUserId
  assert.doesNotMatch(block, /userId = Number\([\s\S]{0,120}\|\| 1;/, '路由里不能再出现 `|| 1`')
  // @pin student-backend/routes/account.js#userId
  assert.match(block, /if \(!userId\) return finish\(500/, '实在拿不到 id 要报错，不能继续签发')
})
