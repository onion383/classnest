// =========================================================================
// widget-drag-session.test.js —— 悬浮工具箱拖拽收尾判据
//
// 回归现象：微信截图一次后，悬浮工具箱「点不开也移不动」，桌面组件无碍。
// 根因：微信截图开全屏置顶窗抢走鼠标，浮窗收不到 document.mouseup，
// 而收尾只挂了 mouseup → draggingWidget 永久卡 true → onHoverMove 冻结穿透
// → 整窗停在穿透态、既点不到也拖不动。桌面组件有 pointercancel 兜底故免疫。
//
// 判据分两段：
//   A. 真跑 widgetDragSession 状态机：幂等、三条自愈路径、reason 不误切菜单；
//   B. 接线：WidgetApp 两处拖拽挂 pointercancel、blur 触发 settle、begin 自愈。
// 运行：npm run test:units
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

const MOD = abs('student-frontend/src/subwindows/widget/widgetDragSession.js')
const APP = abs('student-frontend/src/subwindows/widget/WidgetApp.vue')
const read = (p) => fs.readFileSync(p, 'utf8')

let mod
test.before(async () => { mod = await import(pathToFileURL(MOD).href) })

// 建一场拖拽：setup 里把 finish 暴露出来，交测试模拟「送达/丢失」。
// 返回 finish、cleanup 计数、以及 onSettle 收到的 reason 列表。
function start(s, onSettle = () => {}) {
  const spy = { cleanups: 0, reasons: [] }
  const finish = s.begin((finishDrag) => {
    spy.emitCancel = () => finishDrag('pointercancel')
    return () => { spy.cleanups++ }
  }, (reason) => { spy.reasons.push(reason); onSettle(reason) })
  return { finish, spy }
}

// ---- A. 真跑状态机 ----

test('[行为] begin 进入拖拽，mouseup 结算一次并摘监听；重复结算幂等', () => {
  const s = mod.createWidgetDragSession()
  const { finish, spy } = start(s)
  assert.equal(s.dragging, true, 'begin 后必须标记拖拽中（冻结穿透判定）')
  assert.equal(s.active, true)

  assert.equal(finish('mouseup'), true, '首次 mouseup 应结算')
  assert.equal(s.dragging, false, '结算后必须复位，否则穿透判定永久冻结')
  assert.equal(s.active, false)
  assert.equal(spy.cleanups, 1, '监听必须摘一次')
  assert.deepEqual(spy.reasons, ['mouseup'])

  assert.equal(finish('mouseup'), false, '重复结算必须失效（幂等）')
  assert.equal(finish('blur'), false)
  assert.equal(spy.cleanups, 1, '重复结算不得再摘监听')
  assert.deepEqual(spy.reasons, ['mouseup'], '重复结算不得再触发业务收尾（否则会重复切菜单）')
})

test('[行为] pointercancel 是 mouseup 丢失时仍能到达的收尾入口', () => {
  const s = mod.createWidgetDragSession()
  const { spy } = start(s)
  // 模拟微信截图：mouseup 永不到达，只有 pointercancel 送到
  assert.equal(spy.emitCancel(), true)
  assert.equal(s.dragging, false, 'pointercancel 后必须复位')
  assert.equal(spy.cleanups, 1)
  assert.deepEqual(spy.reasons, ['pointercancel'])
})

test('[行为] blur 强制结算，且 reason 传给业务收尾（不会误当点击）', () => {
  const s = mod.createWidgetDragSession()
  const { spy } = start(s)
  assert.equal(s.settle('blur'), true, 'blur 必须能结算进行中的拖拽')
  assert.equal(s.dragging, false)
  assert.equal(spy.cleanups, 1)
  assert.deepEqual(spy.reasons, ['blur'], 'reason 必须是 blur，业务收尾据此拒绝切菜单')
  assert.equal(s.settle('blur'), false, 'blur 后再结算是空操作')
})

test('[行为] 上一次拖拽 mouseup 丢失，下一次 begin 自愈（supersede 旧会话）', () => {
  const s = mod.createWidgetDragSession()
  const first = start(s)
  // 微信截图打断：first 的 mouseup 永远不来，直接开第二次
  const second = start(s)

  assert.equal(first.spy.cleanups, 1, '旧会话的监听必须被自愈摘掉')
  assert.deepEqual(first.spy.reasons, ['supersede'], '旧会话应收到 supersede，不能当正常点击')
  assert.equal(second.spy.cleanups, 0, '新会话未结算，不受影响')
  assert.equal(first.finish('mouseup'), false, '旧会话已作废，迟到的 mouseup 不得再结算')
  assert.equal(s.active, true, '新会话仍活动')

  assert.equal(second.finish('mouseup'), true)
  assert.equal(s.dragging, false)
  assert.deepEqual(second.spy.reasons, ['mouseup'], '新会话正常结算仍是 mouseup')
})

test('[行为] 自愈不串场：截图打断旧拖拽后，新拖拽的 mouseup 只结算新会话', () => {
  const s = mod.createWidgetDragSession()
  const old = start(s)
  const fresh = start(s)
  old.spy.reasons.length = 0 // 清掉 supersede，专看后续
  fresh.finish('mouseup')
  assert.deepEqual(old.spy.reasons, [], '旧会话结算后不再收到任何回调')
  assert.deepEqual(fresh.spy.reasons, ['mouseup'])
  assert.equal(s.dragging, false)
})

test('[行为] 业务收尾只在 mouseup 时切菜单：截图打断不误触发', () => {
  const s = mod.createWidgetDragSession()
  const clicks = []
  // 复刻 WidgetApp.settleDrag 的判定形状：只有 mouseup 才算点击
  const onSettle = (reason) => { if (reason === 'mouseup') clicks.push('toggle') }
  const { spy } = start(s, onSettle)
  spy.emitCancel() // 截图打断
  assert.deepEqual(clicks, [], 'pointercancel 打断不得切菜单')
  assert.equal(s.settle('blur'), false, '已结算后再 blur 是空操作')
  assert.deepEqual(clicks, [], 'blur 不得切菜单')
})

// ---- B. 接线检查（源码形态，防逻辑改了但没接上）----

test('[接线] WidgetApp 两处拖拽都挂 pointercancel，并由 dragSession 收口', () => {
  const src = read(APP)
  // @pin student-frontend/src/subwindows/widget/WidgetApp.vue#createWidgetDragSession
  assert.match(src, /import \{ createWidgetDragSession \} from '\.\/widgetDragSession\.js'/,
    '必须从 widgetDragSession.js 引入会话状态机')
  // @pin student-frontend/src/subwindows/widget/WidgetApp.vue#dragSession
  assert.match(src, /const dragSession = createWidgetDragSession\(\)/,
    '必须建有唯一的 dragSession')
  // @pin student-frontend/src/subwindows/widget/WidgetApp.vue#onHoverMove
  assert.match(src, /if \(dragSession\.dragging\) return/,
    'onHoverMove 必须读 dragSession.dragging 冻结穿透，不能留旧局部变量')

  // 两处 mousedown（拖拽条 + 图标）都应 begin 一场会话
  const begins = (src.match(/dragSession\.begin\(/g) || []).length
  assert.equal(begins, 2, `应有两处 dragSession.begin（拖拽条/图标），实际 ${begins}`)

  const mouseup = (src.match(/d\.listen\(document, 'mouseup'/g) || []).length
  const cancels = (src.match(/d\.listen\(document, 'pointercancel'/g) || []).length
  assert.equal(mouseup, 2, '两处都应监听 mouseup')
  assert.equal(cancels, 2, '两处都应监听 pointercancel（截图抢鼠标的兜底）')
  // @pin student-frontend/src/subwindows/widget/WidgetApp.vue#*
  assert.ok(!/\blet draggingWidget\b/.test(src), '不得残留旧的 draggingWidget 局部变量')
})

test('[接线] blur 触发 dragSession.settle，保证失焦这条独立路径能收尾', () => {
  const src = read(APP)
  // @pin student-frontend/src/subwindows/widget/WidgetApp.vue#blurHandler
  assert.match(src, /data\.type === 'blur'\)[\s\S]{0,400}dragSession\.settle\('blur'\)/,
    'blur 分支里必须调用 dragSession.settle("blur")')
  // 业务收尾只认 mouseup：截图打断不切菜单/不误摆位
  const mouseupGuards = (src.match(/reason !== 'mouseup'/g) || []).length
  assert.ok(mouseupGuards >= 2, '两处 settleDrag 都应以 reason !== mouseup 拦下打断路径')
})

// ---- C. 工具返回图标态：归位后必须重新上报矩形（否则空矩形让主进程永远穿透） ----

test('[接线] tool→icon 归位回调里重新 setIgnoreMouse(true) 覆盖淡出期的空矩形', () => {
  const src = read(APP)
  // @pin student-frontend/src/subwindows/widget/WidgetApp.vue#*
  assert.match(src, /newState === 'icon' && oldState === 'tool'[\s\S]{0,400}afterWidgetResized\(\(\) => \{[\s\S]{0,400}fabReady\.value = true[\s\S]{0,400}nextTick\(\(\) => setIgnoreMouse\(true\)\)/,
    '图标淡入、窗口归位后必须重新上报图标矩形，覆盖淡出期上报的空矩形')
  // 主进程对空矩形直接 return，所以这条不能删；删了就回到「点不动也移不动」
  const mainSrc = read(abs('electron/main/main.widget.js'))
  // @pin electron/main/main.widget.js#*
  assert.match(mainSrc, /!rects \|\| !rects\.length\) return/,
    '前提事实：主进程对空矩形跳过轮询（归位后不上报真实矩形就会永久穿透）')
})

// ---- 变异反证：摘掉 begin 里的自愈，旧会话不会被收尾 ----

test('[变异反证] 去掉 begin 开头的 settle：旧会话监听不会被摘（判据必须能发现）', async () => {
  const src = read(MOD)
  const broken = src.replace("    settle('supersede')\n", "    // 自愈被摘掉\n")
  assert.notEqual(broken, src, '变异未匹配：begin 里的 settle(supersede)')
  const tmp = MOD + '.mutant.mjs'
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href + '?t=' + Date.now())
    const s = bad.createWidgetDragSession()
    const first = start(s)
    start(s) // 第二次 begin
    assert.equal(first.spy.cleanups, 0, '摘掉自愈后，旧会话监听确实没被摘')
  } finally {
    fs.unlinkSync(tmp)
  }
})
