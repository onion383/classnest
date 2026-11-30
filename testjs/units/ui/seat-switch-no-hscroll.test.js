// 座位临时/模板表切换后横向滚动条闪一下：base 主题单独给 ::-webkit-scrollbar 写了
// 10px 高 + 实色 thumb，网格表挂载那一帧哪怕 1px 溢出也会画出明显横条；
// glass/glass2 是 8px 低对比，同样的帧肉眼看不见。
// 判据从 index.css 现取规则、把声明块真解析成对象执行，断言只收 base 网格表的横滚皮肤；
// 内容仍可横向滚动（不动 overflow），并做变异反证。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')

const CSS = fs.readFileSync(abs('student-frontend/src/styles/index.css'), 'utf8')
const SELECTOR = ':root[data-theme="base"] .grid-view-container > .overflow-auto::-webkit-scrollbar:horizontal'

function ruleOf(src = CSS) {
  const at = src.indexOf(SELECTOR)
  if (at < 0) return ''
  return src.slice(at, src.indexOf('}', at) + 1)
}
// 把产品 CSS 的声明块真解析成对象执行，而不是只看文本里有没有 height: 0
function declOf(rule) {
  const body = rule.slice(rule.indexOf('{') + 1, rule.lastIndexOf('}')).trim()
  const objectSrc = body.replace(/([\w-]+)\s*:\s*([^;]+)/g, (_, key, value) => {
    const v = value.trim()
    return `"${key}": ${/^[\d.]+$/.test(v) ? v : JSON.stringify(v)}`
  }).replace(/;\s*$/, '')
  return new Function(`return { ${objectSrc} }`)()
}

test('base 网格表横滚皮肤高度为 0，选择器只钉 base + 网格表', () => {
  const rule = ruleOf()
  // @pin student-frontend/src/styles/index.css#*
  assert.ok(rule.includes(SELECTOR), '必须命中 base 主题的网格表内层容器')
  const decl = declOf(rule)
  assert.equal(decl.height, 0, '横向滚动条不能占高度，否则那一帧溢出就会显形横条')
  assert.equal(decl.overflow, undefined, '只收皮肤，不许关掉横向滚动本身')
})

test('变异反证：把高度改回 10px，判据必须红', () => {
  const mutated = ruleOf().replace('height: 0;', 'height: 10px;')
  assert.equal(declOf(mutated).height, '10px')
  assert.equal(declOf(ruleOf()).height, 0)
})

test('变异反证：删掉规则后取不到，判据必须红', () => {
  const mutated = CSS.replace(SELECTOR, ':root[data-theme="base"] .never-match')
  assert.equal(ruleOf(mutated), '')
  assert.ok(ruleOf().includes(SELECTOR))
})
