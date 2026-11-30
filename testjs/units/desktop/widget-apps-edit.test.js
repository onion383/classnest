// 桌面组件「常用软件」编辑体验三件事（2026-11-30）
//   ① 拖拽虚影：跟组件自身的系统日/夜走，不受主窗口主题变量影响（日间不能是黑的）；
//   ② 编辑按钮：常态 ↔ 完成态要有过渡；
//   ③ 删除：一击只标记，再点一次才真删。
// 判据全部抽 .vue 真函数体/真 CSS 规则跑或验，并各自做变异反证。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const VUE = abs('student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue')
const SRC = fs.readFileSync(VUE, 'utf8')
const DAY_GHOST = 'rgba(255, 255, 255, 0.92)'
const NIGHT_GHOST = 'rgba(30, 36, 58, 0.94)'

// —— ① 虚影 ——
function ghostEnv(source = SRC, dark = false) {
  const appearance = extractFunctionDecl(source, 'dragGhostAppearance')
  const create = extractFunctionDecl(source, 'createDragGhost')
  const factory = new Function('cloneAppItem', 'document', 'systemDark', `
    let dragGhost = null
    const dragItemEl = { getBoundingClientRect: () => ({ width: 60, height: 78 }) }
    ${appearance}
    ${create}
    return { createDragGhost, get ghost() { return dragGhost } }
  `)
  const doc = { body: { appendChild() {} } }
  const clone = () => ({ style: {}, classList: { add() {} } })
  return factory(clone, doc, { value: dark })
}

test('日间虚影是浅色，夜间才是深色（真跑 createDragGhost 的取色）', () => {
  const day = ghostEnv()
  const night = ghostEnv(SRC, true)
  day.createDragGhost()
  night.createDragGhost()
  assert.equal(day.ghost.style.backgroundColor, DAY_GHOST)
  assert.equal(night.ghost.style.backgroundColor, NIGHT_GHOST)
})

test('变异反证：把日间虚影改成深色常亮，判据必须红', () => {
  const mutated = SRC.replace(
    /night \? 'rgba\(30, 36, 58, 0\.94\)' : 'rgba\(255, 255, 255, 0\.92\)'/,
    `'${NIGHT_GHOST}'`,
  )
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#dragGhostAppearance
  assert.ok(mutated !== SRC, '变异串必须命中真实取色分支')
  const env = ghostEnv(mutated)
  env.createDragGhost()
  assert.equal(env.ghost.style.backgroundColor, NIGHT_GHOST)
})

test('CSS 兜底色也不读主题变量（虚影可能被挂到 body 上）', () => {
  const rule = SRC.match(/\.app-drag-ghost\s*\{[^}]*\}/)[0]
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.match(rule, /background:\s*rgba\(255, 255, 255, 0\.92\)/)
  assert.doesNotMatch(rule, /var\(--color-surface/)
})

// —— ② 编辑按钮过渡 ——
function panelBtnCss(src) {
  const m = src.match(/\.panel-btn\s*\{[^}]*\}/)
  return m ? m[0] : ''
}
const hasTransition = (css) => /transition:\s*[^;]*background-color[^;]*transform/.test(css)

test('编辑按钮带 background-color + transform 过渡，按下有缩放反馈', () => {
  const css = panelBtnCss(SRC)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.ok(hasTransition(css), '.panel-btn 要有过渡动画')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.match(SRC, /\.panel-btn:active\s*\{[^}]*transform:\s*scale\(0\.94\)/)
})

test('变异反证：抹掉过渡后判据必须红', () => {
  const mutated = panelBtnCss(SRC).replace(/transition:\s*[^;]*;/s, '')
  assert.ok(!hasTransition(mutated), '去掉 transition 后不应再被认为有动画')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.ok(hasTransition(panelBtnCss(SRC)))
})

// —— ③ 删除二次确认（通用 ConfirmDialog）——
function deleteEnv(source = SRC) {
  const names = ['removeApp', 'confirmRemoveApp', 'cancelRemoveApp'].map((n) => extractFunctionDecl(source, n))
  const apps = { value: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }
  const pending = { value: null }
  const saved = []
  const api = new Function('apps', 'pendingDeleteIdx', 'saveApps',
    `${names.join('\n')}\nreturn { removeApp, confirmRemoveApp, cancelRemoveApp }`)(
    apps, pending, () => saved.push(apps.value.filter(Boolean).length))
  return { ...api, apps, pending, saved }
}

test('点 ✕ 只打开确认框，不删也不落库', () => {
  const env = deleteEnv()
  env.removeApp(1)
  assert.equal(env.apps.value.length, 3)
  assert.equal(env.pending.value, 1)
  assert.deepEqual(env.saved, [])
})

test('通用弹窗确认后才真删，原槽位留空不挤压其它软件', () => {
  const env = deleteEnv()
  env.removeApp(1)
  env.confirmRemoveApp()
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#confirmRemoveApp
  assert.deepEqual(env.apps.value.map((x) => x && x.name), ['A', null, 'C'])
  assert.equal(env.pending.value, null)
  assert.deepEqual(env.saved, [2])
})

test('取消 / 重复确认都不会误删', () => {
  const env = deleteEnv()
  env.removeApp(0)
  env.cancelRemoveApp()
  assert.equal(env.pending.value, null)
  env.confirmRemoveApp()
  assert.equal(env.apps.value.length, 3, '没有待删项时确认不能删')
  assert.deepEqual(env.saved, [])
})

test('变异反证：removeApp 直接删的话判据必须红', () => {
  const mutated = SRC.replace(
    /function removeApp\(idx\) \{\s*\/\/ 只打开通用确认框，真正删除统一由 confirmRemoveApp 做\s*pendingDeleteIdx\.value = idx\s*\}/,
    'function removeApp(idx) { apps.value.splice(idx, 1); saveApps() }',
  )
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#removeApp
  assert.ok(mutated !== SRC, '变异必须命中 removeApp 函数体')
  const env = deleteEnv(mutated)
  env.removeApp(0)
  assert.deepEqual(env.apps.value.map((x) => x.name), ['B', 'C'])
})

test('模板接线：ConfirmDialog 挂上取消与确认，退出编辑/排序清标记', () => {
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.match(SRC, /<ConfirmDialog[\s\S]*?:visible="pendingDeleteIdx !== null"[\s\S]*?show-cancel/)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#confirmRemoveApp
  assert.match(SRC, /@confirm="confirmRemoveApp"/)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#cancelRemoveApp
  assert.match(SRC, /@cancel="cancelRemoveApp"/)
  const toggle = extractFunctionDecl(SRC, 'toggleEdit')
  const move = extractFunctionDecl(SRC, 'moveApp')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#pendingDeleteIdx
  assert.match(toggle + move, /pendingDeleteIdx\.value = null/)
})

// —— ④ 弹窗主题适配：本窗口 mode 跟系统明暗，ConfirmDialog 才不会浅底深弹窗 ——
function darkEnv(source = SRC, matches = true) {
  const decl = extractFunctionDecl(source, 'syncSystemDark')
  // Pinia setup store 自动解包 ref：mode / currentTheme 都是字符串
  const theme = { mode: matches ? 'day' : 'night', currentTheme: 'base', applied: 0 }
  theme.applyTheme = () => { theme.applied++ }
  const systemDark = { value: false }
  const darkMedia = { matches }
  new Function('theme', 'systemDark', 'darkMedia', `${decl}\nreturn syncSystemDark`)(
    theme, systemDark, darkMedia)()
  return { theme, systemDark }
}

test('系统深色：弹窗用的 data-mode 跟着切到 night', () => {
  const env = darkEnv()
  assert.equal(env.systemDark.value, true)
  assert.equal(env.theme.mode, 'night')
  assert.equal(env.theme.currentTheme, 'glass', '桌面组件弹窗强制走 glass 配方')
  assert.equal(env.theme.applied, 1)
})

test('系统浅色：切回 day；已一致时不重复应用主题', () => {
  const env = darkEnv(SRC, false)
  assert.equal(env.systemDark.value, false)
  assert.equal(env.theme.mode, 'day')
  assert.equal(env.theme.applied, 1)
})

test('变异反证：抹掉 mode 对齐后弹窗会留在旧模式', () => {
  const mutated = SRC
    .replace('theme.mode = mode', 'void 0')
    .replace("theme.currentTheme = 'glass'", 'void 0')
    .replace(/const changed = theme\.mode !== mode \|\| theme\.currentTheme !== 'glass'/, 'const changed = false')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#syncSystemDark
  assert.ok(mutated !== SRC, '变异必须命中 mode / theme 对齐语句')
  const env = darkEnv(mutated)
  assert.equal(env.theme.mode, 'day')
  assert.equal(env.theme.currentTheme, 'base')
  assert.equal(env.theme.applied, 0)
})

// —— ⑤ 槽位自由摆放：点哪加哪，空位也当成一项参与拖动交换 ——
const BACKEND_SRC = fs.readFileSync(abs('student-backend/routes/widgetSettings.js'), 'utf8')
const SANITIZE_SRC = fs.readFileSync(abs('student-backend/services/sanitize.js'), 'utf8')

// isLaunchablePath / isFilledSlot / asSlots / fallbackEntry 四个是同一判据链，一起注入
const SLOT_HELPERS = ['isLaunchablePath', 'isFilledSlot', 'fallbackEntry', 'asSlots', 'emptySlotIndexes']
function slotEnv(source, name, extra = '') {
  const decls = SLOT_HELPERS.map((n) => extractFunctionDecl(source, n)).join('\n')
  return `${decls}\n${extra}\nreturn ${name}`
}

function slotsOf(source, list) {
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#slots
  assert.match(source, /const slots = computed\(\(\) => asSlots\(\)\)/,
    'slots 必须按 apps 下标映射到 8 个槽位')
  return new Function('MAX_APPS', slotEnv(source, 'asSlots'))(8)(list)
}

test('槽位映射保留中间的空格：软件在第 6 格，前 5 格仍空着', () => {
  const list = Array(8).fill(null)
  list[5] = { id: 'x', name: 'X', path: 'C:\\X.exe' }
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#slots
  assert.deepEqual(slotsOf(SRC, list).map((x) => x && x.name),
    [null, null, null, null, null, 'X', null, null])
})

// 桌面那排点不动的假条目：库里 path 被写成了字符串 'undefined'（早期 String(undefined) 落库），
// 名字和图标也一起丢了。它们必须变回空槽（＋ 添加），不能占位。
test('path 是伪值 / 没名字没路径的脏条目按空槽处理：＋ 添加不会被顶掉', () => {
  const list = Array(8).fill(null)
  list[1] = {}
  list[2] = { id: '', name: '', path: '', icon: '' }
  list[3] = { name: '   ', path: '  ' }
  list[4] = { name: '', path: 'undefined', icon: '' }
  list[5] = { name: 'u', path: 'undefined', icon: '' }
  list[6] = { name: 'X', path: 'not-a-path.exe', icon: '' }
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#isFilledSlot
  assert.deepEqual(slotsOf(SRC, list).map((x) => x && x.name),
    [null, null, null, null, null, null, null, null])
  // 空槽下标也要认这些位置，否则 ＋ 能渲染但点不动
  const fn = new Function('apps', 'MAX_APPS', slotEnv(SRC, 'emptySlotIndexes'))({ value: list }, 8)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#emptySlotIndexes
  assert.deepEqual(fn(), [0, 1, 2, 3, 4, 5, 6, 7])
})

test('变异反证：去掉绝对路径判据，假条目就又占住槽位（判据必须红）', () => {
  const mutated = SRC.replace(
    "return !!it && typeof it === 'object' && isLaunchablePath(it.path)",
    'return !!it',
  )
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#isLaunchablePath
  assert.ok(mutated !== SRC, '变异必须命中绝对路径判据')
  const list = Array(8).fill(null)
  list[1] = { name: 'u', path: 'undefined' }
  assert.equal(slotsOf(mutated, list)[1] !== null, true,
    '不要求绝对路径时，path="undefined" 会被当成真软件')
})

test('历史数据里名字是字符串 "undefined"：按文件名重新取名', () => {
  const list = Array(8).fill(null)
  list[4] = { id: 'w', name: 'undefined', path: 'C:\\Program Files\\Tencent\\WeChat.exe', icon: '' }
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#asSlots
  assert.equal(slotsOf(SRC, list)[4].name, 'WeChat')
})

test('有路径没名字：名字用文件名兜底，不再是空白标签', () => {
  const list = Array(8).fill(null)
  list[4] = { id: 'w', name: '', path: 'C:\\Program Files\\Tencent\\WeChat.exe', icon: '' }
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#asSlots
  assert.equal(slotsOf(SRC, list)[4].name, 'WeChat')
})

function addEnv(source = SRC, list = [{ name: 'A', path: 'C:\\A.exe' }]) {
  const add = extractFunctionDecl(source, 'addApp')
  const apps = { value: list.slice() }
  const saved = []
  const hints = []
  const fn = new Function(
    'apps', 'MAX_APPS', 'ensureAppsLoaded', 'window', 'INVOKE', 'newAppId', 'saveApps', 'showHint',
    'emptySlotIndexes', 'asSlots',
    slotEnv(source, 'addApp', add)
  )(apps, 8, async () => true,
    { electron: { invoke: async () => ({ canceled: false, name: '新软件', filePath: 'C:\\new.exe', icon: '' }) } },
    { APPS_SELECT_FILE: 'apps-select-file' }, () => 'new-id',
    () => saved.push(apps.value.slice()), (msg) => hints.push(msg))
  return { fn, apps, saved, hints }
}

test('点第 6 个空槽的添加：软件落在槽 5，前面的空位不动', async () => {
  const env = addEnv()
  await env.fn(5)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#addApp
  assert.deepEqual(env.apps.value.map((x) => x && x.name),
    ['A', null, null, null, null, '新软件', null, null])
  assert.equal(env.saved.length, 1)
})

test('变异反证：addApp 总是放第一个空槽的话点哪加哪就不成立', async () => {
  const mutated = SRC.replace('apps.value[at] = {', 'apps.value[emptySlotIndexes()[0]] = {')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#addApp
  assert.ok(mutated !== SRC, '变异必须命中按槽位写入的语句')
  const env = addEnv(mutated)
  await env.fn(5)
  assert.equal(env.apps.value[1].name, '新软件',
    '忽略点击槽位会让软件挤到槽 1，说明上面的判据确实在守「点哪加哪」')
})

function moveEnv(source = SRC, list = [
  { name: 'A', path: 'C:\\A.exe' }, null, null, { name: 'B', path: 'C:\\B.exe' },
]) {
  const decl = extractFunctionDecl(source, 'moveApp')
  const apps = { value: list.slice() }
  const pending = { value: null }
  const saved = []
  const fn = new Function('apps', 'pendingDeleteIdx', 'saveApps', 'MAX_APPS',
    slotEnv(source, 'moveApp', decl))(apps, pending,
    () => saved.push(apps.value.slice()), 8)
  return { fn, apps, pending, saved }
}

test('拖到空槽是交换：软件落到松手的槽，空位回到原槽', () => {
  const env = moveEnv()
  env.fn(0, 2)
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#moveApp
  assert.deepEqual(env.apps.value.map((x) => x && x.name),
    [null, null, 'A', 'B', null, null, null, null])
  assert.equal(env.saved.length, 1)
})

test('拖到已占槽也是交换：两个软件互换且其它槽不动', () => {
  const env = moveEnv(SRC, [{ name: 'A', path: 'C:\\A.exe' }, null, { name: 'C', path: 'C:\\C.exe' }])
  env.fn(0, 2)
  assert.deepEqual(env.apps.value.map((x) => x && x.name),
    ['C', null, 'A', null, null, null, null, null])
})

test('变异反证：改回 splice 重排就到不了松手的槽', () => {
  const mutated = SRC.replace('arr[from] = arr[to] || null', 'arr.splice(from, 1)')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#moveApp
  assert.ok(mutated !== SRC, '变异必须命中交换语句')
  const env = moveEnv(mutated)
  env.fn(0, 2)
  assert.deepEqual(env.apps.value.slice(0, 4).map((x) => x && x.name),
    [null, null, 'A', null])
})

function targetFn(source = SRC) {
  const decl = extractFunctionDecl(source, 'resolveDragTarget')
  const rects = Array.from({ length: 8 }, (_, i) => ({
    left: (i % 4) * 60, top: Math.floor(i / 4) * 80, width: 60, height: 80,
  }))
  return new Function('dragSlotRects', `${decl}\nreturn resolveDragTarget`)(rects)
}

test('命中判定覆盖空槽：指针落在空格矩形就返回该槽', () => {
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#resolveDragTarget
  assert.equal(targetFn()(140, 10), 2, '第 3 格是空槽，也必须能成为落点')
})

test('模板把空槽渲染成可命中项：带槽位下标且点击传下标', () => {
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.match(SRC, /class="app-item app-add"[\s\S]*?:data-app-index="idx"[\s\S]*?@click="addApp\(idx\)"/)
  const mutated = SRC.replace(/(class="app-item app-add"[\s\S]*?):data-app-index="idx"/, '$1')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#*
  assert.ok(mutated !== SRC, '变异必须去掉空槽下标')
  assert.doesNotMatch(mutated, /class="app-item app-add"[\s\S]*?:data-app-index="idx"/)
})

function shiftCalls(source = SRC) {
  const decl = extractFunctionDecl(source, 'applyAppShift')
  const els = Array.from({ length: 8 }, (_, i) => ({ dataset: { appIndex: String(i) } }))
  const rects = Array.from({ length: 8 }, (_, i) => ({
    left: (i % 4) * 60, top: Math.floor(i / 4) * 80,
  }))
  const calls = []
  // 真 setShift 会跳过「没变」的项，这里照同样的语义记账
  const last = new Map()
  const setShift = (el, dx, dy) => {
    const i = Number(el.dataset.appIndex)
    if (last.get(i) === `${dx},${dy}`) return
    last.set(i, `${dx},${dy}`)
    if (dx || dy) calls.push([i, dx, dy])
  }
  new Function('appItemEls', 'dragSlotRects', 'setShift',
    `${decl}\nreturn applyAppShift`)(() => els, rects, setShift)(0, 2)
  return calls
}

test('交换动画：只有目标那一项（含空槽的＋）滑回源位置', () => {
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#applyAppShift
  assert.deepEqual(shiftCalls(), [[2, -120, 0]])
})

test('变异反证：抹掉「只让目标项动」的守卫，整段都会跟着错位', () => {
  const mutated = SRC.replace('i !== to', 'i !== from')
  // @pin student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue#applyAppShift
  assert.ok(mutated !== SRC, '变异必须命中目标项判断')
  assert.deepEqual(shiftCalls(mutated), [[0, -120, 0]])
})

function backendNormalize(source = BACKEND_SRC) {
  const decl = extractFunctionDecl(source, 'normalizeApps')
  const cleanPath = (p) => {
    if (!p || typeof p !== 'string') throw new Error('非法路径')
    return p
  }
  return new Function('cleanPath', 'MAX_DESKTOP_APPS', 'MAX_ICON_LEN',
    `${decl}\nreturn normalizeApps`)(cleanPath, 8, 512 * 1024)
}

test('后端保存保留空槽下标：null 不被压缩', () => {
  const out = backendNormalize()([
    { id: 'a', name: 'A', path: 'a.exe' }, null, { id: 'b', name: 'B', path: 'b.exe' },
  ])
  // @pin student-backend/routes/widgetSettings.js#normalizeApps
  assert.deepEqual(out.map((x) => x && x.name), ['A', null, 'B'])
})

test('变异反证：后端把 null 丢掉会让位置错位，判据必须红', () => {
  const mutated = BACKEND_SRC.replace(/out\.push\(null\);\s*continue;/g, 'continue;')
  // @pin student-backend/routes/widgetSettings.js#normalizeApps
  assert.ok(mutated !== BACKEND_SRC, '变异必须命中保留空槽的分支')
  const out = backendNormalize(mutated)([
    { id: 'a', name: 'A', path: 'a.exe' }, null, { id: 'b', name: 'B', path: 'b.exe' },
  ])
  assert.deepEqual(out.map((x) => x && x.name), ['A', 'B'])
})

function sanitizeApps(source = SANITIZE_SRC) {
  const decl = extractFunctionDecl(source, 'cleanDesktopApps')
  // cleanText 的真身有 10KB 上限——图标必须不走它，这里按真口径注入（截断求值仍是纯文本逻辑）
  const cleanText = (v) => String(v ?? '').replace(/[\u200b-\u200f\ufeff]/g, '').trim()
  return new Function('parseJsonShape', 'cleanText', 'cleanPath', 'MAX_APP_ICON_LEN',
    `${decl}\nreturn cleanDesktopApps`)((v) => v, cleanText, (p) => p, 512 * 1024)
}

test('导入 / 导出清洗允许 null 空槽，不再当成坏数据抛错', () => {
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.deepEqual(sanitizeApps()([null], 'desktop_apps'), [null])
  const mutated = SANITIZE_SRC.replace('if (it === null) return null;', '')
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.ok(mutated !== SANITIZE_SRC, '变异必须命中 null 放行分支')
  assert.throws(() => sanitizeApps(mutated)([null], 'desktop_apps'))
})

// 桌面上那排白方块：整列写入只给了 path（没 name/icon）→ 前端认不出、也删不掉。
// 清洗层必须补名字；连路径都没有的条目按空槽写 null，不能占着槽位。
test('清洗层给「只写了路径」的条目补名字，空路径/伪路径条目变空槽', () => {
  const out = sanitizeApps()([
    { path: 'C:\\Program Files\\Tencent\\WeChat.exe' },
    { id: '', name: '', path: '', icon: '' },
    {},
    { name: 'u', path: 'undefined', icon: '' },
    { name: 'X', path: 'relative\\x.exe', icon: '' },
  ], 'desktop_apps')
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.deepEqual(out.map((x) => x && x.name), ['WeChat', null, null, null, null])
  assert.equal(out[0].path, 'C:\\Program Files\\Tencent\\WeChat.exe')
})

test('变异反证：空路径不再归一成 null，白方块就会重新落库', () => {
  // 把「return null」摘成空语句：判据还在，但不再把坏条目清成空槽
  const mutated = SANITIZE_SRC.replace('test(appPath)) return null;', 'test(appPath));')
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.ok(mutated !== SANITIZE_SRC, '变异必须命中空路径归一分支')
  const out = sanitizeApps(mutated)([{ name: '', path: '' }], 'desktop_apps')
  assert.equal(out[0] === null, false, '不归一的话会留下一个 path 为空的占位条目')
})

// 图标是 256px PNG 的 dataURL（5～30KB）。过 cleanText 会被 10KB 截断成非法 base64，
// <img> 必定加载失败 → 全部退化成名字首字占位。这里用一段 >200 字符的假 dataURL 验长度不被砍。
test('图标 dataURL 完整保留：不被文本上限截断成非法 base64', () => {
  const icon = `data:image/png;base64,${'A'.repeat(12000)}`
  const out = sanitizeApps()([{ name: 'X', path: 'C:\\x.exe', icon }], 'desktop_apps')
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.equal(out[0].icon.length, icon.length)
  assert.equal(out[0].icon, icon)
})

test('变异反证：图标上限退回 200 字符，dataURL 就被劫断', () => {
  const mutated = SANITIZE_SRC.replace('rawIcon.length <= MAX_APP_ICON_LEN', 'rawIcon.length <= 200')
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.ok(mutated !== SANITIZE_SRC, '变异必须命中图标长度上限')
  const out = sanitizeApps(mutated)([{ name: 'X', path: 'C:\\x.exe', icon: `data:image/png;base64,${'A'.repeat(12000)}` }], 'desktop_apps')
  assert.equal(out[0].icon, '', '超长图标按整条丢弃，而不是截一半')
})

test('非图片串的 icon 清空：历史遗留裸路径不再当成图标塞给 <img>', () => {
  const out = sanitizeApps()([{ name: 'X', path: 'C:\\x.exe', icon: 'C:\\icon.ico' }], 'desktop_apps')
  // @pin student-backend/services/sanitize.js#cleanDesktopApps
  assert.equal(out[0].icon, '')
})
