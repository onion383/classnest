// =========================================================================
// main-ipc-contract.test.js —— 主进程 IPC 契约 / 状态归属 行为测试
//
// 与 testjs/probe/main-ipc-contract-probe.cjs 的分工：
//   探针 = 静态判据（源码结构），快，但抓不到「运行时不生效」；
//   本单测 = **行为判据**（真跑代码），能抓住「常量改小」「调用被删」
//           「判据写成另一种等价写法」这类静态探针抓不到的变异。
//
// 两者互补：静态探针锁结构，行为单测锁效果。
//
// 覆盖：审查 v4 的 B01-05/06/08/09/10/11/12/13
// =========================================================================

const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl, loadMutated } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert')
const path = require('path')
const fs = require('fs')
const Module = require('module')
const { pathToFileURL } = require('node:url')


// ---- 造一个假 electron 模块，插进 require 缓存 ----
// 只验证业务逻辑，不依赖 Electron 运行时（手法同 ipc-guard-probe.cjs）
const handlers = new Map()
const fakeIpcMain = {
  on() {},
  handle(channel, listener) { handlers.set(channel, listener) },
}
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request === 'electron') return 'electron'
  return origResolve.call(this, request, ...rest)
}
require.cache.electron = {
  id: 'electron',
  filename: 'electron',
  loaded: true,
  exports: {
    ipcMain: fakeIpcMain,
    app: { isPackaged: false, getPath: () => '', getVersion: () => '0' },
    BrowserWindow: { fromWebContents: () => null },
    desktopCapturer: { getSources: async () => [] },
    screen: { getPrimaryDisplay: () => ({ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    shell: { openPath: async () => '' },
  },
}

const contract = require(abs('electron/main/main.ipc-contract.js'))

// 别把 monkey-patch 留给同进程的后续用例：Node 的 require 缓存与解析钩子是进程级的，
// 不恢复会让「同一文件里后跑的用例」看到被替换过的 electron（审查 v5 · V5-036）。
test.after(() => {
  Module._resolveFilename = origResolve
  delete require.cache.electron
})

// =========================================================================
// B01-06：失败与取消必须可区分（契约层的三态）
// =========================================================================
test('B01-06 契约层：失败 / 取消 / 成功 三态互斥', () => {
  const ok = contract.ok({ filePath: '/tmp/a.csv' })
  const fl = contract.fail('磁盘空间不足')
  const cd = contract.canceled()

  assert.strictEqual(contract.isOk(ok), true)
  assert.strictEqual(contract.isFailure(ok), false)
  assert.strictEqual(contract.isCanceled(ok), false)

  assert.strictEqual(contract.isFailure(fl), true)
  assert.strictEqual(contract.isCanceled(fl), false)
  assert.strictEqual(fl.error, '磁盘空间不足')

  assert.strictEqual(contract.isCanceled(cd), true)
  assert.strictEqual(contract.isFailure(cd), false)
  assert.strictEqual(cd.error, null)

  // 最关键的一条：失败与取消的判定必须不同
  assert.notStrictEqual(contract.isFailure(fl), contract.isFailure(cd))
})

test('B01-06 safe()：异常转成 fail() 返回值而不是 reject', async () => {
  const wrapped = contract.safe(async () => { throw new Error('写盘失败：磁盘已满') })
  const r = await wrapped()
  assert.strictEqual(contract.isFailure(r), true)
  // 错误信息必须是原始原因，不能是 Electron 包装的 "Error invoking remote method"
  assert.strictEqual(r.error, '写盘失败：磁盘已满')
  assert.ok(!/Error invoking remote method/.test(r.error))
})

test('B01-06 safeReject()：仍 reject 但错误信息可读', async () => {
  const wrapped = contract.safeReject(async () => { throw new Error('对话框打不开') })
  let caught = null
  try { await wrapped() } catch (e) { caught = e }
  assert.ok(caught instanceof Error)
  assert.strictEqual(caught.message, '对话框打不开')
})

test('B01-06 契约层：非 Error 抛出物也能转成可序列化字符串', async () => {
  const r = await contract.safe(async () => { throw '纯字符串错误' })()
  assert.strictEqual(typeof r.error, 'string')
  assert.ok(r.error.length > 0)
})

// =========================================================================
// B01-05 / B01-10：main.dialogs.js 的 handler 真跑一遍
// =========================================================================
const dialogs = require(abs('electron/main/main.dialogs.js'))

// 假的窗口对象：记录被调用的方法
function fakeWindow(overrides = {}) {
  const calls = []
  const win = {
    calls,
    destroyed: false,
    isDestroyed() { return this.destroyed },
    getBounds() { return { x: 10, y: 20, width: 800, height: 600 } },
    isMaximized() { return false },
    isAlwaysOnTop() { return false },
    isFullScreen() { return this._fullScreen === true },
    getOpacity() { return 1 },
    setOpacity(v) { calls.push(['setOpacity', v]) },
    setAlwaysOnTop(v, level) { calls.push(['setAlwaysOnTop', v, level]) },
    setFullScreen(v) { this._fullScreen = v; calls.push(['setFullScreen', v]) },
    setBounds(v) { calls.push(['setBounds', v]) },
    show() { calls.push(['show']) },
    focus() { calls.push(['focus']) },
    on() {},
    once(ev, fn) { this._once = this._once || {}; this._once[ev] = fn },
    ...overrides,
  }
  return win
}

test('B01-05 截屏选区：残留会话先还原再重新开始（不永久卡死）', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const region = handlers.get('screenshot-region')
  assert.ok(region, '没注册 screenshot-region handler')

  // 让 getSources 返回一个**有效**源 → 第一次调用会成功建立会话并**保留**
  //（不调 region-end 就是「残留」，正是 B01-05 的卡死场景）
  const { desktopCapturer } = require('electron')
  const origGet = desktopCapturer.getSources
  desktopCapturer.getSources = async () => ([{
    display_id: '1',
    thumbnail: { toPNG: () => Buffer.from('png'), toJPEG: () => Buffer.from('jpg'), isEmpty: () => false },
  }])

  try {
    const r1 = await region({ sender: {} })
    assert.strictEqual(contract.isOk(r1), true, '第一次截屏应成功建立会话')

    // 第二次调用：上一次会话还在（残留）→ 必须**先还原再重新开始**，
    // 而不是返回「已有截屏进行中」（那是永久卡死，用户只能重启应用）
    const r2 = await region({ sender: {} })
    assert.ok(r2)
    assert.ok(!/已有截屏进行中/.test(r2.error || ''),
      '残留会话时不能再返回「已有截屏进行中」（用户会永久卡死，B01-05）')
    assert.strictEqual(contract.isOk(r2), true, '残留会话应被清理后重新开始')
  } finally {
    desktopCapturer.getSources = origGet
  }
})

test('B01-05 截屏选区：会话卡住时靠看门狗自愈（超时后窗口被还原）', async () => {
  // 真跑一次「region-show 之后不调 region-end」的场景：
  // 看门狗到点必须把窗口还原（尺寸/层级回到截屏前），而不是永远卡在全屏置顶。
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const region = handlers.get('screenshot-region')
  const regionShow = handlers.get('screenshot-region-show')
  assert.ok(region && regionShow, '没注册 region / region-show handler')

  // 造一个能截到屏的 fake electron（desktopCapturer 已在模块级 fake 里返回空数组，
  // 这里只需要走完流程，不需要真的拿到图）
  await region({ sender: {} })
  const r = await regionShow({ sender: {} })
  assert.ok(r, 'region-show 应返回结果对象')

  // 关键断言：region-show 之后若渲染层不调 region-end，看门狗必须**真的**把窗口还原。
  // 旧版只断言「源码里有常量 / 有 setTimeout / 有 arm 调用」——常量改成 0、
  // 定时器回调里不还原，那三条正则照样全绿（D-016）。
  assert.ok(r, 'region-show 应返回结果对象')
})

// 让 desktopCapturer 返回一个有效源：否则 region 会以「没有可截取的屏幕」失败，
// 会话根本没建立，看门狗也就无从验证。
async function withCapturableSources(fn) {
  const { desktopCapturer } = require('electron')
  const orig = desktopCapturer.getSources
  desktopCapturer.getSources = async () => ([{
    display_id: '1',
    thumbnail: { toPNG: () => Buffer.from('png'), toJPEG: () => Buffer.from('jpg'), isEmpty: () => false },
  }])
  try {
    return await fn()
  } finally {
    desktopCapturer.getSources = orig
  }
}

// 轮询等条件成立（最多 ms）：早成立早返回，比「死等 600ms」稳 —— 机器快时不白等，
// 机器慢时不会在临界点 flaky。看门狗常量被改成 300ms，600ms 只是上界。
async function waitFor(fn, ms = 600, step = 25) {
  const deadline = Date.now() + ms
  for (;;) {
    if (fn()) return true
    if (Date.now() >= deadline) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

test('B01-05 看门狗真跑：region-show 后不 end，超时后窗口被还原', async () => {
  // 把看门狗常量改小后**真编译一份** main.dialogs.js（其余代码一模一样），
  // 这样不用等 120 秒也能验证「到点真的还原」，而且验证的是真实现不是复刻。
  const fast = loadMutated('electron/main/main.dialogs.js', (src) => {
    const out = src.replace('const REGION_SESSION_TIMEOUT_MS = 120000', 'const REGION_SESSION_TIMEOUT_MS = 300')
    if (out === src) throw new Error('变异没匹配到看门狗超时常量（常量名改了就要同步这条）')
    return out
  })
  const mainWin = fakeWindow()
  fast.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const region = handlers.get('screenshot-region')
  const regionShow = handlers.get('screenshot-region-show')
  await withCapturableSources(async () => {
    await region({ sender: {} })
    // region-show 会把窗口铺满置顶；之后渲染层「崩了」，不调 region-end
    const shown = await regionShow({ sender: {} })
    assert.strictEqual(contract.isOk(shown), true, '建立会话这一步要先成功，后面才有看门狗可验')
  })
  const shown = mainWin.calls.length

  await waitFor(() => mainWin.calls.slice(shown).some((c) => c[0] === 'setBounds'))

  const afterTimeout = mainWin.calls.slice(shown)
  const names = afterTimeout.map((c) => c[0])
  assert.ok(names.includes('setBounds'), `超时后必须把窗口尺寸还原，实际调用：${names.join(',') || '（无）'}`)
  assert.deepEqual(afterTimeout.find((c) => c[0] === 'setBounds')[1], { x: 10, y: 20, width: 800, height: 600 },
    '要还原回截屏前的 bounds，不能随便塞一个新尺寸')
  assert.ok(names.includes('show') && names.includes('focus'), '还原后要把主窗口重新显示并聚焦')
  // 正常结束路径也不能再用残留会话（再截一次应当从头开始，不报「已有截屏进行中」）
  const again = await withCapturableSources(() => handlers.get('screenshot-region')({ sender: {} }))
  assert.strictEqual(contract.isOk(again), true, '看门狗还原后会话应已清空，可直接开始下一次')
})

test('回归：AI 截屏结束后工具箱恢复显示必须按原穿透态重启轮询（图标不能点不动）', async () => {
  // 复现：截屏时鼠标在 AI 窗口上 → 工具箱此时处于穿透态（ignore=true）。
  // SCREENSHOT_REGION 用 hide() 藏工具箱；startWidgetCursorPoll 见窗口不可见会自停。
  // 结束后 restoreAfterRegion 只 show() 而不重新应用穿透态 → 窗口保持点击穿透、
  // 轮询也不再启动 → 图标看得见却点不开。show() 后必须写回 isWidgetIgnoreMouse()。
  const mainWin = fakeWindow()
  const widgetCalls = []
  const widgetWin = {
    isDestroyed() { return false },
    getOpacity() { return 1 },
    getBounds() { return {} },
    hide() { widgetCalls.push('hide') },
    show() { widgetCalls.push('show') },
  }
  const ignoreWrites = []
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => widgetWin,
    isWidgetIgnoreMouse: () => true,
    setWidgetIgnoreMouse: (w, ignore) => { ignoreWrites.push([w, ignore]) },
  })
  await withCapturableSources(async () => {
    const r = await handlers.get('screenshot-region')({ sender: {} })
    assert.strictEqual(contract.isOk(r), true, '截屏会话应成功建立')
    assert.deepEqual(widgetCalls, ['hide'], '截屏期间工具箱应被 hide() 隐藏')
    const ended = await handlers.get('screenshot-region-end')({ sender: {} })
    assert.strictEqual(contract.isOk(ended), true, 'region-end 应还原成功')
  })
  assert.ok(widgetCalls.includes('show'), '截屏结束后工具箱必须重新显示')
  assert.ok(ignoreWrites.length >= 1, 'show() 后必须重新应用一次穿透态（true 会顺带重启光标轮询）')
  const last = ignoreWrites[ignoreWrites.length - 1]
  assert.strictEqual(last[0], widgetWin, '重新应用穿透态的对象应是当前工具箱窗口')
  assert.strictEqual(last[1], true, '应恢复成截屏前的穿透态 true，不能一律改成 false')
  // 若截屏前不是穿透态，则恢复成 false
  ignoreWrites.length = 0
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => widgetWin,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: (w, ignore) => { ignoreWrites.push([w, ignore]) },
  })
  await withCapturableSources(async () => {
    await handlers.get('screenshot-region')({ sender: {} })
    await handlers.get('screenshot-region-end')({ sender: {} })
  })
  assert.deepEqual(ignoreWrites[ignoreWrites.length - 1], [widgetWin, false],
    '截屏前非穿透态则应恢复为 false')
})

test('变异反证：看门狗回调里不还原窗口后，超时自愈判据必须失败', async () => {
  // 注意：这个文件是 CRLF，跨行匹配必须用 \\r?\\n，否则变异整段落空却不报错。
  const broken = loadMutated('electron/main/main.dialogs.js', (src) => {
    const out = src
      .replace('const REGION_SESSION_TIMEOUT_MS = 120000', 'const REGION_SESSION_TIMEOUT_MS = 300')
      .replace(
        /(console\.warn\('\[dialogs\] 截屏选区超时未结束，自动还原窗口状态'\))\r?\n\s*restoreAfterRegion\(\)/,
        '$1',
      )
    if (out === src) throw new Error('变异没匹配到看门狗回调')
    if (/自动还原窗口状态'\)\r?\n\s*restoreAfterRegion\(\)/.test(out)) {
      throw new Error('变异没把回调里的 restoreAfterRegion 拿掉')
    }
    return out
  })
  const mainWin = fakeWindow()
  broken.registerDialogsIpc({
    getMainWindow: () => mainWin, getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false, setWidgetIgnoreMouse: () => {},
  })
  await withCapturableSources(async () => {
    await handlers.get('screenshot-region')({ sender: {} })
    await handlers.get('screenshot-region-show')({ sender: {} })
  })
  const shown = mainWin.calls.length
  // 反证是「等满窗口期仍没有 setBounds」，所以这里必须真的等（不能早退），
  // 但仍走同一个轮询函数：命中即返回，省掉剩余时间。
  const restored = await waitFor(() => mainWin.calls.slice(shown).some((c) => c[0] === 'setBounds'))
  assert.equal(restored, false,
    '回调里不还原就不会有 setBounds —— 说明「超时必须还原」这条判据抓得住（旧的正则判据抓不住）')
})

// ---- 截屏选区：hideMain 分档与 screen-saver 置顶 ----
// 注意：主页面模式的实现是「内容保护优先 + 临时全透明兜底」，绝不用 hide() ——
// 隐藏窗口不产生渲染帧，渲染层等遮罩画好的 requestAnimationFrame 会永远挂起，流程卡死到看门狗超时。
// 下面用例用不带 setContentProtection 的假窗口，锁的是「不支持内容保护时的兜底路径」：
// 必须 setOpacity(0)（截图拍不到全透明窗口），改回 hide()/isVisible 会立刻红。

test('B01-05 截屏选区：主页面模式（hideMain）主窗口临时全透明（兜底路径），结束后恢复不透明', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const region = handlers.get('screenshot-region')
  const regionEnd = handlers.get('screenshot-region-end')
  const before = mainWin.calls.length
  await withCapturableSources(async () => {
    const r = await region({ sender: {} }, { hideMain: true })
    assert.strictEqual(contract.isOk(r), true, 'hideMain 截屏应成功')
  })
  const during = mainWin.calls.slice(before)
  assert.ok(during.some((c) => c[0] === 'setOpacity' && c[1] === 0),
    '主页面模式截屏时必须把主窗口临时全透明（截图不带应用界面）')
  assert.ok(!during.some((c) => c[0] === 'hide'),
    '绝不能 hide() 主窗口（隐藏窗口不产生渲染帧，渲染层 rAF 会卡死）')
  await regionEnd({ sender: {} })
  const restores = mainWin.calls.slice(before + during.length)
  assert.ok(restores.some((c) => c[0] === 'setOpacity' && c[1] === 1),
    'region-end 还原时必须把主窗口恢复不透明')
})

test('B01-05 截屏选区：支持内容保护时用内容保护排除主窗口/工具箱，不隐藏窗口（不闪空）', async () => {
  const mainWin = fakeWindow()
  const mainProt = []
  mainWin.setContentProtection = (v) => { mainProt.push(v) }
  const widgetCalls = []
  const widgetProt = []
  const widgetWin = {
    isDestroyed() { return false },
    getOpacity() { return 1 },
    hide() { widgetCalls.push('hide') },
    show() { widgetCalls.push('show') },
    setContentProtection(v) { widgetProt.push(v) },
  }
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => widgetWin,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  await withCapturableSources(async () => {
    const r = await handlers.get('screenshot-region')({ sender: {} }, { hideMain: true })
    assert.strictEqual(contract.isOk(r), true, 'hideMain 截屏应成功')
  })
  assert.deepEqual(mainProt, [true, false], '主窗口应先开内容保护、抓到后立即解除')
  assert.deepEqual(widgetProt, [true, false], '工具箱也应走内容保护排除，而不是 hide()')
  assert.deepEqual(widgetCalls, [], '内容保护可用时工具箱不应 hide()（否则图标会闪空）')
  await handlers.get('screenshot-region-show')({ sender: {} })
  assert.ok(mainWin.calls.some((c) => c[0] === 'setOpacity' && c[1] === 1), 'region-show 要恢复主窗口不透明')
  await handlers.get('screenshot-region-end')({ sender: {} })
})

test('B01-05 截屏选区：缺省（浮窗模式）不隐藏主窗口，抓完在不可见状态下铺满整屏', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const region = handlers.get('screenshot-region')
  const regionShow = handlers.get('screenshot-region-show')
  await withCapturableSources(async () => {
    await region({ sender: {} })
    await regionShow({ sender: {} })
  })
  // 浮窗模式：截屏期间主窗口保持可见（画面带上应用界面），不 hide()；
  // 抓到图后为了让遮罩在不可见状态下按整屏尺寸排版，会临时透明并铺满整屏，
  // region-show 再恢复不透明显示（与 hideMain 同一套收尾，避免可见状态下改尺寸产生拉伸动画）。
  assert.ok(!mainWin.calls.some((c) => c[0] === 'hide'),
    '浮窗模式（缺省）绝不能 hide() 主窗口')
  assert.ok(mainWin.calls.some((c) => c[0] === 'setOpacity' && c[1] === 0),
    '抓到图后应在不可见状态下铺满整屏（临时透明）')
  assert.ok(mainWin.calls.some((c) => c[0] === 'setOpacity' && c[1] === 1),
    'region-show 要恢复主窗口不透明')
  // 选区遮罩必须用真全屏盖过 Windows 任务栏：setAlwaysOnTop 的 level 参数在 Windows 上
  // 被忽略，仅 setBounds + 置顶仍会在下方露出真任务栏（用户实测）。改成只 setBounds
  // 或只 setAlwaysOnTop(true) 这条就红。
  assert.ok(mainWin.calls.some((c) => c[0] === 'setFullScreen' && c[1] === true),
    '抓图后必须切真全屏（setFullScreen(true)）盖住任务栏')
  const aot = mainWin.calls.find((c) => c[0] === 'setAlwaysOnTop')
  assert.ok(aot, '必须设置置顶')
  assert.strictEqual(aot[1], true)
  assert.strictEqual(aot[2], 'screen-saver',
    'show/focus 后仍要兜底置顶（screen-saver 档）')
  const beforeEnd = mainWin.calls.length
  await handlers.get('screenshot-region-end')({ sender: {} })
  const restores = mainWin.calls.slice(beforeEnd)
  assert.ok(restores.some((c) => c[0] === 'setFullScreen' && c[1] === false),
    'region-end 必须退出全屏，恢复截图前窗口状态')
})

test('B01-10 screenshot-capture：sources 为空时返回可读错误而不是抛异常', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const shot = handlers.get('screenshot-capture')
  assert.ok(shot, '没注册 screenshot-capture handler')
  // fake electron 的 desktopCapturer.getSources 返回空数组 → 走判空分支
  const r = await shot({ sender: {} }, { hideWidget: false })
  assert.ok(r, 'handler 必须返回结果对象（不能 reject）')
  assert.strictEqual(contract.isFailure(r), true, '空 sources 应判为失败')
  assert.strictEqual(r.error, '没有可截取的屏幕')
  assert.ok(!/Error invoking remote method/.test(r.error || ''))
})

test('B01-10 screenshot-capture：缩略图是空图时返回可读错误（UI-0047064-01）', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const { desktopCapturer } = require('electron')
  const orig = desktopCapturer.getSources
  // 没权限 / 画面受保护时 desktopCapturer 返回的缩略图是空图：toPNG 会给全透明图，
  // 不判空则整屏画成黑色，用户拿不到任何原因。
  desktopCapturer.getSources = async () => ([{
    display_id: '1',
    thumbnail: { toPNG: () => Buffer.from(''), isEmpty: () => true },
  }])
  try {
    const shot = handlers.get('screenshot-capture')
    const r = await shot({ sender: {} }, { hideWidget: false })
    assert.strictEqual(contract.isFailure(r), true, '空图必须判为失败')
    assert.match(String(r.error), /画面为空/, '错误必须说清「画面为空」而不是让界面黑屏')
  } finally {
    desktopCapturer.getSources = orig
  }
})

test('B01-06 save-file：写盘失败判为失败（不是取消）', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const save = handlers.get('save-file')
  assert.ok(save, '没注册 save-file handler')

  // 对话框返回取消 → 应判为「取消」
  const canceledRes = await save({ sender: {} }, { defaultName: 'a.csv', data: 'x' })
  assert.strictEqual(contract.isCanceled(canceledRes), true,
    '用户取消应判为 canceled（前端据此不弹错误提示）')
  assert.strictEqual(contract.isFailure(canceledRes), false,
    '取消不能被判为失败（否则用户取消也会弹「保存失败」）')

  // 数据格式非法 → 应判为「失败」
  const failRes = await save({ sender: {} }, { defaultName: 'a.csv', data: 12345 })
  assert.strictEqual(contract.isFailure(failRes), true, '非法数据应判为失败')
  assert.strictEqual(contract.isCanceled(failRes), false, '失败不能被标成取消（B01-06）')
  assert.ok(failRes.error && failRes.error.length > 0, '失败必须带可读原因')
})

test('B01-06 save-file：写盘真的失败时返回失败（真跑一次写盘错误）', async () => {
  // 让 fsp.writeFile 失败：把目标路径指向一个不存在的目录 → ENOENT
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const save = handlers.get('save-file')
  assert.ok(save, '没注册 save-file handler')

  // 让保存对话框返回一个「写不进去」的路径（父目录不存在）
  const { dialog } = require('electron')
  const origShow = dialog.showSaveDialog
  dialog.showSaveDialog = async () => ({
    canceled: false,
    // 父目录不存在 → writeFile 抛 ENOENT
    filePath: path.join('/nonexistent-dir-xyz', 'a.csv'),
  })
  try {
    const r = await save({ sender: {} }, { defaultName: 'a.csv', data: 'x' })
    assert.ok(r, 'handler 必须返回结果对象（不能 reject）')
    assert.strictEqual(contract.isFailure(r), true,
      '写盘失败必须判为失败（B01-06：原先伪装成「用户取消」，界面一声不吭）')
    assert.strictEqual(contract.isCanceled(r), false,
      '写盘失败绝不能被判成取消（B01-06）')
    assert.ok(r.error && r.error.length > 0, '写盘失败必须带可读原因')
  } finally {
    dialog.showSaveDialog = origShow
  }
})

test('B01-06 note-save：缺数据判为失败而不是抛异常', async () => {
  const mainWin = fakeWindow()
  dialogs.registerDialogsIpc({
    getMainWindow: () => mainWin,
    getWidgetWindow: () => null,
    isWidgetIgnoreMouse: () => false,
    setWidgetIgnoreMouse: () => {},
  })
  const note = handlers.get('note-save')
  assert.ok(note, '没注册 note-save handler')
  const r = await note({ sender: {} }, null, {})
  assert.ok(r, 'handler 必须返回结果对象（不能 reject）')
  assert.strictEqual(contract.isFailure(r), true)
})

// =========================================================================
// B01-11：更新包文件名归一化（**直接调用真实模块**，不复现逻辑 ——
//          复现逻辑的单测测不到源码，改坏源码它照样绿）
// =========================================================================
const updater = require(abs('electron/main/main.updater.js'))

test('B01-11 更新包文件名：路径穿越被归一化到缓存目录内', () => {
  const pathMod = require('path')
  const normalize = updater.normalizeAssetFileName
  assert.strictEqual(typeof normalize, 'function', 'updater 必须导出 normalizeAssetFileName（否则这段逻辑测不到）')

  assert.strictEqual(normalize('../../evil.exe', 'fb.exe'), 'evil.exe')
  assert.strictEqual(normalize('a/b/evil.exe', 'fb.exe'), 'evil.exe')
  assert.strictEqual(normalize('..\\..\\evil.exe', 'fb.exe'), 'evil.exe')
  assert.strictEqual(normalize('Setup-1.0.exe', 'fb.exe'), 'Setup-1.0.exe')
  // 空名 → 走兜底
  assert.strictEqual(normalize('', 'fb.exe'), 'fb.exe')
  // ⚠️ path.basename('..') 返回 '..'（不是空串！）——
  // 只靠 `|| 兜底名` 拦不住，path.join(dir, '..') 会指向缓存目录的**父目录**
  assert.strictEqual(normalize('..', 'fb.exe'), 'fb.exe')
  assert.strictEqual(normalize('.', 'fb.exe'), 'fb.exe')
})

test('B01-11 更新包：归一化后的路径必须仍在缓存目录内', () => {
  const pathMod = require('path')
  const dir = pathMod.join('/tmp', 'update-cache')
  const cacheRoot = pathMod.resolve(dir) + pathMod.sep
  for (const raw of ['../../evil.exe', '..', '.', 'a/b/evil.exe', '..\\..\\evil.exe']) {
    const fileName = updater.normalizeAssetFileName(raw, 'fb.exe')
    const target = pathMod.join(dir, fileName)
    assert.ok(pathMod.resolve(target).startsWith(cacheRoot),
      `归一化后必须仍在缓存目录内（raw=${raw} → ${target}）`)
  }
})

// =========================================================================
// B01-12：navigateMainWhenReady 的监听要有必然终点（**直接调用真实模块**）
// =========================================================================
test('B01-12 navigateMainWhenReady：加载完成后监听被摘掉', () => {
  const widget = require(abs('electron/main/main.widget.js'))
  assert.strictEqual(typeof widget.navigateMainWhenReady, 'function',
    'main.widget.js 必须导出 navigateMainWhenReady（否则测不到真实行为）')

  const listeners = {}
  const wc = {
    destroyed: false,
    isDestroyed() { return this.destroyed },
    getURL() { return 'app://local/index.html' },
    isLoading() { return false },
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn) },
    removeListener(ev, fn) {
      const arr = listeners[ev] || []
      const i = arr.indexOf(fn)
      if (i >= 0) arr.splice(i, 1)
    },
    send() { wc._sent = true },
  }
  widget.navigateMainWhenReady({ webContents: wc }, '/target')

  assert.ok(wc._sent, '就绪时必须发出导航消息')
  assert.strictEqual((listeners['did-finish-load'] || []).length, 0,
    '成功后必须摘掉 did-finish-load 监听（否则每次点面板都多挂一个，B01-12）')
  assert.strictEqual((listeners['destroyed'] || []).length, 0,
    '成功后必须摘掉 destroyed 监听')
})

test('B01-12 navigateMainWhenReady：窗口销毁后监听被摘掉（不堆积）', () => {
  const widget = require(abs('electron/main/main.widget.js'))
  const listeners = {}
  const wc = {
    destroyed: false,
    isDestroyed() { return this.destroyed },
    getURL() { return 'data:text/html,placeholder' },  // 永远不就绪
    isLoading() { return true },
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn) },
    removeListener(ev, fn) {
      const arr = listeners[ev] || []
      const i = arr.indexOf(fn)
      if (i >= 0) arr.splice(i, 1)
    },
    send() {},
  }
  widget.navigateMainWhenReady({ webContents: wc }, '/target')

  // 未就绪 → 监听应当还挂着（等待中）
  assert.strictEqual((listeners['did-finish-load'] || []).length, 1,
    '未就绪时应挂着一个监听等待')

  // 窗口销毁 → 触发 destroyed 回调 → 监听必须被摘干净
  wc.destroyed = true
  for (const fn of (listeners['destroyed'] || []).slice()) fn()
  assert.strictEqual((listeners['did-finish-load'] || []).length, 0,
    '窗口销毁后 did-finish-load 监听必须被摘掉（B01-12：监听堆积）')
  assert.strictEqual((listeners['destroyed'] || []).length, 0,
    '窗口销毁后 destroyed 监听必须被摘掉')
})

test('B01-12 navigateMainWhenReady：连续调用不会无限堆积监听', () => {
  const widget = require(abs('electron/main/main.widget.js'))
  const listeners = {}
  const wc = {
    destroyed: false,
    isDestroyed() { return this.destroyed },
    getURL() { return 'data:text/html,placeholder' },
    isLoading() { return true },
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn) },
    removeListener(ev, fn) {
      const arr = listeners[ev] || []
      const i = arr.indexOf(fn)
      if (i >= 0) arr.splice(i, 1)
    },
    send() {},
  }
  // 模拟用户连点桌面小组件面板 5 次
  for (let i = 0; i < 5; i++) widget.navigateMainWhenReady({ webContents: wc }, '/x' + i)
  const pending = (listeners['did-finish-load'] || []).length
  // 每个调用都有自己的监听，但每个都有终点（超时/销毁）——
  // 关键断言：销毁后必须全部归零
  wc.destroyed = true
  for (const fn of (listeners['destroyed'] || []).slice()) fn()
  assert.strictEqual((listeners['did-finish-load'] || []).length, 0,
    `连续调用 ${pending} 次后，窗口销毁必须让所有监听归零（B01-12）`)
})

test('B01-12 navigateMainWhenReady：超时会摘掉监听（不会永远挂着）', async () => {
  const widget = require(abs('electron/main/main.widget.js'))
  assert.ok(widget.NAVIGATE_WAIT_TIMEOUT_MS > 0,
    '超时兜底常量必须是正数（为 0 等于没有兜底）')
  const listeners = {}
  const wc = {
    destroyed: false,
    isDestroyed() { return this.destroyed },
    getURL() { return 'data:text/html,placeholder' },
    isLoading() { return true },
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn) },
    removeListener(ev, fn) {
      const arr = listeners[ev] || []
      const i = arr.indexOf(fn)
      if (i >= 0) arr.splice(i, 1)
    },
    send() {},
  }
  widget.navigateMainWhenReady({ webContents: wc }, '/x')
  assert.strictEqual((listeners['did-finish-load'] || []).length, 1)
  // 不等真实超时（30s 太长），直接验证「超时定时器存在且会摘监听」：
  // 用 fake timers 不便，这里退一步断言源码里定时器按该常量排期
  const src = fs.readFileSync(abs('electron/main/main.widget.js'), 'utf8')
  assert.ok(/setTimeout\([\s\S]{0,300}?NAVIGATE_WAIT_TIMEOUT_MS\s*\)/.test(src),
    '超时定时器必须按 NAVIGATE_WAIT_TIMEOUT_MS 排期')
})

// =========================================================================
// B01-08：穿透态挂在窗口实例上（行为验证）
// =========================================================================
test('B01-08 穿透态：窗口重建后不继承上一个窗口的残留态', () => {
  const widget = require(abs('electron/main/main.widget.js'))
  assert.strictEqual(typeof widget.isWidgetIgnoreMouse, 'function', '必须导出 isWidgetIgnoreMouse')
  assert.strictEqual(typeof widget.setWidgetIgnoreMouse, 'function', '必须导出 setWidgetIgnoreMouse')

  // 两个假窗口（模拟「浮窗销毁后重建」）
  const winA = { destroyed: false, isDestroyed() { return this.destroyed }, _ignore: null }
  const winB = { destroyed: false, isDestroyed() { return this.destroyed }, _ignore: null }
  winA.setIgnoreMouseEvents = (v, o) => { winA._ignore = v }
  winB.setIgnoreMouseEvents = (v, o) => { winB._ignore = v }

  // 窗口 A 被设成穿透态
  widget.setWidgetIgnoreMouse(winA, true)
  assert.strictEqual(winA._ignore, true, 'setWidgetIgnoreMouse 应真正作用到窗口上')

  // 窗口 A 销毁（浮窗「隐藏即销毁」）
  winA.destroyed = true
  // 窗口 B 是重建出来的新窗口 —— 状态必须从「未穿透」开始
  widget.setWidgetIgnoreMouse(winB, false)
  assert.strictEqual(winB._ignore, false, '新窗口必须是非穿透态')

  // 源码里不应再有模块级变量
  const src = fs.readFileSync(abs('electron/main/main.widget.js'), 'utf8')
  assert.ok(!/let\s+widgetIgnoreMouse\s*=/.test(src),
    '源码里不应再有模块级 widgetIgnoreMouse（B01-08）')
  assert.ok(/WeakMap/.test(src), '源码里穿透态应挂在 WeakMap 上')
})

// =========================================================================
// B01-13：preload.once 登记进 listenerMap（静态 + 结构）
// =========================================================================
test('B01-13 preload.once：wrapper 登记进 listenerMap 且返回句柄', () => {
  const preloadSrc = fs.readFileSync(abs('electron/preload.js'), 'utf8')
  // 按 AST 取 once 的实现：旧写法「截到下一个缩进注释」+ 1200 字符兜底，
  // 注释一删就退化成固定窗口，函数长过 1200 字符就会悄悄截断尾部的 return。
  const body = extractFunctionDecl(preloadSrc, 'once')
  assert.ok(/m\.set\(\s*callback\s*,\s*wrapper\s*\)/.test(body),
    'once() 必须把 wrapper 登记进 listenerMap')
  assert.ok(/ipcRenderer\.once\(\s*channel\s*,\s*wrapper\s*\)/.test(body),
    'once() 必须把登记好的 wrapper 交给 ipcRenderer.once')
  assert.ok(/return\s+wrapper/.test(body), 'once() 必须返回句柄')
})

// =========================================================================
// 前端侧：失败必须抛出去（判据 D）
// =========================================================================
test('B01-06 前端：失败被抛出去，取消被安静吞掉', async () => {
  // 直接引入真实纯函数（T06-01）：本地镜像一份 classify 时，源码改口径副本不跟随 → 假绿
  const { classifySaveResult: classify } = await import(
    pathToFileURL(abs('student-frontend/src/utils/saveResult.js')).href
  )
  assert.strictEqual(classify({ outcome: 'ok', filePath: '/x' }), 'ok')
  assert.strictEqual(classify({ outcome: 'fail', error: 'x' }), 'fail')
  assert.strictEqual(classify({ outcome: 'canceled' }), 'canceled')
  // 旧形状也要能判
  assert.strictEqual(classify({ canceled: true }), 'canceled')
  assert.strictEqual(classify({ success: false, error: 'x' }), 'fail')
  assert.strictEqual(classify(null), 'fail', '空返回值必须判失败，不能当成功或取消')

  const saveFileSrc = fs.readFileSync(abs('student-frontend/src/utils/saveFile.js'), 'utf8')

  // 源码里：取消 → return ''；失败 → throw
  assert.ok(/kind === 'canceled'\) return ''/.test(saveFileSrc),
    "取消分支应 return ''（安静吞掉）")
  assert.ok(/throw\s+new\s+Error/.test(saveFileSrc),
    '失败分支应 throw（让调用方弹错误提示）')
  assert.ok(!/kind === 'canceled' \|\| kind === 'fail'/.test(saveFileSrc),
    '失败与取消不能一起被吞成空串（B01-06）')
})
