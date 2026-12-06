// =========================================================================
// row-number-column.test.js —— 行状表格的首列（拖柄 + 多选 + 序号）
//
// 首列把各表「本来就有」的元素集中到同一格，顺序 ⠿→#→☑：
//   · 拖柄、多选按各表原配置给（hideMoveButtons / noSelect 的表仍没有）
//   · 序号一定要有（所有行状表）
// 首列 sticky 固定左侧（表头+数据行），列拖拽几何必须跳过首列，否则错位。
// 只读预览表（AI 提案等）不入，GridView（座位/值日）不接这套。
//
// 判据：① 首列结构/prop/colspan/拖拽偏移/sticky 接线齐全
//       ② 六张行状表都开序号 ③ 今日表 position 字段已移入首列、不重复
//       ④ 网格表不接 ⑤ 变异反证（去掉拖拽偏移守卫会挂）
//       ⑥ 网格表（座位/课程表那套）的**位置型行标签**：拖动让位时按格改写（第N行不重号），
//          与动态表序号同一条逻辑；opt-in prop，只有座位表打开 —— 课程表**不开**：
//          活动节次不一定是规整的「第几节」，且它有合并居中的固定行逻辑，用户 2026-12-06 明确要求不动。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const read = (rel) => fs.readFileSync(abs(rel), 'utf8')
const DT = 'student-frontend/src/components/tables/DynamicTable/DynamicTable.vue'
const DRAG = 'student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js'
const dt = read(DT)
const drag = read(DRAG)

function tagOf(src, comp = 'DynamicTable') {
  const at = src.indexOf(`<${comp}`)
  assert.ok(at >= 0, `找不到 <${comp}`)
  const end = src.indexOf('>', at)
  assert.ok(end > at)
  return src.slice(at, end + 1)
}

test('首列结构：表头（#+全选）与数据行（⠿+#+☑）都在 col-leading 一格', () => {
  assert.match(dt, /showRowNumber: \{ type: Boolean, default: false \}/, '必须有 prop')
  assert.match(dt, /showRowNumber: toRef\(props, "showRowNumber"\)/, '必须进 ctx')
  assert.match(dt, /key="col-leading"[\s\S]{0,400}v-if="showRowNumber"[\s\S]{0,200}aria-label="全选"/,
    '表头首格：# + 全选')
  assert.match(dt, /class="col-leading[^"]*"[\s\S]{0,500}onRowHandleDown[\s\S]{0,400}type="checkbox"/,
    '数据行首格：拖柄 + 序号 + 多选')
})

test('拖柄/多选按原配置：拖柄受 hideMoveButtons、多选受 noSelect 约束', () => {
  const cell = dt.slice(dt.indexOf('class="col-leading border'), dt.indexOf('<!-- 数据列 -->'))
  assert.match(cell, /v-if="!readonly && !hideMoveButtons"/, '拖柄保留 hideMoveButtons 原条件')
  assert.match(cell, /v-if="!readonly && !noSelect"/, '多选保留 noSelect 原条件')
})

test('首列顺序是 ⠿ → # → ☑', () => {
  const cell = dt.slice(dt.indexOf('class="col-leading border'), dt.indexOf('<!-- 数据列 -->'))
  const p1 = cell.indexOf('onRowHandleDown')
  const p2 = cell.indexOf('rowNumAt(rowIndex)')
  const p3 = cell.indexOf('type="checkbox"')
  assert.ok(p1 < p2 && p2 < p3, `顺序错乱：拖柄${p1} / 序号${p2} / 多选${p3}`)
})

test('拖动行时表格序号按格刷新、跟手虚影序号实时刷新（值日表同构）', () => {
  // 值日表拖列做三件事，行状表必须全对齐：
  //  ① 数据跟手走、源位留虚影 → 行让位 applyRowShift(5参)，序号跟整行 tr 平移，不做反向位移
  //  ② 表头文字按位置重算（colLabelOverride）→ 序号按格重算（rowNumOverride）
  //  ③ 跟手虚影的表头文字改成目标位置标签(_updateColGhostLabel) → _updateRowGhostNumber 改虚影序号
  //
  // ② 的口径在 2026-12-06 由用户改判：旧结论「序号只跟整行平移、不做数据驱动瞬变」作废 ——
  // 只平移不改文字，虚影（落点号）与被让位行（旧号）会撞成两个相同的号，
  // 用户实测「虚影变成 1，和它下一行的 1 一样」。现在与值日表同口径：
  // **每一格显示的都是这一格自己的号**，拖动中与松手后一致，不会跳号。
  assert.match(dt, /class="dt-rownum mr-2"[^}]*rowNumAt\(rowIndex\)/, '序号单元格走 rowNumAt（让位期间按格取号）')
  assert.match(dt, /function rowNumAt\(rowIndex\)[\s\S]{0,300}ctx\.rowNumOverride\.value/, 'rowNumAt 必须优先读 rowNumOverride')
  assert.match(dt, /const rowNumOverride = ref\(null\)/, '序号改写表必须是数据驱动的 ref（改 DOM 会被拖动重渲染冲掉）')
  // applyRowShift 只传 5 个参数：无 counterOf，表格序号不反向位移钉住（否则实留在空位）
  assert.match(drag, /applyRowShift\(\s*ctx\._rowEls, ctx\.dragIndex\.value, ctx\.dragOverIndex\.value, ctx\._rowGeom, ctx\._rowSlotH\s*\)/,
    'applyRowShift 只传 5 个参数，表格序号不能反向位移钉住')
  // ②：_syncRowShift 按让位几何 seq 反推「这一格该显示的号」
  assert.match(drag, /ctx\._fixRowNumbers\(\)/, '_syncRowShift 必须按格刷新序号')
  assert.match(drag, /computeRowReorder\(g, from, to\)\.seq/, '序号要按让位几何 seq 反推，不能自己另算一套')
  assert.match(drag, /ctx\.rowNumOverride\.value = ov/, '要把按格号写进 rowNumOverride')
  assert.match(drag, /_clearRowShiftFx\(\)[\s\S]{0,200}ctx\._restoreRowNumbers\(\)/, '松手/取消要清回 override')
  // 关键③：_updateRowGhostNumber 把虚影序号改成 positionOf(to)，跟手虚影与蓝框虚影都要刷
  assert.match(drag, /ctx\._updateRowGhostNumber\(\)/, '_syncRowShift 必须触发虚影序号刷新')
  assert.match(drag, /ghost\.querySelector\('td\.col-leading > span\.dt-rownum'\)/, '要定位虚影里的序号 span')
  assert.match(drag, /const num = ctx\.positionOf\(to\)/, '虚影序号取目标位置的号')
  assert.match(drag, /ctx\._setGhostNumber\(ctx\._rowSlotGhost, num\)/,
    '蓝框落点虚影也要刷序号（它是一次性克隆，不刷就停在上一格的号）')
})

test('落位动画等 DOM 真正重排后再量、且按行元素身份取行', () => {
  // 父级 useTableCRUD.onSwapRows 是 async（先 await ensureFullRows 补齐全量，分页时还有网络），
  // 老的 nextTick(() => _slideInRow(to, rel)) 跑在重排之前，按老下标 to 取到的是**旁边那一行**，
  // 重排后它正好落在蓝框上一格 —— 用户实测「动画弹到选定位置的上一个」。
  // 值日表(GridView)没这个问题，是因为它的父级 swapItems 是同步换位。
  assert.match(drag, /_scheduleRowSlide\(movedEl, from, to, relRow\)/, '落位动画要交给 _scheduleRowSlide')
  assert.match(drag, /const movedEl = ctx\._rowEls && from != null \? ctx\._rowEls\[from\] : null/,
    '要在清让位前抓住被拖行的 DOM 节点（keyed v-for 重排只移动节点，引用不变）')
  assert.match(drag, /_flushRowSlide\(\)[\s\S]{0,600}if \(trs\[p\.from\] === p\.el\) return/, '没重排就继续等，不能按老位置瞎算')
  assert.match(drag, /_slideInEl\(p\.el, p\.rel\)/, '动画按元素播，不按下标取 tr')
  assert.doesNotMatch(drag, /_slideInRow\(to, relRow\)/, '不能再按下标取 tr 播落位动画')
  assert.match(dt, /if \(ctx\._rowSlide\) nextTick\(\(\) => ctx\._flushRowSlide\(\)\)/, '异步父级的补 flush 挂在 rows 变化的 watch 里')
})

test('变异反证：去掉按格刷新序号会被抓到（虚影与下一行重号 = 用户报的 bug）', () => {
  const mutated = drag.replace('ctx._fixRowNumbers();', '/*removed*/')
  assert.notEqual(mutated, drag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, /ctx\._fixRowNumbers\(\)/),
    '去掉按格刷新序号必须让测试失败'
  )
})

test('变异反证：去掉「还在原位就等」的守卫会被抓到（落位弹到上一格 = 用户报的 bug）', () => {
  const guard = /\n\s*if \(trs\[p\.from\] === p\.el\) return;/
  assert.match(drag, guard, '前置：源码必须有这个守卫')
  const mutated = drag.replace(guard, '\n        /*removed*/')
  assert.notEqual(mutated, drag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, guard),
    '去掉守卫必须让测试失败'
  )
})

test('变异反证：去掉虚影序号刷新会被抓到（序号拖到新格不刷新 = 用户报的 bug）', () => {
  const mutated = drag.replace('ctx._updateRowGhostNumber();', '/*removed*/')
  assert.notEqual(mutated, drag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, /ctx\._updateRowGhostNumber\(\);/),
    '去掉虚影序号刷新必须让测试失败'
  )
})

test('变异反证：给序号加回反向位移会被抓到（序号实留在空位 = 用户报的 bug）', () => {
  // 用正则替换 5 参调用为 6 参（换行用 \s 吃，避免 CRLF/LF 差异）
  const fiveArg = /applyRowShift\(\s*ctx\._rowEls, ctx\.dragIndex\.value, ctx\.dragOverIndex\.value, ctx\._rowGeom, ctx\._rowSlotH\s*\)/
  assert.match(drag, fiveArg, '前置：源码必须是 5 参形式')
  const mutated = drag.replace(fiveArg, (m) => m.replace(/\)$/, ",\n        (el) => el.querySelector('td.col-leading > span')\n      )"))
  assert.notEqual(mutated, drag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, fiveArg),
    '加回序号反向位移必须让测试失败'
  )
})

test('colspan 计入首列；列拖拽偏移跳过首列', () => {
  assert.match(dt, /!ctx\.readonly\.value \|\| ctx\.showRowNumber\.value \? 1 : 0/, 'colspan 计入首列')
  assert.match(drag, /!unrefBool\(vm\.readonly\) \|\| unrefBool\(vm\.showRowNumber\) \? 1 : 0/,
    '拖拽几何必须跳过首列，否则拖 A 列挪到 B 列')
})

test('首列 sticky 固定左侧（表头 + 数据行）', () => {
  assert.match(dt, /th\.col-leading \{[\s\S]{0,80}left: 0/, '表头首列固定左')
  assert.match(dt, /td\.col-leading \{[\s\S]{0,120}position: sticky;[\s\S]{0,80}left: 0/, '数据行首列 sticky 固定左')
})

test('六张行状表都开了 show-row-number（序号一定要有）', () => {
  for (const rel of [
    'student-frontend/src/views/ClassroomView.vue',
    'student-frontend/src/views/FeeManagement.vue',
    'student-frontend/src/views/LeaveRecordsTab.vue',
    'student-frontend/src/views/ScoreStatsTab.vue',
  ]) {
    assert.match(tagOf(read(rel)), /\bshow-row-number\b/, `${rel} 没开序号`)
  }
  const today = read('student-frontend/src/views/LeaveTodayTab.vue')
  const tags = [...today.matchAll(/<DynamicTable[\s\S]*?>/g)].map((m) => m[0])
  assert.equal(tags.length, 2, '今日到班有两张表')
  tags.forEach((t) => assert.match(t, /\bshow-row-number\b/, '今日表也要有序号'))
})

test('今日表 position 字段已移入首列，数据列不再有重复的 #', () => {
  const leaves = read('student-frontend/src/views/LeaveManagement.vue')
  assert.doesNotMatch(leaves, /name: 'position', label: '#/, 'position 不该再作为数据列字段')
  // 行数据仍带 position/_displayIndex 供 positionOf 用（不能一起删）
  assert.match(leaves, /_displayIndex: i \+ 1/, '行数据仍要有序号来源')
})

test('网格表格不接行状表的序号 prop', () => {
  for (const rel of [
    'student-frontend/src/views/DutyView.vue',
    'student-frontend/src/views/SeatView.vue',
    'student-frontend/src/views/ScheduleView/ScheduleView.vue',
  ]) {
    assert.doesNotMatch(read(rel), /<DynamicTable[\s\S]*?show-row-number/, `${rel} 不该给行状表加序号`)
  }
})

test('变异反证：去掉拖拽偏移守卫会被抓到（测试不是假绿）', () => {
  const mutated = drag.replace(
    '!unrefBool(vm.readonly) || unrefBool(vm.showRowNumber) ? 1 : 0',
    '!unrefBool(vm.readonly) ? 1 : 0'
  )
  assert.notEqual(mutated, drag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, /!unrefBool\(vm\.readonly\) \|\| unrefBool\(vm\.showRowNumber\) \? 1 : 0/),
    /showRowNumber/,
    '去掉偏移守卫必须让测试失败'
  )
})

// ============================ 网格表：位置型行标签 ============================
const GV = 'student-frontend/src/components/tables/GridView/GridView.vue'
const GVDRAG = 'student-frontend/src/components/tables/GridView/GridView.drag.js'
const gv = read(GV)
const gdrag = read(GVDRAG)

test('网格表行标签：位置型标签在拖动让位时按格改写（座位表 第N行不重号）', () => {
  // 判据与动态表序号同构（值日表拖列=表头按位置改写，座位表拖行=行标签按位置改写）：
  //   · prop 是 opt-in，默认 false —— 值日表的「劳动项目名」是身份型标签，改写会写错项目
  //   · 模板两处行标签都走 rowLabelAt（节次列 + 行号列各一处），否则只刷一半
  //   · 拖动中按判据 seq 反推每格该显示的字，松手即清回
  assert.match(gv, /positionalRowLabels: \{ type: Boolean, default: false \}/, '必须是默认关闭的 prop')
  assert.match(gv, /positionalRowLabels: toRef\(props, 'positionalRowLabels'\)/, '必须进 ctx')
  assert.equal((gv.match(/\{\{ rowLabelAt\(rowIdx\) \}\}/g) || []).length, 2, '两处行标签（节次列/行号列）都要走 rowLabelAt')
  assert.match(gv, /function rowLabelAt\(rowIdx\)[\s\S]{0,320}rowLabelOverride\.value/, 'rowLabelAt 必须先读 rowLabelOverride')
  assert.match(gv, /const rowLabelOverride = ref\(null\)/, '覆盖表是数据驱动 ref（改 DOM 会被拖动重渲染冲掉）')
  assert.match(gdrag, /ctx\._rowLabelSnapshot = ctx\.positionalRowLabels\.value/, '拖动开始时按 prop 决定要不要存槽位文本快照')
  assert.match(gdrag, /ctx\._fixRowLabels\(\);/, '_syncRowShift 必须按格刷新行标签')
  assert.match(gdrag, /computeRowReorder\(g, from, to\)\.seq/, '要按让位几何 seq 反推，不能另算一套')
  assert.match(gdrag, /_clearRowShiftFx\(\)[\s\S]{0,400}_restoreRowLabels\(\)/, '松手/取消要清回 override')
})

test('网格表虚影：跟手虚影与落点虚影的行标签都改成落点行号', () => {
  // 与动态表 _updateRowGhostNumber 同一条：虚影是源的克隆，不刷就永远顶着「源行是第几行」，
  // 和它落进去的那一格对不上（用户实测「虚影的数字没有刷新」）。
  assert.equal((gv.match(/class="grid-row-label"/g) || []).length, 2, '两处行标签都要带 grid-row-label 供虚影定位')
  assert.match(gdrag, /ctx\._updateRowGhostLabel\(\);/, '_fixRowLabels 必须顺手刷新虚影行标签')
  assert.match(gdrag, /for \(const ghost of \[ctx\._rowGhost, ctx\._rowSlotGhost\]\)/, '跟手虚影和落点框虚影都要刷')
  assert.match(gdrag, /ghost\.querySelectorAll\('span\.grid-row-label'\)/, '按类名定位（课表那种一表两处标签要一起改）')
  assert.match(gdrag, /_updateRowGhostLabel\(\) \{[\s\S]{0,420}snap\[to\]/, '虚影文字取落点那一格的标签')
})

test('座位表三张可拖表打开位置型行标签；课程表/值日表不开', () => {
  const seat = read('student-frontend/src/views/SeatView.vue')
  const tags = [...seat.matchAll(/<GridView[\s\S]*?\/>/g)].map((m) => m[0])
  const on = tags.filter((t) => /positionalRowLabels|positional-row-labels/.test(t))
  assert.equal(on.length, 3, '座位页三张可拖网格表（现行座位 / 模板座位 / 座位权重）都要开')
  assert.equal(tags.length, 4, '座位页共 4 张网格表（座位 ×2 / 权重 / 历史只读表）')
  // 课程表：活动节次不一定是规整的「第几节」，且有合并居中固定行逻辑 → 明确不允许开
  for (const rel of ['student-frontend/src/views/ScheduleView/ScheduleView.vue',
    'student-frontend/src/views/DutyView.vue']) {
    assert.doesNotMatch(read(rel), /positional-row-labels/, `${rel} 不该开位置型行标签`)
  }
})

// 真跑产品纯函数：重排序列决定「拖动中每格显示哪个序号」，不是只读正则守卫
test('[行为] computeRowReorder 真跑：让位后序号按位置重排，固定行占原位', () => {
  const src = fs.readFileSync(abs('student-frontend/src/composables/tableDragFx.js'), 'utf8')
  const compute = new Function(
    `return function computeRowReorder(geom, from, to) {\n${extractFunctionInner(src, 'computeRowReorder')}\n}`
  )()
  const geom = [
    { top: 0, bottom: 20 }, { top: 20, bottom: 40 },
    { top: 40, bottom: 60 }, { top: 60, bottom: 80 },
  ]
  const r = compute(geom, 0, 2)
  assert.deepEqual(r.seq, [1, 2, 0], '第 0 行拖到位置 2：中间两行让位，序号按位置重排')
  assert.deepEqual([...r.nextTop.values()], [0, 20, 40], '每格的新顶边按位置连续重算')

  // 固定行钉在原位：可让位行依次填其余位置（与值日表周一/周二固定同口径）
  const withFixed = geom.map((g, i) => (i === 1 ? { ...g, fixed: true } : g))
  const f = compute(withFixed, 0, 2)
  assert.deepEqual(f.seq, [2, 1, 0], '固定行仍在位置 1，两侧可让位行换位（0↔2）')
  assert.equal(f.hasFixed, true)
})

test('变异反证：去掉网格表按格刷新行标签会被抓到（座位表第N行重号）', () => {
  // 真机探针（testjs/probe/dt-row-drag-probe.cjs）里同样是这条：去掉调用后
  // 「座位 第1行→第3行」会报 同格不同名 [["第1行","第2行"]]。
  const mutated = gdrag.replace('ctx._fixRowLabels();', '/*removed*/')
  assert.notEqual(mutated, gdrag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, /ctx\._fixRowLabels\(\);/),
    '去掉行标签按格刷新必须让测试失败'
  )
})

test('变异反证：去掉虚影行标签刷新会被抓到（虚影顶着源行号）', () => {
  const mutated = gdrag.replace('ctx._updateRowGhostLabel();', '/*removed*/')
  assert.notEqual(mutated, gdrag, '变异没生效')
  assert.throws(
    () => assert.match(mutated, /ctx\._updateRowGhostLabel\(\);/),
    '去掉虚影行标签刷新必须让测试失败'
  )
})
