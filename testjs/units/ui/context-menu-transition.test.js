// =========================================================================
// context-menu-transition.test.js —— 右键菜单过渡动画
// 运行：npm run test:units
//
// 为什么要有这个文件（不是「grep 一下 Transition 在不在」那么简单）：
//   ContextMenu 用 inline `visibility: hidden` 先量尺寸再显示，避免贴边时溢出。
//   加 <Transition> 后，如果在 visible=false 时立刻把 measured 重置为 false，
//   离场动画期间元素会被 inline visibility 藏起来 —— 代码里明明有 leave 动画，
//   用户却一帧都看不到。这是本组件特有的时序坑，必须钉住。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const MENU = abs('student-frontend/src/components/base/ContextMenu.vue')

// 取 watch(() => props.visible, ...) 回调体，按「关闭分支 / 打开分支」切开
function watchParts(src) {
  const start = src.indexOf('watch(() => props.visible')
  assert.ok(start > 0, 'visible 监听必须存在')
  const end = src.indexOf('onBeforeUnmount', start)
  assert.ok(end > start, '监听体结尾没找到')
  const body = src.slice(start, end)
  const ifAt = body.indexOf('if (!v) {')
  const retAt = body.indexOf('    return;', ifAt)
  assert.ok(ifAt > 0 && retAt > ifAt, '关闭分支没找到')
  return { close: body.slice(ifAt, retAt), open: body.slice(retAt) }
}

test('模板：v-if 菜单被 Transition 包住，且组件仍用 visibility 量尺寸', () => {
  const src = fs.readFileSync(MENU, 'utf8')
  const t = src.indexOf('<Transition name="ctx-menu">')
  const v = src.indexOf('v-if="visible"')
  const close = src.indexOf('</Transition>', t)
  assert.ok(t > 0 && v > t && close > v, 'Transition 必须真的包住 v-if 元素')
  assert.match(src, /visibility: measured\.value \? 'visible' : 'hidden'/,
    '量尺寸机制还在（下面的时序判据就是为它写的）')
})

test('样式：入场/离场都有过渡，离场不接管指针，且尊重 reduced-motion', () => {
  const src = fs.readFileSync(MENU, 'utf8')
  const style = src.slice(src.indexOf('<style scoped>'))
  for (const cls of ['.ctx-menu-enter-active', '.ctx-menu-leave-active',
    '.ctx-menu-enter-from', '.ctx-menu-leave-to']) {
    assert.ok(style.includes(cls), `缺 ${cls}`)
  }
  assert.match(style, /\.ctx-menu-leave-active\s*\{[^}]*pointer-events: none/,
    '淡出期间要放开指针，否则会挡住紧接着弹出的确认框 / 点击')
  assert.match(style, /\.ctx-menu-leave-active\s*\{[^}]*transition: opacity/, '离场要有过渡')
  assert.match(style, /@media \(prefers-reduced-motion: reduce\)/, '要有 reduced-motion 兜底')
})

test('时序：measured 只在「再次打开」时重置，关闭分支不能碰它', () => {
  const { close, open } = watchParts(fs.readFileSync(MENU, 'utf8'))
  assert.ok(!close.includes('measured.value = false'),
    '关闭时重置 measured 会把 inline visibility 改成 hidden，离场动画一帧都看不见')
  assert.match(open, /measured\.value = false/,
    '下次打开仍要先隐藏再重新量尺寸（items 变了宽度也会变）')
  assert.match(open, /nextTick\(/, '量尺寸仍要在渲染后进行')
})

// =========================================================================
// 提示条（NotificationToast）三段动画参数统一
// 退出原本 0.25s ease-in（收尾突然消失），进入 0.35s、补位 0.32s 用平滑曲线；
// 单条提示没有补位衬托时看起来像「唰一下没了」。三段统一时长 + 同一缓动曲线。
//
// 2026-12-13 浏览器真跑复现：TransitionGroup 给离场项同时挂 nt-leave-active + nt-move，
// 后定义的 .nt-move（同为单类特异性）用 transition 简写盖掉了离场的 opacity 过渡，
// 浏览器算出的 transition-property 只剩 transform → opacity 首帧直接为 0，淡出看不见。
// 修法是离场规则用 doubled 类提权；下面判据钉住这条，并带变异反证。
// =========================================================================
const TOAST = abs('student-frontend/src/components/base/NotificationToast.vue')

// 同一选择器可能有多条规则（.nt-leave-active 既有 transition 又有 position:absolute），
// 取含 transition 的那条，别误取到定位规则导致假绿。
function toastBlock(name, src = fs.readFileSync(TOAST, 'utf8')) {
  const re = new RegExp(`\\.nt-${name}(?:\\.nt-${name})?\\s*\\{([\\s\\S]*?)\\}`, 'g')
  const blocks = [...src.matchAll(re)].map(m => m[1])
  assert.ok(blocks.length, `找不到 .nt-${name} 规则`)
  return blocks.find(b => /transition/.test(b)) || blocks[0]
}

test('提示条进入/补位 0.35s，退出回到第一版 0.25s ease-in', () => {
  for (const name of ['enter-active', 'move']) {
    const b = toastBlock(name)
    assert.match(b, /0\.35s/, `.nt-${name} 时长要 0.35s`)
    assert.doesNotMatch(b, /0\.25s|0\.32s/, `.nt-${name} 不该残留旧时长`)
  }
  const leave = toastBlock('leave-active')
  assert.match(leave, /0\.25s/, '退出时长回到第一版 0.25s')
  assert.doesNotMatch(leave, /0\.35s/, '退出不该用 0.35s 平滑曲线（前段消失太快，像唰一下没了）')
})

test('提示条退出用 ease-in 平缓淡出，进入仍用平滑曲线', () => {
  const leave = toastBlock('leave-active')
  assert.match(leave, /ease-in\b/, '退出须用 ease-in（前段慢、后段快，淡出更平缓）')
  assert.doesNotMatch(leave, /cubic-bezier/, '退出不该再用 ease-out 曲线')
  assert.match(toastBlock('enter-active'), /cubic-bezier\(0\.22, 1, 0\.36, 1\)/, '进入保持平滑曲线')
})

// 真跑一遍 CSS 级联：同特异性时后定义的 .nt-move 胜出，doubled 类则压过它。
// 浏览器里量到的正是这个差异（单类 → transition-property 只剩 transform、opacity 首帧为 0；
// doubled → opacity 30ms 仍 0.97、180ms 0.31）。
function winningToastTransition(src) {
  const rules = []
  const re = /(\.nt-(?:leave-active|move)(?:\.nt-(?:leave-active|move))?)\s*\{([^}]*)\}/g
  for (const m of src.matchAll(re)) {
    const decl = (m[2].match(/transition:\s*([^;]+);/) || [])[1]
    if (!decl) continue
    rules.push({ sel: m[1], decl, weight: (m[1].match(/\.nt-/g) || []).length, order: rules.length })
  }
  rules.sort((a, b) => a.weight - b.weight || a.order - b.order)
  return rules.at(-1)
}

test('提示条离场规则用 doubled 类提权，nt-move 不能抢掉 opacity 过渡', () => {
  const src = fs.readFileSync(TOAST, 'utf8')
  const winner = winningToastTransition(src)
  assert.ok(winner, '没找到离场/补位的 transition 规则')
  // @pin student-frontend/src/components/base/NotificationToast.vue#onBeforeLeave
  assert.match(winner.decl, /opacity 0\.25s ease-in/, '离场 transition 必须包含 opacity，淡出才看得见')

  const mutated = src.replace('.nt-leave-active.nt-leave-active', '.nt-leave-active')
  assert.notEqual(mutated, src, '变异锚点没命中')
  const broken = winningToastTransition(mutated)
  assert.equal(broken.sel, '.nt-move', '退化为单类时应由后定义的 .nt-move 胜出（变异反证）')
  // @pin student-frontend/src/components/base/NotificationToast.vue#onBeforeLeave
  assert.doesNotMatch(broken.decl, /opacity/, '被 .nt-move 盖掉后 opacity 直接跳到 0，看不见关闭动画')
})

