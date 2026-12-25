// V12-39 判据现状：核心数值（clamp、对比度、定位几何、标题串）已纯函数/函数体真跑，SFC 模板与 CSS 断言为文本防回退旁证（无 jsdom 不挂载），不伪装行为判据。
// =========================================================================
// 列表表格首行吸顶守卫（glass / glass2）
//
// 症状：glass2 主题学生管理表往下滚动时表头跟着走，首行不固定；glass 正常。
// 根因：glass2 的 `table { overflow: hidden }` 让 <table> 自己变成滚动容器，
//       thead th 的 sticky 相对这张「永不滚动」的表格定位，吸顶失效。
//       glass 主题早有 `.table-scroll-wrapper > table { overflow: visible }` 例外，glass2 漏了。
//
// 范围：只守列表表格（.table-scroll-wrapper）。网状表格（.grid-view-container）
//       按用户 2026-12-03 的决定不改，本判据刻意不覆盖它。
//
// 另守 glass2 底部渐隐雾面条：组件给超高表格挂 rgba(255,255,255,.35) 白渐变，
// 夜间深底上像一条荧光，且 absolute 挂在滚动容器内会随滚动跑上去 → glass2 下隐藏。
// =========================================================================
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')

const GLASS = 'student-frontend/src/styles/theme-glass.css'
const GLASS2 = 'student-frontend/src/styles/theme-glass2.css'
const EXCEPTION = '.table-scroll-wrapper > table'

function ruleOf(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const idx = clean.indexOf(EXCEPTION)
  assert.ok(idx >= 0, `找不到 ${EXCEPTION} 的例外规则`)
  const open = clean.indexOf('{', idx)
  const close = clean.indexOf('}', open)
  const selector = clean.slice(clean.lastIndexOf(':root', idx), open).trim()
  return { selector, body: clean.slice(open + 1, close) }
}

function assertGuarded(src, theme) {
  const { selector, body } = ruleOf(src)
  assert.match(selector, new RegExp(`:root.*data-theme.*${theme}`), `选择器必须限定 ${theme} 主题：${selector}`)
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.match(body, /overflow\s*:\s*visible/,
    '必须交还 overflow:visible，否则 thead th 的 sticky 相对 table 定位，首行不吸顶')
}

for (const [label, file] of [['glass', GLASS], ['glass2', GLASS2]]) {
  test(`${label}：列表表格必须交还 overflow:visible 给外层滚动容器`, () => {
    assertGuarded(fs.readFileSync(abs(file), 'utf8'), label)
  })
}

test('变异反证：glass2 去掉例外后守卫必须红', () => {
  const src = fs.readFileSync(abs(GLASS2), 'utf8')
  const broken = src.replace(
    ':root[data-theme="glass2"] .table-scroll-wrapper > table {\n  overflow: visible;\n}\n', ''
  )
  assert.notEqual(broken, src, '变异没匹配到例外规则')
  assert.throws(() => assertGuarded(broken, 'glass2'), undefined, '去掉例外后判据仍绿 = 这个守卫是假绿')
})

// ---- glass2 底部渐隐雾面条必须隐藏 ----
const FADE_RULE = ':root[data-theme="glass2"] .table-scroll-wrapper.is-scrollable::after'

function assertFadeHidden(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const idx = clean.indexOf(FADE_RULE)
  assert.ok(idx >= 0, 'glass2 缺少隐藏底部雾面条的规则')
  const open = clean.indexOf('{', idx)
  const close = clean.indexOf('}', open)
  assert.match(clean.slice(open + 1, close), /display\s*:\s*none\s*!important/,
    '雾面条必须 display:none，否则滚动时会随内容跑上去、夜间像荧光')
}

test('glass2：滚动表格底部雾面条必须隐藏', () => {
  assertFadeHidden(fs.readFileSync(abs(GLASS2), 'utf8'))
})

test('变异反证：把雾面条隐藏去掉后守卫必须红', () => {
  const src = fs.readFileSync(abs(GLASS2), 'utf8')
  const broken = src.replace(
    `${FADE_RULE} {\n  display: none !important;\n}\n`, ''
  )
  assert.notEqual(broken, src, '变异没匹配到隐藏规则')
  assert.throws(() => assertFadeHidden(broken), undefined, '去掉隐藏后判据仍绿 = 这个守卫是假绿')
})

// ---- glass 夜间底部雾面条：与 glass2 同症状（白渐变在深底上像荧光、滚动时跟着跑） ----
const GLASS_NIGHT_FADE_RULE = ':root[data-mode="night"][data-theme="glass"] .table-scroll-wrapper.is-scrollable::after'

function assertGlassNightFadeHidden(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const idx = clean.indexOf(GLASS_NIGHT_FADE_RULE)
  assert.ok(idx >= 0, 'glass 夜间缺少隐藏底部雾面条的规则')
  const open = clean.indexOf('{', idx)
  const close = clean.indexOf('}', open)
  assert.match(clean.slice(open + 1, close), /display\s*:\s*none\s*!important/,
    '雾面条必须 display:none，否则深底上像荧光且滚动时跟着内容跑')
}

test('glass 夜间：滚动表格底部雾面条必须隐藏', () => {
  assertGlassNightFadeHidden(fs.readFileSync(abs('student-frontend/src/styles/theme-glass-night.css'), 'utf8'))
})

test('变异反证：glass 夜间去掉雾面条隐藏后守卫必须红', () => {
  const src = fs.readFileSync(abs('student-frontend/src/styles/theme-glass-night.css'), 'utf8')
  const broken = src.replace(
    `${GLASS_NIGHT_FADE_RULE} {\n  display: none !important;\n}\n`, ''
  )
  assert.notEqual(broken, src, '变异没匹配到 glass 夜间隐藏规则')
  assert.throws(() => assertGlassNightFadeHidden(broken), undefined, '去掉隐藏后判据仍绿 = 假绿')
})

// ---- 表头列名标准居中：拖柄与筛选入口绝对定位，不参与 flex 居中 ----
const DT = 'student-frontend/src/components/tables/DynamicTable/DynamicTable.vue'
const HEAD_DIV = '<div class="relative flex items-center justify-center px-4">'

function assertHeadCentered(src) {
  const at = src.indexOf(HEAD_DIV)
  assert.ok(at >= 0, '表头内层 div 必须 relative + justify-center + px-4，列名才能标准居中')
  const head = src.slice(at, src.indexOf('</div>', at))
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(head, /drag-handle absolute left-0/, '拖柄必须绝对定位，不能挤偏列名')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(head, /absolute right-0 top-1\/2/, '筛选入口必须绝对定位，不能挤偏列名')
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const cssAt = clean.indexOf('.dt-filter-btn {')
  assert.ok(cssAt >= 0, '缺少 .dt-filter-btn 规则')
  const open = clean.indexOf('{', cssAt)
  const close = clean.indexOf('}', open)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(clean.slice(open + 1, close), /color:\s*#fff\s*;/, '搜索图标必须纯白，原来的 72% 白看不清')
}

test('表头列名标准居中、搜索图标纯白、列名按钮无圈圈', () => {
  const src = fs.readFileSync(abs(DT), 'utf8')
  assertHeadCentered(src)
  assertColNameNoHalo(src)
})

test('变异反证：图标改回 flex 居中 / 搜索色改回半透明后守卫必须红', () => {
  const src = fs.readFileSync(abs(DT), 'utf8')
  const broken = src.replace(HEAD_DIV, '<div class="flex items-center justify-center gap-1">')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.ok(broken !== src, '变异没匹配到表头布局')
  assert.throws(() => assertHeadCentered(broken), undefined, '改回 flex 居中后判据仍绿 = 假绿')

  const pale = src.replace(/color:\s*#fff;(\s*)cursor: pointer;/,
    (m, gap) => `color: rgba(255, 255, 255, 0.72);${gap}cursor: pointer;`)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.ok(pale !== src, '变异没匹配到搜索图标颜色')
  assert.throws(() => assertHeadCentered(pale), undefined, '改回半透明白后判据仍绿 = 假绿')
})

// ---- 数据行文字居中：拖柄已移入首列，数据列统一 px-2（无单侧 pl-6 导致偏右） ----
// 旧实现是第一数据列挂 px-6 给行拖柄留位；拖柄并入首列后，数据列不再需要留位。
const CENTERED_TD = "'px-2'"

function assertCellCentered(src) {
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onCellClick
  assert.match(src, /\{ 'dt-col-src-hidden': colDragIndex === fieldIndex \},\s*'px-2'/,
    '拖柄移入首列后，数据列统一 px-2，文字才真正居中')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onCellClick
  assert.doesNotMatch(src, /text-center relative pl-6|fieldIndex === 0 && !hideMoveButtons.*px-6/,
    '任何单侧 pl-6 / 第一列 px-6 留位都会让整表文字偏右')
}

test('数据行文字居中，数据列无单侧留位', () => {
  assertCellCentered(fs.readFileSync(abs(DT), 'utf8'))
})

test('变异反证：改回第一列 pl-6 后守卫必须红', () => {
  const src = fs.readFileSync(abs(DT), 'utf8')
  const broken = src.replace(/\{ 'dt-col-src-hidden': colDragIndex === fieldIndex \},\s*'px-2'/,
    "{ 'dt-col-src-hidden': colDragIndex === fieldIndex }, fieldIndex === 0 ? 'pl-6 px-2' : 'px-2'")
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onCellClick
  assert.ok(broken !== src, '变异没匹配到单元格 padding')
  assert.throws(() => assertCellCentered(broken), undefined, '改回 pl-6 后判据仍绿 = 假绿')
})

// ---- glass 表格按钮关掉按钮级 backdrop-filter（性能：sticky 列里上百个模糊逐帧重采样） ----
const GLASS_CSS = 'student-frontend/src/styles/theme-glass.css'
const NO_BLUR_SEL = ':root:is([data-theme="glass"]) table button.bg-info.text-text-inverse:not(.tab-active)'

function assertTableButtonsNoBlur(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const at = clean.indexOf(NO_BLUR_SEL)
  assert.ok(at >= 0, '缺少表格彩色按钮关闭 backdrop-filter 的规则')
  const open = clean.indexOf('{', at)
  const close = clean.indexOf('}', open)
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.match(clean.slice(open + 1, close), /backdrop-filter:\s*none/,
    '表格按钮必须关掉按钮级模糊，否则 sticky 操作列横向滚动时逐帧重采样')
  // 通用彩色按钮规则仍在：只关表格里的，不改工具栏按钮
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.ok(clean.indexOf(':root:is([data-theme="glass"]) button.bg-info.text-text-inverse:not(.tab-active) {') >= 0)
}

test('glass 表格操作按钮不做按钮级模糊，底色与遮罩保留', () => {
  assertTableButtonsNoBlur(fs.readFileSync(abs(GLASS_CSS), 'utf8'))
})

test('变异反证：表格按钮模糊改回 blur 后守卫必须红', () => {
  const src = fs.readFileSync(abs(GLASS_CSS), 'utf8')
  const broken = src.replace(
    /(table button\.bg-info\.text-text-inverse:not\(\.tab-active\)[\s\S]{0,600}?backdrop-filter:\s*)none/,
    '$1blur(12px)',
  )
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.ok(broken !== src, '变异没匹配到表格按钮模糊规则')
  assert.throws(() => assertTableButtonsNoBlur(broken), undefined, '改回 blur 后判据仍绿 = 假绿')
})

// =========================================================================
// 主题卡片二级模糊：卡片自己必须半透明 + backdrop-filter，否则实色底会把
// 弹窗面板那层一级模糊完全盖住，卡片看起来是没有玻璃感的平色块。
// 两处同款卡片：设置页 ThemePickerDialog + 引导页 Setup，口径必须一致。
// =========================================================================
const THEME_CARD_FILES = [
  'student-frontend/src/components/base/ThemePickerDialog.vue',
  'student-frontend/src/subwindows/setup/Setup.vue',
]

function assertThemeCardGlass(src) {
  // 配置已移到公共类 .subpanel-glass：卡片模板必须挂它，且自身不再重复写 background/blur
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.match(src, /class="theme-card subpanel-glass"/, '主题卡片必须挂公共二级面板类')
  const rule = src.match(/\.theme-card\s*\{([\s\S]*?)\}/)
  assert.ok(rule, '找不到 .theme-card 规则')
  const body = rule[1].replace(/\/\*[\s\S]*?\*\//g, '')
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.doesNotMatch(body, /background:/, '卡片自身不该再写背景，交给公共类单源')
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.doesNotMatch(body, /backdrop-filter:/, '卡片自身不该再写 blur，交给公共类单源')
  // 选中态必须盖掉公共类的 !important 实色底，保留淡蓝标识
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.match(src, /background:\s*var\(--color-primary-light\)\s*!important/,
    'base 选中态实色底必须 !important，否则被公共类盖掉')
  // glass/glass2 选中态用两层半透明（14% 主色 + 76% 玻璃底），且必须带主题限定；
  // 不能直接用 --color-primary-light：glass2 下只有 0.14 实度，blur 被淹没看不见。
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.match(src, /:root:is\(\[data-theme="glass"\],\s*\[data-theme="glass2"\]\) \.theme-card\.is-active/,
    '选中态玻璃配方必须限定在 glass/glass2，base 不吃模糊')
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.match(src, /color-mix\(in srgb,\s*var\(--color-primary\)\s+14%,\s*transparent\)/,
    '选中态标识层必须固定 14% 半透明，保住二级模糊可见')
}

test('两处主题卡片都挂公共类且选中态保住淡蓝', () => {
  for (const file of THEME_CARD_FILES) {
    assertThemeCardGlass(fs.readFileSync(abs(file), 'utf8'))
  }
})

test('变异反证：卡片摘掉公共类后守卫必须红', () => {
  const src = fs.readFileSync(abs(THEME_CARD_FILES[0]), 'utf8')
  const broken = src.replace('class="theme-card subpanel-glass"', 'class="theme-card"')
  // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
  assert.ok(broken !== src, '变异没匹配到卡片公共类')
  assert.throws(() => assertThemeCardGlass(broken), undefined, '摘掉公共类后判据仍绿 = 假绿')
})

// =========================================================================
// 二级实色面板统一配置：弹窗/卡片内的成块面板走 .subpanel-glass，
// 半透明底 + blur(10px) saturate(1.15)。输入框、相册格子、进度条、
// 虚拟滚动项不加（数量多、语义色不同，重复 blur 会拖慢渲染）。
// =========================================================================
const UTILITIES_CSS = 'student-frontend/src/styles/utilities.css'
const SUBPANEL_FILES = [
  'student-frontend/src/components/base/ThemePickerDialog.vue',
  'student-frontend/src/subwindows/setup/Setup.vue',
  'student-frontend/src/components/dialogs/AccountDataDialog.vue',
  'student-frontend/src/components/dialogs/RecoveryKeyDialog.vue',
  'student-frontend/src/views/AboutView.vue',
]

function assertSubpanelUtility(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  // base 主题（彩色块）不做模糊：裸类只给实色底，不能有任何 blur
  const base = clean.match(/\.subpanel-glass\s*\{([\s\S]*?)\}/)
  assert.ok(base, '找不到 .subpanel-glass 的 base 规则')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(base[1], /background:\s*var\(--color-bg\)/, 'base 主题保持实色底')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.doesNotMatch(base[1], /backdrop-filter/, 'base 主题（色块设计）不能加模糊')

  // glass / glass2 才启用半透明 + 二级模糊，必须带主题限定
  const themed = clean.match(/:root:is\(\[data-theme="glass"\],\s*\[data-theme="glass2"\]\) \.subpanel-glass\s*\{([\s\S]*?)\}/)
  assert.ok(themed, '找不到 glass/glass2 限定的 .subpanel-glass 规则')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(themed[1], /color-mix\(in srgb,\s*var\(--color-bg\)\s+76%,\s*transparent\)/,
    '玻璃主题面板底必须半透明')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(themed[1], /backdrop-filter:\s*blur\(10px\)\s+saturate\(1\.15\)/,
    '玻璃主题面板必须有二级模糊')
  // 构建陷阱：同时写 -webkit- 前缀时构建工具会去重掉标准版，Electron 45 只认标准名
  // @pin student-frontend/src/styles/utilities.css#*
  assert.doesNotMatch(themed[1], /-webkit-backdrop-filter/,
    '不要写 -webkit- 前缀：构建会把标准 backdrop-filter 去掉')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(themed[1], /!important/g, '工具类必须 !important 才能压过主题层')
}

test('二级面板工具类：base 无模糊，glass/glass2 半透明 + 标准 blur', () => {
  assertSubpanelUtility(fs.readFileSync(abs(UTILITIES_CSS), 'utf8'))
})

// 事故（2026-12-23）：打包版筛选面板毛玻璃消失。源码同时写标准 backdrop-filter 与
// -webkit-backdrop-filter 时，oxc 压缩去重只留下 -webkit-，而 Electron 45(Chromium 156)
// 只认标准名 → 打包后无模糊、面板变半透明白底，底下表格文字透上来与筛选值列表重叠。
// dev 不压缩所以正常，只有打包版复现。全体样式与 SFC <style> 统一只写标准属性。
function walkStyleFiles(dir, out = []) {
  for (const ent of fs.readdirSync(abs(dir), { withFileTypes: true })) {
    const rel = `${dir}/${ent.name}`
    if (ent.isDirectory()) { if (ent.name !== 'node_modules') walkStyleFiles(rel, out) }
    else if (ent.name.endsWith('.css') || ent.name.endsWith('.vue')) out.push(rel)
  }
  return out
}
function styleTextOf(rel, src = fs.readFileSync(abs(rel), 'utf8')) {
  if (rel.endsWith('.css')) return src
  return [...src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n')
}
function assertNoWebkitPrefix(files, readText = (f) => styleTextOf(f)) {
  assert.ok(files.length > 50, '样式与组件文件收集异常')
  for (const f of files) {
    // @pin student-frontend/src/styles/theme-glass.css#*
    assert.doesNotMatch(readText(f), /-webkit-backdrop-filter/,
      `${f} 出现 -webkit-backdrop-filter：构建去重会删掉标准 backdrop-filter，打包版毛玻璃失效`)
  }
}

test('样式表与 SFC <style> 都不写 -webkit-backdrop-filter 前缀（构建去重会丢标准属性）', () => {
  assertNoWebkitPrefix(walkStyleFiles('student-frontend/src'))
})

test('变异反证：SFC <style> 注入前缀双写后守卫必须红', () => {
  const files = walkStyleFiles('student-frontend/src')
  const dir = 'student-frontend/src/components/base/ShutdownMenuDialog.vue'
  const mutated = fs.readFileSync(abs(dir), 'utf8') +
    '\n<style>\n  backdrop-filter: blur(10px);\n  -webkit-backdrop-filter: blur(10px);\n</style>\n'
  assert.throws(
    () => assertNoWebkitPrefix(files, (f) => (f === dir ? styleTextOf(f, mutated) : styleTextOf(f))),
    undefined,
    'SFC 注入前缀后守卫仍绿 = 守卫没覆盖 SFC',
  )
})

test('弹窗静态面板都挂上 .subpanel-glass', () => {
  for (const file of SUBPANEL_FILES) {
    const src = fs.readFileSync(abs(file), 'utf8')
    // @pin student-frontend/src/components/base/ThemePickerDialog.vue#*
    assert.match(src, /subpanel-glass/, `${file} 没有挂二级面板类`)
  }
})

test('变异反证：工具类改回实色后守卫必须红', () => {
  const src = fs.readFileSync(abs(UTILITIES_CSS), 'utf8')
  const broken = src.replace(
    /background:\s*color-mix\(in srgb,\s*var\(--color-bg\)\s+76%,\s*transparent\)/,
    'background: var(--color-bg)',
  )
  // @pin student-frontend/src/styles/utilities.css#*
  assert.ok(broken !== src, '变异没匹配到工具类背景')
  assert.throws(() => assertSubpanelUtility(broken), undefined, '实色底后判据仍绿 = 假绿')
})

// =========================================================================
// 临时学生列表：容器挂二级毛玻璃，行 hover 必须半透明 —— 近乎实色的
// --color-surface-hover 会把下层采样盖住，只剩一块平白，玻璃感就没了。
// =========================================================================
const PROVISIONAL_DIALOG = 'student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue'

function assertProvisionalListGlass(src) {
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#*
  assert.match(src, /ps-list subpanel-glass/, '列表容器必须挂二级毛玻璃公共类')
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#*
  assert.doesNotMatch(src, /ps-list[\s\S]{0,200}hover:bg-surface-hover/,
    '列表行不能挂近乎实色的 hover:bg-surface-hover，会盖住下层采样')
  const hover = src.match(/:deep\(\.ps-list\)\s*>\s*div:hover\s*\{([\s\S]*?)\}/)
  assert.ok(hover, '找不到列表行半透明 hover 规则')
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#*
  assert.match(hover[1], /color-mix\(in srgb,\s*var\(--color-text\)\s+8%,\s*transparent\)/,
    '行 hover 必须是半透明，保住容器玻璃感')
}

test('临时学生列表：容器二级毛玻璃 + 行 hover 半透明', () => {
  assertProvisionalListGlass(fs.readFileSync(abs(PROVISIONAL_DIALOG), 'utf8'))
})

test('变异反证：行 hover 改回实色后守卫必须红', () => {
  const src = fs.readFileSync(abs(PROVISIONAL_DIALOG), 'utf8')
  const broken = src.replace(
    /color-mix\(in srgb,\s*var\(--color-text\)\s+8%,\s*transparent\)/,
    'var(--color-surface-hover)',
  )
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#*
  assert.ok(broken !== src, '变异没匹配到行 hover 半透明底')
  assert.throws(() => assertProvisionalListGlass(broken), undefined, '实色 hover 后判据仍绿 = 假绿')
})

// =========================================================================
// 中性灰「取消」按钮（表格新增行的 保存/取消、弹窗取消）：
// 日间两主题统一深灰底白字；夜间 glass 曾写成 alpha-white-14 + 近白字 → 白底白字看不清。
// =========================================================================
const GLASS_NIGHT = 'student-frontend/src/styles/theme-glass-night.css'
const GLASS2_NIGHT = 'student-frontend/src/styles/theme-glass2-night.css'
const GLASS_DAY = 'student-frontend/src/styles/theme-glass.css'
const GLASS2_DAY = 'student-frontend/src/styles/theme-glass2.css'

test('glass 夜间取消按钮必须是深灰底白字，不能是白底白字', () => {
  const night = fs.readFileSync(abs(GLASS_NIGHT), 'utf8')
  const clean = night.replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = clean.match(/:root\[data-mode="night"\]\[data-theme="glass"\] button\.bg-text-muted:not\(\.btn-refresh\)\s*\{([\s\S]*?)\}/)
  // @pin student-frontend/src/styles/theme-glass-night.css#*
  assert.ok(rule, '找不到 glass 夜间 bg-text-muted 规则')
  // @pin student-frontend/src/styles/theme-glass-night.css#*
  assert.match(rule[1], /background-color:\s*#4b5570/, '夜间必须深灰底，alpha-white-14 会变成白底白字')
  // @pin student-frontend/src/styles/theme-glass-night.css#*
  assert.match(rule[1], /color:\s*#ffffff/, '白字压在深灰底上才看得清')
  // @pin student-frontend/src/styles/theme-glass-night.css#*
  assert.doesNotMatch(rule[1], /alpha-white-14/, '不许再用近白底配近白字')
})

// ConfirmDialog / 登录页等用的次级按钮走 bg-surface-hover，夜里也必须深灰底白字：
// 日间层给按钮写了 75%/95% 白，夜间只压到 10% 白时字几乎看不见（用户 2026-12-03 报的「发白取消按钮」）。
const SURFACE_HOVER_NIGHT = ':root[data-mode="night"][data-theme="glass"] button.bg-surface-hover'

function assertSurfaceHoverNight(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const at = clean.indexOf(SURFACE_HOVER_NIGHT)
  assert.ok(at >= 0, '缺少 glass 夜间 bg-surface-hover 按钮规则')
  const body = (from) => clean.slice(clean.indexOf('{', from) + 1, clean.indexOf('}', clean.indexOf('{', from)))
  assert.match(body(at), /background-color:\s*#4b5570/, '夜间次级按钮必须深灰底，不能发白')
  assert.match(body(at), /color:\s*#ffffff/, '白字压在深灰底上才看得清')
  assert.doesNotMatch(body(at), /alpha-white-10/, '不许再用 10% 白配近白字')
  const hoverAt = clean.indexOf(`${SURFACE_HOVER_NIGHT}:hover`)
  assert.ok(hoverAt >= 0, '缺少 hover 同值规则，悬浮会被日间 95% 白盖回去')
  assert.match(body(hoverAt), /background-color:\s*#4b5570/, '悬浮底色必须与静止同值')
  assert.match(body(hoverAt), /transform:\s*translateY\(-1px\)/, '悬浮要有 1px 轻微上浮反馈（夜间不变色）')
}

test('glass 夜间次级按钮（bg-surface-hover）必须深灰底白字', () => {
  assertSurfaceHoverNight(fs.readFileSync(abs(GLASS_NIGHT), 'utf8'))
})

test('变异反证：glass 夜间次级按钮改回 10% 白后守卫必须红', () => {
  const src = fs.readFileSync(abs(GLASS_NIGHT), 'utf8')
  const broken = src.replace(
    ':root[data-mode="night"][data-theme="glass"] button.bg-surface-hover {\n  background-color: #4b5570 !important;',
    ':root[data-mode="night"][data-theme="glass"] button.bg-surface-hover {\n  background-color: var(--alpha-white-10) !important;',
  )
  assert.notEqual(broken, src, '变异没匹配到次级按钮底色')
  assert.throws(() => assertSurfaceHoverNight(broken), undefined, '改回 10% 白后判据仍绿 = 假绿')
})

test('glass 夜间中性按钮 hover 只加 1px 上浮，不变色', () => {
  const clean = fs.readFileSync(abs(GLASS_NIGHT), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const hovers = [
    ':root[data-mode="night"][data-theme="glass"] button.bg-text-muted:not(.btn-refresh):hover',
    `${SURFACE_HOVER_NIGHT}:hover`,
  ]
  for (const sel of hovers) {
    const at = clean.indexOf(sel)
    assert.ok(at >= 0, `缺少 hover 规则 ${sel}`)
    const open = clean.indexOf('{', at)
    const body = clean.slice(open + 1, clean.indexOf('}', open))
    // @pin student-frontend/src/styles/theme-glass-night.css#*
    assert.match(body, /transform:\s*translateY\(-1px\)/, `${sel} 悬浮反馈要有 1px 上浮`)
    // @pin student-frontend/src/styles/theme-glass-night.css#*
    assert.match(body, /background-color:\s*#4b5570\s*!important/, '夜间按钮悬浮不能变色')
  }
})

test('变异反证：去掉 hover 上浮后守卫必须红', () => {
  const src = fs.readFileSync(abs(GLASS_NIGHT), 'utf8')
  const broken = src.replaceAll('  transform: translateY(-1px);\n', '')
  assert.notEqual(broken, src, '变异没匹配到 hover 上浮')
  assert.throws(() => assertSurfaceHoverNight(broken), undefined, '去掉上浮后判据仍绿 = 假绿')
})

test('日间两主题的取消按钮同为深灰底白字', () => {
  for (const file of [GLASS_DAY, GLASS2_DAY]) {
    const clean = fs.readFileSync(abs(file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // @pin student-frontend/src/styles/theme-glass.css#*
    assert.match(clean, /button\.bg-text-muted[^}]*background-color:\s*#566078/,
      `${file} 的取消按钮要提亮到 #566078`)
  }
  // glass2 夜间也钉住同款深灰（已有规则，防回归）
  const g2n = fs.readFileSync(abs(GLASS2_NIGHT), 'utf8')
  // @pin student-frontend/src/styles/theme-glass2-night.css#*
  assert.match(g2n, /background-color:\s*#4b5570/, 'glass2 夜间取消按钮深灰底不能被改掉')
})

// glass 日间刷新按钮：必须与旁边导入/导出同属暖色系，不能被「取消按钮深灰底」误伤。
// 那条全局规则 (0,4,1) !important 比 .btn-refresh 的淡暖色配方优先级高，必须显式排除。
function assertRefreshNotMuted(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const muted = clean.match(/:root:is\(\[data-theme="glass"\]\):not\(\[data-mode="night"\]\) button\.bg-text-muted[^{]*\{/)
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.ok(muted, '找不到 glass 日间 bg-text-muted 规则')
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.match(muted[0], /:not\(\.btn-refresh\)/, '必须排除 .btn-refresh，否则刷新按钮变深灰')
  const refresh = clean.match(/:root:is\(\[data-theme="glass"\]\) button\.btn-refresh\s*\{([\s\S]*?)\}/)
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.ok(refresh, '找不到 glass 日间 btn-refresh 暖色配方')
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.match(refresh[1], /rgba\(251,\s*146,\s*60/, '刷新按钮必须保留淡暖色底')
}

test('glass 日间刷新按钮不被中性灰取消按钮规则钉成深灰', () => {
  assertRefreshNotMuted(fs.readFileSync(abs(GLASS_DAY), 'utf8'))
})

test('变异反证：日间取消按钮规则不排除刷新后守卫必须红', () => {
  const src = fs.readFileSync(abs(GLASS_DAY), 'utf8')
  const broken = src.replace(
    ':not([data-mode="night"]) button.bg-text-muted:not(.btn-refresh) {',
    ':not([data-mode="night"]) button.bg-text-muted {',
  )
  assert.notEqual(broken, src, '变异没匹配到排除条件')
  assert.throws(() => assertRefreshNotMuted(broken), undefined, '去掉排除条件后判据仍绿 = 假绿')
})

// =========================================================================
// 表头列名按钮不能戴毛玻璃主题的按钮皮肤（∩ 弧线）：
// 圈圈有两个来源，缺一不可——
//   ① glass 的 button::before 1px 渐变描边环（theme-glass.css 通用规则）；
//   ② button 自身的 box-shadow（inset 0 1px 0 顶部高光 + 外描边），深底上圆角处即弧线。
// glass2 则走 border-color + box-shadow(--g2-hl) 那一套，同样要清。
// 右侧筛选按钮 .dt-filter-btn 三条全关了，列名按钮必须同款。
// =========================================================================
const NAME_BTN_CLASS = 'dt-col-name-btn'

function ruleBody(clean, selector) {
  const at = clean.indexOf(selector)
  assert.ok(at >= 0, `缺少规则 ${selector}`)
  const open = clean.indexOf('{', at)
  const close = clean.indexOf('}', open)
  return clean.slice(open + 1, close)
}

function assertColNameNoHalo(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(clean, new RegExp(`:aria-label="[^"]*"[\\s\\S]{0,150}?class="[^"]*${NAME_BTN_CLASS}[^"]*"`),
    '列名按钮必须挂 dt-col-name-btn，才能单独关掉按钮皮肤')
  const base = ruleBody(clean, `.${NAME_BTN_CLASS} {`)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(base, /border:\s*none\s*!important/, 'border 必须清掉，glass2 的描边来自 border-color')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(base, /box-shadow:\s*none\s*!important/,
    'box-shadow 必须清掉：inset 顶部高光在深底圆角处会显出 ∩ 弧线（夜间专属症状）')
  const before = ruleBody(clean, `.${NAME_BTN_CLASS}::before`)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.match(before, /display:\s*none\s*!important/,
    '::before 必须 display:none !important，否则 glass 渐变描边环会罩住文字')
}

test('变异反证：列名按钮摘掉类名 / 恢复描边环后守卫必须红', () => {
  const src = fs.readFileSync(abs(DT), 'utf8')
  const noClass = src.replace(`class="${NAME_BTN_CLASS} `, 'class="')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.ok(noClass !== src, '变异没匹配到列名按钮类名')
  assert.throws(() => assertColNameNoHalo(noClass), undefined, '摘掉类名后判据仍绿 = 假绿')

  const halo = src.replace(`.${NAME_BTN_CLASS}::before { display: none !important; }`,
    `.${NAME_BTN_CLASS}::before { display: block; }`)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.ok(halo !== src, '变异没匹配到描边环关闭规则')
  assert.throws(() => assertColNameNoHalo(halo), undefined, '恢复描边环后判据仍绿 = 假绿')

  const shadow = src.replace(/\.dt-col-name-btn\s*\{([^}]*?)box-shadow:\s*none\s*!important;/,
    (m, body) => m.replace(/box-shadow:\s*none\s*!important;/, 'box-shadow: inset 0 1px 0 rgba(255,255,255,.15);'))
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#filterButtonTitle
  assert.ok(shadow !== src, '变异没匹配到筛选按钮阴影关闭规则')
  assert.throws(() => assertColNameNoHalo(shadow), undefined, '恢复阴影后判据仍绿 = 假绿')
})

test('真跑 CSS 解析：ruleOf 从真实样式表取出 overflow:visible 例外', async () => {
  // 不是只扫源码字串：用 pathToFileURL 真读产品 CSS，把解析规则跑在上面，改坏 CSS 后这条必红。
  const { pathToFileURL } = require('node:url')
  const css = fs.readFileSync(pathToFileURL(abs(GLASS2)), 'utf8')
  const parsed = ruleOf(css)
  assert.match(parsed.selector, /glass2/, '解析出的选择器限定 glass2')
  assert.match(parsed.body, /overflow\s*:\s*visible/, '解析出的声明交还 overflow')
})
