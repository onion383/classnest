// =========================================================================
// frontend.test.js —— 前端纯函数单元测试（合并自 chartHit / chartSpec / heatColor / pdfText / tableSearch）
// 运行：npm run test:units
// 说明：前端是 ESM 模块，统一用 pathToFileURL + 动态 import() 加载。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

const loadChartHit = () => import(pathToFileURL(abs('student-frontend/src/utils/chartHit.js')).href)
const loadChartSpec = () => import(pathToFileURL(abs('student-frontend/src/composables/ai/aiMarkdown.js')).href)
const loadHeatColor = () => import(pathToFileURL(abs('student-frontend/src/utils/heatColor.js')).href)
const loadPdfFont = () => import(pathToFileURL(abs('student-frontend/src/utils/pdfFont.js')).href)
const loadTableSearch = () => import(pathToFileURL(abs('student-frontend/src/utils/tableSearch.js')).href)

// =========================================================================
// chartHit：AI 图表命中算法
// 覆盖「鼠标靠近自动选中最近的数据」（分带 / 饼图极角 / 图例行）。
// =========================================================================

// ===== 分带命中（柱状图 / 折线图）=====
// 绘图区 x0=36 x1=348，4 列 → 每列宽 78，列中心 75 / 153 / 231 / 309

test('hitBand 命中所在列', async () => {
  const { hitBand } = await loadChartHit()
  assert.equal(hitBand(75, 4, 36, 348), 0)
  assert.equal(hitBand(153, 4, 36, 348), 1)
  assert.equal(hitBand(231, 4, 36, 348), 2)
  assert.equal(hitBand(309, 4, 36, 348), 3)
})

test('hitBand 取最近列而非要求精确命中', async () => {
  const { hitBand } = await loadChartHit()
  // 偏左 20 仍算第 0 列（75 最近），偏右 20 仍算第 1 列（153 最近）
  assert.equal(hitBand(55, 4, 36, 348), 0)
  assert.equal(hitBand(133, 4, 36, 348), 1)
  assert.equal(hitBand(174, 4, 36, 348), 1)
  assert.equal(hitBand(194, 4, 36, 348), 2)
})

test('hitBand 越界返回 -1', async () => {
  const { hitBand } = await loadChartHit()
  // 明显在绘图区之外（离最近列中心超过 3/4 带宽）
  assert.equal(hitBand(10, 4, 36, 348), -1)
  assert.equal(hitBand(380, 4, 36, 348), -1)
})

test('hitBand 边界与空数据', async () => {
  const { hitBand } = await loadChartHit()
  assert.equal(hitBand(36, 4, 36, 348), 0)
  assert.equal(hitBand(348, 4, 36, 348), 3)
  assert.equal(hitBand(100, 0, 36, 348), -1)
  assert.equal(hitBand(100, 4, 348, 36), -1)
})

test('hitBand 单列时绘图区内都命中', async () => {
  const { hitBand } = await loadChartHit()
  assert.equal(hitBand(192, 1, 36, 348), 0)
  assert.equal(hitBand(40, 1, 36, 348), 0)
})

// ===== 横向柱状图行命中 =====
// 绘图区 y0=42 y1=210，4 行 → 每行高 42，行中心 63 / 105 / 147 / 189

test('hitRow 命中所在行', async () => {
  const { hitRow } = await loadChartHit()
  assert.equal(hitRow(63, 4, 42, 210), 0)
  assert.equal(hitRow(105, 4, 42, 210), 1)
  assert.equal(hitRow(147, 4, 42, 210), 2)
  assert.equal(hitRow(189, 4, 42, 210), 3)
})

test('hitRow 取最近行并支持容差', async () => {
  const { hitRow } = await loadChartHit()
  assert.equal(hitRow(50, 4, 42, 210), 0)
  assert.equal(hitRow(90, 4, 42, 210), 1)
  assert.equal(hitRow(190, 4, 42, 210), 3)
  // 明显超出绘图区（离最近行中心超过 3/4 行高）
  assert.equal(hitRow(25, 4, 42, 210), -1)
  assert.equal(hitRow(230, 4, 42, 210), -1)
})

test('hitRow 边界与空数据', async () => {
  const { hitRow } = await loadChartHit()
  assert.equal(hitRow(42, 4, 42, 210), 0)
  assert.equal(hitRow(210, 4, 42, 210), 3)
  assert.equal(hitRow(100, 0, 42, 210), -1)
  assert.equal(hitRow(100, 4, 210, 42), -1)
})

// ===== 饼图极角命中 =====

// 四等分：从正上方开始顺时针
const QUARTERS = [
  { i: 0, frac: 0.25 },
  { i: 1, frac: 0.25 },
  { i: 2, frac: 0.25 },
  { i: 3, frac: 0.25 },
]

test('hitPieSlice 正上方命中第一块', async () => {
  const { hitPieSlice } = await loadChartHit()
  assert.equal(hitPieSlice(110, 60, QUARTERS, 110, 118, 64), 0)
})

test('hitPieSlice 右方命中第二块', async () => {
  const { hitPieSlice } = await loadChartHit()
  assert.equal(hitPieSlice(170, 118, QUARTERS, 110, 118, 64), 1)
})

test('hitPieSlice 下方命中第三块', async () => {
  const { hitPieSlice } = await loadChartHit()
  assert.equal(hitPieSlice(110, 176, QUARTERS, 110, 118, 64), 2)
})

test('hitPieSlice 左方命中第四块', async () => {
  const { hitPieSlice } = await loadChartHit()
  assert.equal(hitPieSlice(50, 118, QUARTERS, 110, 118, 64), 3)
})

test('hitPieSlice 半径外不命中', async () => {
  const { hitPieSlice } = await loadChartHit()
  assert.equal(hitPieSlice(110, 0, QUARTERS, 110, 118, 64), -1)
  assert.equal(hitPieSlice(300, 118, QUARTERS, 110, 118, 64), -1)
})

test('hitPieSlice 外弹余量内仍能命中（径向外弹不改变极角）', async () => {
  const { hitPieSlice } = await loadChartHit()
  // 扇区 0 沿中线向上外弹 9，扇区外沿随之抬到 y=45（半径 73）
  // 用 tol=12 时仍应命中扇区 0
  assert.equal(hitPieSlice(110, 45, QUARTERS, 110, 118, 64, 12), 0)
})

test('hitPieSlice 跳过占比为 0 的扇区', async () => {
  const { hitPieSlice } = await loadChartHit()
  const withZero = [{ i: 0, frac: 0 }, { i: 1, frac: 0.5 }, { i: 2, frac: 0.5 }]
  // 上半圈归到第 1 块
  assert.equal(hitPieSlice(110, 60, withZero, 110, 118, 64), 1)
})

test('hitPieSlice 单项占满时命中唯一扇区', async () => {
  const { hitPieSlice } = await loadChartHit()
  const full = [{ i: 0, frac: 1 }]
  assert.equal(hitPieSlice(110, 60, full, 110, 118, 64), 0)
  assert.equal(hitPieSlice(170, 118, full, 110, 118, 64), 0)
})

// ===== 图例行命中 =====

test('hitLegendRow 命中对应行', async () => {
  const { hitLegendRow } = await loadChartHit()
  const rows = [52, 70, 88]
  assert.equal(hitLegendRow(200, 52, rows, 196), 0)
  assert.equal(hitLegendRow(260, 70, rows, 196), 1)
  assert.equal(hitLegendRow(200, 88, rows, 196), 2)
})

test('hitLegendRow 色块左侧 6px 内也算命中、左侧之外不命中', async () => {
  const { hitLegendRow } = await loadChartHit()
  const rows = [52]
  assert.equal(hitLegendRow(191, 52, rows, 196), 0)
  assert.equal(hitLegendRow(180, 52, rows, 196), -1)
})

test('hitLegendRow 行间取最近行', async () => {
  const { hitLegendRow } = await loadChartHit()
  const rows = [52, 70]
  // 61 距两行都是 9，取上面那行（先到先得）
  assert.equal(hitLegendRow(200, 61, rows, 196), 0)
  // 62 距下行更近
  assert.equal(hitLegendRow(200, 64, rows, 196), 1)
})

test('hitLegendRow 远离所有行不命中', async () => {
  const { hitLegendRow } = await loadChartHit()
  const rows = [52, 70]
  assert.equal(hitLegendRow(200, 160, rows, 196), -1)
})

// =========================================================================
// chartSpec：AI 图表数据解析（类型白名单、12 项上限、饼图 Top N + 「其他」）
// =========================================================================
const spec = (obj) => JSON.stringify(obj)

test('parseChartSpec 支持横向柱状图 barh', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const data = parseChartSpec(spec({ type: 'barh', labels: ['张三', '李四'], values: [3, 1] }))
  assert.equal(data.type, 'barh')
  assert.deepEqual(data.labels, ['张三', '李四'])
  assert.deepEqual(data.values, [3, 1])
})

test('parseChartSpec 未知类型回退为 bar', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const data = parseChartSpec(spec({ type: 'radar', labels: ['A'], values: [1] }))
  assert.equal(data.type, 'bar')
})

test('parseChartSpec 饼图不超过 6 项时保持原顺序', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const data = parseChartSpec(spec({
    type: 'pie',
    labels: ['A', 'B', 'C', 'D', 'E', 'F'],
    values: [1, 2, 3, 4, 5, 6],
  }))
  assert.deepEqual(data.labels, ['A', 'B', 'C', 'D', 'E', 'F'])
  assert.deepEqual(data.values, [1, 2, 3, 4, 5, 6])
})

test('parseChartSpec 饼图超过 6 项时取前 5 + 其他', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const data = parseChartSpec(spec({
    type: 'pie',
    labels: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
    values: [8, 7, 6, 5, 4, 3, 2, 1],
  }))
  assert.deepEqual(data.labels, ['A', 'B', 'C', 'D', 'E', '其他'])
  assert.deepEqual(data.values, [8, 7, 6, 5, 4, 6])
})

test('parseChartSpec 饼图已有「其他」时并入同一个桶', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const data = parseChartSpec(spec({
    type: 'pie',
    labels: ['A', 'B', 'C', 'D', 'E', 'F', '其他'],
    values: [1, 2, 3, 4, 5, 6, 7],
  }))
  assert.deepEqual(data.labels, ['F', 'E', 'D', 'C', 'B', '其他'])
  assert.deepEqual(data.values, [6, 5, 4, 3, 2, 8])
})

test('parseChartSpec 非饼图保留最多 12 项且不聚合', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const labels = Array.from({ length: 15 }, (_, i) => `第${i + 1}项`)
  const values = Array.from({ length: 15 }, (_, i) => i + 1)
  const data = parseChartSpec(spec({ type: 'barh', labels, values }))
  assert.equal(data.labels.length, 12)
  assert.deepEqual(data.labels, labels.slice(0, 12))
  assert.deepEqual(data.values, values.slice(0, 12))
})

test('parseChartSpec labels/values 长度不一致或为空时按短的一边截断', async () => {
  const { parseChartSpec } = await loadChartSpec()
  const data = parseChartSpec(spec({ type: 'bar', labels: ['A', 'B', 'C'], values: [1, 2] }))
  assert.deepEqual(data.labels, ['A', 'B'])
  assert.deepEqual(data.values, [1, 2])
  assert.equal(parseChartSpec(spec({ type: 'bar', labels: [], values: [] })), null)
  assert.equal(parseChartSpec('not json'), null)
})

// =========================================================================
// heatColor：热力配色（权重表 / 座位指数共用）
// =========================================================================
test('weightHeatRgb 端点与钳制', async () => {
  const { weightHeatRgb } = await loadHeatColor()
  assert.deepEqual(weightHeatRgb(0), [239, 246, 255])   // 浅蓝
  assert.deepEqual(weightHeatRgb(1), [30, 58, 138])     // 深蓝
  assert.deepEqual(weightHeatRgb(-1), [239, 246, 255])  // 越界按 0 处理
  assert.deepEqual(weightHeatRgb(2), [30, 58, 138])     // 越界按 1 处理
})

test('weightHeatRgb 中间值单调变深', async () => {
  const { weightHeatRgb } = await loadHeatColor()
  const mid = weightHeatRgb(0.5)
  assert.ok(mid[0] < 239 && mid[0] > 30)
  assert.ok(mid[2] < 255 && mid[2] > 138)
})

test('weightHeatFg 浅底用深字、深底用白字', async () => {
  const { weightHeatFg } = await loadHeatColor()
  assert.equal(weightHeatFg(0), '#1E293B')
  assert.equal(weightHeatFg(1), '#FFFFFF')
})

// =========================================================================
// pdfText：PDF 文本收集
// 为什么专门测这个：collectPdfText 曾经用裸递归，遇到 `row.self = row` 这类自引用会 RangeError，
// 而它处在调用点的 try 内 → 异常被吞 → 字体没加载 → 退回 helvetica → 整份 PDF 中文静默乱码。
// =========================================================================

test('collectPdfText 收集嵌套表格里的字符串与数字', async () => {
  const { collectPdfText } = await loadPdfFont()
  const rows = [{ name: '张三', score: 95 }, { name: '李四', score: true }]
  const text = collectPdfText(rows, { title: '成绩单' })
  assert.ok(text.includes('张三'))
  assert.ok(text.includes('李四'))
  assert.ok(text.includes('成绩单'))
  assert.ok(text.includes('95'))
  assert.ok(text.includes('true'))
})

test('collectPdfText 只取值，不把对象键名算进文本', async () => {
  const { collectPdfText } = await loadPdfFont()
  const text = collectPdfText({ nameColumnHeader: '甲' })
  assert.ok(text.includes('甲'))
  assert.ok(!text.includes('nameColumnHeader'))
})

test('collectPdfText 忽略 null / undefined / 函数', async () => {
  const { collectPdfText } = await loadPdfFont()
  assert.doesNotThrow(() => collectPdfText(null, undefined, { a: null }, () => {}))
})

test('collectPdfText 遇自引用环不爆栈', async () => {
  const { collectPdfText } = await loadPdfFont()
  const row = { name: '王五' }
  row.self = row // 曾经的 RangeError 源头
  let text
  assert.doesNotThrow(() => { text = collectPdfText([row]) })
  assert.ok(text.includes('王五'))
})

test('collectPdfText 超深嵌套被深度上限截断，不爆栈', async () => {
  const { collectPdfText } = await loadPdfFont()
  let deep = { leaf: '深层文字' }
  for (let i = 0; i < 200; i++) deep = { child: deep }
  assert.doesNotThrow(() => collectPdfText(deep))
  // MAX_DEPTH=32，200 层早已截断，最底层的文字不应出现在子集里
  assert.ok(!collectPdfText(deep).includes('深层文字'))
})

test('collectPdfText 结果含兜底字符（PDF 内固定词的字形覆盖）', async () => {
  const { collectPdfText } = await loadPdfFont()
  const empty = collectPdfText('')
  assert.ok(empty.length > 0, '空入参也应返回兜底字符，否则固定词会出现空白色块')
  assert.equal(collectPdfText('甲'), '甲' + empty, '兜底字符应稳定附在末尾')
})

// =========================================================================
// tableSearch：表格关键字搜索（过滤 + 「搜索无结果」判定）
// =========================================================================
const ROWS = [
  { 姓名: '张三', 年级: '高一' },
  { 姓名: '李四', 年级: '高二' },
  { 姓名: '王五', 年级: '高一' },
]

test('filterRowsByKeyword：未选列时按全列匹配（不再静默丢弃关键字）', async () => {
  const { filterRowsByKeyword } = await loadTableSearch()
  // 旧实现这里返回 3 条 = 用户输入的关键字被静默忽略（C-027）；现在应真的筛出张三
  assert.deepEqual(filterRowsByKeyword(ROWS, null, '张').map(r => r.姓名), ['张三'])
  // 命中发生在非首列：证明是全列，不是只看第一列
  assert.deepEqual(filterRowsByKeyword(ROWS, null, '高二').map(r => r.姓名), ['李四'])
  // 内部主键 id 不参与全列搜：否则搜「2」会命中一半的行
  const withId = [{ id: 1, 姓名: '张三' }, { id: 2, 姓名: '李四' }]
  assert.deepEqual(filterRowsByKeyword(withId, null, '2').map(r => r.姓名), [])
})

test('filterRowsByKeyword：关键字为空时不过滤', async () => {
  const { filterRowsByKeyword } = await loadTableSearch()
  assert.equal(filterRowsByKeyword(ROWS, '姓名', '').length, 3)
  assert.equal(filterRowsByKeyword(ROWS, null, '').length, 3)
})

test('filterRowsByKeyword：子串匹配且忽略大小写', async () => {
  const { filterRowsByKeyword } = await loadTableSearch()
  assert.deepEqual(filterRowsByKeyword(ROWS, '姓名', '张').map(r => r.姓名), ['张三'])
  assert.deepEqual(filterRowsByKeyword(ROWS, '姓名', '五').map(r => r.姓名), ['王五'])
  const en = [{ name: 'Alice' }, { name: 'bob' }]
  assert.deepEqual(filterRowsByKeyword(en, 'name', 'ali').map(r => r.name), ['Alice'])
})

test('filterRowsByKeyword：单元格为 null/undefined 不匹配', async () => {
  const { filterRowsByKeyword } = await loadTableSearch()
  const rows = [{ a: 'x' }, { a: null }, { a: undefined }, { a: '' }]
  assert.deepEqual(filterRowsByKeyword(rows, 'a', 'x').map(r => r.a), ['x'])
})

test('filterRowsByKeyword：全半角与内嵌空格归一后命中（Q1-03）', async () => {
  const { filterRowsByKeyword, normSearchText } = await loadTableSearch()
  const rows = [{ 姓名: '张 三', 学号: 'S１００１' }, { 姓名: '李四', 学号: 'S1002' }]
  // 搜「张三」要命中「张 三」；搜「S1001」要命中全角数字的「S１００１」
  assert.deepEqual(filterRowsByKeyword(rows, '姓名', '张三').map(r => r.姓名), ['张 三'])
  assert.deepEqual(filterRowsByKeyword(rows, '学号', 'S1001').map(r => r.学号), ['S１００１'])
  assert.equal(normSearchText('　张 三　'), '张三')
})

test('isSearchNoResult：有数据但被筛光 → true', async () => {
  const { isSearchNoResult } = await loadTableSearch()
  assert.equal(isSearchNoResult(ROWS, [], '姓名', '查无此人'), true)
})

test('isSearchNoResult：搜到东西 → false', async () => {
  const { isSearchNoResult } = await loadTableSearch()
  assert.equal(isSearchNoResult(ROWS, [ROWS[0]], '姓名', '张'), false)
})

test('isSearchNoResult：表里本来就没数据 → false（该说「还没有数据」而不是「暂无搜索结果」）', async () => {
  const { isSearchNoResult } = await loadTableSearch()
  assert.equal(isSearchNoResult([], [], '姓名', '张'), false)
})

test('isSearchNoResult：没输入关键字 = 没在搜；未选列但有关键字 = 在搜', async () => {
  const { isSearchNoResult } = await loadTableSearch()
  // 未选列时过滤走全列匹配，所以「筛空了」就是真的无结果，不能再说「没在搜」
  assert.equal(isSearchNoResult(ROWS, [], null, '张'), true)
  assert.equal(isSearchNoResult(ROWS, [], '姓名', ''), false)
})

test('过滤与判定口径一致：同一组输入下不出现「提示无结果但表里有行」', async () => {
  const { filterRowsByKeyword, isSearchNoResult } = await loadTableSearch()
  const cases = [
    ['姓名', '张'], ['姓名', '不存在'], ['年级', '高一'], ['年级', '高三'], ['姓名', '五'],
  ]
  for (const [field, kw] of cases) {
    const filtered = filterRowsByKeyword(ROWS, field, kw)
    const noResult = isSearchNoResult(ROWS, filtered, field, kw)
    assert.equal(noResult, filtered.length === 0, `field=${field} kw=${kw}`)
  }
})

// =========================================================================
// csvCell：CSV 公式注入与引号转义（B11-03）
// =========================================================================
const loadCsvCell = () => import(pathToFileURL(abs('student-frontend/src/utils/csvCell.js')).href)
const loadImportSheet = () => import(pathToFileURL(abs('student-frontend/src/utils/importSheet.js')).href)
const loadFileName = () => import(pathToFileURL(abs('student-frontend/src/utils/fileName.js')).href)
const loadAlbumIndexBuilder = () => import(pathToFileURL(abs('student-frontend/src/components/import-export/ExportAlbumIndex.builder.js')).href)

test('csvCell：= + - @ 开头的值前置单引号，阻断公式注入', async () => {
  const { csvCell } = await loadCsvCell()
  assert.equal(csvCell('=SUM(A1:A9)'), "'=SUM(A1:A9)")
  assert.equal(csvCell('+1'), "'+1")
  assert.equal(csvCell('-1'), "'-1")
  assert.equal(csvCell('@cmd'), "'@cmd")
  assert.equal(csvCell('\tcmd'), "'\tcmd")
  // 前导空白 + 公式字符：Excel/WPS 仍可能按公式求值，必须一并前置单引号
  assert.equal(csvCell(' =SUM(A1:A9)'), "' =SUM(A1:A9)")
  assert.equal(csvCell('\t@cmd'), "'\t@cmd")
  assert.equal(csvCell('\r-1'), "\"'\r-1\"")
  // 非公式起始字符不动
  assert.equal(csvCell('  hello'), '  hello')
  assert.equal(csvCell('张三'), '张三')
  assert.equal(csvCell(0), '0')
  assert.equal(csvCell(null), '')
  assert.equal(csvCell(undefined), '')
})

test('csvCell：逗号/引号/换行仍按 CSV 规则加引号，注入防护在引号内也生效', async () => {
  const { csvCell } = await loadCsvCell()
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('say "hi"'), '"say ""hi"""')
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"')
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`)
})

// =========================================================================
// importSheet：表头保留原始列下标（B11-01）
// =========================================================================
test('parseSheet：中间列空表头不会让右侧列左移（原实现会串列）', async () => {
  const { parseSheet } = await loadImportSheet()
  const data = [
    ['姓名', '', '学号'],
    ['张三', '忽略', '1001'],
  ]
  const parsed = parseSheet(data)
  assert.deepEqual(parsed.fields, ['姓名', '学号'])
  assert.deepEqual(parsed.rows, [{ 姓名: '张三', 学号: '1001' }])
  // 关键断言：学号取的是第 2 列，而不是过滤后的第 1 列
  assert.deepEqual(parsed.columns.map((c) => c.index), [0, 2])
})

test('parseSheet：标题行被跳过，空行被忽略，必填缺失行计入 skipped', async () => {
  const { parseSheet } = await loadImportSheet()
  const data = [
    ['收支记录表'],
    ['收支编码', '姓名'],
    ['A1', '张三'],
    ['', '李四'],
    [],
    ['A2', '王五'],
  ]
  const parsed = parseSheet(data, ['收支编码'])
  assert.equal(parsed.headerRowIndex, 1)
  assert.deepEqual(parsed.fields, ['收支编码', '姓名'])
  assert.deepEqual(parsed.rows, [{ 收支编码: 'A1', 姓名: '张三' }, { 收支编码: 'A2', 姓名: '王五' }])
  assert.equal(parsed.skipped, 1)
})

test('importSheet 模糊匹配：宽松归一 + 表头同义词解析', async () => {
  const { normalizeLoose, matchCandidate, resolveHeader } = await loadImportSheet()
  // 全角、空白、括号说明、导出前缀都归一到同一个词
  assert.equal(normalizeLoose('d_周 一'), '周一')
  assert.equal(normalizeLoose('劳动项目（名称）'), '劳动项目名称')
  assert.equal(normalizeLoose('ＤＡＹ＿１'), 'day1')
  assert.equal(normalizeLoose('星期日'), '周日')
  assert.equal(normalizeLoose('礼拜天'), '周日')
  assert.equal(normalizeLoose('周1'), '周一')
  assert.equal(normalizeLoose('星期7'), '周日')

  // 精确命中优先；包含关系（项目 ⊂ 劳动项目）次之
  assert.deepEqual(matchCandidate('项目', ['项目', '劳动项目']), { value: '项目', score: 1, exact: true })
  assert.equal(matchCandidate('劳动项目', ['项目', '人数']).value, '项目')

  // 多个候选同分时不擅自选择，交回候选让调用方提示
  const tie = matchCandidate('扫地', ['扫地拖地', '扫地擦窗'])
  assert.equal(tie.value, null)
  assert.deepEqual(tie.ambiguous, ['扫地拖地', '扫地擦窗'])

  // 表头按候选顺序匹配：文件里的「劳动项目 / 星期一」都能被认出来
  assert.equal(resolveHeader(['劳动项目', '星期一'], ['项目', '劳动项目']), '劳动项目')
  assert.equal(resolveHeader(['劳动项目', '星期一'], ['周一']), '星期一')
  assert.equal(resolveHeader(['劳动项目', '礼拜天'], ['周日']), '礼拜天')
})

test('detectHeader：按已知字段清单识别表头，避免把数据行/说明行当表头', async () => {
  const { parseSheet } = await loadImportSheet()
  const data = [
    ['值日安排表'],
    ['说明：项目后面填学生姓名'],
    ['劳动项目', '', '周一', '星期二'],
    ['扫地', '张三', '李四', '王五'], // 数据行非空格比表头更多
    ['拖地', '赵六', '钱七', '孙八'],
  ]
  const parsed = parseSheet(data, [['项目', '劳动项目']], ['项目', '周一', '周二'])
  assert.equal(parsed.headerRowIndex, 2)
  assert.deepEqual(parsed.fields, ['劳动项目', '周一', '星期二'])
  // 空表头那一列只跳过自己：周一/星期二仍取第 2/3 列
  assert.deepEqual(parsed.rows, [
    { 劳动项目: '扫地', 周一: '李四', 星期二: '王五' },
    { 劳动项目: '拖地', 周一: '钱七', 星期二: '孙八' },
  ])
})

test('parseSheet：必填列支持同义写法，不再因表头差异过滤整表', async () => {
  const { parseSheet } = await loadImportSheet()
  const data = [
    ['劳动项目', '人数'],
    ['扫地', '2'],
  ]
  const parsed = parseSheet(data, [['项目', '劳动项目']])
  assert.equal(parsed.skipped, 0)
  assert.deepEqual(parsed.rows, [{ 劳动项目: '扫地', 人数: '2' }])
  assert.deepEqual(parsed.requiredColumns, ['劳动项目'])
  assert.deepEqual(parsed.missingRequired, [])

  // 完全认不到的必填列：明确回传缺失列名，供弹窗提示
  const miss = parseSheet([['姓名', '学号'], ['张三', '1001']], [['项目', '劳动项目']])
  assert.deepEqual(miss.missingRequired, ['项目'])
  assert.deepEqual(miss.rows, [])
})

test('parseSheet：同名表头加序号后缀，两列数据都保留', async () => {
  const { parseSheet } = await loadImportSheet()
  const data = [
    ['姓名', '备注', '备注'],
    ['张三', 'A', 'B'],
  ]
  const parsed = parseSheet(data)
  // 后缀是 `_2` 而不是 ` (2)`：这些 name 会原样作为列名 POST 给后端，
  // 而 assertValidColumn 的白名单 /^[a-zA-Z0-9_一-龥]+$/ 不接受空格与括号，
  // 用 ` (2)` 会让含同名表头的 Excel 整体导入失败。改回括号前请先看 importSheet.js 里的注释。
  assert.deepEqual(parsed.fields, ['姓名', '备注', '备注_2'])
  assert.deepEqual(parsed.rows, [{ 姓名: '张三', 备注: 'A', '备注_2': 'B' }])
})

// =========================================================================
// fileName：导出/保存文件名清洗（B11-10）
// =========================================================================
test('sanitizeFileName：替换 Windows 非法字符并去掉末尾点/空格', async () => {
  const { sanitizeFileName } = await loadFileName()
  assert.equal(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j.csv'), 'a_b_c_d_e_f_g_h_i_j.csv')
  assert.equal(sanitizeFileName('导出.csv '), '导出.csv')
  assert.equal(sanitizeFileName('导出.'), '导出')
  assert.equal(sanitizeFileName('  '), '导出文件')
  assert.equal(sanitizeFileName('', '空白名'), '空白名')
  assert.equal(sanitizeFileName(null), '导出文件')
})

test('sanitizeFileName：超长文件名截断到 120 字符', async () => {
  const { sanitizeFileName } = await loadFileName()
  assert.equal(sanitizeFileName('名'.repeat(300)).length, 120)
})

test('sanitizeFileName：目录穿越片段被压平成纯文件名（不含路径分隔符）', async () => {
  const { sanitizeFileName } = await loadFileName()
  // 返回值会作为保存对话框的建议文件名，不能把 ../ 或盘符路径原样带出去
  assert.equal(sanitizeFileName('../x'), '.._x')
  assert.equal(sanitizeFileName('../../etc/passwd'), '.._.._etc_passwd')
  assert.equal(sanitizeFileName('C:\\Windows\\evil.exe'), 'C__Windows_evil.exe')
  assert.equal(sanitizeFileName('..'), '导出文件') // 只有点，去尾点后为空 → 兜底
  assert.equal(sanitizeFileName('a\u0000b'), 'a_b')  // 控制字符一并替换
  for (const bad of ['../x', '../../etc/passwd', 'C:\\Windows\\evil.exe', 'a\u0000b', '..\\..\\x']) {
    const out = sanitizeFileName(bad)
    assert.equal(/[\\/]/.test(out), false, `「${bad}」清洗后仍含路径分隔符：${out}`)
    assert.equal(out.includes('..' + path.sep), false, `「${bad}」清洗后仍含上跳目录：${out}`)
  }
})

// =========================================================================
// localDateStr：本地日期键（B07-03 / B11-11）
// =========================================================================
const loadDateTime = () => import(pathToFileURL(abs('student-frontend/src/utils/dateTime.js')).href)

test('localDateStr：按本地时区取日期，凌晨不会被 UTC 拉回前一天', async () => {
  const { localDateStr, formatDate } = await loadDateTime()
  // 本地 00:30：toISOString 在东八区会得到前一天，localDateStr 必须留在当天
  const early = new Date(2026, 0, 1, 0, 30)
  assert.equal(localDateStr(early), '2026-01-01')
  assert.equal(localDateStr(early), formatDate(early))
  assert.equal(localDateStr(new Date(2026, 9, 28, 23, 59)), '2026-10-28')
  // 不传参时用当前时间
  assert.equal(localDateStr(), formatDate(new Date()))
})

test('localDateStr：非法日期返回空串，不产出 NaN-NaN-NaN', async () => {
  const { localDateStr } = await loadDateTime()
  assert.equal(localDateStr(new Date('not a date')), '')
  assert.equal(localDateStr('2026-13-45'), '')
})

// =========================================================================
// decodeJwtPayload：base64url 解析（P1-11 / B12-01）
// =========================================================================
const loadJwt = () => import(pathToFileURL(abs('student-frontend/src/utils/jwt.js')).href)

test('decodeJwtPayload：base64url 的 -/_ 与无 padding 都能解，中文用户名不乱码', async () => {
  const { decodeJwtPayload } = await loadJwt()
  const payload = { userId: 1, username: '班主任', exp: 1900000000, role: 'teacher' }
  const seg = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  assert.ok(/[-_]/.test(seg), '用例必须覆盖 base64url 的特殊字符')
  assert.equal(seg.includes('='), false, 'JWT 段本就不带 padding')
  assert.deepEqual(decodeJwtPayload(`header.${seg}.sig`), payload)
})

test('decodeJwtPayload：缺段/非法内容返回 null，不抛错', async () => {
  const { decodeJwtPayload } = await loadJwt()
  assert.equal(decodeJwtPayload(''), null)
  assert.equal(decodeJwtPayload('abc'), null)
  assert.equal(decodeJwtPayload(null), null)
  assert.equal(decodeJwtPayload('a.!!!.c'), null)
})

// =========================================================================
// createSerialSaver：串行保存（P1-09 / B07-01 / B07-02）
// =========================================================================
const loadSerialSaver = () => import(pathToFileURL(abs('student-frontend/src/utils/serialSaver.js')).href)

test('createSerialSaver：在途期间的多次请求合并，不并发发请求', async () => {
  const { createSerialSaver } = await loadSerialSaver()
  let calls = 0
  let release
  // quietMs: 0 —— 本例只测「并发合并」这一条契约，不掺防抖。
  //   默认带 300ms 静默期时，3 次同步 request 都落在静默期内 → 合并成**一次**保存，
  //   saveFn 还没被调用（calls 仍是 0）→ 断言「首轮已在途」就不成立了。
  //   防抖本身的行为由 testjs/behavior/serialSaver.test.js 专门守。
  const saver = createSerialSaver(async () => {
    calls++
    if (calls === 1) await new Promise((r) => { release = r })
  }, { quietMs: 0 })
  const p1 = saver.request()
  assert.equal(saver.busy, true)
  const p2 = saver.request()
  const p3 = saver.request()
  assert.equal(calls, 1, '同一时刻只能有一个保存在途')
  release()
  assert.deepEqual(await Promise.all([p1, p2, p3]), [true, true, true])
  assert.equal(calls, 2, '三轮请求应合并为「首轮 + 结束后一次」')
  assert.equal(saver.busy, false)
})

test('createSerialSaver：失败返回 false 并记录错误，恢复后可再次保存', async () => {
  const { createSerialSaver } = await loadSerialSaver()
  let failing = true
  let calls = 0
  const saver = createSerialSaver(async () => {
    calls++
    if (failing) throw new Error('boom')
  })
  assert.equal(await saver.request(), false)
  assert.equal(saver.error.message, 'boom')
  failing = false
  assert.equal(await saver.request(), true)
  assert.equal(saver.error, null)
  assert.equal(calls, 2)
})

// =========================================================================
// fairFill：权重公平分配（P1-12 / B09-02）
// =========================================================================
const loadDutyPipeline = () => import(pathToFileURL(abs('student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.pipeline.js')).href)

function fairCtx(overrides) {
  // ctx 契约：状态为 ref（.value 访问），跨模块方法经 Object.assign 回填。
  // 这里的用例只测「公平分配算法」本身，人标识用恒等 key（key 就是名字），
  // key 的转换规则由 duty-ledger-by-id 的用例单独覆盖。
  const ctx = {
    studentKeys: { value: [] },
    weights: { value: {} },
    ledger: { value: {} },
    ledgerByName: { value: {} },
    keyOfValue: (v) => String(v == null ? '' : v).trim(),
    valueOfKey: (k) => k,
    nameOfKey: (k) => k,
    toKeyCells: (cells) => cells,
    toValueCells: (cells) => cells,
    satisfaction: { value: {} },
    ...overrides,
  }
  // 数据源决定参与排表的学生池（poolKeys）：本用例只测公平分配本身，池与名册保持一致
  if (!overrides || !overrides.poolKeys) ctx.poolKeys = { value: ctx.studentKeys.value }
  return ctx
}

test('fairFill：学生名单为空时返回全空槽位，不因取模 0 崩溃', async () => {
  const { useDutyArrangementPipeline } = await loadDutyPipeline()
  const ctx = fairCtx()
  const m = useDutyArrangementPipeline(ctx, [])
  Object.assign(ctx, m)
  const slots = [{ item: '扫地', day: '周一', k: 0 }, { item: '拖地', day: '周二', k: 0 }]
  assert.deepEqual(m.fairFill(slots), ['', ''])
})

test('fairFill：名单非空时按账本降序轮询，槽位不足则循环使用学生', async () => {
  const { useDutyArrangementPipeline } = await loadDutyPipeline()
  const ctx = fairCtx({ studentKeys: { value: ['甲', '乙'] }, ledger: { value: { 甲: 5, 乙: 1 } } })
  const m = useDutyArrangementPipeline(ctx, [])
  Object.assign(ctx, m)
  const slots = [
    { item: '扫地', day: '周一', k: 0 },
    { item: '拖地', day: '周一', k: 0 },
    { item: '擦窗', day: '周二', k: 0 },
  ]
  assert.deepEqual(m.fairFill(slots), ['甲', '乙', '甲'])
})

// =========================================================================
// dirOf：相册索引的目录列（B11-12）
// =========================================================================
test('dirOf：根目录与盘符根不被整条路径吞掉', async () => {
  const { dirOf } = await loadAlbumIndexBuilder()
  assert.equal(dirOf('/a.jpg'), '/')
  assert.equal(dirOf('C:\\a.jpg'), 'C:\\')
  assert.equal(dirOf('C:/photos/a.jpg'), 'C:/photos')
  assert.equal(dirOf('D:\\photos\\sub\\a.jpg'), 'D:\\photos\\sub')
  assert.equal(dirOf('a.jpg'), '')
})

// =========================================================================
// normalizeAsk / _isSingleUnpicked：畸形 ask_user 结构防御（B11-07）
// =========================================================================
const loadAiMessages = () => import(pathToFileURL(abs('student-frontend/src/composables/ai/aiMessages.js')).href)
const loadAiComposerAsk = () => import(pathToFileURL(abs('student-frontend/src/components/ai/AiComposer/AiComposer.ask.js')).href)

test('normalizeAsk：缺 questions/options 时补成数组，不抛错', async () => {
  const { normalizeAsk } = await loadAiMessages()
  assert.deepEqual(normalizeAsk({ answered: false }).questions, [])
  assert.deepEqual(normalizeAsk({ questions: [{ question: '选哪个' }] }).questions[0].options, [])
  assert.deepEqual(normalizeAsk({ questions: [{ question: 'a', options: ['x'] }] }).questions[0].options, ['x'])
  assert.equal(normalizeAsk(null), null)
})

test('_isSingleUnpicked：缺 options 的题按「无选项」处理，不抛 TypeError', async () => {
  const { _isSingleUnpicked } = await loadAiComposerAsk()
  assert.equal(_isSingleUnpicked(null), false)
  assert.equal(_isSingleUnpicked({ multiple: false }), false)
  assert.equal(_isSingleUnpicked({ multiple: false, options: [] }), false)
  assert.equal(_isSingleUnpicked({ multiple: false, options: ['a'] }), true)
  assert.equal(_isSingleUnpicked({ multiple: false, options: ['a'], picked: 'a' }), false)
})


// =========================================================================
// createLatest：异步竞态序号守卫（全库唯一实现，utils/latestOnly.js）
// 迁移自 5 处手写的 `let xxxSeq = 0`，这里锁住语义，防止以后被改成
// 「共享计数器」（会导致两个组件互相作废对方请求）。
// 2026-11-04：原先还有一份 composables/useSeq.js（take/isLatest），
//   两份近似封装并存 → 合并到 utils/latestOnly.js（begin/isCurrent），
//   `current()` 能力从 useSeq 搬了过来。
// =========================================================================
const loadSeq = () => import(pathToFileURL(abs('student-frontend/src/utils/latestOnly.js')).href)

test('createLatest：begin 递增，isCurrent 只认最新号', async () => {
  const { createLatest } = await loadSeq()
  const seq = createLatest()
  const a = seq.begin()
  const b = seq.begin()
  assert.equal(a, 1)
  assert.equal(b, 2)
  assert.equal(seq.isCurrent(a), false, '旧号必须被判为过期')
  assert.equal(seq.isCurrent(b), true)
})

test('createLatest：current 读当前号但不递增（同一批请求的第二阶段沿用）', async () => {
  const { createLatest } = await loadSeq()
  const seq = createLatest()
  const a = seq.begin()
  assert.equal(seq.current(), a)
  assert.equal(seq.current(), a, 'current 不能改变序号')
  assert.equal(seq.isCurrent(a), true)
})

test('createLatest：invalidate 作废所有在途请求', async () => {
  const { createLatest } = await loadSeq()
  const seq = createLatest()
  const a = seq.begin()
  seq.invalidate()
  assert.equal(seq.isCurrent(a), false, 'invalidate 后旧号必须失效')
  const b = seq.begin()
  assert.equal(seq.isCurrent(b), true)
  assert.equal(seq.isCurrent(a), false)
})

test('createLatest：两次调用互不干扰（不能是模块级共享计数器）', async () => {
  const { createLatest } = await loadSeq()
  const one = createLatest()
  const two = createLatest()
  const a = one.begin()
  const b = two.begin()
  assert.equal(a, 1)
  assert.equal(b, 1, '两个实例各自从 1 开始')
  one.begin()
  assert.equal(one.isCurrent(a), false)
  assert.equal(two.isCurrent(b), true, '另一个实例的号不受影响')
})

// =========================================================================
// reportError：错误上报的分级与文案口径
// 锁住三件事：① log/silent 不打扰用户 ② 技术性后端消息不外露 ③ 动作名优先
// =========================================================================
const loadReportError = () => import(pathToFileURL(abs('student-frontend/src/utils/reportError.js')).href)
const loadNotif = () => import(pathToFileURL(abs('student-frontend/src/composables/useNotification.js')).href)

// 读通知列表并把定时器清掉：error 级默认挂 5 秒 setTimeout，不清会让测试进程空等
async function withNotifications(fn) {
  const { useNotification } = await loadNotif()
  const list = useNotification().notifications
  list.splice(0).forEach((n) => clearTimeout(n.timer))
  try {
    return await fn(list)
  } finally {
    list.splice(0).forEach((n) => clearTimeout(n.timer))
  }
}

const httpErr = (msg) => ({ response: { data: { error: msg } } })

test('reportError：user 档弹提示，无后端消息时用「动作+结果」', async () => {
  const { reportError } = await loadReportError()
  await withNotifications((list) => {
    reportError(new Error('boom'), { action: '保存', hint: '改动未保存' })
    assert.equal(list.length, 1)
    assert.equal(list[0].message, '保存失败，改动未保存')
  })
})

test('reportError：log / silent 档不弹给用户', async () => {
  const { reportError } = await loadReportError()
  await withNotifications((list) => {
    assert.equal(reportError(new Error('x'), { level: 'log' }), false)
    assert.equal(reportError(new Error('y'), { level: 'silent' }), false)
    assert.equal(list.length, 0, '日志档与静默档都不该产生通知')
  })
})

test('reportError：后端可读消息会拼进文案', async () => {
  const { reportError } = await loadReportError()
  await withNotifications((list) => {
    reportError(httpErr('该用户名已被占用'), { action: '改名' })
    assert.equal(list[0].message, '改名失败：该用户名已被占用')
  })
})

test('reportError：技术性后端消息被过滤成通用文案', async () => {
  const { reportError } = await loadReportError()
  await withNotifications((list) => {
    reportError(httpErr('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.username'), { action: '写入' })
    assert.equal(list[0].message, '写入失败，请重试', '不该把 SQL 报错摆给用户')
    reportError(httpErr('Cannot read properties of undefined (reading "id")'), { action: '读取' })
    assert.equal(list[1].message, '读取失败，请重试')
  })
})

test('reportError：无 action 时退化为通用文案；脏输入不抛', async () => {
  const { reportError } = await loadReportError()
  await withNotifications((list) => {
    reportError(null)
    assert.equal(list[0].message, '操作失败，请重试')
    // 后两次没有 action 也没有后端消息 → 文案同上，被 useNotification 按「同文案合并」归并。
    // 这正好也锁住了合并机制：连续失败不会刷出三条一样的提示。
    reportError('纯字符串错误')
    reportError({})
    assert.equal(list.length, 1, '同文案应合并成一条')
    assert.equal(list[0].count, 3, '合并后计数应为 3')
  })
})

// =========================================================================
// HTML 导出：静态表格，不带「拖拽调换行列」（2026-11-14 移除）
//   产物级判据：从源码切出 exportHTMLTable 真跑一遍，断言生成的 HTML 里
//   没有脚本 / 手柄 / 拖拽样式。只注入方法体用到的外部名，绕开
//   saveFile.js 里 Vite 专属的 JSON import（Node 直接 import 会报
//   ERR_IMPORT_ATTRIBUTE_MISSING）。最后两条 assert.throws 是变异反证。
// =========================================================================
const HTML_EXPORTERS = abs('student-frontend/src/components/import-export/ExportExcel/ExportExcel.exporters.js')

function assertStaticHtml(html) {
  assert.match(html, /^<!DOCTYPE html>/, '仍要生成完整 HTML 文件')
  assert.match(html, /<table class="dt">/, '表格本体不能丢')
  assert.match(html, /<\/tbody><\/table><\/body><\/html>$/, 'HTML 必须正确收尾')
  assert.doesNotMatch(html, /<script/i, '不许内嵌脚本')
  assert.doesNotMatch(html, /grip|⠿|data-col-handle|data-row-handle|pointerdown|drag-src|is-dragging|class="tip"/, '不许残留拖拽手柄或提示')
}

function loadHtmlExporter() {
  const src = fs.readFileSync(HTML_EXPORTERS, 'utf8')
  const a = src.indexOf('    async exportHTMLTable(')
  const b = src.indexOf('    // ==================== CSV ====================', a)
  assert.ok(a > 0 && b > a, '必须能切出 exportHTMLTable 方法体')
  let body = src.slice(a, b).trimEnd()
  if (body.endsWith(',')) body = body.slice(0, -1)
  const code = body.replace('async exportHTMLTable(', 'async function exportHTMLTable(') + '\nreturn exportHTMLTable;'
  return (ctx, saveFile) => new Function('ctx', 'saveFile', 'Blob', code)(ctx, saveFile, Blob)
}

test('HTML 导出产物是静态表格，不含拖拽调换行列', async () => {
  const exportHTMLTable = loadHtmlExporter()
  let saved = null
  const ctx = {
    escapeHtml: (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]),
    isAisleColumn: (h) => h === '走廊',
    isRowNumColumn: (h) => h === '行号',
    reportProgress: () => {},
  }
  const saveFile = async (name, blob) => { saved = { name, html: await blob.text() }; return name }
  await exportHTMLTable(ctx, saveFile)(
    [{ 姓名: '张三', 学号: '001' }, { 姓名: '李四', 学号: '002' }],
    [{ name: '姓名' }, { name: '学号' }],
    '测试表'
  )
  assert.ok(saved, '必须走到写盘出口')
  assert.equal(saved.name, '测试表.html')
  const html = saved.html.trim()
  assertStaticHtml(html)
  assert.match(html, /张三/, '数据行不能丢')
  assert.equal((html.match(/<tr>/g) || []).length, 3, '1 行表头 + 2 行数据都要在')

  // 变异反证：把脚本 / 手柄塞回产物，判据必须变红（否则这条判据是假绿）
  assert.throws(() => assertStaticHtml(html.replace('</head>', '<script>drag()</script></head>')), /不许内嵌脚本/)
  assert.throws(() => assertStaticHtml(html.replace('<table', '<span class="grip" data-col-handle>⠿</span><table')), /不许残留拖拽手柄/)
})

// =========================================================================
// 导出视觉统一（2026-11-14）：表头只有一份蓝 #3b82f6；图片单元格文字垂直居中、无圆角
//   源码判据锁「所有格式取同一常量」，产物判据真跑 buildHTMLString 看生成的样式串。
// =========================================================================
function assertExportVisualContract(src) {
  assert.match(src, /const EXPORT_HEAD_BG = '#3b82f6'/, '图片 / 离屏表头必须取 HTML 表头蓝')
  assert.match(src, /const EXPORT_HEAD_RGB = \[59, 130, 246\]/, 'PDF 填充色必须与 #3b82f6 对应')
  assert.match(src, /fillColor: EXPORT_HEAD_RGB/, 'PDF 表头填充必须取同一常量')
  assert.equal((src.match(/fgColor: \{ argb: EXPORT_HEAD_ARGB \}/g) || []).length, 2, '普通 + 分组 Excel 表头都要填色')
  assert.match(src, /const SCREENSHOT_CELL = '[^']*line-height:34px[^']*border-radius:0;'/, '单元格必须等高 line-height 且清圆角')
  assert.equal((src.match(/onclone: \(_, cloned\) => normalizeScreenshotTable\(cloned\)/g) || []).length, 4, '4 处 html2canvas 截图都要走统一预处理')
  assert.match(src, /if \(data\.row\.section === 'head'\) return;/, 'PDF 行样式不许把表头白字改回黑字')
  assert.doesNotMatch(src, /#4CAF50/, '不许再出现旧的绿色表头')
  // HTML 导出：走廊列也是表头，必须跟其它 th 一样是蓝色；灰色只给数据区的走廊格
  assert.match(src, /table\.dt thead th\.aisle \{ width: 36px; \}/, '表头走廊列要显式留宽并继承蓝色')
  assert.doesNotMatch(src, /th\.aisle[^{]*\{[^}]*background:\s*#e5e7eb/, '走廊列表头不许染成灰色')
  assert.match(src, /table\.dt td\.aisle \{[^}]*background: #e5e7eb/, '数据区走廊格仍保持灰色')
}

test('导出表头统一蓝、图片单元格垂直居中', () => {
  const src = fs.readFileSync(HTML_EXPORTERS, 'utf8')
  assertExportVisualContract(src)

  // 产物级：切出 buildHTMLString 真跑，确认样式串真的进了生成的 HTML
  const a = src.indexOf('    buildHTMLString(rows, fields, filename) {')
  const b = src.indexOf('    // ==================== PDF ====================', a)
  assert.ok(a > 0 && b > a, '必须能切出 buildHTMLString 方法体')
  let body = src.slice(a, b).trimEnd()
  if (body.endsWith(',')) body = body.slice(0, -1)
  const code = body.replace('buildHTMLString(rows, fields, filename) {', 'function buildHTMLString(rows, fields, filename) {') + '\nreturn buildHTMLString;'
  const mockCtx = {
    escapeHtml: (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]),
    isPodiumRowWithRowNum: () => false,
  }
  const headBg = src.match(/const EXPORT_HEAD_BG = '([^']*)'/)
  const headFg = src.match(/const EXPORT_HEAD_FG = '([^']*)'/)
  const cellStyle = src.match(/const SCREENSHOT_CELL = '([^']*)'/)
  assert.ok(headBg && headFg && cellStyle, '必须能取出源码里的真实常量')
  const build = new Function('ctx', 'EXPORT_HEAD_BG', 'EXPORT_HEAD_FG', 'SCREENSHOT_CELL', code)(
    mockCtx, headBg[1], headFg[1], cellStyle[1]
  )
  const out = build([{ 姓名: '张三', 学号: '001' }], [{ name: '姓名' }, { name: '学号' }], '测试表')
  assert.match(out, /background-color:#3b82f6/, '表头必须是导出蓝')
  assert.match(out, /line-height:34px/, '单元格必须等高行高（文字才不会踩底线）')
  assert.match(out, /border-radius:0/, '表格必须直角')
  assert.match(out, /张三/, '数据不能丢')

  // 变异反证：任一处退回旧做法，判据必须变红
  assert.throws(() => assertExportVisualContract(src.replace('fillColor: EXPORT_HEAD_RGB', 'fillColor: [255, 255, 255]')), /PDF 表头填充/)
  assert.throws(() => assertExportVisualContract(src.replace(/line-height:34px/, 'line-height:20px')), /等高 line-height/)
  assert.throws(() => assertExportVisualContract(src + '\n// #4CAF50'), /旧的绿色表头/)
  assert.throws(() => assertExportVisualContract(src.replace("if (data.row.section === 'head') return;", '')), /表头白字/)
  assert.throws(() => assertExportVisualContract(src.replace('table.dt thead th.aisle { width: 36px; }', 'table.dt th.aisle { background: #e5e7eb; }')), /走廊列表头不许染成灰色|表头走廊列/)
})

// =========================================================================
// 纯文本导出（2026-11-15）：首行标题 + 按显示宽度空格对齐，取代 Tab 分隔
// =========================================================================
function displayWidth(str) {
  let n = 0
  for (const ch of str) n += /[^\x00-\xff]/u.test(ch) ? 2 : 1
  return n
}

function makeBuildTxt(src) {
  const a = src.indexOf('    buildTxt(headers, bodyRows, title) {')
  const b = src.indexOf('    async exportTXT(', a)
  assert.ok(a > 0 && b > a, '必须能切出 buildTxt 方法体')
  let body = src.slice(a, b).trimEnd()
  if (body.endsWith(',')) body = body.slice(0, -1)
  const code = body.replace('buildTxt(headers, bodyRows, title) {', 'function buildTxt(headers, bodyRows, title) {') + '\nreturn buildTxt;'
  return new Function(code)()
}

function assertTxtContract(src) {
  assert.equal((src.match(/buildTxt\([^\n]*filename\)/g) || []).length, 2, '普通导出与分组导出都要传标题')
  const out = makeBuildTxt(src)(['姓名', '学号', '备注'], [
    ['张三', '001', '第一行'],
    ['欧阳娜娜', '002', 'A'],
  ], '学生名单')
  const lines = out.replace(/\r\n$/, '').split('\r\n')
  assert.equal(lines[0], '学生名单', '首行必须是标题')
  assert.equal(lines[1], '========', '标题下划线必须与标题等宽')
  assert.equal(lines[2], '', '标题与表格之间空一行')
  assert.match(lines[4], /^-+  -+  -+$/, '表头下要有等宽分隔线')
  // 每行第一列补齐后的「第二列起点」必须一致 —— 这才是真对齐，不是看着像
  const secondColStart = (line) => {
    const m = line.match(/^(\S+)( +)(\S+)/)
    assert.ok(m, '每行都要有列分隔空格（第二列起点才可比对）')
    return displayWidth(m[1]) + m[2].length
  }
  const starts = [lines[3], lines[5], lines[6]].map(secondColStart)
  assert.equal(new Set(starts).size, 1, '表头与数据行的第二列起点必须一致')
  assert.equal(displayWidth(lines[1]), displayWidth('学生名单'), '中文按 2 宽：下划线与标题等宽')
  assert.match(lines[5], /^张三 /, '短单元格右侧要补空格')
}

test('纯文本导出有标题且按显示宽度对齐', () => {
  const src = fs.readFileSync(HTML_EXPORTERS, 'utf8')
  assertTxtContract(src)
  // 变异反证：任一处退回旧做法，判据必须变红
  assert.throws(() => assertTxtContract(src.replace('? 2 : 1', '? 1 : 1')), /标题下划线必须与标题等宽|中文按 2 宽/)
  assert.throws(() => assertTxtContract(src.replace('title ?', "'' ?")), /首行必须是标题/)
  assert.throws(() => assertTxtContract(src.replace("join('  ')", "join('\\t')")), /列分隔空格/)
  assert.throws(() => assertTxtContract(src.replace(/buildTxt\([^\n]*filename\)/, 'buildTxt(h, b)')), /都要传标题/)
})

// =========================================================================
// 值日导出列名（2026-11-15）：内部键 d_ 不许再当表头漏进导出文件
// =========================================================================
const DUTY_VIEW = abs('student-frontend/src/views/DutyView.vue')

function dutyFieldsBlock(src, constName) {
  const a = src.indexOf(`const ${constName} = computed(() => [`)
  const b = src.indexOf('])', a)
  assert.ok(a > 0 && b > a, `必须能切出 ${constName} 定义`)
  return src.slice(a, b)
}

function assertDutyExportHeaders(src) {
  assert.doesNotMatch(src, /name:\s*'d_'\s*\+/, '导出 fields 不许再拼 d_ 前缀')
  assert.doesNotMatch(src, /row\['d_'\s*\+\s*d\]/, '导出行不许再写 d_ 键')
  assert.match(dutyFieldsBlock(src, 'exportFields'), /map\(d => \(\{ name: d \}\)\)/, '当前值日导出列名用星期名')
  assert.match(dutyFieldsBlock(src, 'historyExportFields'), /map\(d => \(\{ name: d \}\)\)/, '历史记录导出列名用星期名')
  assert.equal((src.match(/row\[d\] =/g) || []).length, 3, '三处导出行（当前/模板、权重、历史）都要同步改')
}

test('值日导出表头不带 d_ 内部前缀，导入端仍兼容旧表头', async () => {
  const src = fs.readFileSync(DUTY_VIEW, 'utf8')
  assertDutyExportHeaders(src)

  // 产物级：真跑 buildExportRows，确认行对象的键就是星期名（不是 d_周一）
  const a = src.indexOf('function buildExportRows(cells) {')
  const b = src.indexOf('const activeExportRows', a)
  assert.ok(a > 0 && b > a, '必须能切出 buildExportRows')
  const build = new Function('settingsItems', 'settingsDays', src.slice(a, b) + '\nreturn buildExportRows;')(
    { value: [{ name: '擦黑板' }, { name: '扫地' }] },
    { value: ['周一', '周二'] }
  )
  const row = build({ 擦黑板: { 周一: ['张三'], 周二: ['李四'] } })[0]
  assert.deepEqual(Object.keys(row), ['项目', '周一', '周二'])
  assert.equal(row['周一'], '张三')

  // 历史导出的旧文件（表头带 d_）仍要能导回来
  const { normalizeLoose } = await loadImportSheet()
  assert.equal(normalizeLoose('d_周一'), normalizeLoose('周一'))

  // 变异反证
  const v1 = src.replace('name: d }))', "name: 'd_' + d }))")
  assert.throws(() => assertDutyExportHeaders(v1), /不许再拼 d_ 前缀/)
  const v2 = src.replace(/row\[d\] =/g, "row['d_' + d] =")
  assert.throws(() => assertDutyExportHeaders(v2), /不许再写 d_ 键|三处导出行/)
  const v3 = src.replace('name: d }))', "name: 'day_' + d }))")
  assert.throws(() => assertDutyExportHeaders(v3), /当前值日导出列名用星期名/)
})
