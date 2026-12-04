// =========================================================================
// group-capacity-todo.test.js —— 分组容量不足：落选告知 + 通知中心常驻提醒（前端接线）
//
// 「每组人数」是分组规格：智能分组按上限截断，多出来的人不进组；
// 常驻待办提醒老师去加组 / 调高上限，弹窗与设置页里也直接告知落选人数。
// 不拦保存、不发确认凭证 —— 超员组由后端单组上限统一拒绝。
//
// 变异反证：①摘掉常驻待办；②不传每组人数；③去处理不发意图 —— 都必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')
const PREVIEW_REL = 'student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.preview.js'

test('通知中心：分组容量不足常驻待办，铃铛只算 1 条', () => {
  const src = read('student-frontend/src/composables/useTodoCenter.js')
  assert.match(src, /refreshGroupCapacity\(\)/, '通知中心要刷新分组容量')
  assert.match(src, /key: 'group_shortage'/, '缺人要作为一条常驻待办')
  assert.match(src, /title: '分组容量不足'/)
  assert.match(src, /count: 1/, '铃铛按 1 条问题算')
  assert.match(src, /将会没有分组/)
  // 三条刷新路径都要带上：定时、focus、data-changed 防抖
  assert.match(src, /disposables\.interval\(\(\) => \{[^\n]*refreshGroupCapacity\(\)[^\n]*\}, CHECK_INTERVAL\)/)
  assert.match(src, /disposables\.listen\(window, 'focus', \(\) => \{[^\n]*refreshGroupCapacity\(\)/)
  assert.match(src, /const refreshAll = \(\) => debounced\(\(\) => \{[\s\S]{0,300}refreshGroupCapacity\(\)/)
})

test('去处理：App 发意图、分组页弹设置', async () => {
  const app = read('student-frontend/src/App.vue')
  const body = app.slice(app.indexOf('function goToTodo'))
  assert.match(body.slice(0, 1800), /key === 'group_shortage'/)
  assert.match(body.slice(0, 1800), /requestGroupSettings\(\)/)
  assert.ok(body.indexOf('requestGroupSettings()') < body.indexOf("router.push({ path: '/group-manage' })"),
    '意图要发在跳转前')

  const view = read('student-frontend/src/views/GroupManageView.vue')
  assert.match(view, /watch\(groupSettingsIntent, openGroupSettingsFromTodo\)/)
  assert.match(view, /await loadAll\(\); fetchStudents\(\); applyFocus\(\); openGroupSettingsFromTodo\(\);/,
    '从别页跳进来时挂载补弹')
  // 维度没到就不消费意图，否则 openSettings 静默 return 会把这次点击吃掉
  const fn = view.slice(view.indexOf('function openGroupSettingsFromTodo'))
  assert.ok(fn.indexOf('if (!activeDim.value) return') < fn.indexOf('takeGroupSettingsIntent()'))

  const nav = await import(pathToFileURL(abs('student-frontend/src/utils/todoNavigation.js')).href)
  const before = nav.groupSettingsIntent.value
  nav.requestGroupSettings()
  assert.equal(nav.groupSettingsIntent.value, before + 1)
  assert.equal(nav.takeGroupSettingsIntent(), true, '第一次取出应命中')
  assert.equal(nav.takeGroupSettingsIntent(), false, '同一序号不能重复弹')
})

test('智能分组弹窗：按每组上限截断，落选人数告知，不带放行凭证', () => {
  const view = read('student-frontend/src/views/GroupManageView.vue')
  const dialog = read('student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.vue')
  assert.match(dialog, /perGroupLimit: \{ type: Number/, '弹窗要接收维度的每组人数上限')
  assert.match(view, /:per-group-limit="activeDim\?\.members_per_group \|\| 0"/)
  assert.match(dialog, /unassignedCount > 0/, '落选人数要告知——触发条件在')
  assert.match(dialog, /\{\{ unassignedCount \}\}/, '落选人数绑定到模板——接线在，文案措辞不管')
  assert.doesNotMatch(dialog, /showCapacityConfirm/, '不再弹二次确认框')

  const preview = read('student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.preview.js')
  assert.match(preview, /ctx\.emit\('confirm', \{ groups: outputGroups\(ctx, result\), studentIds: outputStudentIds\(ctx, result\) \}\)/)
  assert.doesNotMatch(preview, /_capacityAck/, '不带任何放行凭证')
  assert.doesNotMatch(view, /_capacityAck/)
})

// ---- 第一次排表前的容量提示：真跑按钮逻辑，不靠源码正则 ----
function noticeCtx(opts = {}) {
  return {
    arranged: { value: false },
    dataSource: { value: 'all' },
    strangers: { value: [] },
    groups: { value: Array.from({ length: opts.groups ?? 6 }, (_, i) => ({ name: '组' + i })) },
    roster: { value: Array.from({ length: opts.students ?? 55 }, (_, i) => ({ id: i, 姓名: 'S' + i })) },
    perGroupLimit: { value: opts.per ?? 4 },
    showNewPrompt: { value: false },
    showCapacityNotice: { value: false },
    capacityNoticeText: { value: '' },
    generatePreview() { this.previewed = (this.previewed || 0) + 1 },
    showReject() {},
  }
}

test('[行为·真跑] 首次排表容量不足先弹提示，确认后才生成预览', async () => {
  const { useSmartGroupPreview, capacityShortage, capacityNoticeMessage } = await loadBundledEsm(PREVIEW_REL)
  const ctx = noticeCtx()
  assert.equal(capacityShortage(ctx), 31, '55 人 / 6 组 × 4 人 = 31 人落选')
  // 文案只钉「缺口数字会出现」——措辞随它改，不把中文句子写成契约
  const msg = capacityNoticeMessage(ctx)
  assert.match(msg, /31/, '提示里要带上算出来的落选人数')
  assert.ok(msg.length > 0, '提示不能是空串')

  const p = useSmartGroupPreview(ctx)
  p.startArrange()
  assert.equal(ctx.showCapacityNotice.value, true, '第一次点排表要弹提示')
  assert.equal(ctx.previewed, undefined, '提示阶段不能先排表')
  assert.match(ctx.capacityNoticeText.value, /31/, '弹窗文案要带上落选人数')

  p.onCapacityNoticeConfirm()
  assert.equal(ctx.showCapacityNotice.value, false)
  assert.equal(ctx.previewed, 1, '确认后才排')
})

test('[行为·真跑] 容量够 / 没设每组人数 / 换一换都不弹提示', async () => {
  const { useSmartGroupPreview } = await loadBundledEsm(PREVIEW_REL)
  // 容量够
  const c1 = noticeCtx({ students: 20 })
  useSmartGroupPreview(c1).startArrange()
  assert.equal(c1.showCapacityNotice.value, false)
  assert.equal(c1.previewed, 1, '够坐就直接排')
  // 没设每组人数（0）= 没有分组规格，不提示
  const c2 = noticeCtx({ per: 0 })
  useSmartGroupPreview(c2).startArrange()
  assert.equal(c2.showCapacityNotice.value, false)
  assert.equal(c2.previewed, 1)
  // 已经排过（换一换）不再提示
  const c3 = noticeCtx()
  c3.arranged.value = true
  useSmartGroupPreview(c3).startArrange()
  assert.equal(c3.showCapacityNotice.value, false, '换一换不打扰')
  assert.equal(c3.previewed, 1)
})

test('[变异反证] 去掉首次容量提示：真跑必须红', async () => {
  const { useSmartGroupPreview } = await loadBundledEsm(PREVIEW_REL, (s) => {
    const lf = s.replace(/\r\n/g, '\n')
    const anchor = `      if (!ctx.arranged.value && capacityShortage(ctx) > 0) {
        ctx.capacityNoticeText.value = capacityNoticeMessage(ctx)
        ctx.showCapacityNotice.value = true
        return
      }
      ctx.generatePreview()
    },
    onCapacityNoticeConfirm() {`
    if (!lf.includes(anchor)) throw new Error('变异锚点未命中：提示写法变了，需同步更新变异串')
    return lf.replace(anchor, `      ctx.generatePreview()
    },
    onCapacityNoticeConfirm() {`)
  })
  const ctx = noticeCtx()
  useSmartGroupPreview(ctx).startArrange()
  assert.equal(ctx.showCapacityNotice.value, false, '去掉提示后应直接排')
  assert.equal(ctx.previewed, 1, '去掉提示后第一次点击就排了 —— 证明判据抓得住退化')
})

test('设置弹窗：即时提示 + 点确定弹告知框，确认后照常保存', () => {
  const src = read('student-frontend/src/views/GroupManageView.vue')
  assert.match(src, /const capacityShortage = computed/)
  assert.match(src, /v-if="capacityShortage > 0"/, '行内即时提示——触发条件在')
  assert.match(src, /\{\{ capacityShortage \}\}/, '即时提示绑定了落选人数——接线在，文案措辞不管')
  // 确定时弹告知框：容量不足先攒保存动作、确认后执行；够则直接存
  assert.match(src, /function saveWithCapacityNotice\(save\)/, '容量告知入口在')
  assert.match(src, /if \(capacityShortage\.value <= 0\) \{ save\(\); return; \}/, '容量够直接保存，不打扰')
  assert.match(src, /pendingCapacitySave = save/, '容量不足攒下保存动作')
  assert.match(src, /:visible="capacityNoticeVisible"/, '告知框接线在')
  assert.match(src, /function onCapacityNoticeConfirm\(\)[\s\S]{0,220}job\(\)/, '确认后照常执行保存——不拦设置')
  assert.match(src, /saveWithCapacityNotice\(saveDefault\)/, '内置宿舍组路径也要告知')
  assert.match(src, /saveWithCapacityNotice\(\(\) => doSaveSettings\(settingsForm, names\)\)/, '普通维度路径也要告知')
  assert.match(src, /saveWithCapacityNotice\(\(\) => doSaveSettings\(infoObj\.form, infoObj\.names\)\)/, '组名覆盖路径也要告知')
  assert.doesNotMatch(src, /pendingSettings\.value/, '不再攒待确认的设置')
})

test('[变异反证] 摘掉常驻待办：判据必红', () => {
  const src = read('student-frontend/src/composables/useTodoCenter.js')
  const broken = src.replace("key: 'group_shortage'", "key: 'group_shortage_disabled'")
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => assert.match(broken, /key: 'group_shortage'/), /group_shortage/)
})

test('[变异反证] 不把每组人数传给弹窗：判据必红', () => {
  const src = read('student-frontend/src/views/GroupManageView.vue')
  const anchor = ':per-group-limit="activeDim?.members_per_group || 0"'
  const broken = src.replace(anchor, '')
  assert.notEqual(broken, src, '变异锚点未命中：传参写法变了，需同步更新变异串')
  const check = (s) => assert.match(s, /:per-group-limit=/)
  assert.throws(() => check(broken), /per-group-limit/)
})

test('[变异反证] 去处理不发意图：判据必红', () => {
  const src = read('student-frontend/src/App.vue')
  const broken = src.replace(/ {4}requestGroupSettings\(\)\r?\n/, '')
  assert.notEqual(broken, src, '变异锚点未命中')
  const check = (s) => assert.match(s.slice(s.indexOf('function goToTodo')), /requestGroupSettings\(\)/)
  assert.throws(() => check(broken), /requestGroupSettings/)
})
