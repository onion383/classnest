// 桌面组件时钟面板：轻点跳首页，拖窗口不误跳（审查补做）
//
// 时钟同时是窗口拖动手柄。这里把 .vue 里的 onWindowDragStart / onClockPointerMove /
// onClockClick / openMainPage 真实函数体抽出来，注入假事件和假 IPC 跑完整链路；
// 再用「抹掉拖动守卫」的变异体反证：守卫没了，拖动后真会跳首页（判据不是假绿）。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const VUE = abs('student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue')
const SRC = fs.readFileSync(VUE, 'utf8')
const OPEN_CHANNEL = 'desktop-widget-open-page'

function makeEnv({ onClockClick: mutateClick = (d) => d } = {}) {
  // 闭包状态与函数一起抽跑：状态声明必须来自产品源码，不能只在测试里造一份
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#clockPress
  assert.ok(SRC.includes('let clockPress = null'), '时钟点击状态必须声明在产品代码里')
  const decl = (name, mutate = (d) => d) => {
    const d = mutate(extractFunctionDecl(SRC, name))
    return name === 'onWindowDragStart' ? d.replace(/import\.meta\.env\.DEV/g, 'DEV') : d
  }
  const code = [
    'let clockPress = null',
    'let windowDragging = false',
    'let dragMoveLogged = false',
    'const isDesktopLayer = { value: false }',
    decl('onWindowDragStart'),
    decl('onClockPointerMove'),
    decl('onClockClick', mutateClick),
    decl('openMainPage'),
    'return { onWindowDragStart, onClockPointerMove, onClockClick }',
  ].join('\n')

  const opens = []
  const sends = []
  const window = {
    electron: {
      send(channel, payload) {
        sends.push([channel, payload])
        if (channel === OPEN_CHANNEL) opens.push(payload)
      },
    },
  }
  const SEND = { DESKTOP_WIDGET_OPEN_PAGE: OPEN_CHANNEL, DESKTOP_WIDGET_DRAG_START: 'desktop-widget-drag-start' }
  const api = new Function('window', 'SEND', 'DEV', code)(window, SEND, false)
  return { ...api, opens, sends }
}

const ev = (x, y) => ({
  button: 0,
  pointerId: 1,
  pointerType: 'mouse',
  clientX: x,
  clientY: y,
  screenX: x,
  screenY: y,
  preventDefault() {},
  currentTarget: { setPointerCapture() {} },
})

test('轻点时钟：打开主窗口首页（/）', () => {
  const env = makeEnv()
  env.onWindowDragStart(ev(100, 100))
  env.onClockPointerMove(ev(101, 100)) // 3px 内仍算点击
  env.onClockClick()
  assert.deepEqual(env.opens, ['/'])
})

test('点击状态消费后仍可再次点击', () => {
  const env = makeEnv()
  env.onWindowDragStart(ev(100, 100))
  env.onClockClick()
  env.onWindowDragStart(ev(100, 100))
  env.onClockClick()
  assert.deepEqual(env.opens, ['/', '/'])
})

test('拖动手柄超过阈值：只搬窗口，不跳首页', () => {
  const env = makeEnv()
  env.onWindowDragStart(ev(100, 100))
  env.onClockPointerMove(ev(120, 100))
  env.onClockClick()
  assert.deepEqual(env.opens, [], '拖动后的 click 不能被当成跳首页')
  assert.ok(env.sends.some(([ch]) => ch === 'desktop-widget-drag-start'), '拖动仍要照常上报窗口位移')
})

test('变异反证：抹掉守卫后，拖动也会跳首页（证明上面的判据有效）', () => {
  const guard = 'if (moved) return'
  assert.ok(SRC.includes(guard), '产品代码应含拖动守卫，否则反证无意义') // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#onClockClick
  const env = makeEnv({ onClockClick: (d) => d.replace(guard, 'if (false) return') })
  env.onWindowDragStart(ev(100, 100))
  env.onClockPointerMove(ev(120, 100))
  env.onClockClick()
  assert.deepEqual(env.opens, ['/'])
})

test('模板接线：时钟区保留拖动，同时挂上指针移动与点击', () => {
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.match(SRC, /class="clock-area glass-panel drag-handle clickable-panel"/)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#onClockPointerMove
  assert.match(SRC, /@pointermove="onClockPointerMove"/)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#onClockClick
  assert.match(SRC, /@click="onClockClick"/)
})
