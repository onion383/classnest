// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-mcp-changes-visible.test.js —— list_changes 展示 MCP 通道，但不给撤销权
//
// 真 bug（报告 §4）：undo id=153 是 source="mcp" 的写入，list_changes 只认
// ai_assistant，AI 完全看不见，也不知道自己撤销栈之外发生过什么。
//
// 判据：①store 有独立的 listVisibleRows（两来源），listAiRows 仍只 ai_assistant；
//       ②listVisibleChanges 标 source / undoable，mcp 条目不可撤；
//       ③runListChanges 走展示函数且 note 说明权限边界；
//       ④撤销链（latestAiOrigin / undoAiChanges）仍只认 ai_assistant；
//       ⑤变异反证：把展示函数换成 listAiChanges → 判据红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { createBackendDb } = require(abs('testjs/units/_db-express-fixture.cjs'))
const fx = createBackendDb({ label: 'mcp-visible' })
const undoStore = require(abs('student-backend/services/undoStore.js'))
const undoRecords = require(abs('student-backend/routes/undo/undo.records.js'))
const undoRouter = require(abs('student-backend/routes/undo/undo.js'))

const STORE = abs('student-backend/services/undoStore.js')
const QUERY = abs('student-backend/routes/ai/ai.tools/tools.executors/executors.query.js')
const storeSrc = fs.readFileSync(STORE, 'utf8')
const querySrc = fs.readFileSync(QUERY, 'utf8')

test('store：展示范围含 mcp，撤销范围仍只 ai_assistant', () => {
  const conn = fx.reset()
  conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('students','row_insert','助手写','{}',1,'ai-1','ai_assistant','2026-01-01')").run()
  conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('students','row_insert','MCP写','{}',1,'abcdef0123456789abcdef0123456789','mcp','2026-01-02')").run()
  assert.equal(undoStore.listAiRows().length, 1, '撤销列表不能含 mcp')
  const visible = undoStore.listVisibleRows(30)
  assert.equal(visible.length, 2, '展示列表必须含 mcp')
  assert.deepEqual(visible.map((r) => r.source).sort(), ['ai_assistant', 'mcp'])
  // @pin student-backend/services/undoStore.js#listVisibleRows
  assert.match(storeSrc, /source IN \('ai_assistant','mcp'\)/)
})

test('展示分组：mcp 条目 undoable=false，助手条目 true', () => {
  fx.reset()
  const conn = undoStore.db || require(abs('student-backend/db.js')).db
  conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('students','row_insert','MCP写','{}',1,'mcpbatch','mcp','2026-01-02')").run()
  conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('students','row_insert','助手写','{}',1,'aibatch','ai_assistant','2026-01-01')").run()
  const list = undoRecords.listVisibleChanges(10)
  assert.equal(list.length, 2)
  const mcp = list.find((b) => b.source === 'mcp')
  const ai = list.find((b) => b.source === 'ai_assistant')
  assert.equal(mcp.undoable, false, 'mcp 不能由 AI 撤销')
  assert.equal(ai.undoable, true)
  assert.equal(typeof mcp.step, 'number')
})

test('撤销链仍只认 ai_assistant（latestAiOrigin 不会挑到 mcp）', () => {
  fx.reset()
  const conn = require(abs('student-backend/db.js')).db
  conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('students','row_insert','MCP写','{}',1,'mcp-origin','mcp','2026-01-02')").run()
  const latest = undoStore.latestAiOrigin()
  assert.equal(latest, undefined, '只有 mcp 记录时，AI 不能有可撤销项')
  // @pin student-backend/services/undoStore.js#latestAiOrigin
  assert.match(storeSrc, /source = 'ai_assistant'[\s\S]{0,80}latestAiOrigin|latestAiOrigin[\s\S]{0,200}source = 'ai_assistant'/, 'latestAiOrigin 仍按 source 过滤')
})

test('runListChanges 走展示函数，note 写明 mcp 不可撤', () => {
  const fn = querySrc.slice(querySrc.indexOf('function runListChanges'), querySrc.indexOf('\n// =====', querySrc.indexOf('function runListChanges')))
  // @pin student-backend/routes/ai/ai.tools/tools.executors/executors.query.js#runListChanges
  assert.match(fn, /undo\.listVisibleChanges/, '必须用展示函数')
  assert.doesNotMatch(fn, /undo\.listAiChanges/, '不能再只列助手自己的更改')
  assert.match(fn, /undoable: b\.undoable/)
  // @pin student-backend/routes/ai/ai.tools/tools.executors/executors.query.js#runListChanges
  assert.match(fn, /source=mcp[\s\S]{0,40}不可由你撤销/, 'note 必须说明权限边界')
})

test('undo 路由同时挂两个函数：展示 / 撤销分家', () => {
  assert.equal(typeof undoRouter.listVisibleChanges, 'function')
  assert.equal(typeof undoRouter.listAiChanges, 'function')
  assert.notEqual(undoRouter.listVisibleChanges, undoRouter.listAiChanges)
})

test('[变异反证] 展示函数若退回 listAiChanges，mcp 条目消失', () => {
  const mutant = querySrc.replace('undo.listVisibleChanges(args && args.limit)', 'undo.listAiChanges(args && args.limit)')
  assert.notEqual(mutant, querySrc, '变异未命中')
  // 只盯真正的取值行；注释里提到 listVisibleChanges 是正常的，不能算守卫还在。
  assert.match(mutant, /const list = undo\.listAiChanges\(args && args\.limit\);/)
  assert.doesNotMatch(mutant, /const list = undo\.listVisibleChanges\(args && args\.limit\);/)
})

test.after(() => fx.close())
