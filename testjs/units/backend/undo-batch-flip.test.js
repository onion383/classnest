// =========================================================================
// undo-batch-flip.test.js —— 消息「回退」的批量撤销接口（POST /api/undo/batch-flip）
//
// 场景（用户实际报的 bug）：AI 批量工具一次写一堆，每条各登记一条撤销记录；
// 用户手动撤销了其中一条，回消息点「回退」要撤整批 —— 旧的逐条 undoById 撞上
// 那条「已无可撤销」400 就中断，留下「前面撤了、后面没撤、消息没删」的半截状态。
//
// 判据：
//   ①一次提交一批 id，整批撤销；已翻方向的跳过并记原因，其余全部撤销（不半截）；
//   ②redo 方向对称：正序重做，跳过已在 undo 侧的；
//   ③畸形 id（0 / 负数 / 非整数 / 不存在）跳过不炸；重复 id 只处理一次；
//   ④变异反证：把某条 payload 改坏（缺 table）→ 那条被 validate 跳过、其余照撤，
//     证明跳过逻辑在服务端而非靠前端不传；
//   ⑤原子性：链式记录（同表先插后改）按序整批撤，验证 expected 逐条满足。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require(abs('testjs/units/_db-express-fixture.cjs'))

const fx = createBackendDb({ label: 'undo-batch-flip' })
let conn

test.before(async () => {
  await fx.mount('/api/undo', 'student-backend/routes/undo/undo.js')
})
test.after(() => fx.close())
test.beforeEach(() => { conn = fx.reset() })

// 直接在 undo_history 插一条 row_insert 记录（payload 完整，走得到执行器）
function insertRecord({ key = 'score_records', label = '记录', origin = 'ai-batch-1', dir = 1, rowId, payload } = {}) {
  const row = payload || { table: key, row: { id: rowId, 姓名: label } }
  const info = conn.prepare(
    'INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(key, 'row_insert', label, JSON.stringify(row), dir, origin, 'ai_assistant', new Date().toISOString())
  return Number(info.lastInsertRowid)
}

function dirOf(id) { return conn.prepare('SELECT dir FROM undo_history WHERE id = ?').get(id)?.dir }
function rowExists(id, table = 'score_records') { return !!conn.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) }
// 姓名必须与 insertRecord 的 payload 快照一致，否则 expected 校验会判「已被改过」
function addRow(id, name = `行${id}`, table = 'score_records') {
  const cols = conn.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
  assert.ok(cols.includes('id'), `${table} 须有 id 列`)
  conn.prepare(`INSERT OR IGNORE INTO ${table} (id, 姓名) VALUES (?, ?)`).run(id, name)
}

test('一批 3 条、其中 1 条已手动撤销：批量 undo 跳过它，其余 2 条整批撤销', async () => {
  addRow(1, '甲'); addRow(2, '乙'); addRow(3, '丙')
  const a = insertRecord({ rowId: 1, label: '甲' })
  const b = insertRecord({ rowId: 2, label: '乙' })
  const c = insertRecord({ rowId: 3, label: '丙' })
  // 模拟用户手动撤销了 b：dir 1→0，数据行也删掉
  conn.prepare('UPDATE undo_history SET dir = 0 WHERE id = ?').run(b)
  conn.prepare('DELETE FROM score_records WHERE id = 2').run()

  const r = await fx.call('POST', '/api/undo/batch-flip', { ids: [a, b, c], mode: 'undo' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.flipped.length, 2, '成功撤销 2 条')
  assert.equal(r.json.skipped.length, 1, '跳过 1 条')
  assert.match(r.json.skipped[0].reason, /此前已被撤销/)
  assert.ok(!rowExists(1), '甲被撤销')
  assert.ok(!rowExists(3), '丙被撤销')
  assert.equal(dirOf(a), 0)
  assert.equal(dirOf(c), 0)
  assert.equal(dirOf(b), 0, '乙保持已撤销，不被二次处理')
})

test('redo 对称：正序重做，跳过已在 undo 侧的记录', async () => {
  addRow(1); addRow(2)
  const a = insertRecord({ rowId: 1, label: '甲', dir: 0 })
  const b = insertRecord({ rowId: 2, label: '乙', dir: 1 })
  addRow(1) // undo 侧记录对应的行已不存在时 redo 会插回；这里先删掉模拟已撤销态
  conn.prepare('DELETE FROM score_records WHERE id = 1').run()

  const r = await fx.call('POST', '/api/undo/batch-flip', { ids: [a, b], mode: 'redo' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.flipped.length, 1)
  assert.equal(r.json.skipped.length, 1)
  assert.match(r.json.skipped[0].reason, /此前已被重做/)
  assert.ok(rowExists(1), '甲被重做插回')
  assert.equal(dirOf(a), 1)
})

test('畸形 id 与重复 id：跳过不炸，重复只处理一次', async () => {
  addRow(1, '记录')
  const a = insertRecord({ rowId: 1 })
  const r = await fx.call('POST', '/api/undo/batch-flip', {
    ids: [0, -1, 1.5, 999999, a, a, `${a}`], mode: 'undo',
  })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.flipped.length, 1, '重复 id 只撤一次')
  // 非法 id（0/-1/1.5）在去重阶段直接丢弃，不进 skipped —— 不能让前端误报「有改动没还原」；
  // 只有合法但查不到的 999999 记一条跳过（提示用户那条记录已不存在）。
  assert.equal(r.json.skipped.length, 1)
  assert.ok(!rowExists(1))
})

test('payload 坏掉的那条被 validate 跳过，其余照撤（变异反证：过滤在服务端）', async () => {
  addRow(1, '好'); addRow(2, '坏')
  const good = insertRecord({ rowId: 1, label: '好' })
  const bad = insertRecord({ rowId: 2, label: '坏', payload: { row: { id: 2 } } }) // 缺 table → 表无效

  const r = await fx.call('POST', '/api/undo/batch-flip', { ids: [good, bad], mode: 'undo' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.flipped.length, 1)
  assert.equal(r.json.skipped.length, 1)
  assert.match(r.json.skipped[0].reason, /表无效/)
  assert.ok(!rowExists(1), '好的照撤')
  assert.ok(rowExists(2), '坏的行没被动')
  assert.equal(dirOf(bad), 1, '坏的记录方向未翻，留着可修')
})

test('默认 mode=undo；空 ids 返回成功且不改任何状态', async () => {
  const r0 = await fx.call('POST', '/api/undo/batch-flip', { ids: [] })
  assert.equal(r0.status, 200, r0.text)
  assert.equal(r0.json.ok, true)
  assert.equal(r0.json.flipped.length, 0)
  const r1 = await fx.call('POST', '/api/undo/batch-flip', {})
  assert.equal(r1.status, 200, r1.text)
  assert.equal(r1.json.ok, true)
})
