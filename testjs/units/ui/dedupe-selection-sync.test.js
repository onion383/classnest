// =========================================================================
// dedupe-selection-sync.test.js —— 去重弹窗「已选 N 行」必须和复选框勾选态一致
//
// 去重弹窗自己维护 selectedRowKeys 用于计数 / 删除，勾选态交给内嵌 DynamicTable。
// 原来 syncTableSelection 直接给组件实例赋 `table.selectedRowKeys = ...`：
// 但 defineExpose 没暴露这个属性，赋值写不进组件内部的 ref → 计数显示 50 行、
// 复选框一个没勾。修法：暴露显式方法 setSelection(keys) 写入内部 ref，
// 弹窗改为调用方法（与 beginRowsAnimWindow 的调用惯例一致）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const DT = abs('student-frontend/src/components/tables/DynamicTable/DynamicTable.vue')
const DEDUP = abs('student-frontend/src/components/dialogs/DeduplicateDialog.vue')

const read = (p) => fs.readFileSync(p, 'utf8')
const fnBody = (src, name) => extractFunctionInner(src, name)

function exposeBlock(src) {
  const at = src.indexOf('defineExpose({')
  assert.ok(at >= 0, 'DynamicTable 缺少 defineExpose')
  const open = src.indexOf('{', at)
  const close = src.indexOf('})', open)
  return src.slice(open, close + 2)
}

function dupTableTag(src) {
  const at = src.indexOf('<DynamicTable')
  assert.ok(at >= 0, '去重弹窗里找不到 DynamicTable')
  const end = src.indexOf('/>', at)
  assert.ok(end > at, 'DynamicTable 标签未闭合')
  return src.slice(at, end + 2)
}

function assertWired(dt, dedup) {
  // 去重弹窗是「只读审视」态：行顺序是分组结果，拖动无意义（@moveRow 空函数），
  // 新增行不参与分组——两个开关都必须挂上。
  const tag = dupTableTag(dedup)
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#syncTableSelection
  assert.match(tag, /\bhideMoveButtons\b/, '行拖柄必须关掉')
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#syncTableSelection
  assert.match(tag, /\bhideAddRow\b/, '底部「点击添加一行」必须关掉')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#setSelection
  assert.match(dt, /function setSelection\(keys\)/, 'DynamicTable 缺少 setSelection 方法')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#setSelection
  assert.match(dt, /ctx\.selectedRowKeys\.value = \[\.\.\.keys\]/, 'setSelection 必须写入内部 ref')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#defineExpose
  assert.match(exposeBlock(dt), /setSelection/, 'setSelection 必须经 defineExpose 暴露')
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#syncTableSelection
  assert.match(dedup, /table\.setSelection\(\[\.\.\.selectedRowKeys\.value\]\)/,
    'syncTableSelection 必须调用暴露方法')
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#syncTableSelection
  assert.doesNotMatch(dedup, /table\.selectedRowKeys\s*=/, '不得再裸赋值组件实例属性')
}

test('[静态] 去重弹窗经 setSelection 暴露方法同步勾选态', () => {
  assertWired(read(DT), read(DEDUP))
})

test('[行为] setSelection 写入选择态；syncTableSelection 只经暴露方法', () => {
  const dt = read(DT)
  const dedup = read(DEDUP)

  const setSel = new Function('ctx', 'keys', fnBody(dt, 'setSelection'))
  const ctx = { selectedRowKeys: { value: [] } }
  setSel(ctx, [1, 2, 3])
  assert.deepEqual(ctx.selectedRowKeys.value, [1, 2, 3], 'setSelection 必须写入传入的 keys')
  setSel(ctx, [9])
  assert.deepEqual(ctx.selectedRowKeys.value, [9], '再次调用必须覆盖旧选择态')

  const sync = new Function('dupTable', 'selectedRowKeys', fnBody(dedup, 'syncTableSelection'))
  let called = null
  const table = { setSelection(k) { called = k } }
  sync({ value: table }, { value: [4, 5] })
  assert.deepEqual(called, [4, 5], 'syncTableSelection 必须调用暴露方法')
  assert.equal(Object.prototype.hasOwnProperty.call(table, 'selectedRowKeys'), false,
    'syncTableSelection 不得裸赋值组件实例属性')
})

test('[变异反证] 摘掉暴露 / 改回裸赋值后守卫必须红', () => {
  const dt = read(DT)
  const dedup = read(DEDUP)
  const norm = (s) => s.replace(/\r\n/g, '\n')

  const noExpose = norm(dt).replace(/^  setSelection,\r?\n/m, '')
  assert.notEqual(noExpose, norm(dt), '变异未匹配：defineExpose 没暴露 setSelection')
  assert.throws(() => assertWired(noExpose, dedup), undefined, '摘掉暴露后判据仍绿 = 假绿')

  const badAssign = norm(dedup).replace(
    'table.setSelection([...selectedRowKeys.value])',
    'table.selectedRowKeys = [...selectedRowKeys.value]'
  )
  assert.notEqual(badAssign, norm(dedup), '变异未匹配：syncTableSelection 写法变了')
  assert.throws(() => assertWired(dt, badAssign), undefined, '改回裸赋值后判据仍绿 = 假绿')

  for (const prop of ['hideMoveButtons', 'hideAddRow']) {
    const tag = dupTableTag(dedup)
    const off = dedup.replace(tag, tag.replace(new RegExp(`\\s+${prop}\\b`), ''))
    assert.notEqual(off, dedup, `变异未匹配：${prop}`)
    assert.throws(() => assertWired(dt, off), undefined, `摘掉 ${prop} 后判据仍绿 = 假绿`)
  }
})

// ===========================================================================
// 整组全删 + 删除前确认：
// 旧逻辑在 onSelectionChangeFromTable 里强行删掉每组第一行（「自动保留至少一行」），
// 用户勾了整组也删不掉。新需求：允许勾整组，但点删除时弹确认框提醒数据丢失风险。
// ===========================================================================

const SEL_ARGS = ['keys', 'groupedRows', 'updatingFromTable', 'selectedRowKeys', 'nextTick', 'syncTableSelection']
const runSelection = (src) => new Function(SEL_ARGS, fnBody(src, 'onSelectionChangeFromTable'))
const GROUP = { value: [[{ id: 1 }, { id: 2 }]] }   // 一组两条，两条都勾 = 整组全选

// 选择回调：整组 [1,2] 全勾后必须原样保留，不得踢掉首行
function assertGroupKept(src) {
  const picked = { value: [] }
  runSelection(src)([1, 2], GROUP, { value: false }, picked, (fn) => fn(), () => {})
  assert.deepEqual(picked.value, [1, 2], '整组勾选必须两个都保留')
}

// 删除确认：有整组被全选时先弹确认、不 emit；确认路径（confirmDeleteConfirmed）才 emit
function assertConfirmBeforeDelete(src) {
  const runDel = new Function('deletableIds', 'selectedRowKeys', 'askFullDelete', 'emit', 'fullGroupSelected',
    fnBody(src, 'confirmDelete'))
  const sel = { value: [1, 2] }
  const ask = { value: false }
  const all = { value: [1, 2] }
  let emitted = null
  let fullGroup = true
  runDel(all, sel, ask, (_event, ids) => { emitted = ids }, () => fullGroup)
  assert.equal(ask.value, true, '整组全选点删除必须先弹确认')
  assert.equal(emitted, null, '确认前不得直接删')

  // 非整组（只勾了首行）应直接删、不弹确认
  fullGroup = false
  const ask2 = { value: false }
  let emitted2 = null
  runDel(all, { value: [1] }, ask2, (_event, ids) => { emitted2 = ids }, () => fullGroup)
  assert.equal(ask2.value, false, '非整组勾选不该弹确认')
  assert.deepEqual(emitted2, [1], '非整组勾选直接删')
}

test('[静态] 整组删除有确认弹窗、回调不强制留首行', () => {
  const src = read(DEDUP)
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#confirmDelete
  assert.match(src, /<ConfirmDialog[\s\S]*?askFullDelete/, '缺少整组删除确认弹窗')
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#confirmDelete
  assert.match(src, /一组中的所有数据/, '确认文案必须点明整组全删的风险')
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#onSelectionChangeFromTable
  assert.doesNotMatch(fnBody(src, 'onSelectionChangeFromTable'), /finalKeys\.delete\(group\[0\]\.id\)/,
    '回调里不得再强行删掉每组首行')
})

test('[行为] 整组勾选被保留；整组删除先确认不直接删', () => {
  const src = read(DEDUP)
  assertGroupKept(src)
  assertConfirmBeforeDelete(src)
})

test('[变异反证] 恢复强制留首行 / 跳过确认后守卫必须红', () => {
  const src = read(DEDUP)
  const norm = (s) => s.replace(/\r\n/g, '\n')

  // 整段函数体换回旧版（踢首行）：assertGroupKept 必须红
  const kickBody = `
  if (updatingFromTable.value) return;
  const validKeys = keys.filter(k => !String(k).startsWith('sep_'));
  const finalKeys = new Set(validKeys);
  for (const group of groupedRows.value) {
    const groupIds = group.map(r => r.id);
    const selectedInGroup = groupIds.filter(id => finalKeys.has(id));
    if (selectedInGroup.length === group.length) finalKeys.delete(group[0].id);
  }
  const newSelected = Array.from(finalKeys);
  if (JSON.stringify(newSelected) !== JSON.stringify(selectedRowKeys.value)) {
    updatingFromTable.value = true;
    selectedRowKeys.value = newSelected;
    nextTick(() => { syncTableSelection(); updatingFromTable.value = false; });
  }`
  const withKick = norm(src).replace(new RegExp(`function onSelectionChangeFromTable\\(\\{ keys \\}\\) \\{[\\s\\S]*?\\n\\}`),
    `function onSelectionChangeFromTable({ keys }) {${kickBody}\n}`)
  assert.notEqual(withKick, norm(src), '变异未匹配：选择回调')
  assert.throws(() => assertGroupKept(withKick), undefined, '恢复踢首行后判据仍绿 = 假绿')

  // 去掉确认分支（直接 emit）：assertConfirmBeforeDelete 必须红
  const noConfirmBody = `
  const deletable = new Set(deletableIds.value);
  const idsToDelete = selectedRowKeys.value.filter(id => deletable.has(id));
  if (idsToDelete.length === 0) return;
  emit('delete-rows', idsToDelete);`
  const direct = norm(src).replace(new RegExp(`function confirmDelete\\(\\) \\{[\\s\\S]*?\\n\\}`),
    `function confirmDelete() {${noConfirmBody}\n}`)
  assert.notEqual(direct, norm(src), '变异未匹配：confirmDelete')
  assert.throws(() => assertConfirmBeforeDelete(direct), undefined, '跳过确认后判据仍绿 = 假绿')
})

// ===========================================================================
// 「全选可删除行」一键去重按钮必须保留：只选每组第 2 行起（首行保留）。
// 与「手动勾整组全删（弹确认）」是两条独立路径，不能相互吃掉。
// ===========================================================================

// 行为：真跑 toggleAllSelect，全选时只能选中重复项（每组第 2 行起），不含首行
function assertQuickDedupeSelectsDuplicatesOnly(src) {
  const runToggle = new Function(
    'isAllSelected', 'selectedRowKeys', 'duplicateIds', 'deletableIds', 'syncTableSelection',
    fnBody(src, 'toggleAllSelect'))
  const picked = { value: [] }
  runToggle({ value: false }, picked, { value: [2] }, { value: [1, 2] }, () => {})
  assert.deepEqual(picked.value, [2], '一键去重只能选中每组第 2 行起（首行保留）')
}

test('[静态] 一键去重按钮文案与 duplicateIds 定义都在', () => {
  const src = read(DEDUP)
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#toggleAllSelect
  assert.match(src, /'全选可删除行'/, '一键删除每组重复项的按钮文案必须保留')
  // @pin student-frontend/src/components/dialogs/DeduplicateDialog.vue#toggleAllSelect
  assert.match(src, /const duplicateIds = computed\(\(\) => \{[\s\S]*?for \(let i = 1; i < group\.length; i\+\+\)/,
    'duplicateIds 必须从每组第 2 行起（保留首行）')
})

test('[行为] 一键去重只选重复项；手动整组全删仍独立保留', () => {
  const src = read(DEDUP)
  assertQuickDedupeSelectsDuplicatesOnly(src)
  assertGroupKept(src)
  assertConfirmBeforeDelete(src)
})

test('[变异反证] 一键按钮改成全选所有行 / 恢复强制留首行后守卫必须红', () => {
  const src = read(DEDUP)
  const norm = (s) => s.replace(/\r\n/g, '\n')

  // 把 toggleAllSelect 里的 duplicateIds 换成 deletableIds（全选所有行）→ 行为断言红
  const allRows = norm(src).replace(
    'selectedRowKeys.value = [...duplicateIds.value];',
    'selectedRowKeys.value = [...deletableIds.value];'
  )
  assert.notEqual(allRows, norm(src), '变异未匹配：toggleAllSelect 全选目标')
  assert.throws(() => assertQuickDedupeSelectsDuplicatesOnly(allRows), undefined,
    '一键按钮改成全选所有行后判据仍绿 = 假绿')

  // 按钮文案改回去 → 静态断言红
  const renamed = norm(src).replace("'全选可删除行'", "'全选'")
  assert.notEqual(renamed, norm(src), '变异未匹配：按钮文案')
  assert.throws(() => {
    assert.match(renamed, /'全选可删除行'/, '一键删除每组重复项的按钮文案必须保留')
  }, undefined, '按钮文案被改掉后判据仍绿 = 假绿')

  // 恢复强制留首行 → assertGroupKept 红
  const kickBody = `
  if (updatingFromTable.value) return;
  const validKeys = keys.filter(k => !String(k).startsWith('sep_'));
  const finalKeys = new Set(validKeys);
  for (const group of groupedRows.value) {
    const groupIds = group.map(r => r.id);
    const selectedInGroup = groupIds.filter(id => finalKeys.has(id));
    if (selectedInGroup.length === group.length) finalKeys.delete(group[0].id);
  }
  const newSelected = Array.from(finalKeys);
  if (JSON.stringify(newSelected) !== JSON.stringify(selectedRowKeys.value)) {
    updatingFromTable.value = true;
    selectedRowKeys.value = newSelected;
    nextTick(() => { syncTableSelection(); updatingFromTable.value = false; });
  }`
  const withKick = norm(src).replace(new RegExp(`function onSelectionChangeFromTable\\(\\{ keys \\}\\) \\{[\\s\\S]*?\\n\\}`),
    `function onSelectionChangeFromTable({ keys }) {${kickBody}\n}`)
  assert.notEqual(withKick, norm(src), '变异未匹配：选择回调')
  assert.throws(() => assertGroupKept(withKick), undefined, '恢复踢首行后判据仍绿 = 假绿')
})
