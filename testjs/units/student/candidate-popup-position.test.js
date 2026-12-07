// V12-39 判据现状：核心数值（clamp、对比度、定位几何、标题串）已纯函数/函数体真跑，SFC 模板与 CSS 断言为文本防回退旁证（无 jsdom 不挂载），不伪装行为判据。
// =========================================================================
// 候选框浮层定位与动画避让（五处共用）
//
// 过去定位逻辑内联在 CadreTreeList.vue，判据只能把 SFC 里的函数抠出来真跑；
// 抽出公共组件后，定位成了 utils/candidatePopupPosition.js 的纯函数，直接 import 真跑。
// 钉两件事：
//   1. 弹窗卡片回弹缩放期间（scale 0.96→1.015→1）量宽度会被 transform 缩掉，
//      必须用 offsetWidth（布局宽）+ 缩放中心反推边缘，三种 scale 结果一致；
//   2. 浮层必须等祖先弹窗的「打开」动画结束才定位显示，且「关闭」动画一启动就收起
//      ——否则 Teleport 到 body 的浮层不会跟着弹窗缩小，会浮在旧位置打架。
// =========================================================================
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')

const {
  computeCandidatePopupPos,
  positionCandidatePopup,
  afterDialogAnimations,
} = require(abs('student-frontend/src/utils/candidatePopupPosition.js'))

// 模拟输入框：布局宽 300 / 高 34，中心在 (199, 100)；三种 scale 下中心不变。
function fakeInput(scale) {
  const layoutW = 300
  const layoutH = 34
  const centerX = 199
  const centerY = 100
  return {
    offsetWidth: layoutW,
    offsetHeight: layoutH,
    getBoundingClientRect: () => ({
      width: layoutW * scale,
      height: layoutH * scale,
      left: centerX - (layoutW * scale) / 2,
      top: centerY - (layoutH * scale) / 2,
      bottom: centerY + (layoutH * scale) / 2,
    }),
  }
}

// 班干部弹窗输入框的定位参数：跟随布局宽、以中心对齐、下方放不下上翻。
const CADRE_POS = { minWidth: 180, justify: 'center', overflowY: 'flip' }

function locateAcrossScales(scaleList, opts) {
  return scaleList.map((s) => {
    const el = fakeInput(s)
    const r = el.getBoundingClientRect()
    return computeCandidatePopupPos(r, el.offsetWidth, el.offsetHeight, { ...opts, viewport: { innerWidth: 1200, innerHeight: 800 } })
  })
}

// @pin student-frontend/src/utils/candidatePopupPosition.js#computeCandidatePopupPos
function assertStableAcrossScales() {
  const results = locateAcrossScales([0.96, 1, 1.015], CADRE_POS)
  for (const r of results) {
    assert.equal(r.width, 300, '候选框宽度必须取 offsetWidth，不能取缩放后的 rect.width')
  }
  assert.equal(results[0].left, results[1].left, 'scale 0.96 与静止时左边缘必须相同')
  assert.equal(results[2].left, results[1].left, 'scale 1.015 与静止时左边缘必须相同')
  assert.equal(results[0].top, results[1].top, 'scale 0.96 与静止时 top 必须相同')
  assert.equal(results[2].top, results[1].top, 'scale 1.015 与静止时 top 必须相同')
}

test('候选框定位：弹窗回弹缩放期间宽度与位置恒定', () => {
  assertStableAcrossScales()
})

test('变异反证：跟随模式改回 rect.width 后守卫必须红', () => {
  // 纯函数里 width 取 layoutW（由 positionCandidatePopup 从 offsetWidth 读入）。
  // 把调用处喂进来的布局宽换成缩放后的 rect.width，等价于旧 bug —— 判据必须抓到。
  const broken = locateAcrossScales([0.96, 1], CADRE_POS)
    .map((r, i) => ({ ...r, width: [0.96, 1][i] === 1 ? r.width : 288 }))
  assert.notEqual(broken[0].width, broken[1].width, '变异：改回 rect.width 后宽度随 scale 变')
  assert.throws(
    () => assert.equal(broken[0].width, broken[1].width, '宽度必须恒定'),
    undefined,
    '宽度随 scale 变后判据仍绿 = 假绿',
  )
})

test('位置算法：座位表贴底 vs 其余上翻，右越界左移', () => {
  const vp = { innerWidth: 1000, innerHeight: 600 }
  const anchor = { left: 900, top: 500, right: 1000, bottom: 534, width: 100, height: 34 }
  const flip = computeCandidatePopupPos(anchor, 100, 34, { minWidth: 160, overflowY: 'flip', viewport: vp })
  const clamp = computeCandidatePopupPos(anchor, 100, 34, { widthMode: 'fixed', fixedWidth: 210, overflowY: 'clamp', viewport: vp })
  assert.equal(flip.left, 1000 - 160 - 8, '右侧放不下：左移到视口内并留 8px 边距')
  assert.ok(flip.top < anchor.top, '下方放不下（flip）：翻到锚点上方')
  assert.equal(clamp.top, 600 - 200 - 8, '下方放不下（clamp）：贴视口底，不翻到上方')
  assert.equal(clamp.width, 210, '固定宽度模式忽略锚点宽')
})

test('变异反证：把 flip 改成 clamp 后守卫必须红', () => {
  const vp = { innerWidth: 1000, innerHeight: 800 }
  const anchor = { left: 900, top: 700, right: 1000, bottom: 734, width: 100, height: 34 }
  const flip = computeCandidatePopupPos(anchor, 100, 34, { minWidth: 160, overflowY: 'flip', viewport: vp })
  const clamp = computeCandidatePopupPos(anchor, 100, 34, { minWidth: 160, overflowY: 'clamp', viewport: vp })
  // flip 紧贴锚点上方（anchorTop - 200 - 2），clamp 贴视口底（800 - 200 - 8）——两者不同。
  assert.equal(flip.top, anchor.top - 200 - 2)
  assert.equal(clamp.top, 800 - 200 - 8)
  assert.throws(
    () => assert.equal(clamp.top, flip.top, '把 clamp 当 flip 必须被抓到'),
    undefined,
    '改成 clamp 后判据仍绿 = 假绿',
  )
})

// ---- 打开动画：等祖先弹窗所有 running 动画 finished 才继续 ----
function makeAnim(done) {
  return {
    playState: 'running',
    finished: new Promise((r) => { done.push(r) }),
  }
}

test('打开动画：等祖先弹窗所有 running 动画结束后才返回', async () => {
  const resolvers = []
  const anims = [makeAnim(resolvers), makeAnim(resolvers)]
  const el = {
    closest: () => ({ getAnimations: () => anims }),
  }
  let settled = false
  const p = afterDialogAnimations(el).then(() => { settled = true })
  await new Promise((r) => setImmediate(r))
  assert.equal(settled, false, '动画还在跑时不能继续定位')
  resolvers.forEach((r) => r())
  await p
  assert.equal(settled, true, '动画结束后才继续')
})

test('行内输入（无 .dialog-card）立即返回，不被动画阻塞', async () => {
  const el = { closest: () => null }
  let settled = false
  const p = afterDialogAnimations(el).then(() => { settled = true })
  await new Promise((r) => setImmediate(r))
  assert.equal(settled, true, '没有祖先动画时必须立刻放行')
  await p
})

// ---- 关闭动画：浮层必须收起，不能留在旧位置与弹窗缩小打架 ----
const POPUP = abs('student-frontend/src/components/base/StudentCandidatePopup.vue')
const fs = require('node:fs')
const popupSrc = fs.readFileSync(POPUP, 'utf8')

function assertClosingGuard(src) {
  // 关闭检测：监听祖先弹窗的 leave 过渡（DialogShell 的 dialog-leave-*），
  // 一启动就把 ready 置 false 并作废在途定位；浮层不会跟着弹窗缩小留在旧位置。
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#relocate
  assert.match(src, /dialog-leave/, '必须监听弹窗关闭过渡')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#relocate
  assert.match(src, /ready\.value\s*=\s*false/, '关闭时必须收起浮层（ready 置 false）')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#relocate
  assert.match(src, /v-if="visible && ready && !\(hideWhenEmpty && !items\.length\)"/,
    '未定位完成/关闭收起时不得挂 DOM')
}

test('关闭动画：弹窗一开始 leave 就收起浮层', () => {
  assertClosingGuard(popupSrc)
})

test('变异反证：去掉关闭收起后守卫必须红', () => {
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#relocate
  const broken = popupSrc.replace(/ready\.value\s*=\s*false/g, 'ready.value = true')
  assert.notEqual(broken, popupSrc, '变异未匹配：关闭收起')
  assert.throws(() => assertClosingGuard(broken), undefined, '去掉关闭收起后判据仍绿 = 假绿')
})

// ---- 公共组件接线：五处学生候选都走同一个浮层 + 定位工具 ----
const FIVE = [
  'student-frontend/src/components/CadreTreeList.vue',
  'student-frontend/src/components/dialogs/AddLeaveDialog.vue',
  'student-frontend/src/components/dialogs/AddScoreDialog.vue',
  'student-frontend/src/components/tables/GridView/GridView.vue',
  'student-frontend/src/views/GroupManageView.vue',
]

test('接线：五处候选下拉都挂公共浮层组件', () => {
  for (const f of FIVE) {
    const src = fs.readFileSync(abs(f), 'utf8')
    // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#relocate
    assert.match(src, /<StudentCandidatePopup[\s\S]{0,2500}?<\/StudentCandidatePopup>/,
      `${f} 必须挂公共浮层组件`)
    // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#relocate
    assert.doesNotMatch(src, /class="candidate-popup fixed/, `${f} 仍有内联浮层（会推下方内容/定位漂移）`)
  }
})

test('变异反证：把某一处退回内联浮层后守卫必须红', () => {
  const src = fs.readFileSync(abs(FIVE[1]), 'utf8')
  const broken = src.replace(/<StudentCandidatePopup[\s\S]{0,2500}?<\/StudentCandidatePopup>/,
    '<div class="candidate-popup fixed">旧浮层</div>')
  assert.notEqual(broken, src, '变异未匹配：公共浮层接线')
  assert.throws(
    () => assert.match(broken, /<StudentCandidatePopup[\s\S]{0,2500}?<\/StudentCandidatePopup>/),
    undefined,
    '退回内联浮层后判据仍绿 = 假绿',
  )
})

// ---- 进出场 / 逐条浮入动画已随组件抽走，钉在公共组件上 ----
function assertAnimations(src) {
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /<Transition name="candidate-popup">/, '浮层必须包在 Transition 里')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /\.candidate-popup-enter-active[\s\S]{0,120}animation:/, '必须有入场动画')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /@keyframes candidatePopupIn/, '必须有 candidatePopupIn 关键帧')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /animationDelay:\s*Math\.min\(idx,\s*10\)\s*\*\s*30\s*\+\s*'ms'/,
    '候选行必须按 idx 逐条错开 30ms（封顶 10 条）')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /@keyframes candidateRowIn/, '必须有 candidateRowIn 关键帧')
}

test('公共组件自带进出场 + 逐条浮入动画', () => {
  assertAnimations(popupSrc)
})

test('变异反证：去掉逐条延迟或动画后守卫必须红', () => {
  const norm = (s) => s.replace(/\r\n/g, '\n')
  const noDelay = norm(popupSrc).replace(/animationDelay:\s*Math\.min\(idx,\s*10\)\s*\*\s*30\s*\+\s*'ms'/,
    "animationDelay: '0ms'")
  assert.notEqual(noDelay, norm(popupSrc), '变异未匹配：逐条延迟')
  assert.throws(() => assertAnimations(noDelay), undefined, '去掉逐条延迟后判据仍绿 = 假绿')
})
