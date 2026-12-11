// =========================================================================
// duty-settings-hydrate.test.js —— 值日设置弹窗「首次打开即初始化」
// 运行：npm run test:units
//
// 故障（2026-11-11）：重启后第一次打开「值日设置」，星期一个都没勾、劳动项目全空，
// 和表格里已有的设置对不上；关掉再开一次就正常。
// 根因：父组件用 `v-if="settingsMounted"` 懒挂载，而 settingsMounted 是在 visible 变 true
// 的同一个 flush 里置真的 —— 首次挂载时 props.visible 已经是 true，没有 false→true 的变化，
// 不带 immediate 的 watch 一次都不会跑，本地副本停在空数组。
//
// 判据（v11 · H-08 改造）：**真跑** composables/watchVisibleHydrate.js —— Vue 的 watch
// 不依赖 DOM，在 Node 里可以直接执行：
//   ① 注册那一刻 visible 已为 true → hydrate 立刻跑（这就是 immediate 的全部意义）；
//   ② visible 从 false 变 true 才再跑一次，变 false 不跑；
//   ③ 两个弹窗都必须走这个 composable（源码旁证：接回原生 watch 就失去本文件的覆盖）。
// 原来这些是正则匹配 .vue 里的 `{ immediate: true }`：immediate 被删但 watch 写法没变时照绿。
// =========================================================================
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const FE = 'student-frontend/src'
const DUTY_VIEW = `${FE}/views/DutyView.vue`
const SETTINGS_DIALOG = `${FE}/components/dialogs/DutySettingsDialog.vue`
const WEIGHT_DIALOG = `${FE}/components/dialogs/DutyWeightAlgorithmDialog.vue`

const HREF = pathToFileURL(path.join(abs('student-frontend'), 'src/composables/watchVisibleHydrate.js')).href
const loadHydrate = () => import(HREF)
// Vue 的运行时（reactivity + watch）不碰 DOM，Node 里可直接用
const loadVue = () => import(pathToFileURL(path.join(abs('student-frontend'), 'node_modules/vue/index.mjs')).href)

// 去掉注释再匹配：注释里也可能写到 `watch(...)`，会制造假绿
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
}

test('真跑：注册时 visible 已为 true，hydrate 必须立刻执行一次', async () => {
  const { reactive } = await loadVue()
  const { watchVisibleHydrate } = await loadHydrate()
  const props = reactive({ visible: true })
  let calls = 0
  watchVisibleHydrate(() => props.visible, () => { calls++ })
  assert.equal(calls, 1, '懒挂载首次打开（visible 已为 true）必须当场初始化，否则用户看到空设置')
})

test('真跑：visible 变 false 不初始化，再变 true 才重新回显', async () => {
  const { reactive, nextTick } = await loadVue()
  const { watchVisibleHydrate } = await loadHydrate()
  const props = reactive({ visible: false })
  let calls = 0
  watchVisibleHydrate(() => props.visible, () => { calls++ })
  assert.equal(calls, 0, '初始 visible=false 不该初始化')

  props.visible = true
  await nextTick()
  assert.equal(calls, 1, '打开时必须回显')

  props.visible = false
  await nextTick()
  assert.equal(calls, 1, '关闭时不该再跑初始化')

  props.visible = true
  await nextTick()
  assert.equal(calls, 2, '每次重新打开都要按最新 props 回显（父级数据可能变了）')
})

test('两个弹窗都走同一个 composable（接回原生 watch 就失去上面两条覆盖）', () => {
  const settings = stripComments(read(SETTINGS_DIALOG))
  // @pin student-frontend/src/composables/watchVisibleHydrate.js#watchVisibleHydrate
  assert.match(settings, /import \{ watchVisibleHydrate \} from '\.\.\/\.\.\/composables\/watchVisibleHydrate\.js'/)
  // @pin student-frontend/src/composables/watchVisibleHydrate.js#watchVisibleHydrate
  assert.match(settings, /watchVisibleHydrate\(\(\) => props\.visible, \(\) => \{/,
    '值日设置弹窗必须用 watchVisibleHydrate 初始化')
  // 回显内容仍在本组件里：星期与劳动项目都必须从 props 复制
  assert.match(settings, /localDays\.value = \[\.\.\.props\.days\]/)
  assert.match(settings, /localItems\.value = props\.items\.map/)

  const weight = stripComments(read(WEIGHT_DIALOG))
  // @pin student-frontend/src/composables/watchVisibleHydrate.js#watchVisibleHydrate
  assert.match(weight, /import \{ watchVisibleHydrate \} from '\.\.\/\.\.\/composables\/watchVisibleHydrate\.js'/)
  // @pin student-frontend/src/composables/watchVisibleHydrate.js#watchVisibleHydrate
  assert.match(weight, /watchVisibleHydrate\(\(\) => props\.visible, resetDefaults\)/,
    '权重算法弹窗必须用 watchVisibleHydrate 触发默认值重置')
})

test('父组件仍是懒挂载（前提变了本文件的判据要一起复核）', () => {
  const view = stripComments(read(DUTY_VIEW))
  assert.match(view, /v-if="settingsMounted"/, '值日设置弹窗应按 mounted 标记懒挂载')
  assert.match(view, /v-if="weightAlgoMounted"/, '权重算法弹窗也是懒挂载')
})

test('劳动项目列表限高可滚 + 卡片高度变化走公用动画', () => {
  // 2026-12-11 用户报：项目一多，列表把弹窗顶出窗口，底部「保存设置」被切掉。
  // 列表必须有上限并内部滚动；卡片高度变化（增删项目、切日常/大扫除）走公用动画，
  // 而不是瞬跳 —— 同一个 composable 收据 / 访问记录 / 导出都在用。
  const src = stripComments(read(SETTINGS_DIALOG))
  // @pin student-frontend/src/components/dialogs/DutySettingsDialog.vue#*
  assert.match(src, /max-h-\[\d+px\][^"]*overflow-y-auto/, '劳动项目列表要限高并内部滚动')
  // @pin student-frontend/src/components/dialogs/DutySettingsDialog.vue#*
  assert.match(src, /ref="cardRef"/, '卡片要挂 ref 供高度动画观察')
  // @pin student-frontend/src/composables/useCardHeightAnimation.js#useCardHeightAnimation
  assert.match(src, /useCardHeightAnimation\(cardRef\)/, '高度变化要走公用动画，别自己写一套')
  // 可选项目池同样会无限变长；「添加项目」必须留在滚动区外，否则池子一长就点不到
  // @pin student-frontend/src/components/dialogs/DutySettingsDialog.vue#*
  assert.match(src, /max-h-\[132px\][^"]*overflow-y-auto/, '可选项目池也要限高')
  const poolHead = src.slice(src.indexOf('可选项目'), src.indexOf('v-for="name in poolChips"'))
  // @pin student-frontend/src/components/dialogs/DutySettingsDialog.vue#*
  assert.match(poolHead, /@click="startAdd"/, '「添加项目」要放在滚动区外')
})
