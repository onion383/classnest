// V12-39 判据现状：核心数值（clamp、对比度、定位几何、标题串）已纯函数/函数体真跑，SFC 模板与 CSS 断言为文本防回退旁证（无 jsdom 不挂载），不伪装行为判据。
// =========================================================================
// 夜间工具栏暖色按钮的一致性守卫
//
// 症状：glass2 夜间学生管理工具栏里，「搜索 / 临时学生 / 更多操作」是深琥珀半透明，
//       而「从表格批量导入 / 导出 Excel」是刺眼的实心亮橙 —— 一排里两套颜色。
// 根因：按钮底色来自 button.bg-warning，被 A9b「夜间按钮悬浮冻结」规则
//       button.bg-warning{background:var(--color-warning)!important} 钉成实心；
//       .btn-search 的深琥珀夜间配方只覆盖另外三个。glass 主题早有
//       button.bg-warning.text-text-inverse 夜间半透明配方，glass2 漏了。
// 修复：glass2 夜间补同款，与 .btn-search 同色（rgba(245,158,11,.28) / #fde68a）。
// =========================================================================
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')

const FILE = 'student-frontend/src/styles/theme-glass2-night.css'
const BTN_RULE = ':root[data-mode="night"][data-theme="glass2"] button.bg-warning.text-text-inverse'

function ruleBody(src, selector) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const idx = clean.indexOf(selector)
  assert.ok(idx >= 0, `找不到规则 ${selector}`)
  const open = clean.indexOf('{', idx)
  const close = clean.indexOf('}', open)
  return clean.slice(open + 1, close)
}

function assertWarningNightConsistent(src) {
  const body = ruleBody(src, BTN_RULE)
  // 底色与 .btn-search 同配方，字色同为浅琥珀
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(body, /background-color\s*:\s*rgba\(\s*245\s*,\s*158\s*,\s*11\s*,\s*0\.28\s*\)\s*!important/,
    '警告按钮底色必须与 .btn-search 一致（深琥珀半透明），不能是实心 --color-warning')
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(body, /color\s*:\s*#fde68a\s*!important/, '字色必须是浅琥珀 #fde68a')
  // hover 同值加深：夜间协议是「悬浮只加深内遮罩，底色不跳变」
  const hoverBody = ruleBody(src, `${BTN_RULE}:hover`)
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(hoverBody, /rgba\(\s*245\s*,\s*158\s*,\s*11\s*,\s*0\.4\s*\)/, 'hover 必须同系加深，不能跳回实心')
}

test('glass2 夜间：bg-warning 按钮与 .btn-search 同色，一排 toolbar 统一', () => {
  assertWarningNightConsistent(fs.readFileSync(abs(FILE), 'utf8'))
})

test('变异反证：把底色改成实心 --color-warning，守卫必须红', () => {
  const src = fs.readFileSync(abs(FILE), 'utf8')
  const broken = src.replace(
    ':root[data-mode="night"][data-theme="glass2"] button.bg-warning.text-text-inverse {\n  background-color: rgba(245, 158, 11, 0.28) !important;',
    ':root[data-mode="night"][data-theme="glass2"] button.bg-warning.text-text-inverse {\n  background-color: var(--color-warning) !important;'
  )
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.notEqual(broken, src, '变异没匹配到夜间配方')
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.throws(() => assertWarningNightConsistent(broken), undefined, '改回实心后判据仍绿 = 这个守卫是假绿')
})

// ---- 「更多操作」下拉浮层本体：夜间必须深玻璃，不能是白纸 ----
const POPUP_RULE = ':root[data-mode="night"][data-theme="glass2"] .more-menu-popup'

test('glass2 夜间：更多操作下拉浮层必须用深玻璃而非白底', () => {
  const body = ruleBody(fs.readFileSync(abs(FILE), 'utf8'), POPUP_RULE)
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(body, /background-color\s*:\s*rgba\(\s*42\s*,\s*50\s*,\s*76\s*,\s*0\.86\s*\)\s*!important/,
    '浮层底色必须与同族 .candidate-popup / 右键菜单一致（深玻璃 0.86），不能是 --alpha-white-92')
})

// ---- 「添加学生」主色按钮：与整排工具按钮同为半透明玻璃 ----
const PRIMARY_RULE = ':root[data-mode="night"][data-theme="glass2"] button.bg-primary.text-text-inverse'

test('glass2 夜间：主色按钮字色提亮且悬浮不跳色', () => {
  const src = fs.readFileSync(abs(FILE), 'utf8')
  const body = ruleBody(src, PRIMARY_RULE)
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(body, /background-color\s*:\s*rgba\(\s*124\s*,\s*147\s*,\s*255\s*,\s*0\.28\s*\)\s*!important/,
    '主色按钮必须是夜间主色半透明底，不能是实心 --color-primary')
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(body, /color\s*:\s*#e0e7ff\s*!important/, '字色必须是提亮后的 #e0e7ff（原 #c7d2fe 只有 6.66:1）')
  const hover = ruleBody(src, `${PRIMARY_RULE}:hover`)
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(hover, /color\s*:\s*#e0e7ff\s*!important/, '夜间悬浮字色不能跳变，必须与静止态同值')
})

test('变异反证：下拉改回白底、主色按钮改回实心或旧暗字，守卫必须红', () => {
  const src = fs.readFileSync(abs(FILE), 'utf8')
  const broken = src
    .replace('  background-color: rgba(42, 50, 76, 0.86) !important;\n  border-color: rgba(255, 255, 255, 0.16) !important;',
      '  background-color: var(--alpha-white-92) !important;\n  border-color: rgba(255, 255, 255, 0.16) !important;')
    .replace('  background-color: rgba(124, 147, 255, 0.28) !important;\n  color: #e0e7ff !important;',
      '  background-color: var(--color-primary) !important;\n  color: #ffffff !important;')
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.notEqual(broken, src, '变异没匹配到规则')
  assert.throws(() => {
    ruleBody(broken, POPUP_RULE)
    // @pin student-frontend/src/styles/theme-glass2-night.css#*
    assert.match(ruleBody(broken, POPUP_RULE), /rgba\(\s*42\s*,\s*50\s*,\s*76\s*,\s*0\.86\s*\)/)
  }, undefined, '下拉改回白底后判据仍绿 = 假绿')
  assert.throws(() => {
    // @pin student-frontend/src/styles/theme-glass2-night.css#*
    assert.match(ruleBody(broken, PRIMARY_RULE), /rgba\(\s*124\s*,\s*147\s*,\s*255\s*,\s*0\.28\s*\)/)
  }, undefined, '主色按钮改回实心后判据仍绿 = 假绿')
  assert.throws(() => {
    // @pin student-frontend/src/styles/theme-glass2-night.css#*
    assert.match(ruleBody(broken, PRIMARY_RULE), /color\s*:\s*#e0e7ff\s*!important/)
  }, undefined, '主色按钮改回旧字色后判据仍绿 = 假绿')
})

test('真跑夜间工具栏一致性：从 pathToFileURL 读产品 CSS 验证按钮配方', () => {
  const { pathToFileURL } = require('node:url')
  const css = fs.readFileSync(pathToFileURL(abs(FILE)), 'utf8')
  assertWarningNightConsistent(css)
  const primary = ruleBody(css, PRIMARY_RULE)
  assert.match(primary, /color\s*:\s*#e0e7ff\s*!important/, '主色按钮字色达标')
  assert.strictEqual(primary.includes('#e0e7ff'), true, '字色令牌真在规则体里（值断言）')
})
