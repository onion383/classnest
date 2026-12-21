// =========================================================================
// useRowFocus.test.js —— 跨页行定位行为（签名去重 / parse 改写 / 重试）
//
// 运行：npm run test:behavior
// 被测：student-frontend/src/composables/useRowFocus.js
// 行定位是「标题栏搜索跳转 → 目标页滚动高亮」的共享链路（10 个视图经
// rowFocusHost 使用），行为契约：
//   · query.focus 为空时不做事；同一 focus 不重复定位（watch 与 activated 可能双触发）；
//   · parse(key) 可把「行 key」改写成真正定位 id；返回空值表示时机未到 → 内部重试；
//   · 定位成功后清掉 query（避免回退/刷新重复定位）；
//   · container 缺省时退回显式传入的容器（host.container）。
// DOM 全部用桩（Node 无 window/document，模块也刻意不依赖组件实例）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { read: readSrc } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const loadMod = () => import(pathToFileURL(path.join(__dirname, '../../student-frontend/src/composables/useRowFocus.js')).href)

const FOCUS_SRC = 'student-frontend/src/composables/useRowFocus.js'

// 抽出 playBlink 真跑、捕获交给 WAAPI 的关键帧：box-shadow 本身没有圆角参数，
// 只有元素带 borderRadius 时内描边才跟着弯成圆角框，所以每帧都必须带它。
function blinkFrames(src) {
  const body = extractFunctionInner(src, 'playBlink')
  let frames = null
  const fn = new Function('el', 'BLINK_ON', 'BLINK_OFF', 'BLINK_RADIUS', 'ANIM_OPTS', body)
  fn(
    { tagName: 'DIV', animate: (f) => { frames = f } },
    'inset ON', 'inset OFF', '12px', { duration: 1000, iterations: 3, easing: 'ease-in-out' },
  )
  return frames
}

function assertRoundedBlink(frames) {
  assert.ok(frames && frames.length >= 3, '应给出完整的关键帧')
  assert.ok(frames.every(k => k.borderRadius === '12px'), '每帧都要带圆角，否则内描边是方角')
}

// ---- 桩件 ----
function fakeWin() {
  return { addEventListener() {}, removeEventListener() {} }
}
function fakeEl(tag = 'TR') {
  return {
    tagName: tag,
    children: tag === 'TR' ? [{ animate() {} }, { animate() {} }] : [],
    scrollIntoView() {},
    animate() {},
    ownerDocument: { defaultView: fakeWin() },
  }
}
function fakeContainer(match) {
  const calls = []
  return {
    calls,
    querySelector(sel) {
      calls.push(sel)
      return match ? fakeEl() : null
    },
  }
}
function fakeHost({ focus = 'row-1', container = fakeContainer(true) } = {}) {
  const replaces = []
  return {
    replaces,
    container,
    host: {
      route: { query: focus != null ? { focus } : {}, path: '/duty' },
      router: { replace: (args) => replaces.push(args) },
      container,
    },
  }
}

test('useRowFocus：query.focus 为空时不定位、只清签名', async () => {
  const { applyRouteRowFocus } = await loadMod()
  const { host, replaces, container } = fakeHost({ focus: undefined })
  host.route.query = {}
  applyRouteRowFocus(host)
  assert.equal(replaces.length, 0)
  assert.equal(container.calls.length, 0)
})

test('useRowFocus：命中后滚动高亮并清掉 query（防回退重复定位）', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { applyRouteRowFocus } = await loadMod()
  const { host, replaces, container } = fakeHost({ focus: 'row-1' })
  applyRouteRowFocus(host)
  assert.equal(container.calls.length, 1)
  assert.equal(container.calls[0], '[data-row-id="row-1"]')
  assert.deepEqual(replaces, [{ path: '/duty' }], '定位成功后 router.replace 清 query')
  t.mock.timers.tick(1500) // 把 runAfterScroll 的兜底定时器跑完，避免挂起
})

test('useRowFocus：同一 host 同一 focus 不重复定位（watch/activated 双触发去重）', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { applyRouteRowFocus } = await loadMod()
  const { host, replaces, container } = fakeHost({ focus: 'row-1' })
  applyRouteRowFocus(host)
  applyRouteRowFocus(host) // 第二次：签名相同，应直接返回
  assert.equal(container.calls.length, 1)
  assert.equal(replaces.length, 1)
  t.mock.timers.tick(1500)
})

test('useRowFocus：focus 变化后重新定位', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { applyRouteRowFocus } = await loadMod()
  const { host, replaces, container } = fakeHost({ focus: 'row-1' })
  applyRouteRowFocus(host)
  host.route.query.focus = 'row-2'
  applyRouteRowFocus(host)
  assert.equal(container.calls.length, 2)
  assert.equal(container.calls[1], '[data-row-id="row-2"]')
  assert.equal(replaces.length, 2)
  t.mock.timers.tick(1500)
})

test('useRowFocus：parse 改写定位 id（页签切换后行 key 映射成真实 id）', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { applyRouteRowFocus } = await loadMod()
  const { host, container } = fakeHost({ focus: 'tab:row-9' })
  applyRouteRowFocus(host, { parse: (key) => 'mapped-' + key.split(':')[1] })
  assert.equal(container.calls[0], '[data-row-id="mapped-row-9"]')
  t.mock.timers.tick(1500)
})

test('useRowFocus：parse 返回空值 = 时机未到，内部重试直至就绪', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { applyRouteRowFocus } = await loadMod()
  const { host, replaces, container } = fakeHost({ focus: 'row-5' })
  let ready = false
  applyRouteRowFocus(host, {
    parse: (key) => (ready ? key : null), // 前两次"时机未到"
    container: () => container,
  })
  assert.equal(container.calls.length, 0, '时机未到不发起定位')
  ready = true
  t.mock.timers.tick(80) // 触发内部重试（RETRY_INTERVAL）
  assert.equal(container.calls.length, 1, '就绪后重试命中')
  assert.equal(replaces.length, 1)
  t.mock.timers.tick(1500)
})

test('useRowFocus：focusRowWhenReady 容器未就绪时按次数重试', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { focusRowWhenReady } = await loadMod()
  let n = 0
  const container = {
    querySelector() {
      n++
      return n >= 3 ? fakeEl() : null // 前两次未渲染
    },
  }
  // focusRowWhenReady 没有完成回调（旧测试传了个被忽略的 resolve，实际上是靠轮询蒙对，T01-07）
  // 这里用假时钟按真实重试节奏推进，命中后必须停链。
  focusRowWhenReady(() => container, 'row-x', { tries: 5, interval: 1 })
  assert.equal(n, 1, '首轮立即尝试一次')
  t.mock.timers.tick(1)
  assert.equal(n, 2, '未就绪时按 interval 重试')
  t.mock.timers.tick(1)
  assert.equal(n, 3, '第 3 次命中')
  t.mock.timers.tick(20)
  assert.equal(n, 3, '命中后重试链必须停止')
})

test('useRowFocus：focusRowWhenReady 返回的取消函数能停掉重试链', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { focusRowWhenReady } = await loadMod()
  let n = 0
  const container = { querySelector() { n++; return null } } // 永远不命中
  const cancel = focusRowWhenReady(container, 'row-y', { tries: 5, interval: 1 })
  assert.equal(n, 1)
  cancel()
  t.mock.timers.tick(20)
  assert.equal(n, 1, '取消后不应再尝试')
})

test('useRowFocus：flashRowById 对缺失元素/容器返回 false', async () => {
  const { flashRowById } = await loadMod()
  assert.equal(flashRowById(null, 'x'), false)
  assert.equal(flashRowById(fakeContainer(false), 'x'), false)
  assert.equal(flashRowById(fakeContainer(true), ''), false)
})

test('useRowFocus：隐藏元素（getClientRects 为空）不算命中，交给重试等可见后再闪', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { focusRowWhenReady } = await loadMod()
  const hiddenEl = { ...fakeEl(), getClientRects: () => [] }
  const visibleEl = fakeEl()
  let visible = false
  const scrolled = []
  visibleEl.scrollIntoView = () => scrolled.push('scroll')
  const container = {
    querySelector() { return visible ? visibleEl : hiddenEl },
  }
  focusRowWhenReady(() => container, 'row-hidden', { tries: 4, interval: 1 })
  assert.equal(scrolled.length, 0, '被 v-show/折叠隐藏的行不滚动也不闪')
  visible = true
  t.mock.timers.tick(1)
  assert.equal(scrolled.length, 1, '视图显示后下一轮重试命中并滚动')
  t.mock.timers.tick(1500)
})

test('useRowFocus：目标行未被虚拟表格渲染时调用已登记的 reveal，下一轮命中', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { focusRowWhenReady, registerRowRevealer } = await loadMod()
  let revealed = false
  const calls = []
  const unregister = registerRowRevealer((container, id) => {
    calls.push(id)
    if (revealed) return false
    revealed = true
    return true
  })
  const container = { querySelector() { return revealed ? fakeEl() : null } }
  focusRowWhenReady(() => container, 'row-z', { tries: 5, interval: 1 })
  assert.deepEqual(calls, ['row-z'], '首轮未命中应先让虚拟表格把目标行滚进渲染窗口')
  t.mock.timers.tick(1)
  assert.equal(calls.length, 1, '目标行进入窗口后命中，不再触发 reveal')
  unregister()
  t.mock.timers.tick(1500) // 跑完 runAfterScroll 的兜底定时器，避免挂起
})

test('useRowFocus：独立元素的定位闪动是圆角内描边', () => {
  assertRoundedBlink(blinkFrames(readSrc(FOCUS_SRC)))
})

test('[变异反证] 摘掉圆角后判据必须红', () => {
  const src = readSrc(FOCUS_SRC)
  const broken = src.replace(/borderRadius: BLINK_RADIUS, /g, '')
  assert.notEqual(broken, src, '变异没匹配到圆角代码，不能算反证')
  assert.throws(() => assertRoundedBlink(blinkFrames(broken)), undefined, '摘掉圆角仍绿 = 假绿')
})
