// 高危操作关窗锁：主窗口 close 被静默吞掉，不弹「怎样关闭」菜单。
// 真跑 main.tray.js 的 handleMainClose + set-close-guard 通道，不靠源码文本猜。
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const handlers = new Map()
const sends = []
const senderMain = { id: 'main' }
const win = {
  isDestroyed: () => false,
  getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
  webContents: { send: (...args) => sends.push(args) },
}

const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request === 'electron') return 'electron'
  return origResolve.call(this, request, ...rest)
}
require.cache.electron = {
  id: 'electron', filename: 'electron', loaded: true,
  exports: {
    app: { isQuitting: false, quit() {} },
    BrowserWindow: { fromWebContents: (sender) => (sender === senderMain ? win : null) },
    Menu: { buildFromTemplate: () => ({ popup(opts) { opts?.callback?.() } }) },
    Tray: function Tray() {},
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
    ipcMain: { on: (ch, fn) => handlers.set(ch, fn), handle() {} },
  },
}

test.after(() => {
  Module._resolveFilename = origResolve
  delete require.cache.electron
})

const tray = require(abs('electron/main/main.tray.js'))
tray.registerTrayIpc({
  getMainWindow: () => win,
  getWidgetWindow: () => null,
  getDesktopWidgetWindow: () => null,
  createMainWindow: () => {},
})

function closeOnce() {
  let prevented = false
  tray.handleMainClose({ preventDefault() { prevented = true } }, win)
  return prevented
}

test('未加锁时仍弹关闭菜单；加锁后只吞 close、不弹菜单；释放后恢复', () => {
  tray.resetShutdownState()
  handlers.get('shutdown-action')(null, 'ready')

  sends.length = 0
  assert.equal(closeOnce(), true, '正常路径也要 preventDefault，否则窗口直接关')
  assert.equal(sends.length, 1, '未加锁时照旧弹关闭菜单')
  assert.equal(sends[0][0], 'from-main')
  assert.equal(sends[0][1].type, 'shutdown-menu')

  handlers.get('set-close-guard')({ sender: senderMain }, true)
  sends.length = 0
  assert.equal(closeOnce(), true, '加锁时仍要 preventDefault')
  assert.equal(sends.length, 1, '高危操作期间不发关闭菜单，只发一条提示')
  assert.equal(sends[0][0], 'from-main')
  assert.equal(sends[0][1].type, 'close-guard-blocked')

  handlers.get('set-close-guard')({ sender: senderMain }, false)
  handlers.get('shutdown-action')(null, 'cancel') // 模拟渲染层关掉菜单，复位标记
  sends.length = 0
  assert.equal(closeOnce(), true)
  assert.equal(sends.length, 1, '释放后关闭菜单恢复')
})

test('非主窗口不能把主窗口锁死', () => {
  tray.resetShutdownState()
  handlers.get('shutdown-action')(null, 'ready')
  handlers.get('set-close-guard')({ sender: { id: 'widget' } }, true)
  sends.length = 0
  assert.equal(closeOnce(), true)
  assert.equal(sends.length, 1, 'widget 窗口发来的置位必须被忽略')
})

test('变异反证：摘掉 closeGuard 分支后，加锁仍能弹菜单 → 判据必须红', () => {
  const broken = loadMutated('electron/main/main.tray.js', (src) => {
    const out = src.replace(/  if \(closeGuardActive\) \{[\s\S]*?\r?\n  \}\r?\n/, '')
    if (out === src) throw new Error('变异未匹配到 closeGuard 分支')
    return out
  })
  broken.registerTrayIpc({
    getMainWindow: () => win,
    getWidgetWindow: () => null,
    getDesktopWidgetWindow: () => null,
    createMainWindow: () => {},
  })
  broken.resetShutdownState()
  handlers.get('shutdown-action')(null, 'ready')
  handlers.get('set-close-guard')({ sender: senderMain }, true)
  sends.length = 0
  broken.handleMainClose({ preventDefault() {} }, win)
  assert.ok(sends.length > 0, '没有守卫时菜单会弹出 —— 这才证明上面的断言有区分力')
})

test('前端接线：四个高危入口置位并在 finally 释放，主入口弹提示条', () => {
  const util = fs.readFileSync(abs('student-frontend/src/utils/closeGuard.js'), 'utf8')
  assert.match(util, /window\.electron\?\.send\(SEND\.SET_CLOSE_GUARD/,
    '渲染层必须使用通道常量，不能写死字符串')

  function assertWrapped(file, anchor, request, releaseToken = 'setCloseGuard(false)') {
    const src = fs.readFileSync(abs(file), 'utf8')
    const start = src.indexOf(anchor)
    const post = src.indexOf(request, start)
    const release = src.indexOf(releaseToken, post)
    assert.ok(start >= 0 && post > start && release > post,
      `${file}：置位/释放必须夹住请求，异常路径也不遗留`)
  }
  assertWrapped('student-frontend/src/views/SettingsView/SettingsView.appearance.js',
    'async confirmSecurityLevel()', "axios.post('/api/account/security-level'")
  assertWrapped('student-frontend/src/views/SettingsView/SettingsView.appearance.js',
    'async changeDataDir()', 'INVOKE.SET_DATA_DIR')
  assertWrapped('student-frontend/src/views/SettingsView/SettingsView.data.js',
    'ctx.busyExport.value = true', "axios.post('/api/account/export-zip'")
  // 备份恢复已抽到 RestoreBackup 组件，关窗锁随组件作用域用 releaseGuard 释放
  assertWrapped('student-frontend/src/components/dialogs/RestoreBackup.vue',
    'progress.value = 10', "axios.post('/api/account/restore-zip-offline'", 'releaseGuard()')

  const main = fs.readFileSync(abs('student-frontend/src/main.js'), 'utf8')
  assert.ok(main.includes("msg.type === 'close-guard-blocked'"), '主入口必须监听拦截广播')
  assert.ok(main.includes('正在进行高危操作，已经阻止关闭窗口'), '提示条文案必须完整')
})
