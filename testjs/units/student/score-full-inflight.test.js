// V10-U02-01 已结案：变异反证真跑三次并发请求；静态源码判据只作旁证。
// // 行为归属：三处触发同一 mode 是否真合并为一次请求，由 testjs/probe/ 的性能探针覆盖；本文件钉在途表的接线与变异反证。
// =========================================================================
// score-full-inflight.test.js —— 加分统计全量拉取的「在途单飞」
//
// 原缺陷：loadFullOf 没有在途去重，fullLoaded 只在响应回来后才置 true。
// 跨页定位(_applyRowFocus) / 切加分对象(watch scoreMode) / 切统计页签(watch activeTab)
// 三处可能在同一轮里对同一 mode 各发一次整表请求。
//
// 判据（源码文本事实 + 变异反证）：
//   ① 有按 mode 的在途表 fullInFlight，且 loadFullOf 入口先查 fullLoaded、再查在途表；
//   ② finally 里清在途槽（失败可重试）；resetPaging 里也清（新数据周期不复用旧 Promise）；
//   ③ 变异反证：抹掉在途表的判断 → 判据 ① 必须失败。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const SRC = 'student-frontend/src/views/ScoreManagement.vue'
const src = () => fs.readFileSync(abs(SRC), 'utf8')

const { extractFunctionDecl, loadBundledEsm } = require('#testjs/units/_mechanism.cjs')
function bodyOf(source, marker) {
  const m = /^(?:async\s+)?function\s+(\w+)\s*\(/.exec(marker)
  if (!m) throw new Error('起点不是函数声明：' + marker)
  return extractFunctionDecl(source, m[1])
}

test('有按 mode 的在途单飞表', () => {
  assert.match(src(), /const fullInFlight\s*=\s*\{\s*personal:\s*null,\s*group:\s*null\s*\}/)
})

test('loadFullOf 先查 fullLoaded、再查在途表，命中直接复用', () => {
  const body = bodyOf(src(), 'function loadFullOf(mode)')
  assert.match(body, /if\s*\(\s*fullLoaded\[mode\]\s*\)\s*return/)
  assert.match(body, /if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/)
  assert.match(body, /fullInFlight\[mode\]\s*=\s*task/)
})

test('失败/结束清在途槽，resetPaging 也清', () => {
  const body = bodyOf(src(), 'function loadFullOf(mode)')
  assert.match(body, /finally\s*\{[\s\S]*?fullInFlight\[mode\]\s*=\s*null/)
  const reset = bodyOf(src(), 'function resetPaging()')
  assert.match(reset, /fullInFlight\[k\]\s*=\s*null/)
})

test('变异反证：抹掉在途表判断 → 单飞判据必须失败', () => {
  const body = bodyOf(src(), 'function loadFullOf(mode)')
  const broken = body.replace(/if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/, '')
  assert.notEqual(broken, body, '变异没生效')
  assert.throws(() => assert.match(broken, /if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/))
})

// ---- 回归：搜索「加分记录」跳到 /scores?focus=<id> 却停在「今日加分」页签 ----
test('跨页定位必须先切「加分统计」页签再找目标行（不等数据命中才切）', () => {
  const body = bodyOf(src(), 'function _applyRowFocus()')
  const tabIdx = body.indexOf("activeTab.value = 'stats'")
  const dataIdx = body.indexOf('scores.value.some')
  assert.ok(tabIdx >= 0, '_applyRowFocus 必须切到加分统计页签')
  assert.ok(dataIdx >= 0, '全量数据未命中时仍要靠 loadFullOf 补拉后重试')
  assert.ok(tabIdx < dataIdx, '切页签必须在查数据之前：目标行还没加载时也不能停在今日加分')
})

test('fetchPage 后到的第一页响应不能覆盖已全量加载的数据', async () => {
  const body = bodyOf(src(), 'async function fetchPage(mode, offset, { replace = false } = {})')
  const fullRows = [{ id: 1 }, { id: 2 }, { id: 3 }]
  const scores = { value: fullRows }
  const groupScores = { value: [] }
  const pageState = { personal: { loading: false, offset: 3, hasMore: false }, group: {} }
  const fullLoaded = { personal: true, group: false }
  const axios = { get: () => Promise.resolve({ data: { data: [{ id: 1 }], hasMore: true } }) }
  const fn = new Function('axios', 'API', 'PAGE_SIZE', 'pageState', 'fullLoaded', 'scores', 'groupScores', 'buildScoreRows',
    `${body}\nreturn fetchPage;`)(axios, '/api', 50, pageState, fullLoaded, scores, groupScores, () => {})
  assert.equal(await fn('personal', 0, { replace: true }), true)
  assert.equal(scores.value, fullRows, '全量数组不能被第一页响应替换')
  assert.equal(scores.value.length, 3)
  assert.equal(pageState.personal.hasMore, false, '分页状态不能被后到的第一页响应改写')
})

// ---- B-004：把 loadFullOf 从静态正则升级为真跑行为回放 ----
function runLoadFullOf({ mode = 'personal', failFirst = false, declOverride = null } = {}) {
  const source = fs.readFileSync(abs(SRC), 'utf8').replace(/\r\n/g, '\n')
  const decl = declOverride || bodyOf(source, 'function loadFullOf(mode)')
  const calls = []
  const notices = []
  const fullLoaded = { personal: false, group: false }
  const fullInFlight = { personal: null, group: null }
  const scores = { value: [] }
  const groupScores = { value: [] }
  const pageState = { personal: {}, group: {} }
  let rowsServed = 0
  const axios = { get: (url, cfg) => {
    calls.push([url, cfg])
    rowsServed++
    // 第一次失败：验证失败后单飞槽清空、可重试
    if (failFirst && rowsServed === 1) return Promise.reject(new Error('boom'))
    return Promise.resolve({ data: { data: [{ id: rowsServed }] } })
  } }
  const factory = new Function('axios', 'API', 'fullLoaded', 'fullInFlight', 'scores', 'groupScores',
    'pageState', 'buildScoreRows', 'useNotification', 'console',
    `${decl}\nreturn loadFullOf;`)
  const load = factory(axios, '/api', fullLoaded, fullInFlight, scores, groupScores,
    pageState, () => {}, () => ({ error: (m) => notices.push(m) }), { error: () => {} })
  return { load, calls, notices, fullLoaded, fullInFlight, scores, groupScores, pageState }
}

test('B-004 行为回放：同一 mode 并发三次只发一次请求，结果共享', async () => {
  const r = runLoadFullOf()
  const [a, b, c] = [r.load('personal'), r.load('personal'), r.load('personal')]
  assert.equal(r.calls.length, 1, '三次并发只能发一次请求')
  assert.equal(a, b, '并发调用必须共享同一个 Promise')
  assert.equal(b, c)
  const results = await Promise.all([a, b, c])
  assert.deepEqual(results, [true, true, true])
  assert.equal(r.fullLoaded.personal, true)
  assert.equal(r.fullInFlight.personal, null, '结束后单飞槽清空')
})

test('B-004 行为回放：不同 mode 各发一次；失败后清槽可重试', async () => {
  const r = runLoadFullOf()
  await Promise.all([r.load('personal'), r.load('group')])
  assert.equal(r.calls.length, 2, '不同 mode 不互相阻塞')
  assert.deepEqual(r.pageState.group, { offset: 1, hasMore: false })

  const f = runLoadFullOf({ failFirst: true })
  assert.equal(await f.load('personal'), false, '失败返回 false')
  assert.equal(f.fullInFlight.personal, null, '失败也要清单飞槽')
  assert.deepEqual(f.notices, ['加载失败'])
  assert.equal(await f.load('personal'), true, '失败后能重试成功')
  assert.equal(f.calls.length, 2)
})

test('B-004 变异反证：抹掉在途判断 → 三次并发发出三次请求', async () => {
  const src = fs.readFileSync(abs(SRC), 'utf8').replace(/\r\n/g, '\n')
  const broken = bodyOf(src, 'function loadFullOf(mode)')
    .replace(/if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/, '')
  const r = runLoadFullOf({ declOverride: broken })
  await Promise.all([r.load('personal'), r.load('personal'), r.load('personal')])
  assert.equal(r.calls.length, 3, '删掉单飞判断后必须真发出三次请求（证明判据真跑）')
})

// ---- V11.2-11：导出加分记录前必须等全量加载 ----
function runOpenRecordsExport({ declOverride = null } = {}) {
  const source = fs.readFileSync(abs(SRC), 'utf8').replace(/\r\n/g, '\n')
  const decl = declOverride || bodyOf(source, 'async function openRecordsExport()')
  const calls = []
  const exportKind = { value: '' }
  const exportVisible = { value: false }
  // 首屏只有 1 行；loadFullOf 被 await 后才把 exportRows 补成 3 行
  let loaded = false
  const exportRows = { get value() { return { length: loaded ? 3 : 1 } } }
  const deps = {
    exportKind, exportRows, exportVisible,
    scoreMode: { value: 'personal' },
    loadFullOf: async (mode) => { calls.push(['loadFullOf', mode]); loaded = true; return true },
    useNotification: () => ({ info: (m) => calls.push(['info', m]) }),
  }
  const fn = new Function(...Object.keys(deps),
    `return async function openRecordsExport() {\n${decl.slice(decl.indexOf('{') + 1, decl.lastIndexOf('}'))}\n};`)(...Object.values(deps))
  return { fn, calls, exportKind, exportVisible }
}

test('V11.2-11 真跑：导出前 await loadFullOf，拿到的是全量行数', async () => {
  // @pin student-frontend/src/views/ScoreManagement.vue#openRecordsExport
  const r = runOpenRecordsExport()
  await r.fn()
  assert.deepEqual(r.calls, [['loadFullOf', 'personal']], '必须先等全量')
  assert.equal(r.exportKind.value, 'records')
  assert.equal(r.exportVisible.value, true, '全量就位后才弹导出窗')
})

test('V11.2-11 变异反证：去掉 await loadFullOf 后首屏行数被当全量', async () => {
  const src = fs.readFileSync(abs(SRC), 'utf8').replace(/\r\n/g, '\n')
  // 整句删掉（V12-25 给 loadFullOf 加了 false 守卫，只删 await 会留下悬空 if）
  const broken = bodyOf(src, 'async function openRecordsExport()').replace(/if \(await loadFullOf\(scoreMode\.value\) === false\) return\s*/, '')
  const r = runOpenRecordsExport({ declOverride: broken })
  await r.fn()
  assert.deepEqual(r.calls, [], '变异后没有触发全量加载')
  assert.ok(r.exportVisible.value, '首屏 1 行非空就弹窗——正是导出缺数据的形态')
})

// =========================================================================
// 二级页面搜索定位审计回归：同「加分记录停在今日加分」一类的页签/视图阻塞
// =========================================================================

// ---- 相册页：搜「相册」→ /album?focus=<id> ----
// 原实现先查 albums 命中才切 activeTab='timeline'：相册列表异步未回/相册已删时，
// 页面可能一直停在卡片视图。修法：先切时间轴，再等相册列表。
function runAlbumApplyFocus({ albums = [], loadedOnce = false } = {}) {
  const source = fs.readFileSync(abs('student-frontend/src/views/AlbumView.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, 'applyFocus')
  let captured = null
  const activeTab = { value: 'gallery' }
  const activeAlbumId = { value: 1 }
  const selected = []
  const fn = new Function('applyRouteRowFocus', 'rowFocusHost', 'activeTab', 'albums', 'albumsLoadedOnce', 'activeAlbumId', 'selectAlbum',
    `${decl}\nreturn applyFocus;`)(
    (host, opts) => { captured = opts }, {}, activeTab, { value: albums }, loadedOnce,
    activeAlbumId, (id) => { selected.push(id); activeAlbumId.value = id })
  return { fn, get captured() { return captured }, activeTab, activeAlbumId, selected }
}

test('相册定位：相册列表未回来也先切回时间轴，返回空值等重试', () => {
  const r = runAlbumApplyFocus({ albums: [], loadedOnce: false })
  r.fn()
  assert.equal(r.captured.parse('7'), null, '列表未就绪应返回空值交给 helper 重试')
  assert.equal(r.activeTab.value, 'timeline', '切页签不能被相册列表阻塞')
  assert.deepEqual(r.selected, [], '列表未就绪时不去选相册')
})

test('相册定位：目标相册已删/不存在时仍落在时间轴并清掉 query', () => {
  const r = runAlbumApplyFocus({ albums: [{ id: 1 }], loadedOnce: true })
  r.fn()
  assert.equal(r.captured.parse('7'), null, '切页签当轮旧卡片 DOM 还在，先返回空值等下一轮')
  assert.equal(r.activeTab.value, 'timeline')
  assert.equal(r.captured.parse('7'), '7', '列表已就绪却无此相册：返回 key 让 helper 清 query，不无限重试')
  assert.deepEqual(r.selected, [])
})

test('相册定位：命中相册时切时间轴并选中该相册', () => {
  const r = runAlbumApplyFocus({ albums: [{ id: 7 }, { id: 1 }], loadedOnce: true })
  r.fn()
  assert.equal(r.captured.parse('7'), null, '切页签当轮卡片视图 DOM 还在（同号 data-row-id），先等下一轮')
  assert.equal(r.activeTab.value, 'timeline')
  assert.deepEqual(r.selected, [7], '切到目标相册')
  assert.equal(r.captured.parse('7'), '7')
  assert.deepEqual(r.selected, [7], '已在目标相册，下一轮不重复 selectAlbum')
})

// ---- 请假记录页：搜请假记录 → /leaves?focus=<id> ----
// loadAll 首屏请求只拉第一页，跨页定位触发的 ensureFullLeaves 可能先回全量；
// 后到的第一页响应若覆盖 leaves / 重置 fullLoaded，目标记录（在后面页）会被挤掉。
function runLeaveLoadAllRace() {
  const source = fs.readFileSync(abs('student-frontend/src/views/LeaveManagement.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, 'loadAll')
  const leavePage = { offset: 0, hasMore: false, loading: false, fullLoaded: false }
  const leaves = { value: [] }
  const todayLeaves = { value: [] }
  const students = { value: [] }
  const leaveStatsLoaded = { value: true }
  const notices = []
  let resolveLeaves
  const leavesGate = new Promise((resolve) => { resolveLeaves = resolve })
  const fullRows = [{ id: 1 }, { id: 2 }, { id: 3 }]
  const axios = {
    get: (url, cfg = {}) => {
      if (url === '/api/students') return Promise.resolve({ data: { data: [{ id: 1 }] } })
      if (url === '/api/leaves' && cfg.params && cfg.params.scope === 'today') return Promise.resolve({ data: { data: [] } })
      return leavesGate
    },
  }
  const fn = new Function('formatDate', 'leavePage', 'axios', 'API', 'students', 'todayLeaves', 'leaves',
    'RECORDS_PAGE_SIZE', 'nextHasMoreState', 'leaveStatsLoaded', 'refreshOverdueLeaveBadge', 'notifyError',
    `${decl}\nreturn loadAll;`)(
    () => '2026-12-21', leavePage, axios, '/api', students, todayLeaves, leaves,
    50, () => ({ offset: 0, hasMore: false, fullLoaded: false }), leaveStatsLoaded, () => {}, (m) => notices.push(m))
  // 模拟：loadAll 发出第一页请求后，跨页定位触发的全量先落地
  const p = fn()
  leavePage.fullLoaded = true
  leavePage.offset = fullRows.length
  leavePage.hasMore = false
  leaves.value = fullRows
  resolveLeaves({ data: { data: [{ id: 1 }], hasMore: true } })
  return { p, leavePage, leaves, notices }
}

test('请假记录：后到的第一页响应不能覆盖跨页定位补出的全量数据', async () => {
  const r = runLeaveLoadAllRace()
  assert.equal(await r.p, true)
  assert.equal(r.leaves.value.length, 3, '全量数据必须保留，不能被第一页覆盖')
  assert.equal(r.leavePage.fullLoaded, true, 'fullLoaded 不能被第一页响应重置')
  assert.equal(r.leavePage.offset, 3)
  assert.deepEqual(r.notices, [])
})

// ---- 学生管理页：搜学生 → /students?focus=<id> ----
// 原实现先 await ensureFullRows() 再进 applyRouteRowFocus，页签切换被补量阻塞。
function runClassroomApplyFocus({ focus, students = [], provisional = [], gateResolve = false } = {}) {
  const source = fs.readFileSync(abs('student-frontend/src/views/ClassroomView.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, 'applyFocus')
  const activeTab = { value: 'cadres' }
  const applied = []
  const replaced = []
  const cleared = []
  const panes = { value: { rootEl: { tag: 'pane-root' } } }
  const provisionalFocusId = { value: null }
  const provisionalOpen = { value: false }
  let releaseFull
  const fullGate = new Promise((resolve) => { releaseFull = resolve })
  const route = { query: { focus } }
  const fn = new Function('route', 'router', 'activeTab', 'ensureFullRows', 'applyRouteRowFocus', 'rowFocusHost',
    'clearSearchKeyword', 'students', 'lookupProvisionalStudent', 'provisionalFocusId', 'provisionalOpen', 'dynamicTable',
    `const applyFocus = ${decl}\nreturn applyFocus;`)(
    route, { replace: (arg) => replaced.push(arg) }, activeTab, () => fullGate,
    (host, opts) => applied.push(opts), {}, () => cleared.push(1), { value: students },
    () => Promise.resolve(provisional), provisionalFocusId, provisionalOpen, panes)
  return { fn, activeTab, applied, replaced, cleared, route, releaseFull, provisionalFocusId, provisionalOpen, get fullGate() { return fullGate } }
}

test('学生管理：跨页定位先切回「学生信息」页签，再等补量完成定位', async () => {
  const r = runClassroomApplyFocus({ focus: '12', students: [{ id: 12 }] })
  const p = r.fn()
  assert.equal(r.activeTab.value, 'students', '补量未完成时也要先切到学生信息页签')
  assert.equal(r.cleared.length, 1, '定位前清掉页内搜索关键字，避免旧筛选挡住目标行')
  assert.equal(r.applied.length, 0, '补量完成前不开始定位')
  r.releaseFull()
  await p
  assert.equal(r.applied.length, 1)
  assert.equal(r.applied[0].parse('12'), '12')
  assert.equal(r.applied[0].container().tag, 'pane-root', '查询容器必须限定在学生表格根节点内，避免撞班干部树的同号行')
})

test('学生管理：目标 id 是临时学生时打开临时学生弹窗并高亮该行', async () => {
  const r = runClassroomApplyFocus({ focus: '77', students: [{ id: 1 }], provisional: [{ id: 77 }] })
  const p = r.fn()
  r.releaseFull()
  await p
  assert.equal(r.applied.length, 0, '目标是临时学生时不再走正式表格定位')
  assert.equal(r.provisionalOpen.value, true, '打开临时学生弹窗')
  assert.equal(r.provisionalFocusId.value, 77, '弹窗内定位到该临时学生')
  assert.equal(r.replaced.length, 1, '清掉 focus query，避免重复触发')
  assert.deepEqual(r.replaced[0], { path: r.route.path })
})

// ---- 请假记录：时间轴节点被 v-show 藏在表格视图后面 ----
test('请假记录定位：tl: 目标先切时间轴视图并等节点数据；裸 id 走表格视图', () => {
  const source = fs.readFileSync(abs('student-frontend/src/views/LeaveManagement.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, '_applyRowFocus')
  const activeTab = { value: 'today' }
  const recordsView = { value: 'table' }
  const leaves = { value: [] }
  const timelineNodes = { value: [] }
  const leavePage = { fullLoaded: false }
  const leaveStatsLoaded = { value: false }
  const route = { query: { focus: 'tl:12-leave' } }
  const timelineResetToken = { value: 0 }
  let loadStatsCalls = 0
  let captured = null
  const fn = new Function('route', 'applyRouteRowFocus', 'rowFocusHost', 'activeTab', 'recordsView', 'timelineNodes',
    'leavePage', 'leaves', 'ensureFullLeaves', 'loadStats', 'leaveStatsLoaded', 'timelineResetToken',
    `${decl}\nreturn _applyRowFocus;`)(
    route, (host, opts) => { captured = opts }, {}, activeTab, recordsView, timelineNodes,
    leavePage, leaves, () => {}, () => { loadStatsCalls++ }, leaveStatsLoaded, timelineResetToken)
  fn()
  assert.equal(timelineResetToken.value, 1, '定位时间轴节点前重置时间轴内部筛选')
  assert.equal(captured.parse('tl:12-leave'), null, '时间轴节点未加载时返回空值等待重试')
  assert.equal(activeTab.value, 'records', '先切到请假记录页签')
  assert.equal(recordsView.value, 'timeline', '必须先切到时间轴视图，不能停在表格视图')
  assert.equal(loadStatsCalls, 1, '节点数据未加载时要触发 /leaves/stats 加载')
  timelineNodes.value = [{ key: '12-leave' }]
  assert.equal(captured.parse('tl:12-leave'), '12-leave')
  assert.equal(recordsView.value, 'timeline')
  leavePage.fullLoaded = true
  assert.equal(captured.parse('12'), '12')
  assert.equal(recordsView.value, 'table', '裸 id 定位表格行时切回表格视图')
})

// ---- 加分页：切页签当轮旧今日时间轴 DOM 还在（节点 key 也是记录 id） ----
test('加分定位：切到加分统计当轮先返回空值，下一轮再定位目标行', () => {
  const source = fs.readFileSync(abs('student-frontend/src/views/ScoreManagement.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, '_applyRowFocus')
  const activeTab = { value: 'today' }
  const scores = { value: [{ id: 5 }] }
  const groupScores = { value: [] }
  const fullLoaded = { personal: true, group: true }
  const scoreMode = { value: 'personal' }
  let rebuilt = 0
  let captured = null
  const fn = new Function('applyRouteRowFocus', 'rowFocusHost', 'activeTab', 'scores', 'groupScores',
    'fullLoaded', 'loadFullOf', 'scoreMode', 'buildScoreRows',
    `${decl}\nreturn _applyRowFocus;`)(
    (host, opts) => { captured = opts }, {}, activeTab, scores, groupScores,
    fullLoaded, () => {}, scoreMode, () => { rebuilt++ })
  fn()
  assert.equal(captured.parse('5'), null, '切页签当轮旧今日时间轴可能撞号，先返回空值')
  assert.equal(activeTab.value, 'stats')
  assert.equal(captured.parse('5'), '5', '下一轮已在新页签，正常定位')
  assert.ok(rebuilt >= 0)
})

// ---- 分组页：需要等目标维度详情真正加载完成，不能只看提前置位的 activeDimId ----
test('分组定位：目标维度详情未到位时返回空值，加载完成后才返回组 id', () => {
  const source = fs.readFileSync(abs('student-frontend/src/views/GroupManageView.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, 'applyFocus')
  const active = { value: { dimension: { id: 1 }, groups: [] } }
  const selectedDims = []
  let captured = null
  const fn = new Function('applyRouteRowFocus', 'rowFocusHost', 'active', 'pendingDim', 'selectDim',
    `${decl}\nreturn applyFocus;`)(
    (host, opts) => { captured = opts }, {}, active, null, (id) => { selectedDims.push(id) })
  fn()
  assert.equal(captured.parse('dim:2:9'), null, '维度详情还是旧维度，不能提前清 query 返回 gid')
  assert.deepEqual(selectedDims, ['2'], '应切到目标维度')
  active.value = { dimension: { id: 2 }, groups: [{ id: 9 }] }
  assert.equal(captured.parse('dim:2:9'), '9', '详情已是目标维度后再定位组卡片')
  assert.deepEqual(selectedDims, ['2'], '同一目标维度不重复请求')
})

// ---- AI 改动明细「跳转到该表」 ----
test('AI 改动明细：班干部职务跳转到学生管理的班干部页签并精确到行', async () => {
  const { tableJumpTarget } = await loadBundledEsm('student-frontend/src/composables/ai/aiConstants.js')
  assert.deepEqual(tableJumpTarget('cadres', 5), { path: '/students', query: { focus: 'cadre:5' } })
  assert.deepEqual(tableJumpTarget('cadres', null), { path: '/students' })
})

// ---- 班干部：目标职务被折叠在上级里面（v-show display:none） ----
test('班干部定位：目标在被折叠的上级里先展开祖先链，下一轮再定位', () => {
  const source = fs.readFileSync(abs('student-frontend/src/components/CadreManage.vue'), 'utf8').replace(/\r\n/g, '\n')
  const pathDecl = extractFunctionDecl(source, 'pathToNodeIds')
  const focusDecl = extractFunctionDecl(source, 'applyFocus')
  const route = { query: { focus: 'cadre:33' } }
  const loading = { value: false }
  const tree = { value: [{ id: 11, children: [{ id: 22, children: [{ id: 33, children: [] }] }] }] }
  const collapsedIds = new Set([11, 22, 44])
  let captured = null
  const fn = new Function('route', 'applyRouteRowFocus', 'rowFocusHost', 'loading', 'tree', 'collapsedIds', 'treeScrollRef',
    `${pathDecl}\n${focusDecl}\nreturn applyFocus;`)(
    route, (host, opts) => { captured = opts }, {}, loading, tree, collapsedIds, { value: {} })
  fn()
  assert.equal(captured.parse('cadre:33'), null, '展开祖先链的当轮先返回空值，等 DOM 展开后再定位')
  assert.equal(collapsedIds.has(11), false, '顶级祖先必须展开')
  assert.equal(collapsedIds.has(22), false, '中间祖先必须展开')
  assert.equal(collapsedIds.has(44), true, '无关节点折叠态不能被改动')
  assert.equal(captured.parse('cadre:33'), '33', '祖先已展开，下一轮正常定位目标行')
})

test('职务树折叠：折叠态走父级共享集合，可被跨页定位展开；无父级时退回本地状态', () => {
  const source = fs.readFileSync(abs('student-frontend/src/components/CadreTreeList.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(source, 'toggle')
  const collapsedIds = new Set()
  const props = { node: { id: 7 } }
  const localCollapsed = { value: false }
  const hasContent = { value: true }
  const runToggle = (ctx) => new Function('collapseCtx', 'props', 'localCollapsed', 'hasContent',
    `${decl}\nreturn toggle;`)(ctx, props, localCollapsed, hasContent)
  const withParent = runToggle({ collapsedIds })
  withParent()
  assert.equal(collapsedIds.has(7), true, '折叠写入父级共享集合')
  withParent()
  assert.equal(collapsedIds.has(7), false, '再点一次展开')
  const standalone = runToggle(null)
  standalone()
  assert.equal(localCollapsed.value, true, '未提供父级集合时仍用本地折叠状态')
})

// ---- 设置页：具体设置行在当前主题下 v-if 隐藏时退到分区标题 ----
test('设置页跨页定位：设置行缺失时退回分区锚点，不静默失效', async () => {
  const { useSettingsSearch } = await loadBundledEsm('student-frontend/src/views/SettingsView/SettingsView.search.js')
  const scrolled = []
  const replaced = []
  const sectionAnchor = { scrollIntoView: (opts) => scrolled.push(opts) }
  const prevDoc = global.document
  const prevRaf = global.requestAnimationFrame
  const prevCancel = global.cancelAnimationFrame
  global.document = { getElementById: (id) => (id === 'settings-section-theme' ? sectionAnchor : null) }
  global.requestAnimationFrame = () => 1
  global.cancelAnimationFrame = () => {}
  try {
    const ctx = {
      route: { query: { focus: 'theme|背景遮罩层（有自定义背景图时）' } },
      router: { replace: (arg) => replaced.push(arg) },
      _focusSig: '',
      _findSettingItemEl: () => null,
      _flashAfterScrollSettled: (anchor, key) => scrolled.push(['settled', anchor === sectionAnchor, key]),
    }
    useSettingsSearch(ctx)._applyRouteFocus()
    assert.deepEqual(scrolled[0], { behavior: 'smooth', block: 'start' }, '设置行缺失时按分区标题对齐')
    assert.equal(ctx._focusSig, 'theme|背景遮罩层（有自定义背景图时）')
    assert.deepEqual(replaced, [{ path: '/settings' }])
  } finally {
    global.document = prevDoc
    global.requestAnimationFrame = prevRaf
    global.cancelAnimationFrame = prevCancel
  }
})
