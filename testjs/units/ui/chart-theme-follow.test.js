// =========================================================================
// chart-theme-follow.test.js —— AI 图表配色跟随主题/日夜间切换（V11-A-01）
//
// 背景：AiChart 用内联属性给 SVG 着色（导出图片时样式不丢），挂载时把 CSS 变量读成
// 具体色值存进 c。原来只读一次 —— 之后切主题/切日夜间，CSS 变量变了、图表还是旧色。
//
// utils/chartTheme.js 里两件纯逻辑在这里真跑：
//   · readChartColors：变量名 → 调色板的摊平，读不到时保留旧值；
//   · observeThemeChange：盯 <html> 的 data-theme / data-mode（注入假 Observer 验证盯了哪些属性、
//     解除时是否断开）。为什么盯属性而不是 watch 主题 store：切主题走 View Transition，
//     store 状态先变、属性后落（见 stores/theme.js setTheme），watch store 会读到旧主题的色。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const urlOf = (rel) => pathToFileURL(path.join(abs('student-frontend'), rel)).href
const mod = () => import(urlOf('src/utils/chartTheme.js'))

// 假取值器：token → 色值，记录被问了哪些 token
function reader(map) {
  const asked = []
  const read = (token) => { asked.push(token); return map[token] || '' }
  return { read, asked }
}

test('readChartColors：把每个 CSS 变量摊成同名调色板键', async () => {
  const { readChartColors, CHART_COLOR_TOKENS } = await mod()
  const map = Object.fromEntries(CHART_COLOR_TOKENS.map(([, token], i) => [token, `#${(i + 1).toString(16).padStart(6, '0')}`]))
  const { read, asked } = reader(map)
  const colors = readChartColors(read)

  assert.equal(CHART_COLOR_TOKENS.length, 10, '图表调色板是 10 个语义色')
  for (const [key, token] of CHART_COLOR_TOKENS) {
    assert.equal(colors[key], map[token], `${key} 必须取 ${token} 的值`)
    assert.ok(asked.includes(token), `必须真的读了 ${token}`)
  }
})

test('readChartColors：读不到时保留上一次的值，且不就地改旧对象', async () => {
  const { readChartColors } = await mod()
  const prev = Object.freeze({ primary: '#111111', danger: '#222222', text: '#333333' })
  const { read } = reader({ '--color-primary': '#abcdef' }) // 只读得到一个

  const colors = readChartColors(read, prev)

  assert.notEqual(colors, prev, '必须返回新对象（c 是 ref，靠换引用触发重渲染）')
  assert.equal(colors.primary, '#abcdef', '读到的用新值')
  assert.equal(colors.danger, '#222222', '读不到的沿用旧值，不能塌成空串')
  assert.equal(colors.text, '#333333')
})

test('observeThemeChange：盯 data-theme 与 data-mode，解除时断开', async () => {
  const { observeThemeChange } = await mod()
  const calls = { observe: [], disconnect: 0 }
  class FakeObserver {
    constructor(cb) { this.cb = cb; calls.cb = cb }
    observe(root, options) { calls.observe.push({ root, options }) }
    disconnect() { calls.disconnect++ }
  }
  const root = { id: 'fake-html' }
  let hits = 0
  const dispose = observeThemeChange(() => { hits++ }, root, FakeObserver)

  assert.equal(calls.observe.length, 1, '必须真的挂上观察器')
  const { root: seenRoot, options } = calls.observe[0]
  assert.equal(seenRoot, root)
  assert.equal(options.attributes, true)
  assert.deepEqual(options.attributeFilter, ['data-theme', 'data-mode'],
    '只盯这两个属性：漏一个就会在切主题或切日夜时漏刷新')

  // 观察器的回调就是传进来的 cb（属性一变就让图表重取色）
  calls.cb()
  assert.equal(hits, 1)

  dispose()
  assert.equal(calls.disconnect, 1, '组件卸载要断开，别留着观察器')
})

test('observeThemeChange：没有 MutationObserver 时退化为空解除函数', async () => {
  const { observeThemeChange } = await mod()
  const dispose = observeThemeChange(() => { throw new Error('不该被调用') }, {}, null)
  assert.equal(typeof dispose, 'function')
  assert.doesNotThrow(() => dispose())
})

test('接线：AiChart 挂载时取色，并登记主题观察（不是只取一次的快照）', async () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/AiChart.vue'), 'utf8')
  // @pin student-frontend/src/components/AiChart.vue#refreshColors
  assert.ok(/readChartColors\(/.test(src), 'AiChart 必须用统一的取色函数')
  // @pin student-frontend/src/components/AiChart.vue#onMounted
  assert.ok(/observeThemeChange\(refreshColors\)/.test(src), '必须把主题变化接到 refreshColors 上')
  // 反证点：原来这里是逐项 cssVar('--color-xxx', c.value.xxx) 的一次性快照
  assert.ok(
    !/cssVar\('--color-[a-z-]+',\s*c\.value\./.test(src),
    '不许退回「挂载时一次性把 CSS 变量抄进 c」的写法'
  )
})
