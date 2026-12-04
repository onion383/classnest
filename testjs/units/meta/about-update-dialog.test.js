// =========================================================================
// about-update-dialog.test.js —— 版本弹窗的手动安装入口
//
// 新方案：下载完成后不再「重启并安装」，改为「定位安装包」+「去发布页下载」，
// 并明确告知安装包未签名。判据同时核对模板绑定与 script 定义（Vapor 下模板
// 直接可见 setup 函数，但仍需防「@click 写了、函数没定义」的假绿）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const FILE = abs('student-frontend/src/views/AboutView.vue')
const code = fs.readFileSync(FILE, 'utf8')
const script = code.slice(code.indexOf('<script setup'))

test('下载完成：两个入口都绑定且 script 里真有对应函数', () => {
  // @pin student-frontend/src/views/AboutView.vue#installUpdate
  assert.match(code, /@click="installUpdate"/)
  // @pin student-frontend/src/views/AboutView.vue#openReleasesPage
  assert.match(code, /@click="openReleasesPage"/)
  assert.match(script, /function installUpdate\(\)/)
  assert.match(script, /function openReleasesPage\(\)/)
  assert.match(script, /window\.electron\?\.send\(SEND\.UPDATE_INSTALL\)/)
})

test('发布页入口走系统浏览器，指向 Releases', () => {
  const fn = /function openReleasesPage\(\)\s*\{[\s\S]*?\n\}/.exec(script)
  assert.ok(fn, '找不到 openReleasesPage 函数体')
  assert.match(fn[0], /INVOKE\.OPEN_EXTERNAL/)
  assert.match(fn[0], /github\.com\/onion383\/classnest\/releases/)
})

test('摘要来源告警：asset-only / size-only 有短文案，模板会渲染', () => {
  assert.match(code, /v-if="digestWarnText"/)
  assert.match(script, /digestWarnText/)
  assert.match(script, /'asset-only'/)
  assert.match(script, /'size-only'/)
  assert.match(script, /s\.digestSource/)
})

test('文案：告知未签名；opened 状态有文案；旧静默安装文案清零', () => {
  // @pin student-frontend/src/views/AboutView.vue#*
  assert.match(code, /安装包未签名/)
  assert.match(script, /case 'opened':/)
  // @pin student-frontend/src/views/AboutView.vue#*
  assert.ok(!code.includes('重启并安装'))
  // @pin student-frontend/src/views/AboutView.vue#*
  assert.ok(!code.includes('重启即可安装'))
})

// ---- 徽章对比度（V10-CLR-01 / D-004）----
// 「预览版」徽章是白字底色块，原先是 bg-blue-500 + text-white = 3.68:1，小字读不清。
// 判据不钉具体类名：把模板里出现的每个 text-white + bg-<色>-<档> 换算成对比度，
// 只要有一处低于 AA 4.5:1 就红；换成 blue-700 之类更深的档照样过。
const PALETTE = {
  blue: { 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a' },
  gray: { 500: '#6b7280', 600: '#4b5563', 700: '#374151', 800: '#1f2937', 900: '#111827' },
  green: { 600: '#16a34a', 700: '#15803d', 800: '#166534' },
  red: { 600: '#dc2626', 700: '#b91c1c', 800: '#991b1b' },
}
const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
const lumHex = (h) => {
  const n = parseInt(h.slice(1), 16)
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
}
const ratioWhite = (h) => 1.05 / (lumHex(h) + 0.05)

test('白字色块徽章：文字与底色对比度 ≥ AA 4.5:1', () => {
  const blocks = [...code.matchAll(/class="([^"]*\btext-white\b[^"]*)"/g)].map((m) => m[1])
  // @pin student-frontend/src/views/AboutView.vue#*
  assert.ok(blocks.length > 0, '没找到 text-white 色块，判据会变成空转')
  for (const cls of blocks) {
    const bg = /\bbg-([a-z]+)-(\d{2,3})\b/.exec(cls)
    if (!bg) continue // 背景由 CSS token（bg-info 等）提供的，不在本判据范围
    const [, hue, step] = bg
    const hex = PALETTE[hue] && PALETTE[hue][step]
    assert.ok(hex, `调色板未登记 ${bg[0]}，无法判定对比度——请把该档加进 PALETTE`)
    const r = ratioWhite(hex)
    // @pin student-frontend/src/views/AboutView.vue#*
    assert.ok(r >= 4.5, `${bg[0]} + text-white 只有 ${r.toFixed(2)}:1（应 ≥ 4.5，小字读不清）`)
  }
})

// ---- V11-H-09：把三个 handler 抽出来真跑，静态绑定只作旁证 ----
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

function makeWindow(opts = {}) {
  const calls = []
  const electron = opts.noElectron ? undefined : {
    send: (...a) => calls.push(['send', ...a]),
    invoke: opts.noInvoke ? undefined : (...a) => calls.push(['invoke', ...a]),
  }
  return { calls, window: { electron, open: (...a) => calls.push(['open', ...a]) } }
}

function runHandler(name, window) {
  const inner = extractFunctionInner(script, name)
  const SEND = { UPDATE_INSTALL: 'update-install' }
  const INVOKE = { OPEN_EXTERNAL: 'open-external' }
  return new Function('window', 'SEND', 'INVOKE', inner)(window, SEND, INVOKE)
}

test('V11-H-09 真跑：安装入口只发 UPDATE_INSTALL，不带别的通道', () => {
  const { calls, window } = makeWindow()
  runHandler('installUpdate', window)
  assert.deepStrictEqual(calls, [['send', 'update-install']])

  const broken = script.replace(
    'window.electron?.send(SEND.UPDATE_INSTALL)',
    'window.electron?.send(SEND.OPEN_EXTERNAL)'
  )
  assert.notEqual(broken, script, '变异锚点没命中')
  const inner = extractFunctionInner(broken, 'installUpdate')
  const bCalls = []
  new Function('window', 'SEND', 'INVOKE', inner)(
    { electron: { send: (...a) => bCalls.push(a) } },
    { UPDATE_INSTALL: 'update-install', OPEN_EXTERNAL: 'open-external' },
    {}
  )
  assert.deepStrictEqual(bCalls, [['open-external']], '换错通道必须被真跑判据抓住')
})

test('V11-H-09 真跑：发布页走系统浏览器，无 electron 时退回 window.open', () => {
  const { calls, window } = makeWindow()
  runHandler('openReleasesPage', window)
  assert.deepStrictEqual(calls, [['invoke', 'open-external', 'https://github.com/onion383/classnest/releases']])

  const noElectron = makeWindow({ noElectron: true })
  runHandler('openReleasesPage', noElectron.window)
  assert.deepStrictEqual(noElectron.calls, [['open', 'https://github.com/onion383/classnest/releases', '_blank', 'noopener,noreferrer']])

  const broken = script.replace('github.com/onion383/classnest/releases', 'example.com/not-releases')
  assert.notEqual(broken, script, '变异锚点没命中')
  const bCalls = []
  new Function('window', 'SEND', 'INVOKE', extractFunctionInner(broken, 'openReleasesPage'))(
    { electron: { invoke: (...a) => bCalls.push(a) } }, {}, { OPEN_EXTERNAL: 'open-external' }
  )
  assert.match(bCalls[0][1], /example\.com/, 'URL 改错必须被真跑判据抓住')
})

test('V11-H-09 真跑：摘要来源告警按 size-only / asset-only 给短文案', () => {
  const at = script.indexOf('const digestWarnText = computed(() => {')
  assert.ok(at > 0, '找不到 digestWarnText')
  const body = script.slice(at + 'const digestWarnText = '.length, script.indexOf('})', at) + 2)
  const build = (src, value = 'size-only') => new Function('computed', 'updateDigestSource', `return ${src}`)(
    (fn) => fn(), { value }
  )
  assert.strictEqual(build(body), '仅按大小校验，请核对来源')
  assert.strictEqual(build(body, 'asset-only'), '摘要未独立确认')
  const broken = body.replace("return '仅按大小校验，请核对来源'", "return ''")
  assert.notEqual(broken, body, '变异锚点没命中')
  assert.strictEqual(build(broken), '', '去掉告警文案必须被真跑判据抓住')
})
