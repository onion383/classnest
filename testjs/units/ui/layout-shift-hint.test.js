// =========================================================================
// layout-shift-hint.test.js —— 表格冻结期间必须有「正在调整表格布局」状态提示
//
// 背景（2026-11-16）：表格内容淡出后只剩一块玻璃，用户反馈「不然感觉是坏掉了」。
// 于是按空态的竖排排版，在表格区域中央加与首屏占位页（splash）同款的双环自转圈圈 + 文案，
// 只在布局变动窗口（侧栏折叠 / 拖窗口）里显示，列表型与网格型表格都要有。
//
// 为什么用真实 DOM 而不是 CSS 伪元素：.table-scroll-wrapper.is-scrollable::after
// 已被渐变占用，且滚动容器的伪元素会跟着内容滚走；挂在非滚动的 relative 父级
// （.dynamic-table / .grid-view-container）上才稳。显示纯由 <html> class 驱动，
// 不进响应式、不参与表格逻辑。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const FILES = {
  dt: 'student-frontend/src/components/tables/DynamicTable/DynamicTable.vue',
  grid: 'student-frontend/src/components/tables/GridView/GridView.vue',
  css: 'student-frontend/src/styles/index.css',
}
function read(key) {
  return fs.readFileSync(abs(FILES[key]), 'utf8').replace(/\r\n/g, '\n')
}
function sources() {
  return { dt: read('dt'), grid: read('grid'), css: read('css') }
}

function assertHintBlock(src, label) {
  const at = src.indexOf('class="layout-shift-hint"')
  assert.ok(at > 0, `${label} 必须有 .layout-shift-hint 层`)
  const block = src.slice(at, src.indexOf('</div>', at))
  assert.match(block, /<svg class="hint-ring"[^>]*viewBox="0 0 22 22"/,
    `${label} 必须用首屏 splash 同款的双环 SVG`)
  assert.match(block, /stroke-opacity="\.25"/, `${label} 必须有淡轨道底环`)
  assert.match(block, /class="hint-ring-arc"[^>]*stroke-dasharray="42"[^>]*stroke-dashoffset="12"/,
    `${label} 必须带自转进度弧（否则 splash 同款圈圈不成立）`)
  assert.match(block, /正在调整表格布局/, `${label} 必须有状态文案`)
  assert.match(src.slice(at, at + 100), /aria-hidden="true"/,
    `${label} 提示层必须对读屏隐藏（窗口只有 150~180ms，播报反而干扰）`)
}

function assertHint(s) {
  // ① 两种表格都要有，且都用同一套文案 / 双环 SVG
  assertHintBlock(s.dt, '列表型表格')
  assertHintBlock(s.grid, '网格型表格')

  // ② 样式：居中竖排、不接管指针、默认隐藏、只在窗口里显示
  const segAt = s.css.indexOf('.layout-shift-hint {')
  assert.ok(segAt > 0, '全局样式里必须有 .layout-shift-hint 规则')
  const seg = s.css.slice(segAt, s.css.indexOf('html.no-animations .layout-shift-hint', segAt))
  assert.match(seg, /position: absolute/, '必须绝对定位（不占表格布局）')
  assert.match(seg, /inset: 0/, '必须铺满表格组件区域')
  assert.match(seg, /flex-direction: column/, '必须竖排：图标在上、文案在下')
  assert.match(seg, /pointer-events: none/, '不许拦截表格上的指针事件')
  assert.match(seg, /opacity: 0/, '平时必须隐藏')
  assert.match(seg, /transition: opacity 120ms ease/, '复原要有淡出')
  assert.match(seg, /html:is\(\.sidebar-collapsing, \.window-resizing\) \.layout-shift-hint\s*\{[\s\S]*?opacity: 1[\s\S]*?transition-duration: 0ms/,
    '只在布局变动窗口显示，且盖上要瞬时')
  assert.match(s.css, /\.layout-shift-hint \.hint-ring-arc\s*\{[^}]*animation: layout-hint-rotate 1\.4s linear infinite/,
    '进度弧必须自转，与首屏 splash 圈圈同款')
  assert.match(s.css, /@keyframes layout-hint-rotate\s*\{[^}]*transform: rotate\(360deg\)/,
    '自转关键帧必须存在')
  assert.match(s.css, /html\.no-animations \.layout-shift-hint/, '关动画时不要淡入淡出')
}

test('表格冻结期间必须有状态提示', () => {
  assertHint(sources())
})

// 变异反证：每条判据都要能抓到「漏一个表格 / 改错形态」。
test('变异反证 M1：列表型表格漏掉提示必须被抓', () => {
  const s = sources()
  s.dt = s.dt.replace('class="layout-shift-hint"', 'class="layout-shift-hint-off"')
  assert.notEqual(s.dt, read('dt'), 'M1 必须命中源码')
  assert.throws(() => assertHint(s), /列表型表格 必须有/)
})

test('变异反证 M2：网格型表格漏掉提示必须被抓', () => {
  const s = sources()
  s.grid = s.grid.replace('class="layout-shift-hint"', 'class="layout-shift-hint-off"')
  assert.notEqual(s.grid, read('grid'), 'M2 必须命中源码')
  assert.throws(() => assertHint(s), /网格型表格 必须有/)
})

test('变异反证 M3：文案改掉必须被抓', () => {
  const s = sources()
  s.dt = s.dt.replace('正在调整表格布局', '加载中')
  assert.notEqual(s.dt, read('dt'), 'M3 必须命中源码')
  assert.throws(() => assertHint(s), /列表型表格 必须有状态文案/)
})

test('变异反证 M4：去掉进度弧类必须被抓', () => {
  const s = sources()
  s.grid = s.grid.replace('class="hint-ring-arc"', 'class="hint-ring-arc-off"')
  assert.notEqual(s.grid, read('grid'), 'M4 必须命中源码')
  assert.throws(() => assertHint(s), /网格型表格 必须带自转进度弧/)
})

test('变异反证 M5：提示层拦截指针事件必须被抓', () => {
  const s = sources()
  s.css = s.css.replace('  pointer-events: none;\n  transition: opacity 120ms ease;', '  transition: opacity 120ms ease;')
  assert.notEqual(s.css, read('css'), 'M5 必须命中源码')
  assert.throws(() => assertHint(s), /不许拦截表格上的指针事件/)
})

test('变异反证 M6：提示常驻不随窗口显隐必须被抓', () => {
  const s = sources()
  s.css = s.css.replace(
    'html:is(.sidebar-collapsing, .window-resizing) .layout-shift-hint {',
    'html .layout-shift-hint {',
  )
  assert.notEqual(s.css, read('css'), 'M6 必须命中源码')
  assert.throws(() => assertHint(s), /只在布局变动窗口显示/)
})

test('变异反证 M7：进度弧不自转必须被抓', () => {
  const s = sources()
  s.css = s.css.replace('  animation: layout-hint-rotate 1.4s linear infinite;\n', '')
  assert.notEqual(s.css, read('css'), 'M7 必须命中源码')
  assert.throws(() => assertHint(s), /进度弧必须自转/)
})

// V11-U03：结构判定真编译回放，避免「文本断言从不执行」的假绿形态。
test('V11-U03 真跑：提示层的结构规则真编译执行，坏样本必须抛错', () => {
  const check = new Function('s', `
    if (!s.dt.includes('class="layout-shift-hint"')) throw new Error('dt 缺提示层');
    if (!s.grid.includes('class="layout-shift-hint"')) throw new Error('grid 缺提示层');
    if (!s.dt.includes('hint-ring-arc') || !s.dt.includes('stroke-dasharray="42"')) throw new Error('缺进度弧');
  `)
  check(sources())
  const bad = sources()
  bad.dt = bad.dt.replace('class="layout-shift-hint"', 'class="layout-shift-hint-off"')
  assert.throws(() => check(bad), /dt 缺提示层/)
})
