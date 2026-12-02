// =========================================================================
// password-reveal.test.js —— 密码框「小眼睛」（v-pwd）
//
// 指令只在输入框的父级里追加一个绝对定位按钮，**不改 DOM 结构**（改结构会打断
// Vapor 的 v-if 锚点，实测切换表单形态后输入框再也回不来）。所以位置不能写死
// `right: 6px`，必须按 input 与父级的实际矩形算 —— 这里真跑那段算术。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const urlOf = (rel) => pathToFileURL(path.join(abs('student-frontend'), rel)).href
const mod = (q = '') => import(urlOf('src/directives/passwordReveal.js') + q)

test('隐藏 → 显示：input 变 text、提示改成「隐藏密码」、图标换成闭眼', async () => {
  const { nextPwdState, PWD_HIDDEN, PWD_SHOWN } = await mod('?a=1')
  const shown = nextPwdState(false)
  assert.equal(shown, PWD_SHOWN)
  assert.equal(shown.type, 'text', '点一下必须真的能看到明文')
  assert.equal(shown.label, '隐藏密码', '此时按钮的语义是「再点一下隐藏」')
  assert.equal(shown.pressed, 'true')
  assert.notEqual(shown.icon, PWD_HIDDEN.icon, '两态图标必须不同，否则看不出点过没有')
})

test('显示 → 隐藏：还原 password 与「显示密码」', async () => {
  const { nextPwdState, PWD_HIDDEN, PWD_SHOWN } = await mod('?a=2')
  const hidden = nextPwdState(true)
  assert.equal(hidden, PWD_HIDDEN)
  assert.equal(hidden.type, 'password')
  assert.equal(hidden.label, '显示密码')
  assert.equal(hidden.pressed, 'false')
  assert.notEqual(hidden.icon, PWD_SHOWN.icon)
})

test('图标是内联 SVG（不依赖 IconGlyph 组件，指令创建的元素拿不到组件上下文）', async () => {
  const { PWD_HIDDEN, PWD_SHOWN } = await mod('?a=3')
  for (const s of [PWD_HIDDEN, PWD_SHOWN]) {
    assert.match(s.icon, /^<svg[\s\S]*><\/svg>$/, '图标必须是完整 svg 字符串')
    assert.match(s.icon, /stroke="currentColor"/, '必须跟随当前文字色，否则深色主题下看不见')
  }
})

test('满宽输入框：按钮贴在框内右侧 6px、垂直居中', async () => {
  const { eyeOffset } = await mod('?b=1')
  // 父级 padding box 宽 480，输入框从 24 开始、宽 456（24+456=480，贴满）
  const off = eyeOffset({ offsetTop: 24, offsetLeft: 24, offsetWidth: 456, offsetHeight: 40, boxWidth: 480 })
  assert.equal(off.right, 6, '距输入框右边缘 6px')
  assert.equal(off.top, 24 + (40 - 26) / 2, '垂直居中：(输入框高 - 按钮高) / 2')
})

test('限宽输入框（max-w）：按钮跟着输入框走，不能贴父级右边', async () => {
  const { eyeOffset } = await mod('?b=2')
  // 父级 padding box 宽 500，输入框从 0 到 280（限宽），上面还有 20px 的标题
  const off = eyeOffset({ offsetTop: 20, offsetLeft: 0, offsetWidth: 280, offsetHeight: 40, boxWidth: 500 })
  assert.equal(off.right, 226, '父级右边与输入框右边的差要算进去，否则按钮跑到框外 220px')
  assert.equal(off.top, 27, '父级顶部不是输入框顶部时，top 也要按差值算')
})

test('变异反证：写死距父级右边 6px，限宽场景就会违规', async () => {
  const { eyeOffset } = await mod('?c=1')
  const limited = { offsetTop: 20, offsetLeft: 0, offsetWidth: 280, offsetHeight: 40, boxWidth: 500 }
  const correct = eyeOffset(limited)
  assert.notEqual(6, correct.right)
  assert.ok(correct.right > 200, '判据能区分「贴父级」与「贴输入框」')
})

test('不受弹窗缩放动画影响：布局值在 scale 前后完全一致', async () => {
  const { eyeOffset } = await mod('?c=2')
  // 入场动画是 transform: scale(0.96) → 1；offset* 是布局值，缩放不改它们
  const off = eyeOffset({ offsetTop: 24, offsetLeft: 24, offsetWidth: 456, offsetHeight: 40, boxWidth: 480 })
  assert.equal(off.top, 31, '按 rect 量到的是 0.96 倍（38.4 高），会让按钮永久偏上 8px')
  assert.equal(off.right, 6)
})
