// =========================================================================
// grid-row-drag-probe.cjs —— 在 electron 里打开探针页，收集 console 输出
//
// 不需要关掉正在运行的应用：
//   · 走独立的 electron 主进程（不 require 项目 main.js）→ 不吃单实例锁
//   · 调试端口单独用 9333 → 不与应用的 9222 冲突
//   · 页面是 vite dev server 上的 /drag-probe.html（复用已起的 5173）
//
// 用法：npx electron testjs/probe/grid-row-drag-probe.cjs
// =========================================================================
const { app, BrowserWindow } = require('electron')

const URL = process.env.PROBE_URL || require('../../config/ports.cjs').frontendOrigin + '/drag-probe.html'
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
    width: 1280,
    height: 900,
    // 必须可见：隐藏窗口里 getBoundingClientRect 宽高为 0，
    // createRowSliceGhost 会直接返回 null，拖动压根启动不了（探针会“什么都没发生”）
    show: true,
    // backgroundThrottling:false —— 探针窗口常被终端挡在后面，被判定遮挡时
    // requestAnimationFrame 会被节流，拖动（rAF 驱动的让位）就冻在半路，
    // 探针读到的是「让位发生前」的状态 → 行标签/重叠检查全部假绿。
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  })

  // Electron 新旧版本 console-message 的参数形态不同，两种都兼容
  win.webContents.on('console-message', (...args) => {
    let message = ''
    if (args[0] && typeof args[0] === 'object' && 'message' in args[0]) message = args[0].message
    else message = String(args[2] != null ? args[2] : args[1] != null ? args[1] : '')
    console.log(message)
    // 页面内断言失败必须能回传：否则「发完 done 标记就算过」，失败仍是 exit 0（T01-12）
    if (message.includes('__PROBE_FAIL__')) finish(1)
    else if (message.includes('__PROBE_DONE__')) finish(0)
  })

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log(`[probe] load failed ${code} ${desc} (vite 是否在 5173？)`)
    finish(1)
  })

  // 窗口被终端完全盖住时 Chromium 会**停掉** rAF（不只是节流），拖动就只在松手那一帧
  // 才生效，探针读到的全是「让位前」的状态 —— 所有 mid 判定都会假绿。置顶 + 聚焦保证真有帧。
  win.setAlwaysOnTop(true)
  win.focus()
  win.loadURL(URL)
  setTimeout(() => { console.log('[probe] TIMEOUT'); finish(2) }, TIMEOUT)
})

app.on('window-all-closed', () => app.quit())
