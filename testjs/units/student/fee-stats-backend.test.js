// =========================================================================
// fee-stats-backend.test.js —— 班费统计改走后端聚合（分页配套）
//
// 病根：班费表开了首屏分页后，前端 feeRecords 只有当前页行。顶部三张卡
// （余额/本月收入/本月支出）原来对 feeRecords.value reduce，会只算第一页。
// 修法：后端复用 dashboardAgg.feeSummary（SQL 全表聚合，口径已被
// dashboard-summary.test.js 真库验证），加 GET /fee-records/stats；
// 前端三个 computed 改读 /stats，不再 reduce 已加载行。
//
// 判据：源码/函数体判据 + 变异反证。聚合数值口径不由本文件重复验证
// （dashboard-summary 已真库对账），本文件锁「接线没断」。
// =========================================================================
const test = require('node:test')
const { read, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

// 真库验证：/stats 复用的 feeSummary 返回结构与前端三张卡消费的字段一致，
// 且口径正确（支出记负、只算所选月份）——避免「接线对了但数不对」。
const fx = createBackendDb({ label: 'fee-stats-backend', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fee-stats-')) })

test('真库：feeSummary 聚合口径与前端三张卡字段对齐', () => {
  const conn = fx.conn
  conn.prepare('INSERT INTO fee_records (收支编码, 收支类型, 收支金额, 收支时间, 备注) VALUES (?,?,?,?,?)').run('S1', '收入', 500, '2026-06-01', '')
  conn.prepare('INSERT INTO fee_records (收支编码, 收支类型, 收支金额, 收支时间, 备注) VALUES (?,?,?,?,?)').run('S2', '支出', 120.5, '2026-06-10', '')
  conn.prepare('INSERT INTO fee_records (收支编码, 收支类型, 收支金额, 收支时间, 备注) VALUES (?,?,?,?,?)').run('S3', '收入', 999, '2026-05-20', '')
  const { feeSummary } = require(abs('student-backend/services/dashboardAgg.js'))
  const stats = feeSummary('2026-06')
  assert.equal(stats.income, 500, '本月收入')
  assert.equal(stats.expense, 120.5, '本月支出')
  assert.equal(Number(stats.balance.toFixed(2)), 1378.5, '余额 = 全部收入 - 全部支出（含上月）')
  assert.equal(stats.count, 3)
})
test.after(() => fx.close())

const APP = 'student-backend/app.js'
const VIEW = 'student-frontend/src/views/FeeManagement.vue'
const AGG = 'student-backend/services/dashboardAgg.js'

function feeStatsRouteBody(src) {
  const at = src.indexOf("router.get('/stats'")
  if (at < 0) return ''
  // 从路由起截取到下一个 '});' 结束
  const end = src.indexOf('});', at)
  return src.slice(at, end < 0 ? at + 600 : end + 3)
}

test('后端：fee-records 暴露 GET /stats，复用 feeSummary 的全表 SQL 聚合', () => {
  const app = read(APP)
  const route = feeStatsRouteBody(app)
  assert.ok(route, 'fee-records 路由缺少 GET /stats')
  assert.match(route, /feeSummary\(monthPrefix\)/, '/stats 必须走后端聚合 feeSummary')
  assert.match(route, /monthPrefix/, '月份前缀要传给聚合（与 dashboard 同口径）')
  const agg = read(AGG)
  assert.match(agg, /SUM\(CASE WHEN TRIM\(收支类型\) = '支出' THEN -ABS/, '聚合口径：支出记负')
  assert.match(agg, /SUBSTR\(COALESCE\(收支时间, ''\), 1, 7\) = \?/, '月份按 YYYY-MM 前缀')
})

test('前端：三张统计卡读后端聚合，不再对已加载行 reduce', () => {
  const view = read(VIEW)
  assert.match(view, /axios\.get\(`\$\{API_BASE\}\/fee-records\/stats`\)/, '统计要从 /stats 拉')
  assert.match(view, /feeStats\.value\.balance/, '余额读后端值')
  assert.match(view, /feeStats\.value\.income/, '月收入读后端值')
  assert.match(view, /feeStats\.value\.expense/, '月支出读后端值')
  // 旧的按 feeRecords reduce 算法必须消失——否则分页下只会算第一页
  assert.doesNotMatch(view, /feeRecords\.value\.reduce\(/, '统计不能再对已加载行 reduce')
  assert.doesNotMatch(view, /new Date\(\)[\s\S]{0,80}getMonth\(\)[\s\S]{0,400}feeRecords\.value[\s\S]{0,200}reduce/,
    '月收支不能再靠前端按月份过滤已加载行')
})

test('分页配套：班费开了首屏分页，且导出/去重/定位前补齐全量', () => {
  const view = read(VIEW)
  assert.match(view, /paging:\s*\{\s*pageSize:\s*50\s*\}/, '班费表未开首屏分页')
  assert.match(view, /@scroll-end="loadMore"/, '班费表没接滚动加载下一页')
  // 补量调用点：导出、去重、跨页定位
  const ensureCount = (view.match(/ensureFullRows\(\)/g) || []).length
  assert.ok(ensureCount >= 3, `补量调用点 ${ensureCount} 处 < 3（导出/去重/定位）`)
  // 统计加载要在所有写路径的汇合处（fetchRecords）和首屏挂载时都触发
  assert.match(view, /const fetchRecords = async[\s\S]{0,120}loadStats\(\)/, '写路径后未刷新统计')
  assert.match(view, /onMounted\(\(\) => \{[^}]*loadStats\(\)/, '首屏挂载未加载统计')
})

test('变异反证一：后端 /stats 改回不调聚合，判据必须红', () => {
  const mutated = read(APP).replace('res.json(feeSummary(monthPrefix));', 'res.json({ count: 0 });')
  assert.notEqual(mutated, read(APP), '变异没生效')
  // @pin student-backend/app.js#*
  assert.doesNotMatch(feeStatsRouteBody(mutated), /feeSummary\(monthPrefix\)/,
    '/stats 不调聚合还能判绿 = 假绿')
})

test('变异反证二：前端统计改回 reduce feeRecords，判据必须红', () => {
  const mutated = read(VIEW).replace(
    'const balance = computed(() => Number(feeStats.value.balance || 0).toFixed(2))',
    'const balance = computed(() => feeRecords.value.reduce((s, r) => s + 1, 0).toFixed(2))'
  )
  assert.notEqual(mutated, read(VIEW), '变异没生效')
  assert.match(mutated, /feeRecords\.value\.reduce\(/, '改回 reduce 还判绿 = 判据不敏感')
})

test('变异反证三：班费去掉 paging，判据必须红', () => {
  const mutated = read(VIEW).replace('paging: { pageSize: 50 }', 'paging: null')
  assert.notEqual(mutated, read(VIEW), '变异没生效')
  assert.doesNotMatch(mutated, /paging:\s*\{\s*pageSize:\s*50\s*\}/, '去掉分页还判绿 = 判据不敏感')
})
