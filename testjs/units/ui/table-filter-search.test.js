// =========================================================================
// table-filter-search.test.js —— 表头筛选面板「搜索即筛选」+ 筛选状态持久
//
// 事故（2026-12-23）：筛选面板搜索框输入「陈」，值列表只剩陈嘉豪/陈嘉禾两项，
// 但背景表格仍显示全部行、底部「已选 50/50」——原来搜索框只缩窄值列表、
// 不参与数据筛选。用户期望「搜什么，表格就只剩什么」。
// 随后发现关掉筛选面板后搜索筛选丢失：关键字原是单一 ref 且在 closeFilter 里清空。
// 修法：关键字改为按列存 Map（columnKeywords），与勾选集同生命周期，关面板不清、清除筛选才清。
//
// 判据：真跑 DynamicTable.filterMatch.js 的纯函数（与组件同一实现），
//   覆盖 ①搜索即筛选 ②与勾选集叠加 ③值列表与表格一致 ④清空/清除 ⑤大小写不敏感 ⑥多列叠加。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

const MODULE = abs('student-frontend/src/components/tables/DynamicTable/DynamicTable.filterMatch.js')
const load = () => import(pathToFileURL(MODULE).href)

// 与 DynamicTable.vue 的 compareFilterValue 同口径（空白排最后，否则按中文序）
const cmp = (a, b) => (a === b ? 0 : a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'zh-CN'))

const ROWS = [
  { id: 1, 姓名: '陈嘉豪', 年级: '七年级' },
  { id: 2, 姓名: '陈嘉禾', 年级: '七年级' },
  { id: 3, 姓名: '蔡欣然', 年级: '七年级' },
  { id: 4, 姓名: '曹梦洁', 年级: '八年级' },
  { id: 5, 姓名: '曾诗琪', 年级: '八年级' },
]

test('搜索即筛选：输入「陈」表格只剩命中的两行，值列表同步收窄为两项', async () => {
  const { buildFilterOptions, matchAllColumnFilters } = await load()
  const columnFilters = new Map()
  const columnKeywords = new Map([['姓名', '陈']])
  const field = '姓名'
  const visible = ROWS.filter(r => matchAllColumnFilters(r, columnFilters, columnKeywords))
  assert.deepEqual(visible.map(r => r.姓名), ['陈嘉豪', '陈嘉禾'], '表格只剩姓名命中「陈」的行')
  const opts = buildFilterOptions(ROWS, field, columnFilters, columnKeywords, cmp)
  assert.deepEqual(opts.map(o => o.value), ['陈嘉豪', '陈嘉禾'])
  assert.ok(opts.every(o => o.selected), '搜索命中的值默认勾上，底部不再显示 50/50')
})

test('搜索与勾选集叠加：搜「陈」再取消勾选陈嘉豪，只剩陈嘉禾', async () => {
  const { buildFilterOptions, matchAllColumnFilters } = await load()
  const field = '姓名'
  const columnFilters = new Map([[field, new Set(['陈嘉禾'])]])
  const columnKeywords = new Map([[field, '陈']])
  const visible = ROWS.filter(r => matchAllColumnFilters(r, columnFilters, columnKeywords))
  assert.deepEqual(visible.map(r => r.姓名), ['陈嘉禾'])
  const opts = buildFilterOptions(ROWS, field, columnFilters, columnKeywords, cmp)
  assert.deepEqual(opts.map(o => [o.value, o.selected]), [['陈嘉豪', false], ['陈嘉禾', true]])
})

test('筛选状态按列保留：关掉面板（columnKeywords 不变）后筛选仍然生效', async () => {
  const { matchAllColumnFilters } = await load()
  const columnFilters = new Map()
  // 关掉面板只清 filterField，不清 columnKeywords / columnFilters
  const columnKeywords = new Map([['姓名', '陈']])
  const visible = ROWS.filter(r => matchAllColumnFilters(r, columnFilters, columnKeywords))
  assert.deepEqual(visible.map(r => r.姓名), ['陈嘉豪', '陈嘉禾'], '关掉面板再打开，搜索筛选仍在')
})

test('清除筛选（删掉该列关键字与勾选集）后恢复全量', async () => {
  const { buildFilterOptions, matchAllColumnFilters } = await load()
  const field = '姓名'
  const columnFilters = new Map()
  const columnKeywords = new Map()
  const visible = ROWS.filter(r => matchAllColumnFilters(r, columnFilters, columnKeywords))
  assert.equal(visible.length, ROWS.length, '无筛选时全表显示')
  const opts = buildFilterOptions(ROWS, field, columnFilters, columnKeywords, cmp)
  assert.equal(opts.length, 5, '值列表恢复全部去重值')
})

test('关键字大小写不敏感；多列筛选（关键字 + 勾选集）逐列 AND', async () => {
  const { matchColumnFilter, buildFilterOptions } = await load()
  assert.equal(matchColumnFilter({ 姓名: 'Alice' }, '姓名', undefined, 'alice'), true)
  assert.equal(matchColumnFilter({ 姓名: 'Bob' }, '姓名', undefined, 'alice'), false)
  const columnFilters = new Map([['年级', new Set(['七年级'])]])
  const columnKeywords = new Map([['姓名', '陈']])
  const opts = buildFilterOptions(ROWS, '姓名', columnFilters, columnKeywords, cmp)
  assert.deepEqual(opts.map(o => o.value), ['陈嘉豪', '陈嘉禾'])
})

test('[静态] 面板关键字受控、按列 Map 保存、关面板不清空', () => {
  const read = (rel) => fs.readFileSync(abs(rel), 'utf8')
  const parent = read('student-frontend/src/components/tables/DynamicTable/DynamicTable.vue')
  const child = read('student-frontend/src/components/tables/DynamicTable/DynamicTable.filter.vue')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onFilterKeyword
  assert.match(parent, /:keyword="currentFilterKeyword"\s*@update:keyword="onFilterKeyword"/,
    '父组件要把该列关键字传给筛选面板并监听变化')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#columnKeywords
  assert.match(parent, /const columnKeywords = ref\(new Map\(\)\)/,
    '关键字必须按列存 Map 才能关面板后仍保留')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#closeFilter
  assert.doesNotMatch(parent, /function closeFilter\(\) \{[\s\S]{0,220}?columnKeywords\.value\.clear\(\)/,
    'closeFilter 不能清 columnKeywords（否则关面板筛选丢失）')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#bodyRows
  assert.match(parent, /ctx\.matchAllColumnFilters\(r, ctx\.columnFilters\.value, ctx\.columnKeywords\.value\)/,
    'bodyRows 必须逐列应用关键字与勾选集')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.filter.vue#keyword
  assert.match(child, /@input="\$emit\('update:keyword', \$event\.target\.value\)"/,
    '筛选面板输入要把关键字抛给父组件')
})
