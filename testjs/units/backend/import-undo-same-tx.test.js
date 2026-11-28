// =========================================================================
// import-undo-same-tx.test.js —— V10-K03-01 批量导入撤销同事务
//
// 原缺陷：leaves/scores/activities/countdowns 导入成功后，靠前端第二次 POST
// /api/undo 补登记；两次请求之间崩了就「有导入数据、无撤销栈」。班干部导入
// (cadres.js) 已在同事务登记，本判据要求四个批量导入路由都跟上。
//
// 手法：源码判据（后端 writeWithUndo 接线 + 前端 undoId 透传），带变异反证。
// 真行为归属：真库 + 真路由的两次请求崩溃模拟由 smoke/GUI 联调覆盖。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

// 真行为：真 POST /api/scores/import 带 _undoSpec，断言写与撤销登记同生共死。
const fx = createBackendDb({ label: 'import-undo-same-tx' })
test.before(async () => {
  await fx.mount('/api/scores', 'student-backend/routes/scores.js')
})
test.after(() => fx.close())

test('真跑：导入带 _undoSpec → 响应有 undoId、undo_history 有对应记录', async () => {
  fx.reset()
  const sheet = {
    fields: ['姓名', '类型', '分值', '项目', '加分时间'],
    rows: [['临时学生undo', '加分', '5', '测试项目', '2026-11-25']],
    mode: 'personal',
    _undoSpec: { key: 'score_records', type: 'rows_batch_insert', label: '批量导入加分记录', payload: {} },
  }
  const res = await fx.call('POST', '/import', sheet)
  const undoId = res.json && res.json.undoId
  assert.ok(undoId > 0, `响应应带 undoId，实际 ${JSON.stringify(res.json)}`)
  const row = fx.conn.prepare('SELECT * FROM undo_history WHERE id = ?').get(undoId)
  assert.ok(row, '撤销栈里必须有这条导入记录')
  const payload = JSON.parse(row.payload)
  assert.equal(payload.table, 'score_records')
  assert.ok(Array.isArray(payload.rows) && payload.rows.length === 1, 'payload 用新建行生成')
  // 不带 _undoSpec 时照常导入、不登记（兼容脚本/接口调用）
  fx.reset()
  const noSpec = await fx.call('POST', '/import', { ...sheet, _undoSpec: undefined })
  assert.equal(noSpec.json.undoId, undefined)
})

const ROUTES = {
  leaves: 'student-backend/routes/leaves.js',
  scores: 'student-backend/routes/scores.js',
  activities: 'student-backend/routes/activities.js',
  countdowns: 'student-backend/routes/countdowns.js',
  dynamicTable: 'student-backend/routes/dynamicTable.js',
}

// 后端判据：取 /import 路由段，必须 takeUndoSpec + writeWithUndo(spec, run, buildPayload)
// + 响应带 undoId。取不到任一项就是「写后补登记」旧路径。
function backendOk(src, table) {
  const at = src.indexOf("router.post('/import'")
  if (at < 0) return false
  const block = src.slice(at, at + 6000)
  return /takeUndoSpec\(req\.body\)/.test(block)
    && /writeWithUndo\(\s*spec,/.test(block)
    && /undoId:\s*result\.undoId/.test(block)
}

test('四个批量导入路由都把撤销登记包进同事务（V10-K03-01）', () => {
  for (const [name, p] of Object.entries(ROUTES)) {
    // @pin student-backend/routes/leaves.js#writeWithUndo
    assert.equal(backendOk(read(p), name), true, `${name} 导入仍在靠前端第二次 POST 登记撤销`)
  }
})

test('前端：四个导入调用点都把后端 undoId 传给登记，跳过第二次 POST', () => {
  // useTableCRUD 通用导入（activities/countdowns 等）+ 三个专用页
  const cases = [
    ['student-frontend/src/composables/useTableCRUD.js', 'recordRowsBatchInsert(undoTableKey, res.data?.created, res.data?.undoId)'],
    ['student-frontend/src/views/LeaveManagement.vue', "recordRowsBatchInsert('leave_records', res.data?.created, res.data?.undoId)"],
    ['student-frontend/src/views/ScoreManagement.vue', "recordRowsBatchInsert('score_records', res.data?.created, res.data?.undoId)"],
    ['student-frontend/src/views/ActivitiesView.vue', 'recordRowsBatchInsert(undoKey, res.data?.created, res.data?.undoId)'],
  ]
  for (const [p, needle] of cases) {
    assert.ok(read(p).includes(needle), `${p} 未把 undoId 传给 recordRowsBatchInsert`)
  }
})

test('前端：recordRowsBatchInsert 接住第三参并透传给 recordUndo', () => {
  const src = read('student-frontend/src/composables/useUndo.js')
  const at = src.indexOf('export function recordRowsBatchInsert')
  const fn = src.slice(at, at + 500)
  assert.match(fn, /recordRowsBatchInsert\(key, rows, registeredUndoId\)/, '函数签名缺第三参')
  assert.ok(fn.includes('}, registeredUndoId)'), '第三参未透传给 recordUndo')
})

test('变异反证：后端去掉 undoId / 前端去掉第三参，判据都必须红', () => {
  // 替换导入路由段里的那处（leaves.js 还有另外两处 takeUndoSpec，替换全部确保变异生效）
  const leaves = read(ROUTES.leaves).split('takeUndoSpec(req.body)').join('/*MUTATED*/ null')
  assert.equal(backendOk(leaves, 'leaves'), false, '后端抹掉同事务登记还判绿 = 假绿')
  const undoSrc = read('student-frontend/src/composables/useUndo.js')
  const fnAt = undoSrc.indexOf('export function recordRowsBatchInsert')
  const fnEnd = undoSrc.indexOf('\n}', fnAt) + 2
  const undoFn = undoSrc.slice(fnAt, fnEnd)
  // 先自证判据对象抓对了（函数体里确实有第三参）
  assert.ok(undoFn.includes('registeredUndoId'), '判据对象抓错，变异反证无意义')
  const mutatedFn = undoFn
    .replace('recordRowsBatchInsert(key, rows, registeredUndoId)', 'recordRowsBatchInsert(key, rows)')
    .replace('}, registeredUndoId)', '})')
  assert.ok(!mutatedFn.includes('registeredUndoId'), '前端抹掉第三参还判绿 = 假绿')
})
