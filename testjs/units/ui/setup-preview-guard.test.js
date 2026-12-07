// =========================================================================
// setup-preview-guard.test.js —— Setup 引导页在浏览器 dev 预览路径下的兜底（V12-31）
//
// 引导页用 window.electron 订阅预热事件并通知主进程就绪。浏览器预览没有 preload，
// window.electron 缺失；旧写法直接 api.on/api.send 抛 TypeError，整个 onMounted 中断，
// 后面的 warmup / 目录 / 主题加载全部不执行。修法与 main.js 对齐：if (api) 包住 IPC。
//
// 手法：从真 SFC 抽 onMounted 回调体，用 new Function 注入假依赖真跑，
// 断言无 electron 不抛且跳过订阅、有 electron 订阅一次；变异恢复直接解引用必红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const SETUP = abs('student-frontend/src/subwindows/setup/Setup.vue')
const src = () => fs.readFileSync(SETUP, 'utf8')

// 抽 onMounted(() => { ... }) 的回调体，去掉箭头包装，保留源码原样
function mountedBody() {
  const s = src().replace(/\r\n/g, '\n')
  const start = s.indexOf('onMounted(() => {')
  assert.ok(start >= 0, 'onMounted 锚点必须命中')
  const bodyStart = s.indexOf('\n', start) + 1
  const end = s.indexOf('\n})', bodyStart)
  // @pin student-frontend/src/subwindows/setup/Setup.vue#onMounted
  assert.ok(end > bodyStart, 'onMounted 结束锚点必须命中')
  return s.slice(bodyStart, end)
}

// 真跑回调体：注入 window（可控 electron）、假 loader / themeStore / localStorage
function runMounted(body, { electron = null } = {}) {
  const calls = { on: 0, send: 0, off: 0, warmup: 0, dirs: 0, setTheme: 0 }
  const api = electron ? {
    on: (ch, fn) => { calls.on++; calls._handler = fn; return '__wrapper__' },
    send: () => { calls.send++ },
    off: () => { calls.off++ },
  } : null
  const win = electron === undefined ? {} : { electron: api }
  const factory = new Function(
    'window', 'RECEIVE', 'SEND', 'loadWarmup', 'loadDirs', 'themeStore', 'localStorage', 'calls',
    `let _onMain; ${body}\nreturn { _onMain, calls };`
  )
  const result = factory(
    win,
    { FROM_MAIN: 'from-main' },
    { SETUP_READY: 'setup-ready' },
    () => { calls.warmup++ },
    () => { calls.dirs++ },
    { setTheme: () => { calls.setTheme++ } },
    { getItem: () => 'glass' }, // 用户已选主题：不触发 setTheme，专注 IPC 分支
    calls
  )
  return { ...result, calls }
}

test('无 window.electron：不抛错、跳过 IPC、后续加载照常（V12-31）', () => {
  const body = mountedBody()
  // @pin student-frontend/src/subwindows/setup/Setup.vue#onMounted
  assert.ok(/if \(api\) \{/.test(body), 'IPC 订阅必须包在 if (api) 内')
  const { calls } = runMounted(body, { electron: null })
  assert.equal(calls.on, 0, '无 electron 不应订阅')
  assert.equal(calls.send, 0, '无 electron 不应发就绪信号')
  assert.equal(calls.warmup, 1, 'warmup 加载不能中断')
  assert.equal(calls.dirs, 1, '目录加载不能中断')
})

test('有 window.electron：订阅一次并发就绪信号（V12-31）', () => {
  const { _onMain, calls } = runMounted(mountedBody(), { electron: true })
  assert.equal(calls.on, 1, '应订阅一次')
  assert.equal(calls.send, 1, '应通知主进程就绪')
  assert.equal(_onMain, '__wrapper__', '订阅句柄要保留供卸载退订')
  assert.equal(calls.warmup, 1)
})

test('变异反证：if (api) 改成 if (true)，无 electron 时抛 TypeError（V12-31）', () => {
  const body = mountedBody()
  const broken = body.replace('if (api) {', 'if (true) {')
  assert.notEqual(broken, body, '变异锚点必须命中')
  assert.throws(() => runMounted(broken, { electron: null }), TypeError,
    '变异后无 electron 仍解引用 api.on，必须抛错 —— 反证 if (api) 守卫有效')
})

test('卸载退订也用可选链，无 electron 时退订不抛（V12-31）', () => {
  const s = src()
  // @pin student-frontend/src/subwindows/setup/Setup.vue#onBeforeUnmount
  assert.ok(/onBeforeUnmount\(\(\) => \{\s*if \(_onMain\) window\.electron\?\.off/.test(s),
    '卸载退订必须可选链兜底')
})
