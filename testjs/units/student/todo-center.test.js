// // 行为归属：待处理数字是否随数据更新需真通知中心，由 GUI 联调覆盖；本文件钉 TodoBell→Dialog→跳转三段的接线。
// =========================================================================
// todo-center.test.js —— 标题栏「N 项待处理」胶囊的接线判据
//
// 原来只有销假一个铃铛，直接写死在 App.vue 里。现在抽成共用通知中心：
//   TodoBell（胶囊）→ TodoCenterDialog（点开列表）→ 两个「去处理」跳转。
// 失效方式都是「看起来还在，但数字不更新 / 点进去没反应」，所以逐段盯住。
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const SRC = abs('student-frontend/src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')

test('无待办就不显示胶囊：TodoBell 自己按 total 条件渲染', () => {
  const s = read('components/base/TodoBell.vue')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /v-if="total > 0"/, '没有待办时应整个不渲染，不是显示「0 项」')
  assert.match(s, /total: \{ type: Number, default: 0 \}/, '总数必须由外部传入，不能在组件里写死')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /@click="\$emit\('open'\)"/)
  assert.doesNotMatch(s, /v-if="true"/, '不能保留「永远渲染」的调试写法')
})

test('通知中心聚合六类待办，total 是各项数量之和', () => {
  const s = read('composables/useTodoCenter.js')
  const at = s.indexOf('const items = computed')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.ok(at > 0, '找不到 items 汇总')
  const end = s.indexOf('const total = computed', at)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.ok(end > at)
  const body = s.slice(at, end)
  assert.equal((body.match(/out\.push\(/g) || []).length, 6, '销假 + 临时学生 + 座位不足 + 值日不足 + 分组不足 + 新版本，少一类胶囊就漏报')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key: 'overdue'/)
  assert.match(body, /key: 'provisional'/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key: 'seat_shortage'/)
  assert.match(body, /key: 'duty_shortage'/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key: 'group_shortage'/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key: 'update'/, '新版本提醒要作为一条常驻待办')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /dismissible: true/, '更新待办带「忽略此版本」按钮')
  assert.equal((body.match(/count: 1/g) || []).length, 4, '座位/值日/分组/新版本都按 1 条问题计，不把缺的人数混进人数口径')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /namesOf\(overdueRows\.value, '姓名'\)/, '销假名单要复用铃铛的同一份数据，不能另算口径')
  const t = s.slice(end)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(t, /reduce\(\(n, item\) => n \+ item\.count, 0\)/, '胶囊总数必须等于六类之和')
})

test('通知中心每条是一张毛玻璃卡（不是靠下边框分隔的裸列表）', () => {
  const s = read('components/dialogs/TodoCenterDialog.vue')
  // 玻璃配方必须走 bg-surface/XX 而不是 bg-white/XX：前者读 --color-surface，夜间自动变深；
  // 后者是给 AI 面板的浅色玻璃，放到通知中心会在夜间留一块白板。
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /bg-surface\/55/, '卡片走主题表面色')
  assert.ok(!/bg-white\/55/.test(s), '不用浅色玻璃配方')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.ok(!/border-b border-border last:border-b-0/.test(s), '原来的下边框分隔已去掉，改由卡片间隙分隔')
})

test('App.vue 已换成共用胶囊，旧的销假专属铃铛清干净', () => {
  const s = read('App.vue')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /<TodoBell v-if="\$route\.path !== '\/login'" :total="todoTotal" @open="todoOpen = true" \/>/)
  assert.match(s, /<TodoCenterDialog[\s\S]*?:items="todoItems"[\s\S]*?@go="goToTodo"/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.doesNotMatch(s, /tb-bell/, '旧铃铛的模板与样式都删掉，不能留下两套入口')
  assert.doesNotMatch(s, /overdueCount/, '销假计数不再单独喂给标题栏')
})

test('通知窗常驻挂载 + 复用通用 dialog 动画，关闭才有离场过渡', () => {
  const app = read('App.vue')
  // 根因：原来写 v-if="chromeReady && todoOpen"，关窗瞬间整个组件被卸载，
  // 内部 <Transition> 的 leave 动画根本没机会跑。改成常驻挂载、由 :visible 驱动。
  const mount = app.match(/<TodoCenterDialog[\s\S]*?\/>/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.ok(mount, '找不到 TodoCenterDialog 挂载点')
  assert.match(mount[0], /v-if="chromeReady"\s*$/m, '必须常驻挂载（只受 chromeReady 控制），不能在关窗时卸载组件')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.doesNotMatch(mount[0], /&&\s*todoOpen/, '挂载条件不能带 todoOpen，否则离场动画被跳过')
  assert.match(mount[0], /:visible="todoOpen"/, '显隐必须交给内部 Transition 的 visible')

  const s = read('components/dialogs/TodoCenterDialog.vue')
  // N5-11 后统一由 DialogShell 提供通用 dialog 过渡（Teleport + Transition + 焦点管理）
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /<DialogShell[^>]*:visible="visible"/, '复用 DialogShell（含通用 dialog 过渡与焦点管理）')
  assert.match(s, /class="[^"]*dialog-card[^"]*"/, '卡片带 dialog-card 才有进出场的回弹缩放')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /import '\.\.\/\.\.\/styles\/dialog-transition\.css'/, '组件自治：自己引入通用动画样式')
})

test('五个「去处理」都接上：销假 / 临时学生 / 座位 / 值日 / 新版本', () => {
  const s = read('App.vue')
  const at = s.indexOf('function goToTodo')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.ok(at > 0, '找不到跳转处理')
  const body = s.slice(at, at + 1600) // 窗口覆盖全部五个分支（含新版本，注释较长）
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key === 'provisional'/)
  assert.match(body, /path: '\/students', query: \{ provisional: '1' \}/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key === 'seat_shortage'/)
  assert.match(body, /path: '\/seats'/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key === 'duty_shortage'/)
  assert.match(body, /path: '\/duty'/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key === 'update'/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /router\.push\('\/about'\)/, '新版本待办「去处理」跳关于软件页')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /path: '\/leaves', query: \{ overdue: '1' \}/)
  assert.match(body, /todoOpen\.value = false/, '点了要去处理就把通知窗关掉')
})

test('班级页接到 query 后直接开临时学生弹窗（KeepAlive 下也要生效）', () => {
  const s = read('views/ClassroomView.vue')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /watch\(\(\) => route\.query\.provisional/)
  assert.match(s, /if \(v === '1'\) provisionalOpen\.value = true/)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(s, /\{ immediate: true \}/, '复用实例不会重跑 onMounted，必须 immediate')
})

test('通知中心与两个组件都能被加载（模块接线没断）', async () => {
  for (const p of [
    'composables/useTodoCenter.js',
    'components/base/TodoBell.vue',
    'components/dialogs/TodoCenterDialog.vue',
  ]) {
    const stat = fs.statSync(path.join(SRC, p))
    // @pin student-frontend/src/composables/useTodoCenter.js#*
    assert.ok(stat.size > 100, `${p} 不能是空壳`)
  }
  const m = await import(pathToFileURL(path.join(SRC, 'composables/useTodoCenter.js')).href)
  assert.equal(typeof m.useTodoCenter, 'function')
  assert.equal(typeof m.startTodoCenter, 'function')
  assert.equal(typeof m.refreshProvisionalStudents, 'function')
})

// ---- B-004：待办聚合从静态正则升级为真跑行为回放 ----
test('B-004 行为回放：两类待办聚合成胶囊，total 按去重人数相加', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const src = fs.readFileSync(path.join(SRC, 'composables/useTodoCenter.js'), 'utf8').replace(/\r\n/g, '\n')
  // 抽真实 namesOf + items/total 的两个 computed 回调，注入假 computed/ref
  const namesOfDecl = src.slice(src.indexOf('function namesOf('), src.indexOf('export function useTodoCenter()'))
  const itemsDecl = src.slice(src.indexOf('const items = computed(() => {'), src.indexOf('const total = computed'))
  const totalDecl = src.slice(src.indexOf('const total = computed'), src.indexOf('return { items, total }'))
  const make = (overdueRows, provisional, shortage = 0, dutyShortage = 0, groupShortage = 0) => {
    const factory = new Function('computed', 'overdueRows', 'provisional', 'seatCapacity', 'dutyCapacity', 'groupCapacity', 'updateAvailable', 'readIgnoredVersion',
      `${namesOfDecl}\n${itemsDecl}\n${totalDecl}\nreturn { items, total };`)
    // computed 桩：返回带 .value 的惰性对象，保留源码里的 items.value / .value 访问
    const cell = (fn) => ({ get value() { return fn() } })
    const empty = { usable: 0, students: 0, shortage: 0 }
    const dc = { daily: { ...empty, shortage: dutyShortage }, big: empty }
    const gc = [{ id: 1, name: '学习小组', groups: 3, perGroup: 6, students: 20, capacity: 18, shortage: groupShortage }]
    const f = factory(cell, { value: overdueRows }, { value: provisional },
      { value: { shortage } }, { value: dc }, { value: gc }, { value: null }, () => '')
    return { items: f.items.value, total: f.total.value }
  }

  // 销假两条同名 + 临时一条：namesOf 去重，人数 2 + 1 = 3
  const r = make([{ 姓名: '张三' }, { 姓名: '张三' }], [{ 姓名: '李四' }])
  assert.deepEqual(r.items.map((i) => i.key), ['overdue', 'provisional'])
  assert.deepEqual(r.items[0].names, ['张三'], '同名只算一个')
  assert.equal(r.items[0].count, 1)
  assert.equal(r.total, 2, 'total = 销假 1 人 + 临时 1 人')

  // 只有一类：只出一个胶囊
  const r2 = make([], [{ 姓名: '王五' }])
  assert.deepEqual(r2.items.map((i) => i.key), ['provisional'])
  assert.equal(r2.total, 1)

  // 都没有：空数组，total 0（胶囊整个不渲染）
  const r3 = make([], [])
  assert.deepEqual(r3.items, [])
  assert.equal(r3.total, 0)

  // 座位不足：缺 48 座仍只算 1 条待办，铃铛数字不混进人数口径
  const r4 = make([], [], 48)
  assert.deepEqual(r4.items.map((i) => i.key), ['seat_shortage'])
  assert.equal(r4.items[0].count, 1)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(r4.items[0].description, /48/)
  assert.equal(r4.total, 1)

  // 值日不足：缺 5 人也只算 1 条，铃铛数字不混进人数口径
  const r5 = make([], [], 0, 5)
  assert.deepEqual(r5.items.map((i) => i.key), ['duty_shortage'])
  assert.equal(r5.items[0].count, 1)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(r5.items[0].description, /5/)
  assert.equal(r5.total, 1)

  // 分组不足：缺 2 人也只算 1 条，正文点名缺得最多的维度
  const r6 = make([], [], 0, 0, 2)
  assert.deepEqual(r6.items.map((i) => i.key), ['group_shortage'])
  assert.equal(r6.items[0].count, 1)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(r6.items[0].description, /学习小组/)
  assert.match(r6.items[0].description, /2/)
  assert.equal(r6.total, 1)
})

test('B-004 变异反证：把 namesOf 去重去掉 → 同名算两次，total 变红', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const src = fs.readFileSync(path.join(SRC, 'composables/useTodoCenter.js'), 'utf8').replace(/\r\n/g, '\n')
  const itemsDecl = src.slice(src.indexOf('const items = computed(() => {'), src.indexOf('const total = computed'))
  const totalDecl = src.slice(src.indexOf('const total = computed'), src.indexOf('return { items, total }'))
  // 用不去重的实现替换整个 namesOf（模拟「修法被改坏」）
  const brokenDecl = `function namesOf(rows, field) {
    return (Array.isArray(rows) ? rows : [])
      .map((r) => String(r && r[field] != null ? r[field] : '').trim())
      .filter(Boolean)
  }
`
  const factory = new Function('computed', 'overdueRows', 'provisional', 'seatCapacity', 'dutyCapacity', 'groupCapacity', 'updateAvailable', 'readIgnoredVersion',
    `${brokenDecl}\n${itemsDecl}\n${totalDecl}\nreturn { items, total };`)
  const cell = (fn) => ({ get value() { return fn() } })
  const empty = { usable: 0, students: 0, shortage: 0 }
  const f = factory(cell, { value: [{ 姓名: '张三' }, { 姓名: '张三' }] }, { value: [] },
    { value: empty }, { value: { daily: empty, big: empty } }, { value: [] }, { value: null }, () => '')
  const items = f.items.value
  assert.equal(items[0].count, 2, '去掉去重后同名算两次')
  assert.equal(f.total.value, 2, '变异后 total 变化（证明判据真跑）')
})

// ---- 同路由重复点「去处理」：URL 已带 provisional=1 时，router.push 是 duplicated、
//      query watch 不触发，弹窗出不来。意图序号模块每次递增补上这一路。 ----
test('意图序号：每次请求都递增，watch 不会因值相同被吞', async () => {
  const mod = await import(pathToFileURL(path.join(SRC, 'utils/todoNavigation.js')).href)
  const before = mod.provisionalIntent.value
  mod.requestProvisionalPanel()
  const after1 = mod.provisionalIntent.value
  mod.requestProvisionalPanel()
  const after2 = mod.provisionalIntent.value
  assert.equal(after1, before + 1, '第一次请求必须递增')
  assert.equal(after2, before + 2, '第二次请求仍递增 —— 这是重复点能开弹窗的关键')
})

test('goToTodo 在 provisional 分支发意图，ClassroomView watch 它', () => {
  const app = read('App.vue')
  const at = app.indexOf('function goToTodo')
  const body = app.slice(at, at + 700)
  // @pin student-frontend/src/App.vue#goToTodo
  assert.match(body, /key === 'provisional'/)
  // @pin student-frontend/src/App.vue#goToTodo
  assert.match(body, /requestProvisionalPanel\(\)/, '临时学生分支必须发意图，补 query watch 的空档')
  // 注释里也提到 router.push，必须定位真正的调用（带左括号）才不会误判
  // @pin student-frontend/src/App.vue#goToTodo
  assert.ok(body.indexOf('requestProvisionalPanel()') < body.indexOf('router.push({'),
    '意图必须在跳转前发，避免页面已切换但 watch 还没订阅')

  const cv = read('views/ClassroomView.vue')
  // @pin student-frontend/src/views/ClassroomView.vue#provisionalOpen
  assert.match(cv, /watch\(provisionalIntent,\s*\(\)\s*=>\s*\{\s*provisionalOpen\.value = true\s*\}\)/,
    '班级页必须 watch 意图序号，重复点也能开弹窗')
})

test('座位不足「去处理」：App 发意图、SeatView 弹临时表设置', async () => {
  const app = read('App.vue')
  const at = app.indexOf('function goToTodo')
  const body = app.slice(at, at + 900)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(body, /key === 'seat_shortage'/)
  assert.match(body, /requestSeatSettings\(\)/, '座位不足要发意图直接弹设置，不能只跳页')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.ok(body.indexOf('requestSeatSettings()') < body.indexOf("router.push({ path: '/seats' })"),
    '意图要发在跳转前')

  const seat = read('views/SeatView.vue')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(seat, /watch\(seatSettingsIntent, openSeatSettingsFromTodo\)/, '座位页要 watch 意图')
  const mount = seat.slice(seat.indexOf('onMounted(async () => {'))
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(mount.slice(0, 400), /openSeatSettingsFromTodo\(\)/, '从别页跳进来时挂载也要补一次')
  const fn = seat.slice(seat.indexOf('function openSeatSettingsFromTodo'), seat.indexOf('function openSeatSettingsFromTodo') + 300)
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(fn, /seatView\.value = 'active'/, '容量只约束临时表，必须切回实行表')
  assert.match(fn, /openSettings\('active'\)/, '弹的是临时表设置')

  // 消费游标真跑：同一意图只弹一次，下一轮新意图才再弹
  const mod = await import(pathToFileURL(path.join(SRC, 'utils/todoNavigation.js')).href)
  const before = mod.seatSettingsIntent.value
  mod.requestSeatSettings()
  assert.equal(mod.seatSettingsIntent.value, before + 1, '每次请求递增')
  assert.equal(mod.takeSeatSettingsIntent(), true, '第一次取出应命中')
  assert.equal(mod.takeSeatSettingsIntent(), false, '同一序号不能重复弹')
  mod.requestSeatSettings()
  assert.equal(mod.takeSeatSettingsIntent(), true, '新一轮请求要能再弹')
})

test('变异反证：座位去处理不发意图 / 弹模板表设置，守卫必须红', () => {
  const app = read('App.vue')
  const seat = read('views/SeatView.vue')
  const assertWired = (a, s) => {
    const at = a.indexOf('function goToTodo')
    // @pin student-frontend/src/composables/useTodoCenter.js#*
    assert.match(a.slice(at, at + 900), /requestSeatSettings\(\)/)
    assert.match(s, /openSettings\('active'\)/)
  }
  const brokenApp = app.replace(/ {4}requestSeatSettings\(\)\r?\n/, '')
  const brokenSeat = seat.replace(/ {2}openSettings\('active'\)\r?\n\}/, "  openSettings('master')\n}")
  assert.notEqual(brokenApp, app, '变异锚点未命中')
  assert.notEqual(brokenSeat, seat, '变异锚点未命中')
  assert.throws(() => assertWired(brokenApp, seat))
  assert.throws(() => assertWired(app, brokenSeat))
})

test('变异反证：去掉意图调用后守卫必须红', () => {
  const app = read('App.vue')
  const at = app.indexOf('function goToTodo')
  const broken = app.slice(0, at) + app.slice(at, at + 700).replace('requestProvisionalPanel()', '') + app.slice(at + 700)
  const body = broken.slice(broken.indexOf('function goToTodo'), broken.indexOf('function goToTodo') + 700)
  // @pin student-frontend/src/App.vue#goToTodo
  assert.ok(!body.includes('requestProvisionalPanel()'), '变异没去掉意图调用')
  // @pin student-frontend/src/App.vue#goToTodo
  assert.throws(() => assert.match(body, /requestProvisionalPanel\(\)/), undefined, '去掉意图后判据仍绿 = 假绿')
})
