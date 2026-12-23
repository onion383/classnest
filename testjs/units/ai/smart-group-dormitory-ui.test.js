// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// smart-group-dormitory-ui.test.js —— 宿舍智能分组的入口与未知性别提示
//
// 钉住三条不变量：
//   ① 宿舍维度不提供「性别比例」条件（普通维度仍提供）；
//   ② 点「开始排表」时，宿舍维度按未指定性别名单弹确认，确认前不排表；
//   ③ 三个按钮分别：取消不排表 / 转到学生表设置发事件 / 确定才排表。
// 两条变异反证：去掉条件屏蔽、去掉排表前检查，判据必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const PIPELINE = 'student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.pipeline.js'
const PREVIEW = 'student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.preview.js'
const ANCHOR_CHIPS = 'return isDormitory ? chips : chips.concat({ type: \'gender\', label: \'性别比例\' })'
const ANCHOR_GUARD = 'if (!ctx.arranged.value && genderNoticeBeforeArrange(ctx)) return'

function makeCtx({ isDormitory = true, unknown = [] } = {}) {
  const roster = [{ 姓名: '甲', 性别: '男' }, { 姓名: '乙', 性别: '女' }]
  const ctx = {
    groups: { value: [{ name: '男生宿舍1' }, { name: '女生宿舍1' }] },
    roster: { value: roster },
    stages: { value: [] },
    arranged: { value: false },
    dataSource: { value: 'all' },
    strangers: { value: [] },
    showNewPrompt: { value: false },
    isDormitory: { value: isDormitory },
    genderUnknownNames: { value: unknown },
    genderNoticeText: { value: '' },
    showGenderNotice: { value: false },
    capacityNoticeText: { value: '' },
    showCapacityNotice: { value: false },
    perGroupLimit: { value: 0 },
    lastResult: { value: null },
    previewGroups: { value: [] },
    satisfaction: { value: {} },
    emitted: [],
    emit: (...a) => ctx.emitted.push(a),
    showReject: () => {},
    buildAssignment: () => ({
      members: [new Set([0]), new Set([1])], leaders: [0, 1], total: 2, unassigned: 0,
    }),
  }
  return ctx
}
async function previewApi(ctx) {
  const { useSmartGroupPreview } = await loadBundledEsm(PREVIEW)
  const api = useSmartGroupPreview(ctx)
  ctx.generatePreview = api.generatePreview
  return api
}

test('可选条件：宿舍维度不提供性别比例，普通维度仍提供', async () => {
  const { conditionChipsFor } = await loadBundledEsm(PIPELINE)
  assert.deepEqual(conditionChipsFor(true).map(c => c.type), ['relation', 'identity'])
  assert.deepEqual(conditionChipsFor(false).map(c => c.type), ['relation', 'identity', 'gender'])
})

test('变异反证：去掉宿舍条件屏蔽后判据必须红', async () => {
  const mutate = (src) => {
    assert.ok(src.includes(ANCHOR_CHIPS), '变异锚点不在源码里')
    return src.replace(ANCHOR_CHIPS, 'return chips.concat({ type: \'gender\', label: \'性别比例\' })')
  }
  const { conditionChipsFor } = await loadBundledEsm(PIPELINE, mutate)
  assert.ok(conditionChipsFor(true).some(c => c.type === 'gender'), '去掉屏蔽后性别条件又出现了 —— 判据没抓到')
})

test('宿舍维度：点开始排表先弹未指定性别确认，确认前不排表', async () => {
  const ctx = makeCtx({ unknown: ['丙', '丁'] })
  const api = await previewApi(ctx)
  api.startArrange()
  assert.equal(ctx.showGenderNotice.value, true, '没弹未指定性别确认')
  assert.ok(ctx.genderNoticeText.value.includes('丙') && ctx.genderNoticeText.value.includes('丁'), '文案要列出学生')
  assert.match(ctx.genderNoticeText.value, /是否继续/, '文案要问「是否继续」')
  assert.equal(ctx.arranged.value, false, '确认前就把表排了')
})

test('普通维度：同样有未指定性别的人也不弹这个提示', async () => {
  const ctx = makeCtx({ isDormitory: false, unknown: ['丙'] })
  const api = await previewApi(ctx)
  api.startArrange()
  assert.equal(ctx.showGenderNotice.value, false, '非宿舍维度不该弹宿舍专属提示')
  assert.equal(ctx.arranged.value, true, '普通维度应直接排表')
})

test('变异反证：去掉排表前的性别检查后判据必须红', async () => {
  const mutate = (src) => {
    assert.ok(src.includes(ANCHOR_GUARD), '变异锚点不在源码里')
    return src.replace(ANCHOR_GUARD, 'if (false) return')
  }
  const { useSmartGroupPreview } = await loadBundledEsm(PREVIEW, mutate)
  const ctx = makeCtx({ unknown: ['丙'] })
  const api = useSmartGroupPreview(ctx)
  ctx.generatePreview = api.generatePreview
  api.startArrange()
  assert.equal(ctx.arranged.value, true, '去掉检查后直接排表了 —— 判据没抓到')
})

test('三个按钮：取消不排表、转到学生表发事件、确定才排表', async () => {
  const c = makeCtx({ unknown: ['丙'] })
  const a = await previewApi(c)
  a.startArrange()
  c.showGenderNotice.value = false // 模板里的「取消」直接置 false
  assert.equal(c.arranged.value, false, '取消后不该排表')

  a.startArrange()
  a.onGoStudents()
  assert.equal(c.showGenderNotice.value, false, '跳转后提示要收起')
  assert.ok(c.emitted.some(e => e[0] === 'go-students'), '没发跳转学生表事件')
  assert.equal(c.arranged.value, false, '跳转不该顺带排表')

  a.startArrange()
  a.onGenderNoticeConfirm()
  assert.equal(c.showGenderNotice.value, false)
  assert.equal(c.arranged.value, true, '点确定后才排表')
})

test('宿舍全员未指定性别：点确定后照常排空组，不报「班级学生列表为空」', async () => {
  const c = makeCtx({ unknown: ['甲', '乙'] })
  c.roster.value = []
  c.buildAssignment = () => ({ members: [[], []], leaders: [null, null], total: 2, unassigned: 2 })
  const rejects = []
  c.showReject = (m) => rejects.push(m)
  const a = await previewApi(c)
  a.startArrange()
  a.onGenderNoticeConfirm()
  assert.equal(c.arranged.value, true, '确认后应照常排表（组可以是空的）')
  assert.deepEqual(rejects, [], '名册有人、只是都没性别时不该说「班级学生列表为空」')
})

test('变异反证：恢复空名单拦截后判据必须红', async () => {
  const mutate = (src) => {
    const anchor = 'if (ctx.roster.value.length === 0 && !dormAllUnknown)'
    assert.ok(src.includes(anchor), '变异锚点不在源码里')
    return src.replace(anchor, 'if (ctx.roster.value.length === 0)')
  }
  const { useSmartGroupPreview } = await loadBundledEsm(PREVIEW, mutate)
  const c = makeCtx({ unknown: ['甲', '乙'] })
  c.roster.value = []
  c.buildAssignment = () => ({ members: [[], []], leaders: [null, null], total: 2, unassigned: 2 })
  const rejects = []
  c.showReject = (m) => rejects.push(m)
  const api = useSmartGroupPreview(c)
  c.generatePreview = api.generatePreview
  api.startArrange()
  api.onGenderNoticeConfirm()
  assert.equal(rejects.length, 1, '恢复拦截后应该报「班级学生列表为空」')
  assert.match(rejects[0], /班级学生列表为空/, '恢复拦截后判据没抓到')
})

test('接线：确认弹窗三按钮与父组件跳转都在', () => {
  const vue = fs.readFileSync(abs('student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.vue'), 'utf8')
  assert.match(vue, /extra-text="转到学生表设置"/, '缺「转到学生表设置」按钮')
  assert.match(vue, /@extra="onGoStudents"/, '第三个按钮没接跳转')
  assert.match(vue, /@confirm="onGenderNoticeConfirm"/, '确定按钮没接继续排表')
  assert.match(vue, /@cancel="showGenderNotice = false"/, '取消按钮没接收起提示')
  const view = fs.readFileSync(abs('student-frontend/src/views/GroupManageView.vue'), 'utf8')
  assert.match(view, /:is-dormitory="!!activeDim\?\.is_default"/, '父组件没传宿舍维度标记')
  assert.match(view, /@go-students="onGoStudentsFromSmartGroup"/, '父组件没接跳转事件')
  assert.match(view, /router\.push\(\{ path: '\/students' \}\)/, '没跳到学生表')
})

test('接线：条件行开头显示条件名，且与下方可选条件同源', () => {
  const vue = fs.readFileSync(abs('student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.vue'), 'utf8')
  assert.match(vue, /<span class="font-semibold whitespace-nowrap">\{\{ stageLabel\(st\) \}\}<\/span>/, '条件行没在语义句前亮明条件名')
  assert.match(vue, /conditionChips\.value\.find\(c => c\.type === st\.type\)\?\.label/, '条件名没有从可选条件同源取')
  // @pin student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.vue#stageLabel
  assert.doesNotMatch(vue, /<span class="text-text-secondary">性别比例<\/span>/, '性别比例还在行内单独写死一个弱化色标签')
})

test('接线：条件语义句统一「让 …」起头，学生先于关系/身份下拉', () => {
  const vue = fs.readFileSync(abs('student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.vue'), 'utf8')
  // @pin student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.vue#stageLabel
  assert.match(vue, /<span class="text-text-inverse\/90">让<\/span>/, '语义句没有统一的「让」起头')
  // 特殊关系：学生一 + 和 + 学生二 在 关系类型 之前
  const relIdx = vue.indexOf('st.type === \'relation\'')
  const relEnd = vue.indexOf('st.type === \'identity\'')
  const relBlock = vue.slice(relIdx, relEnd)
  assert.ok(relBlock.indexOf('st.a') < relBlock.indexOf('st.kind')
    && relBlock.indexOf('st.b') < relBlock.indexOf('st.kind'), '特殊关系不是「让 XXX 和 XXX 在一组」语序')
  // 指定身份：学生 在 担任/不担任 之前
  const idBlock = vue.slice(relEnd, vue.indexOf('st.type === \'gender\''))
  assert.ok(idBlock.indexOf('st.studentId') < idBlock.indexOf('st.kind'), '指定身份不是「让 XXX 担任组长」语序')
})
