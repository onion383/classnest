// =========================================================================
// mcp-proposal-undo.test.js —— 已执行提案的撤销 / 重做
//
// 背景：提案执行（含「自动执行提案」）会改真实数据。原界面「已处理」只有状态徽标，
// 想撤回必须去「设置 → 更改审查」按来源筛一遍再找那一批 ——「是哪个提案改的」只有
// 提案弹窗知道，能撤回的入口却在别处。
//
// 判据：
//   ① 真库 + 真 confirm（update）→ undoOriginBatch(proposalId) 把值退回执行前；
//   ② redoOriginBatch 再把值改回执行后（撤销可重做，不是单向丢失）；
//   ③ 一条批量提案（2 条操作）→ 一次撤销两条都退（origin 整批语义）；
//   ④ 删除提案 → 撤销后整行恢复（row_delete 的整行快照）；
//   ⑤ 已撤销后再撤一次 → count 0 且不报错（dir 已翻，重复操作不产生副作用）；
//   ⑥ 接线旁证：撤销入口只在 confirmed、走 /api/undo/origin/<id>/undo|redo、不新增提案状态。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const BACKEND = abs('student-backend')
const DIALOG = abs('student-frontend/src/components/data-manage/McpProposalsDialog.vue')
const DIALOG_SRC = fs.readFileSync(DIALOG, 'utf8')

process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'mcp-proposal-undo-test-key'

const fx = createBackendDb({ label: 'mcp-proposal-undo' })
let dbManager, origWithDb, proposals, exec, batch

test.before(async () => {
  dbManager = backendRequire(path.join(BACKEND, 'dbManager/dbManager.js'))
  origWithDb = dbManager.withDb
  dbManager.withDb = (_slug, fn) => fn()
  proposals = backendRequire(path.join(BACKEND, 'services/mcpProposalStore.js'))
  exec = backendRequire(path.join(BACKEND, 'services/mcpProposalExec.js'))
  batch = backendRequire(path.join(BACKEND, 'routes/undo/undo.records.js'))
  // 挂真路由：MCP-001 的修复点是「列表要不要下发撤销方向」，只测服务层抓不到
  const express = backendRequire('express')
  const wrapped = express.Router()
  wrapped.use((req, _res, next) => { req.user = { dbSlug: 'class-a' }; next() })
  wrapped.use(backendRequire(path.join(BACKEND, 'routes/ai/mcp/mcp.routes.js')))
  await fx.mount('/api/mcp', wrapped)
})

test.after(() => {
  dbManager.withDb = origWithDb
  fx.close()
})

// 每次都从干净库开始：只在测试内部造行，不依赖 fixture 的种子数据
function freshRow(name = '张三') {
  const conn = fx.reset()
  conn.prepare('INSERT INTO students (id, position, 姓名) VALUES (1, 1, ?)').run(name)
  return conn
}

function nameOf(conn) {
  const r = conn.prepare('SELECT 姓名 FROM students WHERE id = 1').get()
  return r ? r.姓名 : null
}

test('单条提案：执行 → 撤销回原值 → 重做回新值', async () => {
  const conn = freshRow('张三')
  const pid = proposals.create({
    kind: 'row_write', label: '改名', table: 'students', operation: 'update',
    payload: { id: 1, data: { 姓名: '张三丰' } }, requestedBy: 'mcp',
  })
  const r = exec.confirm(pid, 'confirm')
  assert.equal(r.status, 'confirmed', JSON.stringify(r))
  assert.equal(nameOf(conn), '张三丰', '执行后应已是新值')

  const un = await batch.undoOriginBatch(pid)
  assert.equal(un.ok, true, JSON.stringify(un))
  assert.equal(un.count, 1, '一次撤销应退 1 条记录')
  assert.equal(nameOf(conn), '张三', '撤销后必须退回执行前')

  const re = await batch.redoOriginBatch(pid)
  assert.equal(re.ok, true, JSON.stringify(re))
  assert.equal(nameOf(conn), '张三丰', '重做后应恢复执行结果')
})

test('批量提案：一次撤销整批（origin = proposalId 的批次语义）', async () => {
  const conn = fx.reset()
  conn.prepare('INSERT INTO students (id, position, 姓名) VALUES (1, 1, ?)').run('甲')
  conn.prepare('INSERT INTO students (id, position, 姓名) VALUES (2, 2, ?)').run('乙')
  const pid = proposals.create({
    kind: 'row_batch', label: '批量改名', table: 'students', operation: 'batch',
    payload: {
      ops: [
        { table: 'students', operation: 'update', id: 1, data: { 姓名: '甲改' } },
        { table: 'students', operation: 'update', id: 2, data: { 姓名: '乙改' } },
      ],
    },
    requestedBy: 'mcp',
  })
  assert.equal(exec.confirm(pid, 'confirm').status, 'confirmed')
  assert.deepEqual(
    conn.prepare('SELECT 姓名 FROM students ORDER BY id').all().map((x) => x.姓名),
    ['甲改', '乙改'],
  )

  const un = await batch.undoOriginBatch(pid)
  assert.equal(un.count, 2, '整批 2 条要一起退回去')
  assert.deepEqual(
    conn.prepare('SELECT 姓名 FROM students ORDER BY id').all().map((x) => x.姓名),
    ['甲', '乙'],
    '一次撤销必须覆盖整批，不能只退一条',
  )
})

test('删除提案：撤销后整行恢复（而不是留下空档）', async () => {
  const conn = freshRow('李四')
  const pid = proposals.create({
    kind: 'row_write', label: '删行', table: 'students', operation: 'delete',
    payload: { id: 1 }, requestedBy: 'mcp',
  })
  assert.equal(exec.confirm(pid, 'confirm').status, 'confirmed')
  assert.equal(nameOf(conn), null, '执行后行应被删除')

  const un = await batch.undoOriginBatch(pid)
  assert.equal(un.ok, true, JSON.stringify(un))
  assert.equal(nameOf(conn), '李四', '撤销删除要恢复整行（含未展示的列）')
})

test('已撤销后再撤一次：count 0，且不重复改动数据', async () => {
  const conn = freshRow('王五')
  const pid = proposals.create({
    kind: 'row_write', label: '改名', table: 'students', operation: 'update',
    payload: { id: 1, data: { 姓名: '王五改' } }, requestedBy: 'mcp',
  })
  exec.confirm(pid, 'confirm')
  await batch.undoOriginBatch(pid)
  assert.equal(nameOf(conn), '王五')

  const again = await batch.undoOriginBatch(pid)
  assert.equal(again.ok, true, '已无记录不是错误，界面据此提示即可')
  assert.equal(again.count, 0, '第二次撤销不应再退任何记录')
  assert.equal(nameOf(conn), '王五', '重复撤销不能把数据改成不确定状态')
})

// 2026-12-11 审查 MCP-001：撤销方向必须由后端下发。
// 只存在前端会话 Set 里的话，重开窗口后已回退的批次重新显示「已执行」，
// 再点撤销后端返回 count=0，前端却提示「已撤销 0 处改动」。
test('后端下发撤销方向：撤销后 undone=true，重做后 false（MCP-001）', async () => {
  freshRow('赵六')
  const pid = proposals.create({
    kind: 'row_write', label: '改名', table: 'students', operation: 'update',
    payload: { id: 1, data: { 姓名: '赵六改' } }, requestedBy: 'mcp',
  })
  exec.confirm(pid, 'confirm')
  const rowOf = async () => {
    const r = await fx.call('GET', '/proposals?status=done')
    assert.equal(r.status, 200, r.text)
    const hit = (r.json.proposals || []).find((x) => x.proposal_id === pid)
    assert.ok(hit, '已处理列表里应当有这条提案')
    return hit
  }

  assert.equal((await rowOf()).undone, false, '刚执行完应是「可撤销」')
  await batch.undoOriginBatch(pid)
  assert.equal((await rowOf()).undone, true,
    '已回退的批次必须带 undone=true —— 否则重开窗口后界面显示成「已执行」，与库里方向相反')
  await batch.redoOriginBatch(pid)
  assert.equal((await rowOf()).undone, false, '重做后应回到「可撤销」')
})

// ---------- 前端真函数体：方向同步与「0 处改动」不报成功 ----------
function buildToggle({ flipped = [], batchCount = 0, postError = null } = {}) {
  const notices = []
  const calls = { loadDone: 0, changed: 0 }
  const flippedIds = { value: new Set(flipped) }
  const fn = new Function('flippedIds', 'undoingId', 'axios', 'notify', 'loadDone', 'emit',
    `${extractFunctionDecl(DIALOG_SRC, 'toggleUndo')}\nreturn toggleUndo;`)(
    flippedIds,
    { value: '' },
    { post: async () => { if (postError) throw postError; return { data: { ok: true, batch: batchCount } } } },
    {
      success: (m) => notices.push(['ok', m]),
      error: (m) => notices.push(['err', m]),
      info: (m) => notices.push(['info', m]),
    },
    async () => { calls.loadDone += 1 },
    () => { calls.changed += 1 },
  )
  return { fn, notices, calls, flippedIds }
}

test('前端：后端没有该方向的记录时提示「不在可撤销状态」，不报成功（MCP-001）', async () => {
  const t = buildToggle({ batchCount: 0 })
  await t.fn({ proposal_id: 'p1' })
  assert.deepEqual(t.notices, [['info', '这批改动已经不在可撤销状态']],
    'count=0 是空转，不能报「已撤销 0 处改动」')
  assert.equal(t.calls.loadDone, 1, '要重拉列表，把界面拉回后端真实方向')
  assert.equal(t.calls.changed, 0, '数据没有变化，不该通知外层刷新')
  assert.equal(t.flippedIds.value.has('p1'), false, '空转不能翻转本地标记')
})

test('前端：正常撤销报条数并翻转标记', async () => {
  const t = buildToggle({ batchCount: 3 })
  await t.fn({ proposal_id: 'p1' })
  assert.deepEqual(t.notices, [['ok', '已撤销 3 处改动']])
  assert.equal(t.flippedIds.value.has('p1'), true)
  assert.equal(t.calls.changed, 1, '数据真的变了，要通知外层刷新')
  assert.equal(t.calls.loadDone, 0, '成功路径不必重拉列表')
})

test('前端：刷新列表时以后端 undone 重建方向（清掉会话内的旧标记）', () => {
  const flippedIds = { value: new Set(['stale']) }
  const done = { value: [{ proposal_id: 'a', undone: true }, { proposal_id: 'b' }, { proposal_id: 'c', undone: false }] }
  new Function('flippedIds', 'done', `${extractFunctionDecl(DIALOG_SRC, 'syncFlippedFromDone')}\nreturn syncFlippedFromDone;`)(
    flippedIds, done)()
  assert.deepEqual([...flippedIds.value], ['a'],
    '方向要与后端一致：会话里的旧标记不能留下，未回退的也不能被误标')
})

test('接线旁证：撤销入口只给 confirmed，走 origin 接口且撤销/重做两分支', () => {
  const src = DIALOG_SRC
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#toggleUndo
  assert.match(src, /v-if="p\.status === 'confirmed'"[^>]*@click="toggleUndo\(p\)"/s,
    '撤销按钮必须只在已执行行出现（失败已回滚、拒绝与过期没动数据，给了会误导）')
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#toggleUndo
  assert.match(src, /\/api\/undo\/origin\/\$\{encodeURIComponent\(id\)\}\/\$\{wasFlipped \? 'redo' : 'undo'\}/,
    '必须复用按 origin 整批撤销/重做接口，不另建一套撤销逻辑')
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  assert.ok(!/'canceled'/.test(src), '不为撤销新增提案状态：提案确实执行过，改状态等于篡改历史')
  // 玻璃主题给「所有 button」加了 1px 描边 + 荧光描边环（特异性 0,2,1，普通类压不住）：
  // 行内 11px 的文字按钮不显式收掉，会被包成一颗带光晕的胶囊，和状态徽标挤成一团。
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  assert.match(src, /class="prop-undo[\s\S]*?\.prop-undo \{\s*border: none !important;/,
    '撤销按钮要带 prop-undo，且该规则必须显式 border:none !important / 去掉 ::before 荧光环')
})
