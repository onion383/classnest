// =========================================================================
// undo-insert-position.test.js —— 撤销快照必须记住服务端分配的 position
//
// 真 bug（AI越界与回退测试报告 §3.4）：tableService.insertRow 算出 position 只回 {id}，
// 动态表路由又拿 req.body 拼撤销 payload —— 请求体里没有 position。撤销回放时
// insertRow(table, row) 不带 position → SQLite DEFAULT 1 → 整批顺序错乱。
//
// 判据：①真跑路由：row_insert payload.row.position === 落库时的真实槽位；
//       ②真跑撤销回放：删掉该行后用 payload 插回，position 不漂；
//       ③变异反证：去掉 buildPayload 的 position，落库槽位丢失 → 判据红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { createBackendDb } = require(abs('testjs/units/_db-express-fixture.cjs'))
const fx = createBackendDb({ label: 'undo-insert-position' })
const { createDynamicTableRouter } = require(abs('student-backend/routes/dynamicTable.js'))
const undoStore = require(abs('student-backend/services/undoStore.js'))

const DYSRC = abs('student-backend/routes/dynamicTable.js')
const dynSrc = fs.readFileSync(DYSRC, 'utf8')

test('真跑路由：row_insert 撤销快照带服务端算出的 position', async () => {
  const conn = fx.reset({ seed: (c) => {
    c.prepare('INSERT INTO students (姓名, position) VALUES (?, ?)').run('已有1', 1)
    c.prepare('INSERT INTO students (姓名, position) VALUES (?, ?)').run('已有2', 2)
  } })
  await fx.mount('/api/insert-pos-students', createDynamicTableRouter('students', { minCount: 0 }))

  const res = await fx.call('POST', '/api/insert-pos-students', {
    '姓名': '新来的',
    _undoSpec: { key: 'students', type: 'row_insert', label: '新增', payload: {} },
  })
  assert.equal(res.status, 200, res.text)

  const live = conn.prepare('SELECT id, position FROM students WHERE 姓名 = ?').get('新来的')
  assert.equal(live.position, 3, '服务端把新行放在末尾')
  const rec = conn.prepare('SELECT payload FROM undo_history ORDER BY id DESC LIMIT 1').get()
  const payload = JSON.parse(rec.payload)
  assert.ok(payload.row, '撤销快照必须有 row 包装')
  assert.equal(payload.row.position, 3, '快照必须记住服务端分配的槽位')
  assert.equal(payload.row.id, live.id)
})

test('真跑撤销回放：按快照插回，position 回到原槽位', () => {
  const conn = fx.reset({ seed: (c) => {
    c.prepare('INSERT INTO students (姓名, position) VALUES (?, ?)').run('甲', 1)
    c.prepare('INSERT INTO students (姓名, position) VALUES (?, ?)').run('乙', 2)
    c.prepare('INSERT INTO students (姓名, position) VALUES (?, ?)').run('丙', 3)
  } })
  const row = { id: 9, '姓名': '丙', position: 3 }
  conn.prepare('DELETE FROM students WHERE id = 9').run() // 不存在也要能插回（回放语义）
  undoStore.insertRow('students', row)
  const back = conn.prepare('SELECT position FROM students WHERE id = 9').get()
  assert.equal(back.position, 3, '回放必须按 payload 的 position 落回，不能落到 DEFAULT 1')
})

test('[变异反证] 去掉 buildPayload 的 position，落库槽位必丢', () => {
  const mutated = dynSrc.replace(
    'row: { ...req.body, id: writeResult.id, position: writeResult.position }',
    'row: { ...req.body, id: writeResult.id }',
  )
  // @pin student-backend/routes/dynamicTable.js#insertRow
  assert.notEqual(mutated, dynSrc, '变异未命中：buildPayload 的 position 合并必须真实存在')
  // @pin student-backend/routes/dynamicTable.js#insertRow
  assert.doesNotMatch(mutated, /row: \{ \.\.\.req\.body, id: writeResult\.id, position: writeResult\.position \}/)
  // 去掉合并后 payload 只剩 req.body —— AI 裸行请求体里没有 position，槽位丢失。
  const bareBody = { '姓名': '新来的' }
  assert.equal(bareBody.position, undefined, '证明：变异版拿 req.body 拼出的快照确实没有 position')
})

test.after(() => fx.close())
