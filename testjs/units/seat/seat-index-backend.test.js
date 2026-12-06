// =========================================================================
// seat-index-backend.test.js —— 座位指数搬服务端的口径锁
//
// 前端只上传「当前几何 + 权重 + 两个截止日」，后端读 domain_history 结算。
// 本文件用改造前的前端纯函数 aggregateSeatDaily 当 oracle，逐项对拍：
//   ① 走廊列重映射（历史坐标 → 逻辑座位 → 当前布局）
//   ② 两个截止日各自截断（账本到昨日，指数到所选周）
//   ③ 同名学生补 #id
//   ④ 真路由响应 + 变异反证（摘掉走廊过滤后判据必须红）
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const FRONTEND_AGG = pathToFileURL(abs('student-frontend/src/utils/seatDailyAggregate.js')).href
const fx = createBackendDb({ label: 'seat-index-backend' })
const SNAP = '2026-10-05'

fx.conn.transaction(() => {
  fx.conn.prepare("INSERT INTO semesters (name, start_date, end_date, is_current) VALUES ('测试学期', '2026-09-01', '2026-12-31', 1)").run()
  const stu = fx.conn.prepare('INSERT INTO students (id, 姓名) VALUES (?, ?)')
  stu.run(11, '张三'); stu.run(12, '张三'); stu.run(13, '李四')
  const ins = fx.conn.prepare(
    "INSERT INTO domain_history (domain, week_start, snap_date, mode, payload, origin) VALUES ('seat', ?, ?, '', ?, 'real')"
  )
  // 历史 day1：当前几何（中间一条整列走廊）
  ins.run('2026-09-28', '2026-10-01', JSON.stringify({
    rows: 2, cols: 3, types: [[0, 1, 0], [0, 1, 0]],
    seats: [[11, null, 12], [13, null, null]],
  }))
  // 历史 day2：老几何没有走廊列，历史 col1 必须重映射到当前 col2
  ins.run('2026-10-05', SNAP, JSON.stringify({
    rows: 2, cols: 2, types: [[0, 0], [0, 0]],
    seats: [[11, 12], [13, null]],
  }))
})()

const BODY = {
  types: [[0, 1, 0], [0, 1, 0]],
  weights: [[1, null, 10], [3, null, 30]],
  rows: 2,
  cols: 3,
  ledgerTo: '2026-10-04',
  indexTo: SNAP,
}

function daysFromDb() {
  const slotStore = require('../../../student-backend/services/slotStore')
  return slotStore.histDaily('seat', { from: '2026-09-01', to: SNAP }).map((rec) => {
    const p = rec.payload || {}
    return { snap_date: rec.snap_date, rows: p.rows, cols: p.cols, seats: p.seats || [], types: p.types || [] }
  })
}

function namesOf() {
  const rows = fx.conn.prepare('SELECT id, 姓名 FROM students').all()
  const out = {}
  rows.forEach((r) => { out[Number(r.id)] = String(r.姓名 || '') })
  return out
}

let base
test.before(async () => { base = await fx.mount('/api/seats', 'student-backend/routes/seats.js') })
test.after(() => fx.close())

test('逐项等于改造前前端算法：走廊重映射 + 双截止日 + 同名补 #id', async () => {
  const { aggregate } = require('../../../student-backend/services/seatIndex')
  const { aggregateSeatDaily } = await import(FRONTEND_AGG)
  const names = namesOf()
  const want = aggregateSeatDaily({
    days: daysFromDb(),
    weights: BODY.weights,
    weightsRows: BODY.rows,
    weightsCols: BODY.cols,
    weightsTypes: BODY.types,
    ledgerTo: BODY.ledgerTo,
    indexTo: BODY.indexTo,
    studentName: (id) => names[Number(id)] || '',
  })
  const got = aggregate({
    days: daysFromDb(),
    weights: BODY.weights,
    weightsRows: BODY.rows,
    weightsCols: BODY.cols,
    weightsTypes: BODY.types,
    ledgerTo: BODY.ledgerTo,
    indexTo: BODY.indexTo,
    studentName: (id) => names[Number(id)] || '',
  })
  assert.deepEqual(got, want)
  // 具体数值（防止两份实现一起漏算也能 deepEqual 通过）
  assert.deepEqual(got.ledger, { 11: 1, 12: 10, 13: 3 }, '账本只算到昨日')
  assert.deepEqual(got.acc, { 'id:11': 2, 'id:12': 20, 'id:13': 6 }, '老几何的 col1 要落到当前 col2（权重 10）')
  assert.equal(got.accName['id:12'], '张三（#12）', '同名两人必须补 #id')
})

test('路由：POST /api/seats/index 回同样的结算结果，缺矩阵回 400', async () => {
  const res = await fetch(`${base}/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BODY),
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.deepEqual(body.acc, { 'id:11': 2, 'id:12': 20, 'id:13': 6 })
  const bad = await fetch(`${base}/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ weights: [] }),
  })
  assert.equal(bad.status, 400)
})

test('变异反证：把走廊列当座位列后，对拍判据必须变红', () => {
  const mut = loadMutated('student-backend/services/seatIndex.js', (s) => s.replace(
    "if (kinds[c] === 'seat') out.push(c)", 'if (true) out.push(c)'
  ))
  const names = namesOf()
  const broken = mut.aggregate({
    days: daysFromDb(), weights: BODY.weights, weightsRows: BODY.rows, weightsCols: BODY.cols,
    weightsTypes: BODY.types, ledgerTo: BODY.ledgerTo, indexTo: BODY.indexTo,
    studentName: (id) => names[Number(id)] || '',
  })
  assert.notDeepEqual(broken.acc, { 'id:11': 2, 'id:12': 20, 'id:13': 6 }, '变异后列重映射必须错位')
  const good = require('../../../student-backend/services/seatIndex').aggregate({
    days: daysFromDb(), weights: BODY.weights, weightsRows: BODY.rows, weightsCols: BODY.cols,
    weightsTypes: BODY.types, ledgerTo: BODY.ledgerTo, indexTo: BODY.indexTo,
    studentName: (id) => names[Number(id)] || '',
  })
  assert.deepEqual(good.acc, { 'id:11': 2, 'id:12': 20, 'id:13': 6 })
})

test('接线：SeatView 不再下载每日快照，改把运行时状态上报后端', () => {
  const fs = require('node:fs')
  const view = fs.readFileSync(path.join(abs('student-frontend/src'), 'views/SeatView.vue'), 'utf8')
  assert.doesNotMatch(view, /axios\.get\(`\$\{API_BASE\}\/seats\/daily`/, '不应再把历史快照拉回前端')
  assert.match(view, /axios\.post\(`\$\{API_BASE\}\/seats\/index`, body\)/, '要上传当前几何与权重')
  assert.match(view, /seatIndexKey === fingerprint/, '同一份运行时状态命中缓存')
  assert.match(view, /seatIndexInflightKey === fingerprint/, '同一份状态在途单飞')
  assert.match(view, /const seatLedger = computed\(\(\) => seatIndexResult\.value\.ledger\)/, '账本来自服务端结果')
  assert.doesNotMatch(view, /aggregateSeatDaily\(/, '前端不应再跑 D×R×C 结算')
})
