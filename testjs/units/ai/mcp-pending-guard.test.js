// V10-U02-01：正例真跑 + 反证 loadMutated 真编译（不是改字符串自己看），两条都打真库。
// =========================================================================
// mcp-pending-guard.test.js —— MCP 提案积压的原子守卫（V9-I-05/06）
//
// 闸门 checkPending 在 await 工具执行之前，并发提案可以都通过那道检查；
// mcpProposalStore.create 里的同步计数是最后一道防线。本文件独占 fixture，
// 不与 mcp-rate-limit.test.js 共享模块缓存（那个文件顶层已 require 过 store）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'mcp-pending-guard' })
const proposals = backendRequire(abs('student-backend/services/mcpProposalStore.js'))
test.after(() => fx.close())

test('积压到上限后，第 31 条提案被原子拒绝且不能落库', () => {
  fx.reset()
  const make = (id) => proposals.create({
    kind: 'row_write', table: 'students', operation: 'update',
    payload: { id }, requestedBy: 'test',
  })
  for (let i = 1; i <= 30; i++) make(i)
  assert.throws(
    () => make(99),
    (e) => e.code === 'MCP_PENDING_FULL' && e.status === 400,
    '积压达上限时 create 必须原子拒绝'
  )
  const n = fx.conn.prepare("SELECT COUNT(*) AS n FROM mcp_proposals WHERE status = 'pending'").get().n
  assert.equal(n, 30, '被拒的那条不能落库')
})

test('[变异反证] 真编译去掉原子守卫的 store，第 31 条提案会落库', () => {
  // @pin student-backend/services/mcpProposalStore.js#create
  // loadMutated 真编译一份源码，走正常 require 拿到同一个 db Proxy；不是拿字符串自己跟自己比。
  const broken = loadMutated('student-backend/services/mcpProposalStore.js',
    (s) => s.replace('if (pending >= PENDING_HARD_MAX)', 'if (false)'))
  fx.reset()
  const make = (id) => broken.create({
    kind: 'row_write', table: 'students', operation: 'update',
    payload: { id }, requestedBy: 'test',
  })
  for (let i = 1; i <= 31; i++) make(i)
  const n = fx.conn.prepare("SELECT COUNT(*) AS n FROM mcp_proposals WHERE status = 'pending'").get().n
  assert.equal(n, 31, '守卫摘掉后第 31 条真的落库 —— 同一判据必须抓到')
})
