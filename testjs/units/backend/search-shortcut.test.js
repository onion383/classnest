// =========================================================================
// search-shortcut.test.js —— 全局搜索快捷键 Ctrl/Cmd+K 的判据
// 纯函数判定 + App.vue 接线；变异反证确认「判定逻辑改坏 / 接线删掉」都能被抓到。
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const SRC = abs('student-frontend/src')
const APP = fs.readFileSync(path.join(SRC, 'App.vue'), 'utf8')

// D-022：把产品里的 onGlobalSearchKeydown 真抽出来跑，注入假的 chromeReady / route /
// searchOpen / preload / 判定函数。不再只钉源码写法 —— 改坏守卫分支就要红。
function makeHandler(appSrc = APP) {
  const body = extractFunctionInner(appSrc, 'onGlobalSearchKeydown')
  const state = {
    chromeReady: { value: false },
    route: { path: '/' },
    searchOpen: { value: false },
    preloaded: 0,
  }
  // body 是函数体的内部文本（无 function 头），要包成具名函数再返回。
  const run = new Function(
    'chromeReady', 'route', 'searchOpen', 'preloadSearchDialog', 'isGlobalSearchShortcut',
    `return function onGlobalSearchKeydown(e) {\n${body}\n};`,
  )(
    state.chromeReady,
    state.route,
    state.searchOpen,
    () => { state.preloaded++ },
    () => true,
  )
  return { run, state }
}
const shortEvent = () => ({ preventDefault() { this.prevented = true } })

test('纯函数：Ctrl+K / Cmd+K 命中，大小写与非 k 键不命中', async () => {
  const { isGlobalSearchShortcut } = await import(pathToFileURL(path.join(SRC, 'utils/searchShortcut.js')).href)
  const k = (over = {}) => ({ key: 'k', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over })
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true })), true, 'Ctrl+K')
  assert.equal(isGlobalSearchShortcut(k({ metaKey: true })), true, 'Cmd+K')
  assert.equal(isGlobalSearchShortcut(k({ key: 'K', ctrlKey: true })), true, '大小写不敏感')
  assert.equal(isGlobalSearchShortcut(k()), false, '无修饰键不命中')
  assert.equal(isGlobalSearchShortcut(k({ key: 'j', ctrlKey: true })), false, '别的键不命中')
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true, shiftKey: true })), false, '带 Shift 不命中')
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true, altKey: true })), false, '带 Alt 不命中')
  assert.equal(isGlobalSearchShortcut(null), false, '空事件不炸')
  // V9-F01-05：输入框 / 可编辑区里不抢快捷键
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true, target: { tagName: 'INPUT' } })), false, '输入框里不弹搜索')
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true, target: { tagName: 'TEXTAREA' } })), false)
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true, target: { isContentEditable: true, tagName: 'DIV' } })), false)
  assert.equal(isGlobalSearchShortcut(k({ ctrlKey: true, target: { tagName: 'DIV' } })), true, '普通区域仍要响应')
})

test('App.vue 接线：登录页屏蔽、阻止默认行为、预取并打开搜索弹窗', () => {
  const fn = APP.match(/function onGlobalSearchKeydown\(e\)[\s\S]*?\n\}/)
  assert.ok(fn, '找不到快捷键处理函数')
  assert.match(fn[0], /route\.path === '\/login'/, '登录页不响应')
  assert.match(fn[0], /isGlobalSearchShortcut\(e\)/, '复用纯函数判定')
  assert.match(fn[0], /e\.preventDefault\(\)/, '拦掉浏览器默认的 Ctrl+K')
  assert.match(fn[0], /preloadSearchDialog\(\)/, '打开前预取组件')
  assert.match(fn[0], /searchOpen\.value = true/, '置开搜索弹窗')
})

test('App.vue 接线：再按一次收起搜索弹窗（toggle）', () => {
  const fn = APP.match(/function onGlobalSearchKeydown\(e\)[\s\S]*?\n\}/)
  assert.ok(fn, '找不到快捷键处理函数')
  const body = fn[0]
  assert.match(body, /if \(searchOpen\.value\)[\s\S]*?searchOpen\.value = false[\s\S]*?return/, '已开时先收起并提前返回')
  // 关闭分支必须 return 在预取之前，否则每次收起都白触发一次组件预取
  const closeAt = body.search(/searchOpen\.value = false/)
  const preloadAt = body.search(/preloadSearchDialog\(\)/)
  const openAt = body.search(/searchOpen\.value = true/)
  assert.ok(closeAt < preloadAt && preloadAt < openAt, '顺序应为：收起分支 → 预取 → 打开')
})

test('App.vue 用 disposables 注册全局监听（卸载自动摘）', () => {
  assert.match(APP, /disposables\.listen\(window, 'keydown', onGlobalSearchKeydown\)/, '必须登记进 disposables')
  assert.match(APP, /import \{ isGlobalSearchShortcut \} from '\.\/utils\/searchShortcut\.js'/)
})

// D-022 行为回放：首屏占位期（chromeReady=false）按 Ctrl+K 不得置 searchOpen，
// 否则等 chromeReady 一翻转，带 v-if="chromeReady" 的 SearchDialog 会凭空弹出。
test('[行为·D-022] chromeReady=false 时快捷键不置 searchOpen，置真后才响应', () => {
  const { run, state } = makeHandler()
  // 首屏占位期：按了也不该留下打开的意图
  run(shortEvent())
  assert.equal(state.searchOpen.value, false, 'chromeReady=false 时不得打开搜索（占位期弹窗未挂载）')
  assert.equal(state.preloaded, 0, '占位期也不该预取组件')

  // 首屏就绪后：正常打开 + 预取
  state.chromeReady.value = true
  run(shortEvent())
  assert.equal(state.searchOpen.value, true, 'chromeReady=true 后快捷键应正常打开')
  assert.equal(state.preloaded, 1, '打开前预取一次')

  // 已打开再按一次收起，且收起不重复预取
  run(shortEvent())
  assert.equal(state.searchOpen.value, false, '再按一次收起')
  assert.equal(state.preloaded, 1, '收起分支不预取')

  // 登录页始终不响应
  state.route.path = '/login'
  state.chromeReady.value = true
  run(shortEvent())
  assert.equal(state.searchOpen.value, false, '登录页不响应')
})

test('[变异反证·D-022] 摘掉 chromeReady 守卫后，占位期同样用例必须红', () => {
  const norm = (s) => s.replace(/\r\n/g, '\n')
  const src = norm(APP)
  const broken = src.replace(
    "  if (!chromeReady.value) return\n  if (route.path === '/login') return",
    "  if (route.path === '/login') return",
  )
  assert.notEqual(broken, src, '变异未匹配：守卫源码写法变了，需同步更新变异串')
  const { run, state } = makeHandler(broken)
  run(shortEvent()) // chromeReady 仍为 false
  assert.equal(state.searchOpen.value, true, '守卫被摘后占位期会置开 —— 判据必须抓到这个症状')
})
