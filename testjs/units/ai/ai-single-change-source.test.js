// =========================================================================
// ai-single-change-source.test.js —— AI 助手单条写入的撤销来源
//
// 真跑 apply-batch 单条（带 origin spec）→ undo_history.source='ai_assistant'。
// 与 ai-exec-undo-origin 的静态判据互补：这里验「带对了 origin 之后，后端确实落对来源」。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'ai-single-source' })
let base

test.before(async () => {
  base = await fx.mount('/api/ai', 'student-backend/routes/ai/ai.dataRoutes.js')
})
test.after(() => fx.close())

test('真库：AI apply-batch 单条带 origin → source=ai_assistant', async () => {
  const conn = fx.reset()
  conn.prepare('INSERT INTO students (id, position, 姓名) VALUES (1, 1, ?)').run('张三')
  const origin = 'ai-1796289462642-clei9z'
  const res = await fetch(base + '/apply-batch', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ops: [{ action: 'update', table: 'students', id: 1, changes: { 姓名: '李四' } }],
      _undoSpecs: [{ key: 'students', type: 'row_update', label: '改名', payload: {}, origin }],
    }),
  })
  assert.equal(res.status, 200)
  const row = conn.prepare('SELECT origin, source, type FROM undo_history ORDER BY id DESC LIMIT 1').get()
  assert.equal(row.origin, origin, '单条也带 origin')
  assert.equal(row.source, 'ai_assistant', 'AI 来源不能漏')
  assert.equal(row.type, 'row_update')
})

test('真库：不带 origin 的改动 → source=manual（对照）', async () => {
  const conn = fx.reset()
  conn.prepare('INSERT INTO students (id, position, 姓名) VALUES (1, 1, ?)').run('张三')
  const res = await fetch(base + '/apply-batch', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ops: [{ action: 'update', table: 'students', id: 1, changes: { 姓名: '王五' } }],
      _undoSpecs: [{ key: 'students', type: 'row_update', label: '改名', payload: {} }],
    }),
  })
  assert.equal(res.status, 200)
  const row = conn.prepare('SELECT source FROM undo_history ORDER BY id DESC LIMIT 1').get()
  assert.equal(row.source, 'manual')
})
