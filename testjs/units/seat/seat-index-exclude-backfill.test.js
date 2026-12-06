// =========================================================================
// seat-index-exclude-backfill.test.js —— 座位指数「屏蔽补存数据」口径锁
//
// 座位快照本来就有 origin（real/backfill/manual），过滤放在服务端结算入口，
// 展示指数与位置公平账本共用同一次请求，不能只滤一边。
// 真库真路由 + 变异反证 + SeatView 接线。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'seat-index-exclude-backfill' })
fx.conn.transaction(() => {
  fx.conn.prepare("INSERT INTO semesters (name, start_date, end_date, is_current) VALUES ('测试学期', '2026-09-01', '2026-12-31', 1)").run()
  const stu = fx.conn.prepare('INSERT INTO students (id, 姓名) VALUES (?, ?)')
  stu.run(11, '张三'); stu.run(12, '李四')
  const ins = fx.conn.prepare(
    "INSERT INTO domain_history (domain, week_start, snap_date, mode, payload, origin) VALUES ('seat', '2026-09-28', ?, '', ?, ?)"
  )
  const payload = JSON.stringify({ rows: 1, cols: 2, types: [[0, 0]], seats: [[11, 12]] })
  ins.run('2026-10-01', payload, 'real')
  ins.run('2026-10-02', payload, 'backfill')
  ins.run('2026-10-03', payload, 'manual')
})()

const BODY = {
  types: [[0, 0]], weights: [[1, 2]], rows: 1, cols: 2,
  ledgerTo: '2026-10-03', indexTo: '2026-10-03',
}

let base
test.before(async () => { base = await fx.mount('/api/seats', 'student-backend/routes/seats.js') })
test.after(() => fx.close())

test('真库结算：只跳过 backfill，manual 与老快照照常计入', () => {
  const seatIndex = require('../../../student-backend/services/seatIndex')
  const all = seatIndex.calculate(BODY)
  assert.deepEqual(all.acc, { 'id:11': 3, 'id:12': 6 }, '三种来源都算')
  const filtered = seatIndex.calculate({ ...BODY, excludeBackfill: true })
  assert.deepEqual(filtered.acc, { 'id:11': 2, 'id:12': 4 }, '只剔除自动补存那一天')
  assert.deepEqual(filtered.ledger, { 11: 2, 12: 4 }, '账本同一口径，不能只滤展示指数')
})

test('路由：excludeBackfill 随请求体透传，不传仍是老行为', async () => {
  const res = await fetch(`${base}/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...BODY, excludeBackfill: true }),
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.deepEqual(body.acc, { 'id:11': 2, 'id:12': 4 })
  const old = await fetch(`${base}/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BODY),
  })
  assert.deepEqual((await old.json()).acc, { 'id:11': 3, 'id:12': 6 })
})

test('变异反证：摘掉来源过滤后，屏蔽判据必须红', () => {
  const mut = loadMutated('student-backend/services/seatIndex.js', (s) => s.replace(
    ".filter((rec) => !excludeBackfill || (rec.origin || 'real') !== 'backfill')", '.filter(() => true)'
  ))
  const broken = mut.calculate({ ...BODY, excludeBackfill: true })
  assert.deepEqual(broken.acc, { 'id:11': 3, 'id:12': 6 }, '变异后仍把 backfill 算进来才算反证成立')
})

test('接线 · SeatView 开关持久化、入参、切换重拉与弹窗都在', () => {
  const view = require('node:fs').readFileSync(path.join(abs('student-frontend/src'), 'views/SeatView.vue'), 'utf8')
  // @pin student-frontend/src/views/SeatView.vue#*
  assert.match(view, /excludeBackfill: excludeBackfill\.value/, '请求体必须带来源口径')
  // @pin student-frontend/src/views/SeatView.vue#*
  assert.match(view, /class-seat-index-exclude-backfill/, '开关要持久化')
  // @pin student-frontend/src/views/SeatView.vue#*
  assert.match(view, /watch\(excludeBackfill,[\s\S]*?scheduleSeatIndex\(\(\) => loadSeatDaily\(\), 120\)/, '切换后按新口径重算')
  // @pin student-frontend/src/views/SeatView.vue#*
  assert.match(view, /@update:exclude-backfill="excludeBackfill = \$event"/, '弹窗开关要改到同一个值')
  // @pin student-frontend/src/views/SeatView.vue#*
  assert.match(view, /SeatIndexSettingsDialog/, '指数工具栏要有设置入口')
})
