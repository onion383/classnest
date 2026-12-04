// =========================================================================
// duty-enum-roundtrip.test.js —— v8 §5-4 / G11 值日枚举前后端一致性（行为测试）
//
// 用户后果：前端设置弹窗列出周期（一周/两周/一个月）与星期几，用户选完保存；
// 后端 normalizeConfig 用 CYCLES/WEEKDAYS.includes 校验，不认的值静默退回默认。
// 若两侧枚举漂移，界面能选、保存后却被改掉——用户看到「设了却没生效」。
//
// 判据是真库往返：把前端每个选项喂给后端 writeConfig → readConfig，断言原样取回。
// 不比对两份清单的键集（那是结构守卫，不是行为）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'duty-enum-roundtrip' })
const dutyConfig = require(abs('student-backend/services/dutyConfig'))

const loadFront = () => import(pathToFileURL(abs('student-frontend/src/utils/dutyColumns.js')).href)

test.after(() => fx.close())

test('G11 前端每个周期选项保存后原样取回（不被后端退回默认）', async () => {
  const { CYCLES } = await loadFront()
  assert.ok(CYCLES.length >= 3, '前端周期选项不应为空')
  for (const { value } of CYCLES) {
    fx.reset()
    dutyConfig.writeConfig('big', { cycle: value, weekday: '周三', groupType: 'big', groupCount: 3 })
    const got = dutyConfig.readConfig('big')
    assert.equal(got.cycle, value,
      `前端周期选项「${value}」保存后被后端退回「${got.cycle}」——后端 CYCLES 与前端不一致`)
  }
})

test('G11 前端每个星期选项保存后原样取回（不被后端退回默认）', async () => {
  const { WEEKDAYS } = await loadFront()
  assert.ok(WEEKDAYS.length >= 7, '前端星期选项不应为空')
  for (const weekday of WEEKDAYS) {
    fx.reset()
    dutyConfig.writeConfig('big', { cycle: 'week', weekday, groupType: 'big', groupCount: 3 })
    const got = dutyConfig.readConfig('big')
    assert.equal(got.weekday, weekday,
      `前端星期选项「${weekday}」保存后被后端退回「${got.weekday}」——后端 WEEKDAYS 与前端不一致`)
  }
})

// ---------- AI 提案预览：值日表必须按模式拆包再交给 GridView ----------
const MODE_CELLS = {
  daily: { 擦黑板: { 周一: ['张三'] }, 倒垃圾: { 周二: ['李四'] } },
  big: { 扫地: { 第1大组: ['王五'] } },
}

test('[行为] 值日 cells 按 daily/big 拆包，旧结构整体视为该模式', async () => {
  const { unpackDutyModeField } = await loadFront()
  assert.deepEqual(unpackDutyModeField(MODE_CELLS, 'daily'), MODE_CELLS.daily)
  assert.deepEqual(unpackDutyModeField(MODE_CELLS, 'big'), MODE_CELLS.big)
  assert.deepEqual(unpackDutyModeField({ 擦黑板: { 周一: ['张三'] } }, 'daily'),
    { 擦黑板: { 周一: ['张三'] } }, '旧整块结构不丢')
  assert.deepEqual(unpackDutyModeField(MODE_CELLS, 'big'), MODE_CELLS.big, '拆包不能串模式')
  assert.deepEqual(unpackDutyModeField(null, 'daily'), {}, '空值回空对象')
  assert.deepEqual(unpackDutyModeField([], 'daily'), {}, '数组不是模式表')
  // 提案里 cells 的嵌套模式值常是 JSON 文本，必须逐层解开，否则预览整张网格消失
  assert.deepEqual(unpackDutyModeField(
    { daily: JSON.stringify(MODE_CELLS.daily), big: JSON.stringify(MODE_CELLS.big) }, 'daily'),
  MODE_CELLS.daily, '模式值是 JSON 文本时也要拆出项目表')
  assert.deepEqual(unpackDutyModeField(JSON.stringify(MODE_CELLS), 'big'), MODE_CELLS.big, '整字段 JSON 文本也要解开')
})

test('[行为] 预览模式由提案标题/显式模式决定，空模式自动让位给有数据的一份', async () => {
  const { dutyModeFromLabel, pickDutyPreviewMode } = await loadFront()
  assert.equal(dutyModeFromLabel('日常值日表：周一至周五排满'), 'daily')
  assert.equal(dutyModeFromLabel('大扫除值日模板'), 'big')
  assert.equal(dutyModeFromLabel(''), null)
  assert.equal(pickDutyPreviewMode(MODE_CELLS, 'daily'), 'daily')
  assert.equal(pickDutyPreviewMode(MODE_CELLS, 'big'), 'big')
  assert.equal(pickDutyPreviewMode(MODE_CELLS, null), 'daily')
  assert.equal(pickDutyPreviewMode({ daily: {}, big: MODE_CELLS.big }, 'daily'), 'big', '目标模式空就退回有数据的模式')
  assert.equal(pickDutyPreviewMode({}, 'daily'), 'daily', '两份都空保持默认')
})

test('[行为] 值日提案还原成「劳动项目 × 星期」网格，多人拆行且接受逗号分隔文本', async () => {
  const { buildDutyGrid } = await import(pathToFileURL(abs('student-frontend/src/utils/dutyGridPreview.js')).href)
  const cells = {
    daily: { 擦黑板: { 周一: ['张三', '李四'], 周二: '王五' }, 倒垃圾: { 周一: ['赵六'] } },
    big: {},
  }
  const settings = { daily: { days: ['周一', '周二'] }, big: {} }
  // 提案里的列值常是 JSON 文本，整字段先解开再按模式拆
  const grid = buildDutyGrid(JSON.stringify(cells), JSON.stringify(settings), 'daily')
  assert.equal(grid.mode, 'daily')
  assert.deepEqual(grid.colHeaders, ['周一', '周二'])
  assert.equal(grid.rows.length, 3, '擦黑板两人拆两行 + 倒垃圾一行')
  assert.deepEqual(grid.rows.map((r) => r.label), ['擦黑板', '擦黑板', '倒垃圾'])
  assert.equal(grid.rows[0]._rowHeaderRowSpan, 2, '首行跨行合并显示项目名')
  assert.equal(grid.rows[0].cells[0].course, '张三')
  assert.equal(grid.rows[1].cells[0].course, '李四')
  assert.equal(grid.rows[0].cells[1].course, '王五', '逗号分隔文本按姓名读，不取第一个字')
  assert.equal(grid.rows[2].cells[1].course, '')
  assert.equal(buildDutyGrid({}, {}, 'daily'), null, '空数据不该渲染空网格')
})

test('[接线] 网格预览把模式拆包用在值日分支，提案把标题传下去', () => {
  const fs = require('node:fs')
  const grid = fs.readFileSync(abs('student-frontend/src/components/tables/AiGridPreview.vue'), 'utf8')
  // @pin student-frontend/src/components/tables/AiGridPreview.vue#*
  assert.match(grid, /import \{ computed, ref, watch \} from 'vue'/, 'setup 用了 computed 就必须导入，否则运行时 ReferenceError')
  // @pin student-frontend/src/components/tables/AiGridPreview.vue#*
  assert.match(grid, /pickDutyPreviewMode\(cellsField/, '值日预览必须先选模式')
  // @pin student-frontend/src/components/tables/AiGridPreview.vue#*
  assert.match(grid, /buildDutyGrid\(cellsField, settingsField, mode\)/, 'cells/settings 必须交给按模式拆包的纯函数')
  // @pin student-frontend/src/components/tables/AiGridPreview.vue#*
  assert.match(grid, /import \{ buildDutyGrid \} from/, '组件必须导入网格还原函数')
  // @pin student-frontend/src/components/tables/AiGridPreview.vue#*
  assert.doesNotMatch(grid, /const cells = parse\(row\.cells, \{\}\) \|\| \{\}/, '不能再把整块 cells 直接当项目表')
  const proposal = fs.readFileSync(abs('student-frontend/src/components/tables/AiProposalTable.vue'), 'utf8')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(proposal, /<AiGridPreview[^>]*:label="proposal\.label"/, '提案标题要传给网格预览判模式')
  // 变异反证：把拆包换成直接读整块，接线判据必须红
  const broken = grid.replace('buildDutyGrid(cellsField, settingsField, mode)', 'buildDutyGrid({})')
  assert.notEqual(broken, grid, '变异未匹配：网格还原接线')
  assert.throws(() => assert.match(broken, /buildDutyGrid\(cellsField, settingsField, mode\)/),
    undefined, '摘掉模式拆包接线后判据仍绿 = 假绿')
})
