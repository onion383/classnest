// =========================================================================
// AI 助手悬浮窗边缘缩放 + 提案浮层滚动 / 表格横向滚动判据
//   A. 真跑 resizePanelRect：四边 / 四角 / 最小尺寸 / 视口边界，含源码变异反证；
//   B. 接线：App 浮窗八个手柄 + 监听器配对，提案弹层限高滚动，表格最小宽度；
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = abs('student-frontend/src')
const UTIL = path.join(ROOT, 'utils/aiFloatingResize.js')
const APP = path.join(ROOT, 'App.vue')
const COMPOSER = path.join(ROOT, 'components/ai/AiComposer/AiComposer.vue')
const CONTEXT_RING = path.join(ROOT, 'components/ai/AiContextRing.vue')
const SHUTDOWN = path.join(ROOT, 'components/base/ShutdownMenuDialog.vue')
const ASSISTANT = path.join(ROOT, 'views/AiAssistant.vue')
const PROPOSAL_TABLE = path.join(ROOT, 'components/tables/AiProposalTable.vue')
const DYNAMIC_TABLE = path.join(ROOT, 'components/tables/DynamicTable/DynamicTable.vue')
const read = (p) => fs.readFileSync(p, 'utf8')

const START = { dir: 'se', left: 200, top: 100, width: 576, height: 400 }
const VP = { width: 1440, height: 900 }

let mod
test.before(async () => { mod = await import(pathToFileURL(UTIL).href) })

test('[行为] 四边拖动：右/下直接改尺寸，左/上保持对侧边缘不动', () => {
  const east = mod.resizePanelRect({ ...START, dir: 'e' }, 100, 0, VP)
  assert.equal(east.width, 676, '右缘拖动加宽')
  assert.equal(east.left, 200, '右缘拖动不改左边')
  const west = mod.resizePanelRect({ ...START, dir: 'w' }, 100, 0, VP)
  assert.equal(west.width, 476, '左缘拖动减宽')
  assert.equal(west.left, START.left + 100, '左缘拖动右边缘保持不动')
  assert.equal(west.left + west.width, START.left + START.width)
  const south = mod.resizePanelRect({ ...START, dir: 's' }, 0, 50, VP)
  assert.equal(south.height, 450, '下缘拖动加高')
  assert.equal(south.top, START.top)
  const north = mod.resizePanelRect({ ...START, dir: 'n' }, 0, 50, VP)
  assert.equal(north.height, 350, '上缘拖动减高')
  assert.equal(north.top, START.top + 50, '上缘拖动下边缘保持不动')
  assert.equal(north.top + north.height, START.top + START.height)
  const corner = mod.resizePanelRect({ ...START, dir: 'nw' }, 40, 30, VP)
  assert.equal(corner.width, 536)
  assert.equal(corner.height, 370)
  assert.equal(corner.left, 240)
  assert.equal(corner.top, 130)
})

test('[行为] 最小尺寸与视口边界都钳住，缩放不会把面板拖出屏幕', () => {
  const minE = mod.resizePanelRect({ ...START, dir: 'e' }, -1000, 0, VP)
  assert.equal(minE.width, mod.PANEL_MIN_W, '宽度有 320px 下界')
  const minW = mod.resizePanelRect({ ...START, dir: 'w' }, 2000, 0, VP)
  assert.equal(minW.width, mod.PANEL_MIN_W)
  assert.equal(minW.left + minW.width, START.left + START.width, '缩到最窄仍贴住右缘')
  const minN = mod.resizePanelRect({ ...START, dir: 'n' }, 0, 2000, VP)
  assert.equal(minN.height, mod.PANEL_MIN_H, '高度有 240px 下界')
  const maxE = mod.resizePanelRect({ ...START, dir: 'e' }, 3000, 0, VP)
  assert.equal(maxE.width, VP.width - mod.PANEL_EDGE_GAP - START.left, '右缘最多到视口边距')
  const maxS = mod.resizePanelRect({ ...START, dir: 's' }, 0, 3000, VP)
  assert.equal(maxS.height, VP.height - mod.PANEL_EDGE_GAP - START.top, '下缘最多留 12px 视口边距')
  assert.ok(maxS.height <= VP.height - mod.PANEL_MAX_H_RESERVE, '同时不能越过 CSS maxHeight 预算')
  const tiny = mod.resizePanelRect({ ...START, dir: 'e' }, 0, 0, { width: 400, height: 320 })
  assert.ok(tiny.width <= 400 - mod.PANEL_MAX_W_RESERVE, '小视口也不能超过 CSS 上限')
})

test('[行为] 八个手柄覆盖四边四角，方向串与光标一一对应', () => {
  assert.equal(mod.AI_PANEL_HANDLES.length, 8)
  assert.deepEqual(mod.AI_PANEL_HANDLES.map((h) => h.dir), ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'])
  const CURSORS = {
    n: 'ns-resize', s: 'ns-resize', w: 'ew-resize', e: 'ew-resize',
    nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  }
  for (const h of mod.AI_PANEL_HANDLES) {
    assert.equal(h.cursor, CURSORS[h.dir], `${h.dir} 光标方向应与拖动方向一致`)
    assert.ok(h.style && Object.keys(h.style).length >= 3, `${h.dir} 必须有定位样式`)
  }
})

test('[变异反证] 摘掉左缘分支后，左拖不再改尺寸 —— 判据必须能发现', async () => {
  const src = read(UTIL)
  const broken = src.replace("if (dir.includes('w')) {", "if (dir.includes('ww')) {")
  assert.notEqual(broken, src, '变异未匹配：左缘分支')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-float-resize-'))
  const tmp = path.join(dir, 'broken.mjs')
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href)
    const good = mod.resizePanelRect({ ...START, dir: 'w' }, 100, 0, VP)
    const mutant = bad.resizePanelRect({ ...START, dir: 'w' }, 100, 0, VP)
    assert.notDeepEqual(mutant, good, '去掉 w 分支后结果必须与真实现不同')
    assert.equal(mutant.width, START.width, '变异体左拖完全不改尺寸')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('[接线] 浮窗手柄 / 提案滚动 / 表格最小宽度都已接上', () => {
  const app = read(APP)
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /AI_PANEL_HANDLES/, '浮窗模板渲染八个缩放手柄')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /startPanelResize/, '手柄接到缩放入口')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /resizePanelRect\(\{ dir: d\.dir, \.\.\.d\.rect \}/, '拖动走纯函数算边界')
  for (const type of ['mousemove', 'mouseup']) {
    // @pin student-frontend/src/App.vue#*
    assert.match(app, new RegExp(`disposables\\.listen\\(document, '${type}'`), `${type} 监听器必须登记可撤销`)
  }
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /panelSize\.width \+ 'px'/, '宽度由响应式尺寸驱动')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /panelSize\.height \+ 'px'/, '高度由响应式尺寸驱动')

  const composer = read(COMPOSER)
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(composer, /proposal-pop-body min-h-0 flex-1 overflow-y-auto/, '提案内容区独立滚动')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(composer, /\.proposal-pop-page \{ max-height: min\(calc\(100vh - 20rem\), 30rem\); \}/, '主页面提案浮层上限接近视口且无固定 height')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(composer, /proposal-pop-float \{ max-height: 16rem; \}/, '悬浮窗提案浮层限高更紧')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(composer, /floating: \{ type: Boolean, default: false \}/, '输入框组件接收 floating')
  const assistant = read(ASSISTANT)
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(assistant, /<AiComposer[\s\S]{0,200}:floating="floating"/, '父页面把 floating 传给输入框')

  const pt = read(PROPOSAL_TABLE)
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(pt, /:min-table-width="proposalMinWidth"/, '提案预览表给最小宽度')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(pt, /Math\.max\(560, Math\.min\(1600, fields\.value\.length \* 120\)\)/, '最小宽度随列数增长且有上限')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.equal((pt.match(/ai-proposal-hscroll-inner/g) || []).length, 5, '四类非表格提案 + CSS 都要有横向滚动内层')
  const dt = read(DYNAMIC_TABLE)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#*
  assert.match(dt, /minTableWidth: \{ type: Number, default: 0 \}/, '动态表格默认行为不变')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#*
  assert.match(dt, /'dt-nowrap-cells': minTableWidth > 0/, '仅预览模式切到单行单元格')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#*
  assert.match(dt, /minWidth: minTableWidth \+ 'px'/, '最小宽度写在 table 上，让外层 wrapper 出横向滚动')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#*
  assert.match(dt, /hideFilter: \{ type: Boolean, default: false \}/, '通用表格提供关闭搜索开关')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#*
  assert.match(dt, /v-if="!hideFilter"/, '关闭时列头筛选按钮不渲染')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.ok((pt.match(/hideFilter/g) || []).length >= 3, '提案里三处只读表格都要关搜索')
})

test('[变异反证] 提案限高退回 28rem / 摘掉关闭搜索开关后判据必须红', () => {
  const composer = read(COMPOSER)
  const pt = read(PROPOSAL_TABLE)
  const dt = read(DYNAMIC_TABLE)
  const assertRules = (c, p, d) => {
    // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
    assert.match(c, /\.proposal-pop-page \{ max-height: min\(calc\(100vh - 20rem\), 30rem\); \}/)
    // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
    assert.ok((p.match(/hideFilter/g) || []).length >= 3)
    // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#*
    assert.match(d, /v-if="!hideFilter"/)
  }
  assertRules(composer, pt, dt)
  const oldHeight = composer.replace('max-height: min(calc(100vh - 20rem), 30rem)', 'max-height: 28rem')
  assert.notEqual(oldHeight, composer, '变异未匹配：提案限高')
  assert.throws(() => assertRules(oldHeight, pt, dt), undefined, '退回旧限高后判据仍绿 = 假绿')
  const fixedHeight = composer.replace('.proposal-pop-page { max-height:', '.proposal-pop-page { height: min(calc(100vh - 20rem), 30rem); max-height:')
  assert.notEqual(fixedHeight, composer, '变异未匹配：固定高度')
  assert.throws(() => assertRules(fixedHeight, pt, dt), undefined, '改成固定高度后判据仍绿 = 假绿')
  const noHide = dt.replace('v-if="!hideFilter"', 'v-if="true"')
  assert.notEqual(noHide, dt, '变异未匹配：关闭搜索开关')
  assert.throws(() => assertRules(composer, pt, noHide), undefined, '摘掉关闭搜索后判据仍绿 = 假绿')
})

// 浮窗里 teleport 到 body 的弹出层必须盖过面板 z-20001；关闭行为弹窗必须全站最高。
test('[接线] 浮窗权限菜单层级/过渡 + 上下文气泡层级 + 关闭弹窗最高层级', () => {
  const c = read(COMPOSER)
  const ring = read(CONTEXT_RING)
  const shutdown = read(SHUTDOWN)
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(c, /zIndex: props\.floating \? 20100 : 10005/, '权限菜单浮窗层级 20100 > 面板 20001')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.ok(/\.perm-menu-enter-active \{[\s\S]*?\.perm-menu-leave-to \{/.test(c), '权限菜单有进出过渡样式')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(c, /<AiContextRing[\s\S]{0,300}:floating="floating"/, '父组件把 floating 传给上下文环')
  // @pin student-frontend/src/components/ai/AiContextRing.vue#*
  assert.match(ring, /floating: \{ type: Boolean, default: false \}/, '上下文环接收 floating')
  // @pin student-frontend/src/components/ai/AiContextRing.vue#*
  assert.match(ring, /const POP_Z = \(\) => \(props\.floating \? 20100 : 10010\)/, '气泡层级随浮窗切换')
  // @pin student-frontend/src/components/ai/AiContextRing.vue#*
  assert.match(ring, /zIndex: POP_Z\(\)/, '定位时写入浮窗感知的层级')
  // @pin student-frontend/src/components/base/ShutdownMenuDialog.vue#*
  assert.match(shutdown, /:z-index="2147483647"/, '关闭行为弹窗为全站最高层级')
})

test('[变异反证] 抹掉浮窗层级或过渡后判据必须红', () => {
  const c = read(COMPOSER)
  const ring = read(CONTEXT_RING)
  const shutdown = read(SHUTDOWN)
  const rules = (cc, rr, ss) => {
    // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
    assert.match(cc, /zIndex: props\.floating \? 20100 : 10005/)
    // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
    assert.ok(/\.perm-menu-enter-active \{[\s\S]*?\.perm-menu-leave-to \{/.test(cc))
    // @pin student-frontend/src/components/ai/AiContextRing.vue#*
    assert.match(rr, /zIndex: POP_Z\(\)/)
    // @pin student-frontend/src/components/base/ShutdownMenuDialog.vue#*
    assert.match(ss, /:z-index="2147483647"/)
  }
  rules(c, ring, shutdown)
  const flat = c.replace('zIndex: props.floating ? 20100 : 10005', 'zIndex: 10005')
  assert.notEqual(flat, c, '变异未匹配：权限菜单层级')
  assert.throws(() => rules(flat, ring, shutdown), undefined, '权限菜单退回固定层级后判据仍绿 = 假绿')
  const noAnim = c.replace('.perm-menu-enter-active {', '.perm-menu-enter-active-x {')
  assert.notEqual(noAnim, c, '变异未匹配：权限菜单过渡')
  assert.throws(() => rules(noAnim, ring, shutdown), undefined, '摘掉过渡后判据仍绿 = 假绿')
  const flatRing = ring.split('zIndex: POP_Z()').join('zIndex: 10010')
  assert.notEqual(flatRing, ring, '变异未匹配：气泡层级')
  assert.throws(() => rules(c, flatRing, shutdown), undefined, '气泡退回固定层级后判据仍绿 = 假绿')
  const lowShutdown = shutdown.replace(':z-index="2147483647"', ':z-index="10006"')
  assert.notEqual(lowShutdown, shutdown, '变异未匹配：关闭弹窗层级')
  assert.throws(() => rules(c, ring, lowShutdown), undefined, '关闭弹窗退回低层级后判据仍绿 = 假绿')
})

// 截图按钮上方的小窗（选「隐藏 / 不隐藏主窗口」）同样是 teleport 到 body 的浮层，
// 与权限菜单共用定位实现。判据都指向真实分支：改回「按钮一键直发」
// 「浮窗无条件收起 / 无条件发 capture-end」「截屏方式重新落盘」都会红。
test('[接线] 截图按钮先开小窗选截法，选项把 hideMain 交给父侧', () => {
  const c = read(COMPOSER)
  const a = read(ASSISTANT)
  const start = c.indexOf('<Transition name="shot-menu">')
  const end = c.indexOf('ref="fileInput"')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(c, /ref="shotBtn"[\s\S]{0,200}@click="toggleShotMenu"/,
    "截图按钮必须开小窗；直接 $emit('screenshot') 会让「选哪种截法」静默失效")
  assert.ok(start > 0 && end > start, '小窗必须插在输入框元素之前（结构判据的前提）')
  const block = c.slice(start, end)
  assert.match(block, /v-for="o in SHOT_OPTIONS"/, '小窗要按 SHOT_OPTIONS 渲染两项')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(c, /emit\('screenshot', hideMain\)/, '选项必须带 hideMain 回传，否则父侧只能猜')
  assert.match(block, /data-ai-float-keep/, '缺这个标记时点小窗会被判成「浮窗外部」而收起浮窗')
  assert.match(block, /:style="shotMenuStyle"/, '定位要按按钮 rect 给出（贴按钮上方）')
  // @pin student-frontend/src/components/ai/AiComposer/AiComposer.vue#*
  assert.match(c, /const shotMenuStyle = computed\(\(\) => popMenuStyle\(shotBtnRect\.value\)\)/,
    '截屏小窗与权限菜单必须共用同一份定位/层级实现（各自写一份会让层级判据被副本救活）')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(a, /INVOKE\.SCREENSHOT_REGION, \{ hideMain: hide \}/,
    'hideMain 必须来自用户选择（改回 !props.floating 就没有选择这回事了）')
  assert.match(a, /if \(props\.floating && !hide\) \{[\s\S]{0,200}captureRetracted = true/,
    '只有「不隐藏且浮窗」才需要先收起浮窗（隐藏主窗口时它跟着不可见，白等 160ms）')
  assert.match(a, /if \(captureRetracted\) \{ captureRetracted = false; emit\('capture-end'\) \}/,
    'capture-end 只在本次真收起过时发，否则会把没收起的浮窗「展开」一次')
  assert.match(a, /const hide = typeof hideMain === 'boolean' \? hideMain : !props\.floating/,
    '无参触发（别处直接调）时按模式取默认：主页面隐藏 / 浮窗不隐藏')
  // 截屏方式不做记忆：每次弹小窗都是空白的让用户当场选，所以父侧不落盘、子侧不画勾。
  assert.doesNotMatch(a, /AI_SHOT_HIDE_MAIN_KEY|localStorage\.setItem\([^)]*shot/i,
    '截屏方式一旦落盘，小窗就会带上「上次的选择」，用户要求每次重新选')
  assert.doesNotMatch(block, /✓/,
    '小窗里不许出现勾勾：两项都没有「当前选中」概念')
  assert.doesNotMatch(c, /o\.hideMain === shotHideMain/,
    '去掉上次选择的蓝色高亮（text-primary）后，选项不该再按某个值比色')
})
