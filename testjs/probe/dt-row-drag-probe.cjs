// =========================================================================
// dt-row-drag-probe.cjs —— 在 electron 里打开行状表格拖拽探针页，收集 console 输出
//
// 与 grid-row-drag-probe.cjs 同一套骨架：独立 electron 主进程（不 require 项目 main.js，
// 不吃单实例锁），页面走 vite dev server 的 /dt-drag-probe.html。
//
// 用法：npx electron testjs/probe/dt-row-drag-probe.cjs
// =========================================================================
const { app, BrowserWindow } = require('electron')

const URL = process.env.PROBE_URL || require('../../config/ports.cjs').frontendOrigin + '/dt-drag-probe.html'
const TIMEOUT = Number(process.env.PROBE_TIMEOUT || 45000)
let done = false

function finish(code) {
  if (done) return
  done = true
  setTimeout(() => app.quit(), 150)
  process.exitCode = code
}

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 900,
    height: 900,
    // 必须可见：隐藏窗口里 getBoundingClientRect 宽高为 0，拖动压根启动不了
    show: true,
    // backgroundThrottling:false —— 探针窗口常被终端挡在后面，被判定遮挡时
    // requestAnimationFrame 会被节流，拖动逻辑（rAF 驱动的 _applyRowMove）就冻在半路，
    // 探针读到的全是过期状态。
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  })

  win.webContents.on('console-message', (...args) => {
    let message = ''
    if (args[0] && typeof args[0] === 'object' && 'message' in args[0]) message = args[0].message
    else message = String(args[2] != null ? args[2] : args[1] != null ? args[1] : '')
    console.log(message)
    // 页面内断言失败必须能回传（T01-12）
    if (message.includes('__PROBE_FAIL__')) finish(1)
    else if (message.includes('__PROBE_DONE__')) finish(0)
  })

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log(`[probe] load failed ${code} ${desc} (vite 是否在 ${URL}？)`)
    finish(1)
  })

  // 窗口被终端完全盖住时 Chromium 会停掉 rAF，拖动（rAF 驱动的让位）只在松手那一帧生效，
  // 探针就会读到「让位前」的状态 —— 判定全变假绿。置顶 + 聚焦保证真有帧。
  win.setAlwaysOnTop(true)
  win.focus()
  win.loadURL(URL)
  setTimeout(() => { console.log('[probe] TIMEOUT'); finish(2) }, TIMEOUT)
})

app.on('window-all-closed', () => app.quit())
