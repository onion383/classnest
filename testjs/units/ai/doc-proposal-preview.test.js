// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// doc 类写入提案预览：整块 JSON 必须展开成「字段 → 模式 → 项 → 旧值/新值」，
// 不能把 values 直接 JSON.stringify 成一坨文本（用户截图：settings {"daily":{},"big":{...}}）。
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const UTIL = abs('student-frontend/src/utils/proposalPreviewRows.js')
let mod
test.before(async () => { mod = await import(pathToFileURL(UTIL).href) })

test('[行为] 按模式分键的 settings 展开成逐项旧值→新值', () => {
  const values = { settings: { daily: {}, big: { cycle: 'week', weekday: '周三', groupType: 'big', groupCount: 3 } } }
  const before = { settings: { daily: {}, big: { weekday: '周四', groupCount: 2 } } }
  const rows = mod.buildDocPreviewRows(values, before)
  assert.ok(rows.length >= 4)
  const weekday = rows.find((r) => r.item === 'weekday')
  assert.deepEqual(weekday, { field: 'settings', mode: '大扫除', item: 'weekday', from: '周四', to: '周三' })
  const count = rows.find((r) => r.item === 'groupCount')
  assert.equal(count.from, '2')
  assert.equal(count.to, '3')
  const cycle = rows.find((r) => r.item === 'cycle')
  assert.equal(cycle.from, '空', '新增字段旧值显示空')
  assert.equal(rows.some((r) => r.mode === '日常值日'), false, '空模式不产生行')
})

test('[行为] JSON 文本与嵌套对象/数组都能展开，姓名数组不变成 [object Object]', () => {
  const rows = mod.buildDocPreviewRows({
    settings: JSON.stringify({ daily: { weekday: '周一' }, big: {} }),
    cells: { 擦黑板: ['张三', '李四'] },
    note: '普通文本',
  })
  assert.deepEqual(rows.find((r) => r.field === 'settings' && r.item === 'weekday'),
    { field: 'settings', mode: '日常值日', item: 'weekday', from: '空', to: '周一' })
  assert.equal(rows.find((r) => r.item === '擦黑板').to, '张三、李四')
  assert.equal(rows.find((r) => r.field === 'note').to, '普通文本')
  assert.equal(mod.buildDocPreviewRows(null).length, 0)
})

test('[行为] 批量提案只挑网格家族的 doc op，设置表与行式 op 不误入网格', () => {
  const gridTables = ['duty_layout', 'duty_template', 'schedule']
  const ops = [
    { action: 'doc', table: 'duty_layout', id: 1, values: { cells: { daily: {} } } },
    { action: 'doc', table: 'duty_settings', id: 1, values: { settings: { daily: {} } } },
    { action: 'add', table: 'duty_layout', data: { id: 2 } },
    { action: 'doc', table: 'schedule', id: 1, values: {} },
    null,
  ]
  const picked = mod.selectBatchGridDocOps(ops, gridTables)
  assert.deepEqual(picked.map((op) => op.table), ['duty_layout', 'schedule'])
  assert.equal(mod.selectBatchGridDocOps(null, gridTables).length, 0)
  assert.equal(mod.selectBatchGridDocOps(ops, []).length, 0, '不传网格清单时不应猜')
})

test('[行为] 提案展示把布尔字段翻成是/否，非布尔字段保持原值', () => {
  assert.equal(mod.displayProposalField('包含这一天', 1), '是')
  assert.equal(mod.displayProposalField('包含这一天', 0), '否')
  assert.equal(mod.displayProposalField('包含这一天', true), '是')
  assert.equal(mod.displayProposalField('包含这一天', '1'), '是')
  assert.equal(mod.displayProposalField('包含这一天', 'false'), '否')
  assert.equal(mod.displayProposalField('包含这一天', ''), '')
  assert.equal(mod.displayProposalField('名称', 1), 1, '普通字段不能被误转')
})

test('[接线] 提案表的新增/修改/批量/跨表/差异展示都经过布尔转译', () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/tables/AiProposalTable.vue'), 'utf8')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /displayRow\(changedFields\.value\)/, '修改行要转译')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /displayRow\(payload\.value\)/, '新增行要转译')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /displayRow\(r\)/, '批量新增行要转译')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /displayProposalField\(k, v\)/, '展示行要按字段转译')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /buildBatchOpTables\(ops, isHiddenProposalField\)/, '跨表行也按字段转译')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /fmt\(d\.from, d\.field\)/, '差异旧值要按字段转译')
})

test('[行为] 跨表 batch ops 按表拆成表格，update 读顶层 changes 而不是 data.changes', () => {
  const ops = [
    { action: 'add', table: 'score_records', data: { student_id: '125', 姓名: '陈嘉禾', 类型: '加分', 分值: 3 } },
    { action: 'add', table: 'leave_records', data: { student_id: '125', 姓名: '陈嘉禾', 类型: '事假' } },
    { action: 'update', table: 'students', id: 125, changes: { 备注: '跨表提案已跑通' } },
  ]
  const tables = mod.buildBatchOpTables(ops, (k) => k === 'student_id')
  assert.deepEqual(tables.map((t) => t.table), ['score_records', 'leave_records', 'students'])
  assert.deepEqual(tables[0].fields.map((f) => f.name), ['操作', '姓名', '类型', '分值'])
  assert.equal(tables[0].rows[0]['操作'], '新增')
  assert.deepEqual(tables[2].rows[0], { 操作: '修改', 记录: '#125', 备注: '跨表提案已跑通' })
})

test('[行为] 跨表 update/delete 展示完整旧行，改过的字段带旧→新高亮标记', () => {
  const ops = [
    {
      action: 'update', table: 'activities', id: 7,
      before: { 主题: '元旦晚会筹备', 时间: '2026-12-15', 地点: '本班教室' },
      changes: { 主题: '元旦晚会筹备（已改）' },
      diff: [{ field: '主题', from: '元旦晚会筹备', to: '元旦晚会筹备（已改）' }],
    },
    { action: 'delete', table: 'students', id: 9, before: { 姓名: '张三', 学号: '20260109' } },
  ]
  const tables = mod.buildBatchOpTables(ops)
  assert.deepEqual(tables[0].fields.map((f) => f.name), ['操作', '记录', '主题', '时间', '地点'])
  assert.deepEqual(tables[0].rows[0]['主题'], { from: '元旦晚会筹备', to: '元旦晚会筹备（已改）', changed: true })
  assert.equal(tables[0].rows[0]['时间'], '2026-12-15', '未改字段仍展示完整旧行')
  assert.equal(tables[1].rows[0]['姓名'], '张三', '删除也要展示完整旧行')
})

test('[接线] 后端跨表 update/delete 提案带 before/diff，前端展示才完整', () => {
  const backend = fs.readFileSync(abs('student-backend/routes/ai/ai.tools/tools.executors/executors.proposal.js'), 'utf8')
  const assertBackend = (s) => {
    // @pin student-backend/routes/ai/ai.tools/tools.executors/executors.proposal.js#*
    assert.match(s, /action: 'delete', table, id, before: row/, '删除提案要带旧行')
    // @pin student-backend/routes/ai/ai.tools/tools.executors/executors.proposal.js#*
    assert.match(s, /changes: cleanChanges, before: row, diff: d\.diff/, '修改提案要带旧行和 diff')
  }
  assertBackend(backend)
  const broken = backend.replace("action: 'delete', table, id, before: row", "action: 'delete', table, id")
  assert.notEqual(broken, backend, '变异未匹配：删除提案 before')
  assert.throws(() => assertBackend(broken), undefined, '摘掉旧行后判据仍绿 = 假绿')
})

test('[接线] 跨表提案按表渲染 DynamicTable，不再用动作摘要列表', () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/tables/AiProposalTable.vue'), 'utf8')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /buildBatchOpTables\(ops, isHiddenProposalField\)/, '跨表 op 必须转成按表行式数据')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /<div v-for="g in batchOpTables"/, '每张表一个卡片')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /:fields="g\.fields"/, '每组渲染通用行状表格')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.equal((src.match(/<template #batchDiffCell=/g) || []).length, 2,
    '跨表表组和批量修改表都要挂 batchDiffCell 插槽，漏一个就会把 diff 对象渲染成 JSON')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.doesNotMatch(src, /function _opItem\(/, '旧的截断摘要函数必须移除')
})

test('[行为] 批量修改 diff 转成行式表格，布尔字段也转成是/否并带高亮标记', () => {
  const { columns, rows } = mod.buildBatchUpdateTable([
    { id: 4, diff: [{ field: '名称', from: 'AI 提案测试-倒计时', to: 'AI 提案测试-倒计时（已改）' }] },
    { id: 5, diff: [{ field: '截止日', from: '2027-02-10', to: '2027-02-15' }] },
    { id: 6, diff: [{ field: '包含这一天', from: 0, to: 1 }] },
  ])
  assert.deepEqual(columns, ['名称', '截止日', '包含这一天'])
  assert.deepEqual(rows.map((r) => r.id), [4, 5, 6])
  assert.deepEqual(rows[0].cells['名称'], {
    from: 'AI 提案测试-倒计时', to: 'AI 提案测试-倒计时（已改）', changed: true,
  })
  assert.deepEqual(rows[2].cells['包含这一天'], { from: '否', to: '是', changed: true })
  assert.equal(rows[0].cells['截止日'], undefined, '未变更的单元格不填旧→新')
})

test('[接线] 批量修改用行式表格，变更单元格划线并高亮', () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/tables/AiProposalTable.vue'), 'utf8')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /buildBatchUpdateTable\(batchUpdateDiffs\.value\)/, '必须走行式表格纯函数')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /slot: 'batchDiffCell'/, '变更列必须挂 DynamicTable 具名插槽')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /<template #batchDiffCell="\{ value \}">/, '单元格渲染必须复用通用表格插槽')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /value && typeof value === 'object' && value\.changed/, '只有变更单元格才显示旧→新')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /class="text-text-muted line-through"/, '旧值必须划掉')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /bg-warning\/10 ring-1 ring-warning\/30/, '变更单元格必须高亮')
})

test('[接线] 提案表用纯函数展开整块值，不再整块字符串化', () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/tables/AiProposalTable.vue'), 'utf8')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /buildDocPreviewRows\(jsonValues\.value, jsonBefore\.value\)/, '整块写入必须走展开函数')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /v-for="\(r, ri\) in docRows"/, '模板按展开后的行渲染')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.doesNotMatch(src, /\{\{ preview\(v\) \}\}/, '不能再把 values 整块当成字符串输出')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /selectBatchGridDocOps\(props\.proposal\.ops \|\| \[\], GRID_TABLES\)/, '批量提案必须用纯函数挑网格 op')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /<AiGridPreview :table="op\.table" :override="op\.values"/, '批量里的网格 op 必须交给网格预览')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /\.filter\(\(op\) => !gridOps\.has\(op\)\)/, '网格 op 不能再在摘要列表里重复输出')
})

test('[变异反证] 去掉模式判定后 settings 会被当成普通对象，判据必须能发现', async () => {
  const src = fs.readFileSync(UTIL, 'utf8')
  const broken = src.replace("(v.daily != null || v.big != null)", 'false')
  assert.notEqual(broken, src, '变异未匹配：模式 map 判定')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-preview-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    const values = { settings: { daily: {}, big: { weekday: '周三' } } }
    const good = mod.buildDocPreviewRows(values)
    const mutant = bad.buildDocPreviewRows(values)
    assert.notDeepEqual(mutant, good)
    assert.equal(mutant[0].mode, '', '变异体把 daily/big 当成普通字段名')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('[变异反证] 批量网格 op 判定摘掉 action 条件后必须红', async () => {
  const src = fs.readFileSync(UTIL, 'utf8')
  const broken = src.replace("!!op && op.action === 'doc' && set.has(op.table)", '!!op && set.has(op.table)')
  assert.notEqual(broken, src, '变异未匹配：批量 op 的 doc 判定')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-grid-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    const ops = [{ action: 'add', table: 'duty_layout', values: { cells: {} } }]
    assert.equal(mod.selectBatchGridDocOps(ops, ['duty_layout']).length, 0)
    assert.equal(bad.selectBatchGridDocOps(ops, ['duty_layout']).length, 1,
      '摘掉 action=doc 判据后行式 op 也进了网格，测试必须红')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('[变异反证] 摘掉布尔字段清单后 1 不再翻成是，判据必须红', async () => {
  const src = fs.readFileSync(UTIL, 'utf8')
  const broken = src.replace("new Set(['包含这一天'])", 'new Set([])')
  assert.notEqual(broken, src, '变异未匹配：布尔字段清单')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bool-field-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    assert.equal(mod.displayProposalField('包含这一天', 1), '是')
    assert.equal(bad.displayProposalField('包含这一天', 1), 1,
      '摘掉布尔字段后仍显示原始 1，测试必须红')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('[变异反证] 摘掉批量修改列并集后行式表格少列，判据必须红', async () => {
  const src = fs.readFileSync(UTIL, 'utf8')
  const broken = src.replace('if (!columns.includes(d.field)) columns.push(d.field)', '')
  assert.notEqual(broken, src, '变异未匹配：批量修改列并集')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-table-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    const diffs = [{ id: 4, diff: [{ field: '名称', from: 'A', to: 'B' }] }]
    assert.deepEqual(mod.buildBatchUpdateTable(diffs).columns, ['名称'])
    assert.deepEqual(bad.buildBatchUpdateTable(diffs).columns, [],
      '摘掉列并集后表格没有列，测试必须红')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('[接线+变异反证] 提案表用 fit-content 自适应高度，不写死行高也不传 0', () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/tables/AiProposalTable.vue'), 'utf8')
  const assertHeights = (s) => {
    // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
    assert.equal((s.match(/^\s+fit-content$/gm) || []).length, 3, '跨表/批量修改/新增三张表都要自适应内容高度')
    // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
    assert.doesNotMatch(s, /:max-height="0"/, 'DynamicTable 传 0 会把容器压成 0px')
    // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
    assert.doesNotMatch(s, /rows\.length \* \d+/, '不许按行数写死表格高度')
  }
  assertHeights(src)
  const broken = src.replace('fit-content', '')
  assert.notEqual(broken, src, '变异未匹配：fit-content')
  assert.throws(() => assertHeights(broken), undefined, '摘掉自适应高度后判据仍绿 = 假绿')
})

test('[变异反证] 跨表行只取新值不取旧行时，完整展示判据必须红', async () => {
  const src = fs.readFileSync(UTIL, 'utf8')
  const broken = src.replace('for (const source of [before, values])', 'for (const source of [values])')
  assert.notEqual(broken, src, '变异未匹配：旧行并集')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-full-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    const ops = [{ action: 'update', table: 'activities', id: 7, before: { 时间: '2026-12-15' }, changes: { 主题: '元旦' } }]
    assert.ok(mod.buildBatchOpTables(ops)[0].fields.some((f) => f.name === '时间'))
    assert.equal(bad.buildBatchOpTables(ops)[0].fields.some((f) => f.name === '时间'), false,
      '丢掉旧行后未改字段消失，测试必须红')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('[变异反证] 跨表 update 改回读 data.changes 后必须红', async () => {
  const src = fs.readFileSync(UTIL, 'utf8')
  const broken = src.replace('op.changes || (op.data && op.data.changes) || {}', '(op.data && op.data.changes) || {}')
  assert.notEqual(broken, src, '变异未匹配：update 顶层 changes')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-op-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    const ops = [{ action: 'update', table: 'students', id: 125, changes: { 备注: '跨表提案已跑通' } }]
    assert.equal(mod.buildBatchOpTables(ops)[0].rows[0]['备注'], '跨表提案已跑通')
    assert.equal(bad.buildBatchOpTables(ops)[0].rows[0]['备注'], undefined,
      '改回旧读法后 update 行丢字段，测试必须红')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
