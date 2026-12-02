// 图表配色的「主题快照」：AiChart 用内联属性着色（SVG 导出成图片时样式不会丢），
// 所以挂载时就把 CSS 变量读成具体色值。但运行中切主题/日夜间必须重新读一遍，
// 否则旧配色留在图上（审查 v11 · A-01：已渲染图表的色值不随主题刷新）。
//
// 这里只放两件纯逻辑，浏览器依赖全部由调用方注入：
//   · readChartColors —— 把「变量名 → 色值」的读取结果摊成图表用的调色板；
//   · observeThemeChange —— 盯 <html> 上的 data-theme / data-mode。
// 为什么盯 DOM 属性而不是 watch 主题 store：切主题走 View Transition，
// store 里的 currentTheme 先变、data-theme 在快照回调里后落（见 stores/theme.js setTheme），
// watch store 会在属性落地前就触发，读到的是旧主题的色值。

// 图表里用到的语义色，顺序无关（键名与 AiChart 的 c 对象一一对应）
export const CHART_COLOR_TOKENS = [
  ['primary', '--color-primary'],
  ['primaryHover', '--color-primary-hover'],
  ['surface', '--color-surface'],
  ['text', '--color-text'],
  ['muted', '--color-text-muted'],
  ['border', '--color-border'],
  ['info', '--color-info'],
  ['warning', '--color-warning'],
  ['danger', '--color-danger'],
  ['success', '--color-success'],
]

// read(token)：读一个 CSS 变量的计算值，读不到返回空串。
// prev：上一次的调色板。某个变量这次读不到时保留旧值，
// 而不是把颜色塌成空串（内联 fill="" 会让图元变黑）。
export function readChartColors(read, prev = {}) {
  const next = {}
  for (const [key, token] of CHART_COLOR_TOKENS) {
    next[key] = read(token) || prev[key] || ''
  }
  return next
}

// 观察主题/日夜切换。返回解除函数（调用方登记进 disposables，组件卸载时调用）。
// Observer 可注入：Node 里没有 MutationObserver，单测传假类即可验证「盯了哪两个属性」。
export function observeThemeChange(cb, root = document.documentElement, Observer = globalThis.MutationObserver) {
  if (typeof Observer !== 'function' || !root) return () => {}
  const mo = new Observer(cb)
  mo.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-mode'] })
  return () => mo.disconnect()
}
