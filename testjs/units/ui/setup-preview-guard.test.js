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

// =========================================================================
// 改数据目录失败的文案与门控（2026-12-14 用户实测）：选非空目录 → 主进程抛
// 「目标目录非空」，但旧代码 ① 显示 Electron 包装的英文前缀；
// ② 点「下一步」零校验直接过、还清空 errorMsg，结果建库落到默认目录。
// ipcErrorMessage 与 friendlyError 同族（都是「错误→可展示文案」），放同一个 utils。
// =========================================================================
const { ipcErrorMessage } = require(abs('student-frontend/src/utils/blobError.js'))

test('纯函数：剥掉 Electron IPC 包装前缀，只留真实原因', () => {
  assert.equal(
    ipcErrorMessage(new Error("Error invoking remote method 'set-initial-data-dir': Error: 目标目录非空，请选择空目录")),
    '目标目录非空，请选择空目录'
  )
  assert.equal(
    ipcErrorMessage("Error invoking remote method 'x': 磁盘已满"),
    '磁盘已满',
    '没有第二层 Error: 也要剥掉第一层'
  )
  assert.equal(ipcErrorMessage(new Error('普通错误，不带前缀')), '普通错误，不带前缀', '正常 Error 原样返回')
  assert.equal(ipcErrorMessage(null, '兜底'), '兜底', '空错误回落兜底')
})

test('接线：applyDataDir 用 ipcErrorMessage 并记下失败标志；成功时清除', () => {
  const s = src()
  // 修改与重置共用 applyDataDir：剥前缀/失败标志/清除都在这一处，两条入口都不会漏
  const fn = s.slice(s.indexOf('async function applyDataDir('), s.indexOf('async function changeDataDir()'))
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(fn, /errorMsg\.value = ipcErrorMessage\(err, failLabel\)/, '失败文案须剥前缀')
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(fn, /dataDirError\.value = errorMsg\.value/, '失败须记入独立标志')
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(fn, /dataDirError\.value = ''/, '重新选目录须先清失败标志')
  assert.doesNotMatch(fn, /err\?\.message/, '不能再直接显示 IPC 原始 message')
})

test('接线：next() 的 storage 分支被失败标志挡住', () => {
  const s = src()
  const at = s.indexOf("if (current.value === 'storage')")
  assert.ok(at > 0, '找不到 storage 分支')
  const branch = s.slice(at, s.indexOf('// features', at))
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(branch, /if \(dataDirError\.value\)/, '目录失败时必须有守卫')
  assert.match(branch, /errorMsg\.value = dataDirError\.value/, '被挡时把原因留回页面')
  assert.match(branch, /return/, '被挡时不能 step += 1')
})

test('[变异反证] 摘掉 storage 门控后，失败也能直接过', () => {
  const s = src()
  const mutated = s.replace('if (dataDirError.value) { errorMsg.value = dataDirError.value; return }', '')
  assert.notEqual(mutated, s, '变异锚点没命中')
  const at = mutated.indexOf("if (current.value === 'storage')")
  const branch = mutated.slice(at, mutated.indexOf('// features', at))
  assert.doesNotMatch(branch, /dataDirError\.value/, '摘掉后 storage 分支不该再有守卫（假绿反证）')
})

test('「重置为默认目录」按钮走 SET_INITIAL_DATA_DIR，不用会清主密钥的 RESET_DATA_DIR', () => {
  const s = src()
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(s, /@click="resetDataDir">重置为默认目录/, '按钮文案与绑定都要改到')
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(s, /async function resetDataDir\(\)[\s\S]*?applyDataDir\(dirs\.value\.defaultDataDir/,
    '重置须走与「修改」同一条 applyDataDir（共用校验/错误/门控）')
  const resetFn = s.slice(s.indexOf('async function resetDataDir()'), s.indexOf('// ---------- 学期'))
  assert.doesNotMatch(resetFn, /RESET_DATA_DIR/, '重置用 applyDataDir 即可，不要走会清主密钥的 RESET_DATA_DIR')
  // 默认目录来源是 GET_DATA_DIRECTORIES 的 defaultDataDir
  // @pin student-frontend/src/subwindows/setup/Setup.vue#*
  assert.match(s, /defaultDataDir: res\.defaultDataDir \|\| ''/, 'loadDirs 必须存下默认目录供重置用')
})
