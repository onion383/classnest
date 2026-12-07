// securityRecovery.sweep 判据：三种标记组合 → 三种动作，真跑不 mock。
// 固定临时 DATA_DIR，进程退出时清理（index.db 连接无关闭 API）。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { abs } = require('#testjs/paths')
const ROOT = process.cwd()
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-recovery-'))
process.env.DB_MASTER_KEY = 'security-recovery-test-key'
process.env.DATA_DIR = DIR

const txn = require(abs('student-backend/services/securityTransition'))
const { sweep } = require(abs('student-backend/services/securityRecovery'))

process.on('exit', () => {
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { /* 占用则留系统清理 */ }
})

function reset() {
  txn.clear()
  for (const f of fs.readdirSync(path.join(DIR, 'core'))) {
    if (f.startsWith('.security-txn-')) fs.rmSync(path.join(DIR, 'core', f), { force: true })
  }
}

test('无意图：sweep 什么都不做', () => {
  reset()
  assert.deepEqual(sweep(), { action: 'none' })
})

test('有意图 + 有完成标记：只清理备份，不动标记', () => {
  reset()
  txn.begin({ username: '张老师', from: 'plain', target: 'password', classes: [{ slug: '@aaa111bbb222', backupPath: path.join(DIR, 'core', '.security-txn-@aaa111bbb222.db') }], accountBefore: null })
  fs.writeFileSync(path.join(DIR, 'core', '.security-txn-@aaa111bbb222.db'), 'backup')
  txn.markDone()
  const r = sweep()
  assert.equal(r.action, 'cleanup')
  assert.equal(r.cleaned, 1)
  assert.equal(fs.existsSync(path.join(DIR, 'core', '.security-txn-@aaa111bbb222.db')), false, '备份应清掉')
  assert.equal(txn.hasIntent(), true, '标记保留，等下次 begin 覆盖')
  assert.equal(txn.isDone(), true)
})

test('有意图 + 无完成标记：调用整笔回滚（真跑，无类可回滚时报错但动作明确）', () => {
  reset()
  txn.begin({ username: '张老师', from: 'plain', target: 'password', classes: [], accountBefore: null })
  const r = sweep()
  assert.equal(r.action, 'rollback')
  // classes 为空 → 没有实际步骤要还原，回滚视为成功完成
  assert.equal(r.rolledBack, true)
  assert.ok(Array.isArray(r.errors))
})

test('接线：app.js 在 startServer 之前同步调用 sweep', () => {
  const src = fs.readFileSync(path.join(ROOT, 'student-backend/app.js'), 'utf8').replace(/\r\n/g, '\n')
  const sweepAt = src.indexOf("require('./services/securityRecovery').sweep()")
  const startAt = src.indexOf('startServer(PORT);', sweepAt)
  assert.ok(sweepAt > 0, 'app.js 必须调用启动自愈')
  assert.ok(startAt > sweepAt, '自愈必须在监听之前完成，否则首屏撞半截状态')
  // @pin student-backend/app.js#*
  assert.match(src.slice(sweepAt - 120, sweepAt), /try \{/, '自愈异常不能阻断启动')
})
