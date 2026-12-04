// =========================================================================
// capacity-prompt-consistency.test.js —— 容量提示交互对齐（2026-12-05）
//
// 三处设置/排表弹窗统一：容量不足时给行内即时提示 + 确定时弹告知框，
// 但都不拦设置（确认后照常保存/照排），也不改后端守卫与截断语义。
// 本轮五件事：
//   ① 值日智能排表「人数不足提示」弹窗加「取消」按钮（只关提示）
//   ② 值日设置弹窗加行内「少人」提示（与保存确认同口径 slotCountOf）
//   ③ 分组设置告知框去掉「取消」（只有一个确定，点了照常保存）
//   ④ 座位设置弹窗加行内「少人」提示（formulaTypes + usableSeatCount 真算）
//   ⑤ 座位智能排表：缺座时点确定弹告知框，确认后照排（原本置灰硬拦，弹不出提示）
//
// 变异反证：①取消按钮改回不显示；②行内提示接线摘掉；③座位 prop 不传；④座位排表退回硬拦 —— 都必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')
const DUTY_ARRANGE = 'student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.vue'
const DUTY_OPTIONS = 'student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.options.js'
const DUTY_SETTINGS = 'student-frontend/src/components/dialogs/DutySettingsDialog.vue'
const GROUP_VIEW = 'student-frontend/src/views/GroupManageView.vue'
const SEAT_SETTINGS = 'student-frontend/src/components/dialogs/SeatSettingsDialog.vue'
const SEAT_VIEW = 'student-frontend/src/views/SeatView.vue'
const SEAT_ARRANGE_VUE = 'student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.vue'
const SEAT_ARRANGE_OPTIONS = 'student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.options.js'

// ---------- ① 值日排表人数不足弹窗：加取消按钮 ----------
test('值日排表人数不足弹窗：有取消按钮，只关提示不排表', () => {
  const vue = read(DUTY_ARRANGE)
  assert.match(vue, /:show-cancel="true"/, '弹窗要显示取消按钮')
  assert.match(vue, /cancel-text="取消"/)
  assert.match(vue, /@cancel="cancelSlotWarning"/)

  const options = read(DUTY_OPTIONS)
  assert.match(options, /cancelSlotWarning\(\)\s*\{[\s\S]{0,160}slotWarningVisible\.value = false/,
    '取消只关提示，不调 doStart、不跳设置')
  const body = options.slice(options.indexOf('cancelSlotWarning()'))
  assert.doesNotMatch(body.slice(0, 120), /doStart\(|emit\('open-settings'\)/, '取消不能排表或跳设置')
  assert.match(vue, /cancelSlotWarning,/, '方法要从 options 解构到模板')
})

// ---------- ② 值日设置：行内少人提示，与保存确认同口径 ----------
test('值日设置：行内少人提示与保存确认共用 slotCountOf 口径', () => {
  const src = read(DUTY_SETTINGS)
  assert.match(src, /function slotCountOf\(payload\)/, '槽位数算法抽成单源')
  assert.match(src, /const currentSlotCount = computed\(\(\) => slotCountOf\(buildPayload\(\)\)\)/,
    '行内提示读当前表单的槽位数')
  assert.match(src, /const capacityShortage = computed\(\(\) =>\s*Math\.max\(0, props\.studentCount - currentSlotCount\.value\)/)
  assert.match(src, /v-if="capacityShortage > 0"/, '行内提示触发条件在')
  assert.match(src, /\{\{ capacityShortage \}\}/, '行内提示绑定了落选人数——接线在，文案措辞不管')
  // 保存确认也走 slotCountOf，不能两处各自算
  const save = src.slice(src.indexOf('function save()'))
  assert.match(save.slice(0, 900), /const total = slotCountOf\(payload\)/, '保存确认复用同一算法')
})

// ---------- ③ 分组设置告知框：无取消，点了照常保存 ----------
test('分组设置告知框：只有一个确定，确认后照常保存', () => {
  const src = read(GROUP_VIEW)
  const box = src.slice(src.indexOf('分组容量告知'), src.indexOf('成员姓名自动补全弹层'))
  assert.match(box, /:show-cancel="false"/, '告知框不给取消按钮')
  assert.doesNotMatch(box, /@cancel=/)
  assert.match(src, /function onCapacityNoticeConfirm\(\)[\s\S]{0,220}job\(\)/, '确认后照常执行保存——不拦设置')
})

// ---------- ④ 座位设置：行内少人提示（真跑几何纯函数） ----------
test('座位设置：行内少人提示，可用座位用 formulaTypes 真算', async () => {
  const { formulaTypes, usableSeatCount, seatColsToGrid } = await import(
    pathToFileURL(abs('student-frontend/src/composables/useSeatGrid.geometry.js')).href
  )
  // localCols 是座位列数（不含走廊）：单座 4 座列 → 网格 7 列 → 12 座；双座 4 座列 → 网格 5 列 → 12 座
  // 可用座位数 = 行数 × 座位列数，与 mode 无关（mode 只影响走廊插在哪）
  assert.equal(usableSeatCount(formulaTypes(3, seatColsToGrid(4, 'single'), 'single')), 12)
  assert.equal(usableSeatCount(formulaTypes(3, seatColsToGrid(4, 'double'), 'double')), 12)

  const src = read(SEAT_SETTINGS)
  assert.match(src, /import \{ formulaTypes, usableSeatCount, seatColsToGrid \}/, '用与保存同源的几何函数')
  assert.match(src, /seatColsToGrid\(/, '座位列数先转网格总列数，口径与保存一致')
  assert.match(src, /const capacityShortage = computed\(\(\) =>/)
  assert.match(src, /usableSeatCount\(formulaTypes\(/)
  assert.match(src, /v-if="capacityShortage > 0"/, '行内提示触发条件在')
  assert.match(src, /\{\{ capacityShortage \}\}/, '行内提示绑定了落选人数——接线在，文案措辞不管')
  // 模板表不坐人：只有实行表那个设置弹窗传 studentCount
  const view = read(SEAT_VIEW)
  assert.match(view, /:student-count="allStudents\.length"/, '实行表传学生数')
  const master = view.slice(view.indexOf('座位模板设置弹窗'), view.indexOf('座位范围缩小确认弹窗'))
  assert.doesNotMatch(master, /:student-count=/, '模板表不传学生数')
})

// ---------- ⑤ 座位智能排表：缺座时弹告知框，确认后照排 ----------
test('座位智能排表：首次点开始排表时缺座弹告知框，确认后才排', () => {
  const vue = read(SEAT_ARRANGE_VUE)
  assert.match(vue, /:visible="seatShortageVisible"/, '缺座告知框接线在')
  assert.match(vue, /title="人数不足提示"/)
  assert.match(vue, /@confirm="confirmSeatShortage"/)
  assert.match(vue, /@cancel="seatShortageVisible = false"/, '取消只关提示')

  const options = read(SEAT_ARRANGE_OPTIONS)
  // 首次排表入口：!arranged && seatShortage>0 → 弹框并 return，不先排
  const start = options.slice(options.indexOf('startArrange()'))
  assert.match(start.slice(0, 500), /!ctx\.arranged\.value && ctx\.seatShortage && ctx\.seatShortage\.value > 0/)
  assert.match(start.slice(0, 500), /ctx\.seatShortageVisible\.value = true[\s\S]{0,80}return/, '弹框后不先排')
  // 确认回调：关提示 + 真正排表（与值日 doStart / 分组 generatePreview 同款）
  assert.match(options, /confirmSeatShortage\(\)\s*\{/, '确认回调在')
  const cb = options.slice(options.indexOf('confirmSeatShortage()'))
  assert.match(cb.slice(0, 220), /ctx\.generatePreview\(\)/, '确认后才排')
  assert.match(cb.slice(0, 220), /ctx\.arranged\.value = true/, '排后置 arranged=true')
  // 新同学确认后也要过容量告知
  for (const fn of ['onParticipate()', 'onNot()']) {
    const seg = options.slice(options.indexOf(fn), options.indexOf(fn) + 260)
    assert.match(seg, /ctx\.seatShortage\.value > 0/, `${fn} 也要过容量告知`)
  }
})

test('座位智能排表：首次告知后确定按钮不再置灰，确认后能保存', () => {
  const vue = read(SEAT_ARRANGE_VUE)
  const btn = vue.match(/<button @click="confirm"[^>]*>确定<\/button>/)
  assert.ok(btn, '找到确定按钮')
  assert.doesNotMatch(btn[0], /:disabled/, '确定按钮不因缺座置灰——否则点了告知也存不了')
  // 常驻红字口径与告知框一致：只报「多少人不会进表」，不再说「请先去加座位」（存不了的意思）
  assert.match(vue, /学生人数超过座位数量，将有 \{\{ seatShortage \}\} 人不会进入座位表/)

  const options = read(SEAT_ARRANGE_OPTIONS)
  const confirm = options.slice(options.indexOf('confirm()'))
  assert.doesNotMatch(confirm.slice(0, 200), /seatShortage/, 'confirm 不再因缺座硬拦保存')
  assert.match(confirm.slice(0, 200), /ctx\.emitConfirm\(\)/, '确认后照常 emitConfirm 保存')
})

// ---------- 变异反证 ----------
test('[变异反证] 值日弹窗取消按钮改回不显示：判据必红', () => {
  const src = read(DUTY_ARRANGE)
  const broken = src.replace(':show-cancel="true"', ':show-cancel="false"')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => assert.match(broken, /:show-cancel="true"/))
})

test('[变异反证] 值日设置去掉行内提示接线：判据必红', () => {
  const src = read(DUTY_SETTINGS)
  const broken = src.replace(/v-if="capacityShortage > 0"/, '')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => assert.match(broken, /v-if="capacityShortage > 0"/))
})

test('[变异反证] 座位实行表不传 studentCount：判据必红', () => {
  const src = read(SEAT_VIEW)
  const broken = src.replace('      :student-count="allStudents.length"\n', '')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => assert.match(broken, /:student-count="allStudents\.length"/))
})

test('[变异反证] 座位确定按钮改回置灰：判据必红', () => {
  const vue = read(SEAT_ARRANGE_VUE)
  const broken = vue.replace('<button @click="confirm" class=', '<button @click="confirm" :disabled="seatShortage > 0" class=')
  assert.notEqual(broken, vue, '变异锚点未命中')
  const btn = broken.match(/<button @click="confirm"[^>]*>确定<\/button>/)
  assert.throws(() => assert.doesNotMatch(btn[0], /:disabled/))
})

test('[变异反证] 座位首次排表跳过容量告知直接排：判据必红', () => {
  const src = read(SEAT_ARRANGE_OPTIONS)
  const anchor = `      if (!ctx.arranged.value && ctx.seatShortage && ctx.seatShortage.value > 0) {
        ctx.seatShortageVisible.value = true
        return
      }
`
  const broken = src.replace(anchor, '')
  assert.notEqual(broken, src, '变异锚点未命中：首次排表告知写法变了，需同步更新变异串')
  const check = (s) => {
    const start = s.slice(s.indexOf('startArrange()'))
    assert.match(start.slice(0, 500), /!ctx\.arranged\.value && ctx\.seatShortage && ctx\.seatShortage\.value > 0/)
  }
  assert.throws(() => check(broken))
})
