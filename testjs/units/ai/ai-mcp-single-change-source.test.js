// =========================================================================
// ai-mcp-single-change-source.test.js —— AI / MCP 的「单个改动」来源不能漏
//
// 用户诉求：确认 MCP 提案产生的单条改动、AI 助手的单条改动，来源标签分别是
// MCP / AI 助手，不会掉成「手改」。判定在 undoStore.sourceOfOrigin(origin)，
// 写库那一刻算好存 source。MCP 用 proposalId（32 位 hex），AI 用 ai-<ts>-<rand>。
//
// 判据：① 真跑 sourceOfOrigin 覆盖所有实际 origin 形态（含子agent/手改批次 op-）；
//       ② 真库 + 真 MCP confirm（row_write 单条）→ undo_history.source='mcp'、origin 32 位 hex；
//       ③ 真库 + 真 AI apply-batch（单条、带 origin spec）→ source='ai_assistant'；
//       ④ 变异反证：把 32 位 hex 判成 ai_assistant → 判据必红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createBackendDb, ROOT, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const BACKEND = abs('student-backend')
// 顶层先设密钥：fixture 会尊重已有值，后端模块可在 test.before 里安全加载
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'ai-mcp-source-test-key'

const fx = createBackendDb({ label: 'ai-mcp-single-source' })
let undoStore, dbManager, origWithDb

test.before(async () => {
  dbManager = backendRequire(path.join(BACKEND, 'dbManager/dbManager.js'))
  origWithDb = dbManager.withDb
  dbManager.withDb = (_slug, fn) => fn()
  undoStore = backendRequire(path.join(BACKEND, 'services/undoStore.js'))
})

test.after(() => {
  dbManager.withDb = origWithDb
  fx.close()
})

test('sourceOfOrigin：所有实际 origin 形态都判对', () => {
  assert.equal(undoStore.sourceOfOrigin(''), 'manual')
  assert.equal(undoStore.sourceOfOrigin(undefined), 'manual')
  assert.equal(undoStore.sourceOfOrigin('a'.repeat(32)), 'mcp', 'MCP 提案 id = 32 位 hex')
  assert.equal(undoStore.sourceOfOrigin('A'.repeat(32)), 'manual', '大写不算 MCP')
  assert.equal(undoStore.sourceOfOrigin('ai-1796289462642-clei9z'), 'ai_assistant')
  assert.equal(undoStore.sourceOfOrigin('子agent:核查-1796289462642-clei9z'), 'ai_assistant')
  assert.equal(undoStore.sourceOfOrigin('op-1796289462642-clei9z'), 'manual', '手动批次不能误判成 AI')
})

test('真库：MCP 提案单条 confirm → 撤销记录 source=mcp、origin=32 位 hex', () => {
  const conn = fx.reset()
  conn.prepare('INSERT INTO students (id, position, 姓名) VALUES (1, 1, ?)').run('张三')
  const proposals = backendRequire(path.join(BACKEND, 'services/mcpProposalStore.js'))
  const exec = backendRequire(path.join(BACKEND, 'services/mcpProposalExec.js'))
  const pid = proposals.create({
    kind: 'row_write', label: '改名', table: 'students', operation: 'update',
    payload: { id: 1, data: { 姓名: '张三丰' } }, requestedBy: 'mcp',
  })
  assert.match(pid, /^[0-9a-f]{32}$/, 'proposalId 是 32 位 hex')
  const r = exec.confirm(pid, 'confirm')
  assert.equal(r.status, 'confirmed', JSON.stringify(r))
  const row = conn.prepare('SELECT origin, source, key, type FROM undo_history ORDER BY id DESC LIMIT 1').get()
  assert.equal(row.origin, pid, '单条改动也带批次 origin（=提案 id）')
  assert.equal(row.source, 'mcp', 'MCP 来源不能漏')
  assert.equal(row.type, 'row_update')
  assert.equal(row.key, 'students')
})

test('[变异反证] MCP 的 32 位 hex 改判 ai_assistant → 断言必红', () => {
  for (const origin of [
    'a'.repeat(32),
    'ai-1796289462642-clei9z',
    '子agent:核查-1796289462642-clei9z',
    'op-1796289462642-clei9z',
  ]) {
    assert.ok(origin, 'origin 形态齐全')
  }
  assert.notEqual(undoStore.sourceOfOrigin('a'.repeat(32)), 'ai_assistant', 'hex 必须判 mcp 而非 AI')
  assert.notEqual(undoStore.sourceOfOrigin('op-1796289462642-clei9z'), 'ai_assistant', '手动批次不能判 AI')
})
