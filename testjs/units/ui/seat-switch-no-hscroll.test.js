// 横向滚动提示（v11 · S-02 用户改判）：原来把 base 网格表的横滚条 height 收成 0，
// 窄屏/缩放后明明有溢出也没有任何可见提示，用户以为内容被裁掉。
// 现在保留 8px 细条（与 glass/glass2 同厚），Webkit 只在真溢出时才显示它。
// 判据从 index.css 现取规则、把声明块真解析成对象执行；变异反证把高度改回 0 必红。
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

test('base 网格表保留可见的横向滚动条（8px），选择器只钉 base + 网格表', () => {
  const rule = ruleOf()
  // @pin student-frontend/src/styles/index.css#*
  assert.ok(rule.includes(SELECTOR), '必须命中 base 主题的网格表内层容器')
  const decl = declOf(rule)
  assert.equal(decl.height, '8px', '横向滚动条必须有可见高度，窄屏溢出时能看到提示')
  assert.equal(decl.overflow, undefined, '只收皮肤，不许关掉横向滚动本身')
})

test('变异反证：把高度收成 0，判据必须红', () => {
  const mutated = ruleOf().replace('height: 8px;', 'height: 0;')
  assert.equal(declOf(mutated).height, 0)
  assert.equal(declOf(ruleOf()).height, '8px')
})

test('变异反证：删掉规则后取不到，判据必须红', () => {
  const mutated = CSS.replace(SELECTOR, ':root[data-theme="base"] .never-match')
  assert.equal(ruleOf(mutated), '')
  assert.ok(ruleOf().includes(SELECTOR))
})
