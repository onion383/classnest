// 只保留 main.js 自身还在用的出口：托盘/菜单/通知/快捷键随各自模块迁出后不再需要
// （Menu/Tray/nativeImage/globalShortcut/Notification → tray.js 等，screen → widget.js）
const { app, BrowserWindow, shell, protocol, Menu, clipboard, dialog } = require('electron')
const { CH, IPC } = require('./channels')
const path = require('path')
const os = require('os')
const fs = require('fs')
// 启动期同步 IO 打点（v6 性能专题 1-10）：必须在任何业务模块 require 之前安装，
// 否则前面那段读盘统计不到。默认零开销 —— 仅 PERF_STARTUP=1 时真的替换 fs 方法。
const startupIo = require('./main.startup-io')
startupIo.install(fs)
// 开发/打包模式唯一口径（见 main.env.js：Electron 45 下 app.isPackaged 在源码模式也返回 true）
const { isDev, isPackaged } = require('./main.env')

// V8 编译缓存必须在**任何** require 之前启用：它只对「启用之后」的编译生效，
// 已经 require 过的模块不会再写缓存。此前这段写在 require 16 个 main.* 模块之后，
// 实测缓存目录始终是空的 —— 启动成本一分没省，只是建了个空目录。
//
// 还有第二个坑（2026-10-31 实测发现）：**不能写 `module.enableCompileCache`**。
// Electron 主进程里 `module` 是它自己的 CJS 包装对象，不是 Node 的 Module 实例
// （实测 `module === require('module')` 为 false，`typeof module.enableCompileCache` 为 undefined），
// 所以原来那句 `typeof module.enableCompileCache === 'function'` 永远为假 —— 缓存从未真正开启。
// 必须从 `require('module')` 取这个 API。
// 路径与 config.js 的 resolveCompileCacheDir() 同口径（userData/node-compile-cache），
// 但这里不引入 config：它本身就是个模块，require 它又绕回同样的顺序问题。
try {
  const _ccDir = path.join(app.getPath('userData'), 'node-compile-cache')
  fs.mkdirSync(_ccDir, { recursive: true })
  const NodeModule = require('module')
  if (typeof NodeModule.enableCompileCache === 'function') NodeModule.enableCompileCache(_ccDir)
} catch (_) { /* best-effort: 编译缓存不可用时静默忽略，不影响启动 */ }
const startupTimer = require('./main.startup-timer')
const contract = require('./main.ipc-contract')
const ports = require('../../config/ports.cjs')

// 异步 fs：主进程里凡是「可能慢」的磁盘操作（目录遍历、整目录复制/删除、大文件写盘）
// 一律走它，避免同步 IO 把事件循环堵住（同步期间窗口、菜单、IPC 全部停摆）。
const fsp = fs.promises

// 路径是否存在（异步版 existsSync，语义一致：不区分文件/目录）
async function pathExists(p) {
  try { await fsp.access(p); return true } catch (_) { return false }
}

// 【启动剖析打点·仅开发模式】主进程模块 require 逐项计时。打点只在 dev 生效：
// 打包版 _profMark 是空操作，既不写控制台也不写时间线。
const _profOn = isDev
const _profMark = (name, t0) => {
  if (!_profOn) return
  startupTimer.mark(t0 ? `${name}（${Date.now() - t0}ms）` : name)
}
const _profReq = (p) => {
  const _t = _profOn ? Date.now() : 0
  const _m = require(p)
  _profMark(`【prof】require ${p}`, _t)
  return _m
}

// 内存采样与主密钥派生已分别迁至 perf.js / config.js 内部使用，main.js 不再直接引用
const { resolveCompileCacheDir, getMasterKey, saveAppConfig, resolveDataDir, ensureDataDirs, resolveThumbsDir, resolveIndexPath, resolveDbMasterKeyPath, getDbMasterKey } = _profReq('./main.config')
const { setupRendererCodeCache, setupAppProtocol } = _profReq('./main.protocol')
const { applyBackgroundMaterial } = _profReq('./main.window-material')
const { buildWebPreferences } = _profReq('./main.web-prefs')
// IPC 授权层（通道 → 允许的窗口角色）。必须在任何 IPC 注册之前安装拦截，
// 否则先注册的通道会绕过校验 —— 顺序是本文件里最要紧的一条约束。
const ipcAuth = _profReq('./main.ipc-auth')
ipcAuth.installIpcGuard()
// ===== 非启动关键路径的主进程模块：惰性 require =====
// 冷启动时这 6 个模块的 require 合计约 300ms（每个 40~85ms：asar 逐文件读盘 + 杀软扫描），
// 热启动只要 1~4ms —— 实测中位 617ms vs 16ms（相差 38 倍），且全部发生在 app.whenReady 之前，
// 直接推迟窗口创建。只有「开机后第一次启动」能感知到，正是用户说的「第一次特别慢」。
// 这些模块顶层都没有立即执行的副作用（IPC 注册都在本文件显式调用），故推迟到建窗之后加载是安全的。
// 打完点仍走 _profMark：时间线上能看到它们落在建窗之后（不占关键路径）。
function lazyModule(p) {
  let mod = null
  return () => {
    if (mod) return mod
    const t0 = _profOn ? Date.now() : 0
    mod = require(p)
    _profMark(`【prof】require ${p}`, t0)
    return mod
  }
}
const getUsb = lazyModule('./main.usb')
const getUpdater = lazyModule('./main.updater')
const getDialogs = lazyModule('./main.dialogs')
const getApps = lazyModule('./main.apps')
const getPerf = lazyModule('./main.perf')
const getMigration = lazyModule('./main.migration')
const getContextMenu = lazyModule('./main.context-menu')
const tray = _profReq('./main.tray')
const backend = _profReq('./main.backend')
const widget = _profReq('./main.widget')
const webviewGuard = _profReq('./main.webview-guard')
// 开发专用加载器：三个导出（devLoadingHtml / pollViteAndNavigate / loadUrlWithRetry）
// 全部指向 127.0.0.1:5173 的 Vite，打包版 5 个调用点无一能走到（都在 if (isDev) 分支里）。
// 此前它被无条件 require —— 等于 prod 每次启动白付一次读盘（实测 prof 打点 ~48ms）。
// 与 main.inpLog 同款处理：仅开发模式加载。
// 注意 prod 下 devLoader 为 null，唯一在顶层取值的 widget 注入点已做判空；
// 其余调用点所处的 if (isDev) 分支与此条件完全等价（同一个 main.env 口径），不会碰到 null。
const devLoader = isPackaged ? null : _profReq('./main.dev-loader')
const pathGuard = _profReq('./main.path-guard')

// 安装目录（打包后为只读 asar 所在位置）加入保护目录：
// 任何 IPC 都不应把文件写进/启动应用自身目录，避免被注入后替换应用资源。
pathGuard.setProtectedRoots([app.getAppPath()])

// 应用窗口/任务栏图标：与托盘同源，随 electron/**/* 一起打包，开发与生产均能直接读取。
// Windows 任务栏优先取窗口图标，设置后不再显示 Electron 默认图标（打包版还会用 win.icon 作为 exe 图标）。
const APP_ICON_PATH = path.join(__dirname, '..', 'app-icon.png')

// 性能面板：暴露 GC。
// 必须在 app ready 之前追加开关，主进程与各渲染进程才会提供 global.gc / window.gc；
// 所有调用处仍用 typeof gc === 'function' 兜底（如某些运行环境不生效）。
app.commandLine.appendSwitch('js-flags', '--expose-gc')

// Node 编译缓存（code cache）：已提前到本文件顶部、在**任何 require 之前**启用。
// 这里不再调用：enableCompileCache 只对「启用之后」的编译生效，已经 require 过的模块
// 不会补写缓存 —— 放在这里等于没开（实测缓存目录一直是空的，启动成本一分没省）。

// 启动状态三分支判定：setup（全新安装）/ normal（数据完好）/ recover（曾注册过账号但数据缺失）。
// 涉及同步读盘（app-config.json + existsSync core 关键文件），提前到模块加载阶段完成，
// 不占用 whenReady → 建窗的关键路径。纯函数实现见 main.recovery-state.js（可注入 IO 真跑）。
const startupState = require('./main.recovery-state').classifyStartupState({
  userDataDir: app.getPath('userData'),
  dataDir: resolveDataDir(),
})

// ============ 窗口原生背景材质（BackgroundMaterial / 亚克力） ============
// 见 window-material.js：applyBackgroundMaterial / disableBackgroundMaterial

let mainWindow
// 当前主窗口的边框模式：'native'（毛玻璃等其他主题，系统原生标题栏）| 'frameless'（Win11 主题，无边框自绘标题栏）。
// 边框无法在运行中切换，故跨模式切换时重建主窗口。
let mainWindowChrome = 'native'

// 工具箱浮窗 / 桌面小组件窗口及其状态、相关 IPC
// 已迁至 widget.js（见 widget.js：createWidgetWindow / registerWidgetIpc / setDesktopEnabled）

// 后端子进程、就绪/失败状态、心跳/重连、启动状态文案（boot-status）
// 已迁至 backend.js（见 backend.js：startBackend / stopBackendProcess / setBootStatus / registerBackendIpc）

// 关闭确认菜单状态（shutdownMenuOpen / allowMainClose / mainRendererShutdownReady）
// 与系统托盘已迁至 tray.js（见 tray.js：handleMainClose / resetShutdownState / registerTrayIpc）

// 低版本系统提示调试开关：改为 1 时无条件显示提示画面（忽略真实系统版本与「不再提示」标记），
// 便于本地反复预览；改为 0 恢复按真实系统版本判定。也可用环境变量 OS_WARN_FORCE=1 临时覆盖。
const FORCE_OS_WARN = 0

// 首屏占位共享来源（splash/splash.css、splash/splash.html）与 dev 加载器
// 已迁至 dev-loader.js：见 devLoadingHtml / pollViteAndNavigate / loadUrlWithRetry

// ============ 启动耗时锚点：「占位页移除（界面可见）」============
// 「上次启动耗时」的口径（2026-10-31 统一，日志与性能面板同源）：主进程启动 → **占位页移除**，
// 即首屏内容真正绘制出来的那一刻。不是「窗口首次显示」——窗口出来了但还盖着占位页，
// 用户盯着的是占位页，两者实证相差 369~461ms（后端快时）、后端冷启动时可达 2~4.5 秒。
// 所有窗口的显示都走 revealWindow()：
//   - 主窗口（ready-to-show，未触发时走 1500ms 兜底 reveal）只登记**候选**锚点；
//     定稿由渲染层「[startup] 占位页移除」日志触发（见本文件 console-message 监听 → endAt）。
//   - 引导窗口（setup-ready；dev 下此刻才 reveal，prod 下创建即显示、锚点顺延到 setup-ready）
//     直接定稿，保持「用户在引导页停留不计入启动耗时」。
// 占位页永不移除的异常路径由 12s 兜底用候选时刻收尾。

// ===== 延迟注册的 IPC（配合上方 lazyModule）=====
// 这 5 组通道原先在模块加载阶段就注册，等于把 5 个模块的 require 压在 whenReady 之前。
// 现在改为「建窗 + fork 后端之后」再注册：渲染层要等入口 bundle 执行完才会发首个 IPC
// （ready-to-show 约 400ms），而这里在 createMainWindow 之后立即执行 —— 这段差就是省下的时间。
// 抛错不该影响启动：注册失败只会让对应功能不可用，不能连累窗口和后端。
let deferredIpcRegistered = false
function registerDeferredIpc() {
  if (deferredIpcRegistered) return
  deferredIpcRegistered = true

  // U盘自动打开 IPC
  getUsb().registerUsbIpc()

  // 版本更新 IPC。状态广播只发给主窗口（内部自带判空 + isDestroyed），故把出口函数注入 updater。
  getUpdater().registerUpdateIpc((payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(CH.FROM_MAIN, payload)
  })

  // 文件/文件夹对话框与本地文件读写 IPC
  getDialogs().registerDialogsIpc({
    getMainWindow: () => mainWindow,
    getWidgetWindow: () => widget.getWidgetWindow(),
    // 截屏临时隐藏 widget 后要还原穿透态：Electron 没有 getter，由 widget 模块自己记。
    // 读取器 + 写入器都要注入：只读不写会让「记录的状态」与「窗口实际状态」不一致。
    isWidgetIgnoreMouse: () => widget.isWidgetIgnoreMouse(),
    setWidgetIgnoreMouse: (win, ignore) => widget.setWidgetIgnoreMouse(win, ignore),
  })

  // 常用软件（选择文件 + 启动）IPC
  getApps().registerAppsIpc({ getMainWindow: () => mainWindow })

  // 性能面板 IPC（窗口/后端句柄以 getter 注入，调用时取当前值）
  getPerf().registerPerfIpc({
    getMainWindow: () => mainWindow,
    getWidgetWindow: () => widget.getWidgetWindow(),
    getDesktopWidgetWindow: () => widget.getDesktopWidgetWindow(),
    setDesktopWidgetWindow: (w) => widget.setDesktopWidgetWindow(w),
    getMigrationWindow: () => migrationWindow,
    getSetupWindow: () => setupWindow,
    getBackendProcess: () => backend.getBackendProcess(),
    isBackendReady: () => backend.isBackendReady(),
    isDesktopEnabled: () => widget.isDesktopEnabled(),
    hideWidgetWindow: () => widget.hideWidgetWindow(),
    showWidgetWindow: () => widget.showWidgetWindow(),
    createDesktopWidgetWindow: () => widget.createDesktopWidgetWindow(),
    // 空间管理：软件本体取 exe 所在目录（打包版即安装目录，含 resources）；
    // 数据目录 / 缩略图目录跟随设置页的「数据目录」「缩略图目录」配置
    getInstallDir: () => path.dirname(app.getPath('exe')),
    getDataDir: () => resolveDataDir(),
    getThumbsDir: () => resolveThumbsDir(),
  })
}

// 托盘 + 无边框窗口控制 + 关闭确认菜单（窗口/重建入口以 getter 注入）
tray.registerTrayIpc({
  getMainWindow: () => mainWindow,
  getWidgetWindow: () => widget.getWidgetWindow(),
  getDesktopWidgetWindow: () => widget.getDesktopWidgetWindow(),
  createMainWindow,
})

// 后端生命周期 IPC（restart-backend / backend-failure / probe-backend / backend-status / boot-status）
// 广播目标窗口以 getter 注入，调用时取当前值
backend.registerBackendIpc({
  getMainWindow: () => mainWindow,
  getWidgetWindow: () => widget.getWidgetWindow(),
  getDesktopWidgetWindow: () => widget.getDesktopWidgetWindow(),
  getMigrationWindow: () => migrationWindow,
  getSetupWindow: () => setupWindow,
})

// 历史目录恢复 IPC（verify-history-dir / point-to-history-dir）：只校验 + 改配置指向，
// 不搬任何文件。后端生命周期方法以依赖注入传入，避免 handler 模块顶层 require electron。
require('./main.history-ipc').registerHistoryIpc({
  backend,
  // 指向成功后：让主窗回到新目录的登录页 + 关掉引导窗 + 成功提示条（提示条由主窗口挂载后读取）。
  // 从登录页/找回密码页切目录时主窗还开着：必须 reload 复用它，不能再 createMainWindow()
  // ——那会造出第二个主窗（旧窗停在旧页面拿旧 token 撞新后端 → 满屏 401）。
  // 从引导页切时主窗还没开，才需要新建。提示条是渲染层主动来取（GET_PENDING_NOTIFICATION），
  // 与「建窗」无关，reload 后照样弹。
  onSwitched: () => {
    pendingMainNotification = { type: 'success', message: '历史目录恢复成功，请使用之前的账号和密码登录' }
    setupRunning = false // 必须先放行 close 拦截（win.on('close') 见 setupRunning），否则引导窗关不掉
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload()
    else createMainWindow()
    if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close()
  },
})

// 工具箱浮窗 / 桌面小组件 IPC（widgets-ready / widget-* / to-widget 等）
// 主窗口引用以 getter 注入，开发用「就绪后再导航」加载器以闭包注入
widget.registerWidgetIpc({
  getMainWindow: () => mainWindow,
  // 主窗口关闭到托盘后，桌面组件点击面板需要重建主窗口
  createMainWindow: () => createMainWindow(),
  loadUrlWithRetry: devLoader ? devLoader.loadUrlWithRetry : undefined,
})

// INP 归因落盘（仅开发模式）：渲染层探针把交互耗时汇总经 'inp-report' 发来，
// 追加写入 <数据目录>/inp.log。打包版既不 require 该模块、也不注册通道。
if (isDev) require('./main.inpLog').registerInpLogIpc()

// 单实例锁：防止手快点多次图标导致同时跑出多个应用实例。
// 第一个实例拿到锁；后续实例 requestSingleInstanceLock 返回 false，直接退出，
// 并把用户注意力拉回到已存在的主窗口。
const gotSingleInstanceLock = app.requestSingleInstanceLock()

// 注意：后端 fork 不能提前到这里（ready 之前）。fork 的 env 需要 DB_MASTER_KEY，而该值来自
// safeStorage 解密的 db-master.key；异步加密器在 ready 之前不可用（isAsyncEncryptionAvailable()
// 要在 ready 之后惰性初始化），提前调用会走进「生成随机新密钥」分支，导致加密库无法打开。
// 因此后端仍在 whenReady 内、建窗之后启动（见下方 app.whenReady 处）。

// 用户又尝试启动一次（重复点击图标/快捷键）时，唤起已存在的主窗口而不是新开
app.on('second-instance', () => {
  // 用户又点了一次图标：有主窗口就唤起，没有（已关闭进托盘）就重建
  tray.destroyTray()
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  } else {
    createMainWindow()
  }
})

// 测试/调试用：仅开发模式且 INP_DEBUG=1 时开启 Chromium 远程调试端口，
// 供 scripts/inp-probe.mjs 通过 CDP 注入 INP 观测器并派发真实输入事件进行交互性能测量。
// 正式包一律不开启：避免他人用环境变量拉起带 CDP 的正式应用。
if (isDev && process.env.INP_DEBUG) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222')
}

// 打包模式用自定义 app:// 安全协议加载前端，避免 file:// 的「不透明 origin」导致
// localStorage 仅会话内生效、每次重启即清空（表现：重新登录 + 设置还原）。
// 标准+安全+supportFetchAPI 使其成为真实持久化的 origin。
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }
])

// 禁用控制台安全警告（仅开发模式）
if (isDev) {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true'
}

// 开发模式加载器（loadUrlWithRetry / devLoadingHtml / pollViteAndNavigate）
// 已迁至 dev-loader.js，行为与内嵌实现完全一致

// 主窗口统一「无边框透明 + 窗外亚克力」：所有主题一致，由渲染层自绘标题栏
// （标题栏显示应用名），避免原生标题栏与侧边栏标题重复。边框类型不再随主题切换。
function createMainWindow() {
  _profMark('【prof】createMainWindow 进入')
  // 主窗口（重）建时移除托盘图标：主窗口已恢复，无需再驻留托盘
  tray.destroyTray()
  // （新窗口）关闭菜单状态复位（allowMainClose / shutdownMenuOpen / mainRendererShutdownReady）
  tray.resetShutdownState()
  mainWindowChrome = 'frameless'
  // webPreferences 提出对象字面量单独计时（仅 dev 打点用；打包版行为与内联写法完全一致）
  // 打包版归因：上面的 _profMark 只在 dev 生效（_profOn = isDev），「建窗」这一段在打包版
  // 一直没拆开过（56→85ms 之间发生了什么没人知道）。补一条 PERF_STARTUP 门控的打点：
  // 只进 stdout，不进启动时间线（不进 LATE_STARTUP_LABELS，避免污染用户可见的耗时明细）。
  const _mkT0 = Date.now()
  const _mkPerf = (name) => {
    if (process.env.PERF_STARTUP !== '1') return
    try { console.log(`[perf] 建窗 ${name} ${Date.now() - _mkT0}ms`) } catch (_) { /* best-effort: 打点失败忽略 */ }
  }
  const _profWpT0 = Date.now()
  // devTools 不在这里写死：交给 buildWebPreferences 按环境决定（生产关闭、开发开启）。
  // 原来硬传 true 会让打包版也留着开发者工具，等于给注入点常备一个执行面板。
  const _webPrefs = buildWebPreferences({ webviewTag: true, ipcRole: ipcAuth.ROLE.MAIN })
  _profMark('【prof】buildWebPreferences 完成', _profWpT0)
  const win = new BrowserWindow({
    // 最小尺寸 1200×600（DIP）是「布局不散」的下限：再窄，顶部工具栏那排按钮会折成
    // 两行、相册的列数也会掉到很窄的档位。
    // 注意单位是 DIP（= CSS 像素），不是物理像素：125% 缩放下 1200 DIP 会渲染成
    // 1500 物理像素宽。布局只认 DIP，所以这里就该写 DIP —— 换个 100% 或 150% 缩放的
    // 屏幕，窗口的物理大小会变，但内容宽度不变，不会出现「这台刚好、那台折行」。
    width: 1280,
    height: 800,
    minWidth: 1200,
    minHeight: 600,
    title: '班集',
    icon: APP_ICON_PATH,
    // 全部主题统一：无边框 + 系统原生背景材质(backgroundMaterial)，用自绘标题栏。
    // 不用 transparent（透明窗口会禁用系统材质）；backgroundMaterial 绘制在窗口背景，
    // 渲染层用半透明元素 + backdrop-filter 磨砂透出。Win11 也据此自动为窗口加圆角。
    frame: false,
    transparent: false,
    backgroundMaterial: 'acrylic',
    // 首屏显示时机：先隐藏，等首帧内容绘制完成（ready-to-show）后再显示，避免窗口先露出一层
    // 空亚克力底。dev 下首帧是内联 loading 页、prod 下是 index.html 的 splash 占位，
    // 二者都是不透明画面，因此窗口出现的那一刻就是「毛玻璃 + 内容」，与引导窗口同一套做法。
    show: false,
    backgroundColor: '#f0f4f8',
    // 渲染进程安全配置见 web-prefs.js（各窗口统一）。后台节流保持默认：
    // 窗口失焦/最小化/被遮挡时暂停后台重绘，降低后台 GPU/CPU 占用。
    webPreferences: _webPrefs,
  })
  _profMark('【prof】BrowserWindow 构造返回')
  _mkPerf('BrowserWindow 构造完成')

  // 立即绑定全局（供 theme-chrome 重建等判断）；内部事件全部用局部 win 引用，
  // 避免重建时旧窗口的 'closed' 事件把 mainWindow 置空，影响到刚创建的新窗口。
  mainWindow = win

  // 登记窗口角色：主窗口是唯一允许业务写操作的窗口（见 ipc-policy.json）。
  // 必须登记，否则主进程侧的发送方校验会把它当「未登记窗口」全部拒绝。
  ipcAuth.registerWindowRole(win, ipcAuth.ROLE.MAIN)
  _mkPerf('窗口角色登记')

  // 所有主题统一（无边框 + 系统材质）：BrowserWindow 构造已带 backgroundMaterial: 'acrylic'，
  // 此处不再重复调 setBackgroundMaterial（省掉启动关键路径上一次 DWM 往返）。
  // 透明度磨砂由渲染层 CSS backdrop-filter 完成。

  if (isDev) {
    // 开发期刷新快捷键：关窗口只是收进托盘，进程和页面都还活着，改完渲染层代码
    // 没有任何入口让它重新加载（应用菜单也没有 reload 项）。这里补 Ctrl+R / F5，
    // 只在 dev 生效，避免正式版被误按。注意：HMR 对 <script setup> 结构变更不一定生效，
    // 有了这个键就不用靠「退出应用重开」来验证 UI 改动。
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const key = String(input.key || '').toLowerCase()
      if (!((input.control && key === 'r') || key === 'f5')) return
      event.preventDefault()
      win.webContents.reload()
    })
    // 第一步：加载本地 inline 页面，窗口立即显示（< 1s）
    backend.setBootStatus('正在启动开发服务器…')
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(devLoader.devLoadingHtml())}`)
    startupTimer.mark('开始加载 loading 页面')
    // loading 页首帧只作计时标记，不阻塞下面的 Vite 轮询
    win.webContents.once('did-finish-load', () => {
      if (win.webContents.getURL().startsWith('data:')) startupTimer.mark('loading 页面加载完成')
    })
    // 第二步：立即开始后台轮询 Vite（不再等 loading 页 did-finish-load 才发起），
    // 就绪后自动跳转。Vite 已在运行时可直接跳转，省下等 loading 页加载的数百毫秒。
    devLoader.pollViteAndNavigate(win)
  } else {
    backend.setBootStatus('正在加载界面…')
    _mkPerf('setBootStatus 完成')
    // B1：页面仍用 app://local 源（origin 隔离不变），/api 由自定义协议代理到后端，
    // 页面与 API 同源 → 不发 CORS 预检。
    win.loadURL('app://local/index.html')
    // 启动归因（默认组）：与渲染进程 preload 的「导航已用」相减 = 渲染进程创建 + 导航排队。
    // 只在锚点定稿前记一次，切主题重建窗口时不再往时间线里补点。
    if (!startupTimer.isFinal()) startupTimer.mark('loadURL 已发起')
    _mkPerf('loadURL 已发起')
  }

  // 监听渲染进程的 [startup] 日志，记录 Vue 挂载等首屏耗时。
  // 开发模式的 Vite 页面在跳转后才生效，此监听同样覆盖。
  // 仅记录「首次加载」：重启前端（webContents.reload）会重新打这些日志，若继续记录，
  // 其 elapsed 以主进程已运行的时长为基准，会把重启前的时间也一并算进启动耗时——故首屏完成后停收。
  let rendererStartupLogged = false
  // 例外：这几条的事件时刻本来就可能晚于 did-finish-load（占位页移除必然晚于它；样式/主题样式/
  // 首页数据也可能在资源加载收尾之后才完成），必须放行才能记录，否则时间线只能看到「占位页移除」
  // 却不知道之前卡在哪一环。每个标签只认第一次，避免 reload 再打一遍把时间线污染成两份。
  // 「路由就绪」同样常晚于 did-finish-load：不在清单里时它会被整条丢弃，于是「路由就绪 → 首页数据就绪」
  // 这段耗时只能靠前后两点反推，看不出路由本身等了多久。
  const LATE_STARTUP_LABELS = [
    '占位页移除', '路由就绪', '样式就绪', '主题样式就绪',
    '首页数据发起', '首页数据就绪', '首页数据失败', '首屏请求汇总',
    '首屏资源计时', '首屏发送开始',
    // 首帧与 App 内外两段挂载：窗口 hidden 时 paint 与 patch 都可能被推到
    // did-finish-load 之后，不放行就只剩「Vue 挂载完成」一个点，拆不开那 14~20ms。
    'first-paint', 'first-contentful-paint', 'App setup 完成', 'App 挂载完成',
    '长任务', '派发后宏任务', '派发后帧',
    '握手开始', '握手完成', '握手失败', '握手请求发出', '握手响应到达',
    // 首屏路由组件（DashboardView）的加载/挂载两条：动态 import 的 chunk 是在
    // did-finish-load 之后才解析的，不在这里就会被当成「重载日志」丢掉，
    // 于是「Vue 挂载 → 首页数据发起」那几十毫秒永远拆不开（2-18 归因）。
    'DashboardView 加载', 'DashboardView 挂载',
    // 首屏导航链路三段（2-18 归因）：安装 → 守卫进入 → 落地页 chunk 求值。
    // 同样晚于 did-finish-load，不放行就一条也看不到。
    '路由安装完成', '路由守卫进入', '落地页 chunk 已求值',
    // 挂载后的宏任务/首帧两条：用来判断「挂载 → 守卫进入」那 40ms 是否为主线程被占。
    '挂载后宏任务', '挂载后首帧',
  ]
  const lateStartupLogged = new Set()
  win.webContents.on('console-message', (event, level, message) => {
    const isSplashDrop = message.startsWith('[startup] 占位页移除')
    // 去掉 '[startup] ' 前缀与尾部 '@<epoch>' 后再比对放行清单
    const labelOfMsg = message.startsWith('[startup] ')
      ? message.slice('[startup] '.length).replace(/ @\d{10,}$/, '')
      : ''
    const lateHit = LATE_STARTUP_LABELS.find((k) => labelOfMsg.startsWith(k)) || ''
    if (rendererStartupLogged && !(lateHit && !lateStartupLogged.has(lateHit))) return
    if (message.startsWith('[startup]')) {
      // 渲染层自报时刻协议：日志尾部带「@<epoch 毫秒>」表示该行由渲染层发出，
      // 数值为事件真实发生时刻（performance.timeOrigin + performance.now()）。
      // 按它打点可剔除 console-message 的跨进程投递延迟；未附数值时退回送达时刻。
      const selfAt = / @(\d{10,})$/.exec(message)
      const at = selfAt ? Number(selfAt[1]) : null
      const label = message.replace('[startup] ', '').replace(/ @\d{10,}$/, '')
      if (lateHit) lateStartupLogged.add(lateHit)
      if (at !== null) startupTimer.markAt(label, at)
      else startupTimer.mark(label)
      // 口径统一（2026-10-31）：占位页移除 = 启动完成，日志与性能面板同一个锚点。
      // 用渲染层自报的 epoch 定稿（不是主进程送达时刻），否则跨进程投递延迟会被算进总耗时。
      // endAt 只在锚点未定稿时生效，因此重复的 reload 日志不会改写已定稿的总耗时。
      if (isSplashDrop) {
        if (at !== null) startupTimer.endAt(at, label)
        else startupTimer.end(label)
      }
    }
  })
  // 非 data: 页面（真正的应用首屏）加载完成 → 首屏日志已收完，之后的重载不再计入启动时间线
  win.webContents.on('did-finish-load', () => {
    if (!win.webContents.getURL().startsWith('data:')) rendererStartupLogged = true
  })

  // 首帧渲染完成后再显示窗口，消除「先露出一层空亚克力（或白屏）再渲染」的启动观感。
  // 兜底：渲染层异常导致 ready-to-show 始终不触发时也先把窗口显示出来（此时已加载的
  // 占位页保证不是空白），避免应用看起来「没启动」。正常情况 ready-to-show 会先到并取消它。
  // 注意：不要改用 dom-ready 提前显示——type="module" 脚本是 defer 的，DOMContentLoaded 会等
  // 入口 bundle 执行完才触发，实测 dom-ready 始终晚于 ready-to-show，提前不了。
  win.__revealTimer = setTimeout(() => revealWindow(win, 'provisional'), 1500)

  // 用局部 win 判断/显示，避免重建时 mainWindow 被旧窗口 closed 置空导致新窗口无法显示。
  win.once('ready-to-show', () => {
    startupTimer.mark('ready-to-show（窗口首次显示）')
    // 只登记候选锚点：启动完成的定稿在「占位页移除」那一刻（见 console-message 的 isSplashDrop）。
    clearTimeout(win.__revealTimer)
    // 显示前再次确认系统亚克力材质（隐藏状态下创建时材质可能尚未生效），
    // 确保窗口出现的那一刻就是「毛玻璃 + 内容」，而不是一层空底色。
    revealWindow(win, 'provisional')
  })

  // 主窗口关闭拦截：点击关闭时不直接关闭，而在窗口中央弹出"怎样关闭"菜单。
  // 覆盖系统 ✕ 与无边框自绘标题栏的关闭按钮（二者最终都触发 close 事件）。
  // 正在整体退出（app.quit）或用户已在菜单里选定关闭主窗口时不拦截。
  win.on('close', (e) => {
    tray.handleMainClose(e, win)
  })

  win.on('closed', () => {
    // 仅当关闭的是当前引用的窗口时才清空，避免重建时旧窗口的 closed 事件误清新窗口
    if (mainWindow === win) {
      mainWindow = null
    }
  })
}

// 小组件窗口（工具箱浮窗 / 桌面小组件）的创建与显隐、相关 IPC
// 已迁至 widget.js（见 widget.js：createWidgetWindow / hideWidgetWindow / showWidgetWindow /
//   createDesktopWidgetWindow / setDesktopEnabled / registerWidgetIpc）

// ========== 后端生命周期 ==========
// 见 backend.js：startBackend / stopBackendProcess / shutdownBackend / setBootStatus /
//   waitForBackendReadySignal / registerBackendIpc（backend-status / boot-status / probe-backend 等）

// 见 perf.js：registerPerfIpc（perf-snapshot / perf-restart-frontend / perf-restart-widget / perf-gc / perf-startup）/ startMemSampling

// 用户点「退出应用」：置退出标志以跳过主窗口「关闭确认菜单」的拦截，直接退出
IPC.on(CH.QUIT_APP, () => {
  app.isQuitting = true
  app.quit()
})

// 输入框原生右键菜单：渲染层只在「可编辑且非只读」的输入框上发请求（见前端 main.js 的全局
// contextmenu 监听）；选中文字、链接、只读框都不弹。文案与项集合在 main.context-menu.js，
// 那里逐项给了中文 label —— 别再改回只有 role，Electron 的默认文案可能落到英文。
IPC.on(CH.SHOW_NATIVE_CONTEXT_MENU, (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  Menu.buildFromTemplate(getContextMenu().buildNativeContextMenu()).popup({ window: win })
})

// AI 助手悬浮图标右键菜单：与工具箱一致，仅提供「本次退出」——
// 本次运行隐藏悬浮图标与浮窗（不持久化，重启恢复），主程序与后端照常运行。
IPC.on(CH.AI_CONTEXT_MENU, (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  const menu = Menu.buildFromTemplate([
    {
      label: '本次退出',
      click: () => {
        if (!win.isDestroyed()) win.webContents.send(CH.FROM_MAIN, { type: 'ai-widget-exit' })
      },
    },
  ])
  menu.popup({ window: win })
})

// ========== 渲染层静态资源（app:// 协议 + 渲染进程代码缓存） ==========
// 见 protocol.js：setupRendererCodeCache / setupAppProtocol

// 「桌面小组件按需创建」与 widgets-ready / desktop-widget-enabled 已迁至 widget.js
// （见 widget.js：scheduleCreateDesktop / setDesktopEnabled / registerWidgetIpc）

// 后端就绪检测（detectBackendReady / readyBuffer）已随后端生命周期迁至 backend.js：
// backend.js 在 startBackend 里自行监听子进程 stdout 并做滚动缓冲 + 子串匹配，此处不再保留副本。

// ========== 版本更新（自建：GitHub Releases + 用户手动安装）==========
// 见 updater.js：registerUpdateIpc（get-app-version / update-check / update-download / update-install）/ checkForUpdate

app.whenReady().then(() => {
  startupTimer.mark('app.whenReady 就绪')

  // 未拿到单实例锁：说明已有另一个实例在运行，本实例直接退出
  if (!gotSingleInstanceLock) {
    app.quit()
    return
  }

  // 数据目录四层（core / content / cache / logs）初始化：主进程在 fork 之前就要写
  // 主密钥与后端日志，目录不存在会导致 ENOENT。纯 mkdir，无迁移、无兼容分支。
  try {
    ensureDataDirs()
  } catch (err) {
    // 数据目录都建不起来时后端 fork 必然失败，原来只写日志、用户只看到「后端连不上」，
    // 根本猜不到根因（V9-F06-02）。启动早期还没有窗口可广播，弹原生错误框说明原因。
    console.error('[main] 数据目录初始化失败:', err?.message || err)
    try {
      dialog.showErrorBox('数据目录初始化失败',
        `无法创建应用数据目录，程序可能无法正常使用。\n原因：${err?.message || err}`)
    } catch (_) { /* best-effort: 无 GUI 环境（如无头测试）弹框失败不影响启动流程 */ }
  }

  // 46 适配：DB 主密钥改走 safeStorage 的异步 API，异步加密器要等 ready 之后才可用。
  // 这里只「发起」不 await：解密与建窗、渲染层加载并行，真正 fork（约 +89ms）时通常已解析完。
  // 不能等 fork 时才发起 —— 那会让 startBackend 完成这个打点早于实际 fork，污染启动基线。
  // 只「发起」不 await：解密与建窗并行，fork 时复用同一个 Promise。
  // 主密钥不可确认时这里会 reject（保护旧库不被新钥匙覆盖）：预热阶段吞掉即可，
  // 真正的 fork 会复用同一个 rejected Promise，由 startBackend 的 catch 落到启动失败态提示用户。
  void getDbMasterKey().catch(() => {}) // best-effort: 预热阶段吞掉，真正 fork 复用同一 rejected Promise 由启动失败态提示

  // ========== 安装后清缓存（--clear-cache）==========
  // 由安装器 [Run] 段单独调用一次，只清累积的 Chromium 缓存后立即退出（不建窗口、不 fork 后端）。
  // 与 --warmup 拆成两个进程，是为了让安装器进度条显示「清理」→「预热」两个独立任务。
  // 清单与设置页「清理 Electron 缓存」共用同一套白名单，只多排除 node-compile-cache：
  // 主进程编译缓存在本文件顶部 enableCompileCache 时就写好了，清了白丢。
  if (process.argv.includes('--clear-cache')) {
    ;(async () => {
      try {
        const { cacheDirPaths, clearCacheDirs } = require('./main.disk-usage')
        const dirs = (await cacheDirPaths(app.getPath('userData')))
          .filter((d) => path.basename(d) !== 'node-compile-cache')
        const { clearedBytes, dirs: clearedDirs } = await clearCacheDirs(dirs)
        console.log(`[clear-cache] 已清理 ${clearedDirs} 个缓存目录（${(clearedBytes / 1048576).toFixed(1)}MB）`)
      } catch (_) { /* best-effort: 清理失败不影响安装结果 */ }
      setTimeout(() => app.exit(0), 3000)
      app.quit()
    })()
    return
  }

  // ========== 安装后预热（--warmup）==========
  // 由安装器在装完文件之后调用一次（见 inno/setup.iss 的 [Run] 段），随后立即退出。
  //
  // 目的不是「建库」（实测空库 warmup 只需 66~115ms，不是瓶颈），而是让
  // Electron 运行时（exe / dll / pak / icudtl）、后端 163 个模块、better-sqlite3 原生模块
  // 全部被读进一遍系统文件缓存 —— 用户首次双击时就不必再付「冷盘 + 杀软首扫」的成本。
  // 实测依据：安装后首次启动后端就绪 8356ms，同一份代码第二次 3190ms、第三次 44ms。
  //
  // 硬约束：不建窗口、不注册托盘/小组件、不走启动计时与启动日志。装完立即点开也不会
  // 与它抢单实例锁（安装器用 waituntilterminated 等它退出）。
  if (process.argv.includes('--warmup')) {
    console.log('[warmup] 进入预热模式：起一次后端后立即退出（不建窗口、不走启动计时）')
    // 关键：预热只暖文件/模块缓存，**不许建 index.db**。后端 fork 继承 process.env，
    // 它会据此跳过 warmup()（ensureIndex 建库）—— 否则新装机器预热完，首次真正启动时
    // looksLikeFirstRun() 见到 index.db 存在就跳过引导向导（#47）。
    process.env.CLASSNEST_INSTALL_WARMUP = '1'
    ;(async () => {
      try {
        backend.startBackend()
        const ok = await backend.waitForBackendReadySignal(20000)
        console.log(`[warmup] 后端就绪=${ok}`)
      } catch (_) { /* best-effort: 预热失败不影响安装结果，也不能让安装器卡住 */ }
      // 预热前端产物：--warmup 不建窗口、不加载页面，所以 student-frontend/dist 仍是冷的。
      // 打包后前端就在 app.asar 里（约 14MB），而 asar 是单个文件、由 Electron 按需解压读取 ——
      // 顺序读一遍整个 asar，等于把前端首屏资源连同主进程代码一起放进系统文件缓存。
      // 不做解析、不遍历内部文件：V8 编译那 20ms 不值得为它在预热阶段拉起渲染进程。
      try {
        const asarPath = path.join(process.resourcesPath, 'app.asar')
        if (fs.existsSync(asarPath)) {
          const fd = fs.openSync(asarPath, 'r')
          const buf = Buffer.allocUnsafe(256 * 1024)
          let pos = 0
          for (;;) {
            const n = fs.readSync(fd, buf, 0, buf.length, pos)
            if (n <= 0) break
            pos += n
          }
          fs.closeSync(fd)
          console.log(`[warmup] 已预热 app.asar（${(pos / 1048576).toFixed(1)}MB）`)
        }
      } catch (_) { /* best-effort: 读不到就跳过：pre-asar 结构或权限问题都不该影响安装 */ }
      try {
        // 必须显式停子进程：app.exit() 直接终止主进程，后端子进程会变成孤儿继续占着端口。
        // 但加 3s 上限 —— 预热超时那条路径下后端可能从未真正起来，等它退出会白等。
        await Promise.race([
          backend.stopBackendProcess(),
          new Promise((r) => setTimeout(r, 3000)),
        ])
      } catch (_) { /* best-effort: 已退出则忽略 */ }
      // 退出必须走 app.quit() 而不是 app.exit()：Node 的编译缓存是异步写进
      // libuv 线程池的，app.exit() 直接终止进程会让它来不及落盘 —— 实测两次
      // --warmup 后 node-compile-cache/ 目录始终是空的，等于白跑一次预热。
      // 另加 3s 兜底 app.exit()，万一 quit 被别的东西阻塞也不让安装器卡住。
      setTimeout(() => app.exit(0), 3000)
      app.quit()
    })()
    return
  }

  try {
    // 渲染进程 V8 代码缓存：必须在首个页面加载前设置，故紧跟 ready 先做。
    setupRendererCodeCache()

    setupAppProtocol()
    startupTimer.mark('协议注册完成')

    // 先建窗口、后 fire 后端：窗口创建位于首屏关键路径上（用户第一眼看到的就是它），
    // 而 fork 有 ~60ms 同步阻塞开销（spawn 子进程）。后端是独立子进程，前端靠 backend-ready
    // 事件 + 退避重试兜底「后端稍晚就绪」，因此调换顺序无副作用。
    // 【实测结论·勿再调换】把 fork 提到建窗之前：前端链整体后移 ~65ms、后端就绪只提前 ~10ms，
    // 「界面可见」反而推迟 ~143ms（1169→1312ms）。故维持本顺序。
    // 【实测结论·勿再尝试】把 fork 放进 worker_thread 以规避这 ~60ms 同步阻塞：dev 测量
    // （--dev --real，BANJI_BACKEND_WORKER 开关）下与直连 fork 无「可分辨」差异——中位
    // 「后端就绪/界面可见」754/1241ms vs 基线 775/1247ms，全都落在 dev 抖动（单次可见耗时
    // 波动高达 ±60~230ms）之内；而代价是一整套 worker 生命周期、IPC 双向转发、按 pid
    // 兜底杀进程的复杂度与「退出时残留后端进程」风险。净收益不可测，已回退。
    // （不能把 fork 提到 ready 之前：DB_MASTER_KEY 依赖 safeStorage，见文件上方说明。）
    // 全新安装（本机无任何账号库）先弹首次引导向导，完成后再进入主界面；
    // 非首启维持原路径——主窗口立即创建，不增加任何串行等待。
    // 引导页出现时机（优先级从高到低）：
    //   FORCE_SETUP=1 → 一定进（打包版也能强制预览）；FORCE_SETUP=0 → 一定不进。
    //   devEntersSetup → 开发模式下的「常进」开关，**默认关**（见下方常量）。
    //   其余情况开发模式与打包版同一口径：按 startupState 三分支——无账号标记进引导，
    //   有标记但数据缺失进恢复画面，两者都满足才直接进主窗口。
    //   为什么默认关：开发机上每启动一次就多一个账号库、还要重走 6 步；连着调引导时把
    //   devEntersSetup 改成 true 最省事，只想临时进一次就用 FORCE_SETUP=1。
    const forceSetup = process.env.FORCE_SETUP === '1'
    const skipSetup = process.env.FORCE_SETUP === '0'
    const devEntersSetup = false

    // 进入正式启动：建窗（启动窗口或主窗口）→ 起后端 → 内存采样。
    // 「启动窗口」= 引导窗口；它同时承担低版本系统提示（plan.warn 为首屏提示画面）。
    const proceedStartup = () => {
      const needWarn = shouldWarnOsVersion()
      const needSetup = !skipSetup && (forceSetup || devEntersSetup || startupState !== 'normal')
      const needRecover = !skipSetup && !forceSetup && !devEntersSetup && startupState === 'recover'
      if (needWarn || needSetup) {
        launchPlan = { warn: needWarn, setup: needSetup, recover: needRecover }
        if (needWarn) startupTimer.mark('命中低版本系统，先显示提示画面')
        createSetupWindow(launchPlan)
        startupTimer.mark('createSetupWindow 完成')
      } else {
        // 主窗口立即创建：它加载的静态前端（app://local/index.html 或 dev 的 Vite）不依赖后端，
        // 登录页/首页骨架无需后端即可渲染，前端通过 axios 响应重试兜底「后端未就绪」的短暂窗口。
        createMainWindow()
        startupTimer.mark('createMainWindow 完成')
      }

      backend.startBackend()
      startupTimer.mark('startBackend 完成')

      // 延迟 IPC 注册：全局推到「界面可见」之后，不再按 CPU 核数分叉。
      // 原本只有 ≤2 核才延后；真机 2 核 VM 的 21 段 A/B 证明整体错峰没有可测收益，
      // 但这 5 个模块的同步 require 在高配机上同样零损失、且能挪出启动关键路径，
      // 故并入全局而不是保留一个「低配模式」。锚点是占位页移除（startupTimer 定稿）。
      // 安全性：这 5 组是 USB / 版本更新 / 文件对话框 / 常用软件 / 性能面板，全是用户交互
      // 或定时触发，晚可用不影响启动。
      // backend-status / backend-failure / widgets-ready 等通道随 backend.registerBackendIpc
      // 与 widget.registerWidgetIpc 在模块顶层注册（见上方），不在这批延后注册里 ——
      // 因此渲染层「占位页移除 → 发 widgets-ready」不会早于这两个通道存在。
      // 最坏情况：占位页因后端失败永不移除时，12s 的 settleProvisional 也会触发 onFinal，
      // 只是这 5 组功能晚可用，不会永久失效。
      startupTimer.onFinal(() => { registerDeferredIpc() })

      // 性能面板内存历史：延后到「占位页移除」之后。
      // 它首次调用会把 main.perf 连同 disk-usage / privateWorkingSet / logRotator / eventloop
      // 五个模块一起读进来，而这一整串只有打开设置页的「性能」面板才用得到 ——
      // 上面那批延迟 IPC 已经把 registerPerfIpc 推到 onFinal，这里必须跟着走，
      // 否则 startMemSampling 又把它拉回关键路径（等于那 5 个模块白拆）。
      // 口径影响：「自启动最高」的起点从 0ms 变成界面可见时刻，少约 300~400ms 早期样本；
      // 事件循环窗口同步晚开始。两者都不参与启动归因（那看 startup.log），可接受。
      // 最坏情况同上一批：12s 兜底也会触发 onFinal，采样最多晚 12s，不会永久失效。
      startupTimer.onFinal(() => { getPerf().startMemSampling() })
    }

    // 低版本提示与首次引导合并到同一个启动窗口：命中任一项即在窗口内按「提示 → 引导」顺序展示，
    // 不再单开提示窗口；都未命中时走原路径——主窗口立即创建，不增加任何串行等待。
    proceedStartup()

    // 版本更新：启动后延迟只做一次「检查」，不主动下载（避开首屏关键路径）。
    // 打包版恒检查；dev 仅当显式配了本地 mock 源（dev:update-mock）时检查，好让启动后的
    // 提示条 / 待办能在 mock 下演示。mock 判定走 resolveUpdateEndpoints().allowLocalMock
    // （只认 dev + 回环 http），普通 dev 不跑 —— 否则开发机每次启动都去打 GitHub。
    if (isPackaged || getUpdater().resolveUpdateEndpoints().allowLocalMock) {
      setTimeout(() => { getUpdater().checkForUpdate() }, 8000)
    }

    // 启动时间线落盘：必须等锚点定稿（占位页移除）之后再写。
    // 原来固定 5s 写盘，但「占位页移除」在后端冷启动时可晚到 5.3s，会被漏掉、日志与性能面板
    // 就成了两个口径；改成定稿后稍等再写。
    // 兜底：12s 仍未定稿（后端失败时渲染层会保留占位页作为失败提示载体，它永不移除），
    // 用已登记的候选时刻（窗口首次显示）收尾——settleProvisional 会触发下面的回调，无需另写落盘。
    startupTimer.onFinal(() => {
      setTimeout(() => {
        // 同步 IO 汇总必须在 report 之前：它是往时间线补一条 mark，
        // 放后面就漏在本次报告之外（saveLog 里那几次同步 IO 不计入，属预期）。
        startupIo.summarize()
        startupTimer.report()
        startupTimer.saveLog()
      }, 800)
    })
    setTimeout(() => {
      if (startupTimer.isFinal()) return
      startupTimer.settleProvisional('超时兜底：占位页未移除')
    }, 12000)

    // U盘自动打开非启动关键路径：延后到主窗口创建后再读配置/开监听，
    // 避免 loadUsbAutoOpenConfig 读盘与 getDriveLetters 同步遍历盘符阻塞主窗口创建。
    setTimeout(() => {
      getUsb().loadUsbAutoOpenConfig()
      if (getUsb().isUsbAutoOpenEnabled()) getUsb().startUsbWatch()
    }, 0)
  } catch (err) {
    console.error('[main] app.whenReady 初始化失败:', err)
  }
}).catch(err => {
  console.error('[main] app.whenReady 未捕获错误:', err)
})

// ========== U盘自动打开 ==========
// 见 usb.js：registerUsbIpc / loadUsbAutoOpenConfig / startUsbWatch

// 后端就绪 / 启动阶段状态查询（backend-status / boot-status）已迁至 backend.js 的 registerBackendIpc

// 在系统默认浏览器打开外链
IPC.handle(CH.OPEN_EXTERNAL, (event, url) => {
  // 白名单判定统一走 path-guard：URL 解析后协议必须是 http/https 且有 host，
  // 比 startsWith('http') 更严（可挡掉 `http://` 之外的畸形串与凭据注入）。
  if (pathGuard.isHttpUrl(url)) {
    return shell.openExternal(url.trim()).catch(() => {}) // best-effort: 外链打不开时无副作用
  }
})

// 右侧网页抽屉 webview 安全护栏 + 刷新快捷键拦截：见 webview-guard.js
// （原内嵌于此处的 isHttpUrl / app.on('web-contents-created') 已整体迁出，行为不变）
webviewGuard.registerWebviewGuard({ getMainWindow: () => mainWindow, isDev })

// ========== 桌面小组件·常用软件 ==========
// 见 apps.js：registerAppsIpc（apps-select-file / apps-launch）

// 工具箱浮窗相关 IPC（widget-resize / widget-move-to / widget-center / widget-fullscreen /
//   widget-set-visible / widget-context-menu / get-session-widget-visible /
//   get-session-widget-visible / desktop-widget-* 等）已迁至 widget.js 的 registerWidgetIpc

// 安全通道主密钥：提供给渲染进程（含工具箱/桌面组件）参与前后端 HKDF 派生态。
IPC.handle(CH.GET_MASTER_KEY, () => getMasterKey())

// 安全通道握手报文桥（2-19）：渲染层只把公钥经 IPC 交过来，主进程直连后端换回
// 后端公钥 + sessionId。私钥与会话密钥始终留在渲染层（详见 main.secure-bridge.js）。
require('./main.secure-bridge').registerSecureBridgeIpc()

// 恢复词等敏感内容：展示期间令窗口排除在屏幕捕获之外（Windows 走 SetWindowDisplayAffinity，
// 截图/录屏得到黑块），关闭或离开设置页时立即恢复。
IPC.handle(CH.SET_CONTENT_PROTECTION, (event, enabled) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return false
  try { win.setContentProtection(!!enabled) } catch (_) { return false }
  return true
})

// 复制敏感文本：写剪贴板，并在 TTL 后「仅当剪贴板仍是这段文本」时清空，
// 不覆盖用户后来复制的内容。默认 60 秒。
IPC.handle(CH.COPY_SENSITIVE_TEXT, contract.safeReject((event, { text, ttlMs } = {}) => {
  if (typeof text !== 'string' || !text) return false
  clipboard.writeText(text)
  const ttl = Math.min(Math.max(Number(ttlMs) || 60000, 1000), 10 * 60 * 1000)
  setTimeout(() => {
    try { if (clipboard.readText() === text) clipboard.clear() } catch (_) { /* best-effort: 读剪贴板失败忽略 */ }
  }, ttl)
  return true
}))

// 见 tray.js：registerTrayIpc（shutdown-action / win-minimize / win-maximize-toggle / win-close）/
// handleMainClose / resetShutdownState / createTray / destroyTray / isTrayAlive / beginCloseWithoutMenu

// ============ 主题 → 窗口边框/亚克力开关 ============
// 主窗口已统一为「无边框透明 + 窗外亚克力」，不再随主题切换边框类型。
// 渲染进程切换主题时上报所需边框类型，此处一律按 frameless 处理（与当前一致），
// 不会触发重建，主题切换只需改 CSS。recreateMainWindow 保留，仅供未来确有
// 切换边框类型的特殊场景复用（重建会重载页面，由渲染层 applyTheme 恢复）。
function recreateMainWindow(mode) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindowChrome === mode) return
  // 记住旧窗口的位置、大小、最大化状态，重建后恢复，避免窗口跳位
  const bounds = mainWindow.getBounds()
  const wasMaximized = mainWindow.isMaximized()
  mainWindow.destroy()
  createMainWindow()
  if (!mainWindow.isDestroyed()) {
    mainWindow.setBounds(bounds)
    if (wasMaximized) mainWindow.maximize()
  }
}

IPC.on(CH.THEME_CHROME, (event, { mode }) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win !== mainWindow) return
  // 统一无边框亚克力：无论渲染层报什么，都不再切换边框类型（mainWindowChrome 恒为 frameless，
  // 传 frameless 会使 recreateMainWindow 直接 return，主题切换因此不再重建窗口）。
  recreateMainWindow('frameless')
})

// 工具箱浮窗的拖动/移动/尺寸/全屏/鼠标穿透，以及 to-widget 转发，
// 全部由 widget.js 的 registerWidgetIpc 注册（见本文件上方 widget.registerWidgetIpc 调用）。

// ========== 文件/文件夹对话框与本地文件读写 ==========
// 见 dialogs.js：registerDialogsIpc（select-folder / open-folder / select-image-file /
// save-background-image / save-file / open-file / screenshot-capture / note-save / get-data-directories）

// ========== 数据库迁移进度窗口 ==========
// 待主窗口展示的提示：迁移时主窗口正在重建，先暂存于此，等新主窗口加载完成主动取走再弹提示条
// 形如 { type: 'success'|'info'|'warning'|'error', message: string }
let pendingMainNotification = null
IPC.handle(CH.GET_PENDING_NOTIFICATION, () => {
  const msg = pendingMainNotification
  pendingMainNotification = null
  return msg || null
})

// 迁移期间关闭所有其它窗口（主窗口/工具箱/桌面组件），只留一个不可关闭的进度窗口，
// 避免用户在迁移进行中操作数据库或强行中断造成数据损坏。
let migrationWindow = null
let migrationRunning = false
let migrationReadyResolve = null
// 进度窗口渲染层是否已挂载：未挂载时无法展示失败原因，失败需直接重开主窗口，避免留下无法关闭的空窗口
let migrationUiReady = false
// 本次迁移的上下文（目标目录等）：失败后由用户在进度窗口上决定是否清理
let migrationContext = null

// 向进度窗口推送消息（窗口不存在/已销毁时静默忽略）
function sendMigration(payload) {
  if (migrationWindow && !migrationWindow.isDestroyed()) {
    try { migrationWindow.webContents.send(CH.FROM_MAIN, payload) } catch (_) {} // best-effort: 迁移窗口销毁中无法接收消息
  }
}

// 创建进度窗口：无边框透明 + 圆角卡片，置顶、不可缩放、迁移期间禁止关闭
function createMigrationWindow() {
  migrationUiReady = false
  const win = new BrowserWindow({
    // 尺寸写死：进行中 / 完成 / 移动失败 三种状态共用同一固定尺寸，窗口不随内容变化、不可缩放
    width: 460,
    height: 280,
    resizable: false,
    frame: false,
    // 与主窗口一致的毛玻璃方案：不用 transparent（透明窗口会禁用系统材质，backdrop-filter 无背景
    // 可模糊 → 卡片整体全透明），改用系统亚克力 + 不透明底色，由渲染层半透明卡片磨砂透出。
    // Win11 会据此自动给窗口加圆角。
    transparent: false,
    backgroundMaterial: 'acrylic',
    backgroundColor: '#f0f4f8',
    alwaysOnTop: true,
    skipTaskbar: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    center: true,
    title: '迁移数据库',
    // 渲染进程安全配置见 web-prefs.js（各窗口统一）
    webPreferences: buildWebPreferences({ ipcRole: ipcAuth.ROLE.MIGRATION }),
  })
  migrationWindow = win
  // 登记窗口角色：迁移窗只允许 migration 类通道（见 ipc-policy.json）
  ipcAuth.registerWindowRole(win, ipcAuth.ROLE.MIGRATION)

  // 系统原生背景材质（亚克力）：与主窗口一致，窗口创建后确认应用一次（系统不支持时自动回退）
  if (process.platform === 'win32') applyBackgroundMaterial(win, 'acrylic')

  // 迁移进行中拦截关闭（系统 ✕ / Alt+F4）；失败后由「返回主界面」按钮放行
  win.on('close', (e) => { if (migrationRunning) e.preventDefault() })
  win.on('closed', () => { if (migrationWindow === win) migrationWindow = null })

  if (isDev) {
    devLoader.loadUrlWithRetry(win, ports.frontendOrigin + '/migration.html')
  } else {
    win.loadURL('app://local/migration.html')
  }
  return win
}

// 等进度窗口渲染层挂载完成，避免首帧进度消息丢失；超时兜底以免阻塞迁移
function waitMigrationReady(timeout = 4000) {
  return new Promise((resolve) => {
    let settled = false
    const done = () => { if (settled) return; settled = true; migrationReadyResolve = null; resolve() }
    migrationReadyResolve = done
    setTimeout(done, timeout)
  })
}

IPC.on(CH.MIGRATION_READY, (event) => {
  if (!migrationWindow || migrationWindow.isDestroyed()) return
  if (event.sender !== migrationWindow.webContents) return
  migrationUiReady = true
  if (typeof migrationReadyResolve === 'function') migrationReadyResolve()
})

// 迁移失败后用户点击「返回主界面」/ 加密转换结束后进度窗口回报结果：
//   - 数据目录搬迁：按用户选择决定是否清理目标目录，再重开主窗口
//   - 数据库加密转换：由进度窗口回报 ok，主进程据此准备提示条后重开主窗口
IPC.on(CH.MIGRATION_DISMISS, async (event, data) => {
  if (!migrationWindow || migrationWindow.isDestroyed()) return
  if (event.sender !== migrationWindow.webContents) return
  const ctx = migrationContext
  if (ctx && ctx.mode === 'crypt') {
    pendingMainNotification = data && data.ok
      ? { type: 'success', message: ctx.encrypt ? '数据库加密已启用' : '数据库加密已关闭' }
      : { type: 'info', message: ctx.encrypt ? '启用加密失败，数据库未发生改动' : '关闭加密失败，数据库未发生改动' }
    reopenAfterMigration()
    return
  }
  // 失败时不再自动清理：默认保留已复制内容，只有用户确认「确定」才清除。
  // 清理改为异步并 await：既保持「先清理、再重开主窗口」的原顺序，
  // 又不会像同步 rmSync 那样在删目录期间把主进程整条堵住。
  if (data && data.clean) await cleanupMigrationTarget()
  reopenAfterMigration()
})

// 清理迁移目标目录：仅清掉本次复制写入的内容（用户选定的既有空目录保留目录本身）
async function cleanupMigrationTarget() {
  const ctx = migrationContext
  if (!ctx) return
  try {
    // rm 带 force:true 时目标不存在也不报错，省掉一次 existsSync 同步探测
    if (ctx.createdTarget) await fsp.rm(ctx.target, { recursive: true, force: true })
    else await getMigration().clearDir(ctx.target)
  } catch (err) {
    console.warn('[main] 清理迁移目标目录失败:', err?.message || err)
  }
}

// 关闭除进度窗口外的全部窗口。必须先建好进度窗口再调用，保证窗口数不为 0，
// 否则会触发 window-all-closed 让应用直接退出。
function closeAllWindowsExceptMigration() {
  if (!migrationWindow || migrationWindow.isDestroyed()) return
  tray.beginCloseWithoutMenu()
  const widgetWindow = widget.getWidgetWindow()
  const desktopWidgetWindow = widget.getDesktopWidgetWindow()
  if (widgetWindow && !widgetWindow.isDestroyed()) widgetWindow.close()
  if (desktopWidgetWindow && !desktopWidgetWindow.isDestroyed()) desktopWidgetWindow.close()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
}

// 迁移结束统一重开主窗口，并关闭进度窗口。
// 工具箱/桌面组件由主窗口渲染层就绪后回报 widgets-ready 自动按设置恢复，无需在此手动创建。
function reopenAfterMigration() {
  if (!mainWindow || mainWindow.isDestroyed()) createMainWindow()
  migrationRunning = false
  migrationContext = null
  if (migrationWindow && !migrationWindow.isDestroyed()) migrationWindow.close()
}

// ========== 低版本系统提示（启动前检测）==========
// Windows 10 1709（build 16299）以下：软件依赖的新版 Chromium 特性可能缺失，运行中易异常/崩溃。
// 命中且用户未勾选「不再提示」时，在启动窗口内先显示一屏与安装器同款的提示画面：
// 点「退出程序」直接退出应用，点「忽略」继续（进入引导或主界面），
// 点「获取最新的 Windows」用默认浏览器打开系统下载页并退出。
// 「不再提示」写入 userData 标记文件（安装器侧写注册表）。
// 注意：Electron 本身在 Win7/8.1 上无法启动，故应用内检测实际只覆盖「能启动但版本偏低」的 Win10。
// 「获取最新的 Windows」指向的系统下载页（用默认浏览器打开）
const WIN_DOWNLOAD_URL = 'https://www.microsoft.com/zh-cn/software-download/windows11'

function osWarningSkipPath() {
  return path.join(app.getPath('userData'), 'os-version-warning-skipped')
}

// 解析系统版本：os.release() 形如 "10.0.19045"（Win10）/ "6.1.7601"（Win7）
function getWindowsBuild() {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(os.release() || '')
  if (!m) return null
  return { major: parseInt(m[1], 10), build: parseInt(m[3], 10) }
}

// 是否需要提示：非 Windows 不提示；Win10 且 build >= 16299（1709）视为达标；
// 低于 Win10 或 Win10 但 build 偏低时提示。「不再提示」标记存在时直接跳过。
function shouldWarnOsVersion() {
  if (FORCE_OS_WARN === 1 || process.env.OS_WARN_FORCE === '1') return true
  if (process.platform !== 'win32') return false
  try { if (fs.existsSync(osWarningSkipPath())) return false } catch (_) {} // best-effort: 跳过标记路径检查失败时按不存在处理
  const v = getWindowsBuild()
  if (!v) return false
  if (v.major > 10) return false
  if (v.major === 10 && v.build >= 16299) return false
  return true
}

// ========== 首次安装引导向导 ==========
// 全新安装（本机无任何有效账号）时先弹出独立的引导窗口，用户完成初始化后才进入正式使用。
// 复用 preload.js 与「无边框 + 系统亚克力」窗口方案，固定尺寸、不可缩放。
let setupWindow = null
let setupRunning = false
// 本次启动窗口要展示的画面计划：warn=先显示低版本提示，setup=提示后继续走首次引导。
// 窗口创建前由 proceedStartup 写入，渲染层通过 launch-plan invoke 取用决定首屏画面。
let launchPlan = { warn: false, setup: false, recover: false }
// 预热进度：引导界面完全加载完成后才后台推进，渲染层可在任意时刻通过 get-setup-warmup 补齐状态
let setupWarmup = { phase: '', detail: '', percent: 0, done: false }
let setupWarmupStarted = false

// 等待后端就绪信号（主进程侧）已迁至 backend.js：backend.waitForBackendReadySignal

// 轮询后端 GET /api/accounts 直到返回 200（或超时）。返回有效账号数组；超时返回 null。
async function waitBackendReady(timeout = 15000) {
  const start = Date.now()
  for (;;) {
    try {
      const res = await fetch(`${ports.backendOrigin}/api/accounts`)
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        return Array.isArray(data.accounts) ? data.accounts : []
      }
    } catch (_) { /* best-effort: 后端尚未就绪，继续重试 */ }
    if (Date.now() - start > timeout) return null
    // 优先等就绪信号：后端一就绪立即重试；信号缺失时退化为 250ms 退避
    await backend.waitForBackendReadySignal(250)
  }
}

// 首启判定已迁到 main.recovery-state.js 的 classifyStartupState（三分支 setup/normal/recover），
// 由模块顶部的 startupState 在加载时同步算好。旧的 setup-incomplete 标记与
// looksLikeFirstRun/detectFirstRun 已移除：标记与数据同位置、移走文件后残留导致假性重置的
// 根因就是它。新口径用「曾经注册过账号」持久标记 + 数据完好快检，两者分离。
// 安装器 setup.iss 里对 setup-incomplete 的引用仅用于「卸载时判断 userData 是否属于班集」，
// 与首启判定无关，保留无副作用（老机器 userData 里可能仍有该文件）。

// 向引导窗口推送预热进度（窗口不存在/已销毁时静默忽略）
function sendSetupWarmup(payload) {
  if (setupWindow && !setupWindow.isDestroyed()) {
    try { setupWindow.webContents.send(CH.FROM_MAIN, payload) } catch (_) {} // best-effort: 引导窗口销毁中无法接收消息
  }
}
function updateWarmup(phase, detail, percent, done = false) {
  setupWarmup = { phase, detail, percent, done }
  sendSetupWarmup({ type: 'setup-warmup', ...setupWarmup })
}

// 预热编排：真实的初始化动作（等后端就绪 + 建数据/缓存/编译缓存目录）。
// 编译缓存的收益在后续启动，因此该步不阻塞用户操作。
async function runSetupWarmup() {
  if (setupWarmupStarted) return
  setupWarmupStarted = true
  updateWarmup('启动服务', '正在启动本地服务', 15)
  const accounts = await waitBackendReady()
  if (accounts === null) {
    updateWarmup('启动服务', '本地服务启动较慢，可先继续', 15, false)
    return
  }
  updateWarmup('初始化数据目录', '正在准备数据目录', 55)
  try {
    fs.mkdirSync(resolveDataDir(), { recursive: true })
    fs.mkdirSync(resolveThumbsDir(), { recursive: true })
  } catch (_) { /* best-effort: 目录创建失败不阻塞引导 */ }
  await new Promise((r) => setTimeout(r, 60))
  updateWarmup('准备编译缓存', '正在预热模块编译缓存', 85)
  try { fs.mkdirSync(resolveCompileCacheDir(), { recursive: true }) } catch (_) {} // best-effort: 编译缓存目录建不起来时降级为不缓存
  await new Promise((r) => setTimeout(r, 60))
  updateWarmup('完成', '优化已自动完成~', 100, true)
}

// 显示窗口（主窗口 / 引导窗口共用）：显示前再次确认系统亚克力材质（隐藏状态下创建时材质
// 可能尚未生效），确保窗口出现的那一刻就是「毛玻璃 + 内容」，而不是一层空底色。
//
// 启动锚点口径（2026-10-31 统一为「占位页移除」，日志与性能面板同一口径）：
//   - 主窗口走 anchor='provisional'：只登记「窗口首次显示」为候选。窗口出来了但还盖着占位页，
//     用户看到的是占位页消失、首屏绘制完成那一刻；两者实测差 369~461ms（后端快时），
//     后端冷启动时可达 2~4.5 秒。真正的定稿由渲染层「占位页移除」日志触发（见 console-message）。
//   - 引导窗口 / 低版本提示走默认 'final'：它们没有占位页这一层，且必须保持
//     「用户在引导页停留不计入启动耗时」的既有语义（否则后续主窗口的占位页移除会把停留时长算进去）。
function revealWindow(win, anchor = 'final') {
  if (!win || win.isDestroyed()) return
  if (process.platform === 'win32') applyBackgroundMaterial(win, 'acrylic')
  win.show()
  if (anchor === 'provisional') startupTimer.endProvisional('窗口首次显示')
  else startupTimer.end('窗口首次显示')
}

// 创建引导窗口：固定尺寸、无边框、系统亚克力，引导期间禁止关闭。
// 该窗口同时承担「低版本系统提示」：plan.warn 为真时首屏显示提示画面，用户点「忽略」后
// 再切到欢迎/引导（plan.setup）或直接进主窗口。单一窗口、单一页面，复用同一套卡片样式。
function createSetupWindow(plan = launchPlan) {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.focus()
    return setupWindow
  }
  launchPlan = { warn: !!plan.warn, setup: !!plan.setup, recover: !!plan.recover }
  const win = new BrowserWindow({
    width: 800,
    height: 540,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    // 与主窗口一致的毛玻璃方案：不用 transparent，改用系统亚克力 + 不透明底色，
    // 由渲染层半透明卡片磨砂透出（Win11 会据此自动给窗口加圆角）。
    transparent: false,
    backgroundMaterial: 'acrylic',
    backgroundColor: '#f0f4f8',
    center: true,
    // 首屏显示时机：dev 下先隐藏，等渲染层挂载完成（setup-ready）后再显示，避免先露出空的亚克力底；
    // prod 下静态文件加载极快，直接显示（占位页是纯内联 HTML/CSS，不依赖 JS），窗口"秒出画面"。
    show: !isDev,
    title: '班集',
    icon: APP_ICON_PATH,
    // 渲染进程安全配置见 web-prefs.js（各窗口统一）
    webPreferences: buildWebPreferences({ ipcRole: ipcAuth.ROLE.SETUP }),
  })
  setupWindow = win
  // 登记窗口角色：引导窗只允许 setup 类通道（见 ipc-policy.json）
  ipcAuth.registerWindowRole(win, ipcAuth.ROLE.SETUP)
  setupRunning = true
  // 兜底（仅 dev：窗口初始隐藏）：渲染层异常/过慢时也先把窗口显示出来，
  // 此时 setup.html 的占位保证不是空白。正常情况下 setup-ready 会先到并取消此定时器。
  if (isDev) win.__revealTimer = setTimeout(() => revealWindow(win), 1500)

  // 引导未完成前禁止关闭（系统 ✕ / Alt+F4）
  win.on('close', (e) => { if (setupRunning) e.preventDefault() })
  win.on('closed', () => {
    clearTimeout(win.__revealTimer)
    if (setupWindow === win) setupWindow = null
  })

  // 启动计时点：dev 下先记 loading 页、跳转后记真实页面；prod 下直接记引导页面首帧
  win.webContents.on('did-finish-load', () => {
    const u = win.webContents.getURL()
    startupTimer.mark(u.startsWith('data:') ? '引导窗口 loading 页完成' : '引导页面加载完成')
  })

  if (isDev) {
    // 与主窗口一致：先渲染本地 inline loading 页（窗口立即出画面，不再白屏），
    // Vite 就绪后立即跳转到 setup.html；引导窗口不开 DevTools。
    // 与主窗口共用同一份 loading 模板（标题同为「班集」），
    // 灰色副标题由 boot-status 实时驱动，不出现两种不同的加载画面
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(devLoader.devLoadingHtml())}`)
    // 直接探测 setup.html：命中即跳转，等待期间 Vite 已顺带编译好该页面
    devLoader.loadUrlWithRetry(win, ports.frontendOrigin + '/setup.html')
  } else {
    // B1：引导窗口同样保持 app://local，/api 由协议代理，origin 隔离不变。
    win.loadURL('app://local/setup.html')
  }

  // 预热不在此处启动：等引导界面完全加载完成（setup-ready）后再后台进行
  return win
}

IPC.on(CH.SETUP_READY, (event) => {
  if (!setupWindow || setupWindow.isDestroyed()) return
  if (event.sender !== setupWindow.webContents) return
  // 引导界面已挂载：dev 下此刻显示窗口（毛玻璃与引导界面同时出现）；prod 下窗口本就已显示
  clearTimeout(setupWindow.__revealTimer)
  startupTimer.mark('引导界面挂载完成')
  // 引导窗口的显示时刻即启动锚点（revealWindow 内定死）；用户在引导页的停留不计入启动耗时。
  revealWindow(setupWindow)
  // 界面完全加载完成后，再让出一次事件循环，随后才在后台开始预热（不与首帧显示抢资源）。
  // 纯低版本提示（plan.setup 为假）没有引导流程，无需预热。
  if (launchPlan.setup) setTimeout(() => { runSetupWarmup() }, 0)
})

// 渲染层首屏画面：读取本次启动计划（是否先显示低版本提示 / 是否走引导）
IPC.handle(CH.LAUNCH_PLAN, (event) => {
  if (setupWindow && !setupWindow.isDestroyed() && event.sender !== setupWindow.webContents) {
    return { warn: false, setup: false }
  }
  return launchPlan
})

// 低版本提示「忽略」：按勾选记录「不再提示」。
// 若本次还需走引导（plan.setup），主进程不动窗口，由渲染层自行从提示画面切到欢迎画面；
// 若只是提示（warn-only），提示画面即最后一屏——直接进主窗口并关闭启动窗口。
IPC.on(CH.LAUNCH_SKIP_WARN, (event, payload) => {
  if (!setupWindow || setupWindow.isDestroyed()) return
  if (event.sender !== setupWindow.webContents) return
  if (payload && payload.remember) {
    try { fs.writeFileSync(osWarningSkipPath(), '1') } catch (_) { /* best-effort: 标记失败不影响启动 */ }
  }
  if (!launchPlan.setup) {
    setupRunning = false
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow()
    if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close()
  }
})

// 低版本提示「获取最新的 Windows」：用默认浏览器打开系统下载页，随后退出班集
IPC.on(CH.LAUNCH_OPEN_DOWNLOAD, (event) => {
  if (!setupWindow || setupWindow.isDestroyed()) return
  if (event.sender !== setupWindow.webContents) return
  shell.openExternal(WIN_DOWNLOAD_URL).catch(() => { /* best-effort: 打不开浏览器时静默忽略，不影响退出 */ })
  app.isQuitting = true
  app.quit()
})

// 引导完成：关闭引导窗口并创建主窗口（token 已写入同源 localStorage，主窗口据此直达首页）
IPC.on(CH.SETUP_COMPLETE, (event) => {
  if (!setupWindow || setupWindow.isDestroyed()) return
  if (event.sender !== setupWindow.webContents) return
  setupRunning = false
  // 账号建成：写「曾经注册过」持久标记。这是三分支判定的唯一权威来源，
  // 之后即使数据目录被移走，也能凭它判成 recover 而不是全新安装。
  require('./main.recovery-state').markAccountCreated(app.getPath('userData'))
  pendingMainNotification = { type: 'success', message: '初始化完成，欢迎使用' }
  if (!mainWindow || mainWindow.isDestroyed()) createMainWindow()
  if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close()
})

// 备份恢复成功：主窗口登录页走 /api/account/restore-zip-offline 成功后回报。
// 全新安装（无 account-ever-created 标记）时用户可能直接从引导页进来做恢复，
// 恢复成功后必须补写标记，否则下次启动仍判成 setup、反复弹引导。
// 只写标记：恢复路径里主窗口已存在（登录页不在引导窗内），不碰窗口生命周期。
// 标记函数是 best-effort 的，写失败不阻塞恢复；sender 取主窗口，避免任意窗口伪造。
IPC.on(CH.RESTORE_MARK_CREATED, (event) => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (event.sender !== mainWindow.webContents) return
  require('./main.recovery-state').markAccountCreated(app.getPath('userData'))
})

// 引导期关闭：用户点右上角关闭按钮（欢迎页与各步骤页均可）。完全退出应用——
// 放行引导窗口 close 拦截后 app.quit()，由 before-quit / window-all-closed 一并停掉后端子进程；
// 不写「引导完成」标记（标记在 createSetupWindow 时已写下），因此下次启动仍会重新进入引导，
// 绝不直接进入主窗口。
IPC.on(CH.SETUP_QUIT, (event) => {
  if (!setupWindow || setupWindow.isDestroyed()) return
  if (event.sender !== setupWindow.webContents) return
  setupRunning = false
  app.isQuitting = true
  app.quit()
})

// 供晚挂载的渲染层补齐预热状态
IPC.handle(CH.GET_SETUP_WARMUP, () => setupWarmup)

// 引导期「储存设置」：只写入唯一的数据根目录。首次建库前直接写配置；
// 若引导中已建库（数据目录已存在），复用安全搬迁流程移动文件，随后重启后端让新目录生效。
// 相册缩略图与 AI 技能固定为根下的 album-thumbs / ai-skills 子目录，不再单独选择。
IPC.handle(CH.SET_INITIAL_DATA_DIR, contract.safeReject(async (event, payload) => {
  const p = payload || {}
  // 引导期同样来自渲染层：沿用与设置页一致的目录校验，拒绝相对路径/盘符根/系统保护目录
  const safeData = p.dataDir ? pathGuard.resolveSafeWriteDir(p.dataDir) : null
  if (safeData && safeData.error) throw new Error(safeData.error)
  const currentData = resolveDataDir()
  let dataDir = null
  if (safeData) {
    const t = safeData.path
    if (t.toLowerCase() !== currentData.toLowerCase()) dataDir = t
  }
  if (!dataDir) {
    return { ok: true, dataDir: currentData, thumbsDir: resolveThumbsDir(), changed: false }
  }

  // 防循环：不允许把数据目录迁到它自身内部
  const rel = path.relative(currentData, dataDir)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error('新目录不能位于当前数据目录内部')
  }
  if (await pathExists(resolveIndexPath())) {
    // 已建库：复用安全搬迁流程（预检非空 → 校验 → 复制 → 复检 → 写配置 → 删旧目录）
    if (await pathExists(dataDir) && (await fsp.readdir(dataDir)).length > 0) {
      throw new Error('目标目录非空，请选择空目录')
    }
    if (!(await pathExists(dataDir))) await fsp.mkdir(dataDir, { recursive: true })
    await getMigration().migrateDataDir(currentData, dataDir, sendMigration) // 内部已停止后端并写配置
  } else {
    // 尚未建库：直接创建目录并写配置，无需搬迁
    await fsp.mkdir(dataDir, { recursive: true })
    saveAppConfig({ dataDir })
  }

  // 重启后端让新目录生效（token 由同一 SECURE_MASTER 签发，重启后仍有效）
  await backend.stopBackendProcess()
  backend.startBackend()
  return { ok: true, dataDir: resolveDataDir(), thumbsDir: resolveThumbsDir(), changed: true }
}))

// ========== 数据目录搬迁：带进度的校验 + 复制 ==========
// 搬迁引擎（路径清单/哈希校验/复制/复检/写配置）已迁至 migration.js：
//   migration.migrateDataDir / buildInventory / listFilesRecursive / sha256FileAsync /
//   copyFileAsync / globalHashOf / clearDir / createProgressReporter

// 停止后端子进程（stopBackendProcess）已迁至 backend.js：backend.stopBackendProcess

// 变更「数据库目录」：关闭全部其它窗口并弹出独立的迁移进度窗口，在其中完成
//   预检（有效班主任库/无再读写）→ 校验源文件 → 复制（字节进度）→ 复检（失败单拷 + 全局哈希）→ 写配置；
// 只有前面全部通过才切配置、删旧目录。配置写入失败会中止并保留旧目录，绝不产生「数据在新目录、
// 配置却指向已删除旧目录」的错位状态。
IPC.handle(CH.SET_DATA_DIR, contract.safeReject(async (event, dir) => {
  if (migrationRunning) throw new Error('已有数据库迁移正在进行，请稍候')
  // 目录来自渲染层：只接受绝对路径，拒绝盘符根与系统保护目录（Windows/System32/安装目录等）
  const safe = pathGuard.resolveSafeWriteDir(dir)
  if (safe.error) throw new Error(safe.error)
  const target = safe.path
  const oldDir = resolveDataDir()
  if (!target || target.toLowerCase() === oldDir.toLowerCase()) {
    return { ok: true, dataDir: oldDir, changed: false }
  }
  // 防循环：不允许把数据目录迁到它自身内部
  const rel = path.relative(oldDir, target)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error('新目录不能位于当前数据目录内部')
  }
  // 目标目录须为空（不存在则创建）；在开窗、停后端之前先快速失败
  let createdTarget = false
  if (await pathExists(target)) {
    if ((await fsp.readdir(target)).length > 0) throw new Error('目标目录非空，请选择空目录')
  } else {
    await fsp.mkdir(target, { recursive: true })
    createdTarget = true
  }
  // 预检：当前目录必须是有效的班主任数据库（登记表 + 主密钥），否则不进入迁移流程
  if (!(await pathExists(oldDir))) throw new Error('当前数据目录不存在')
  if (!(await pathExists(resolveIndexPath()))) throw new Error('当前数据目录缺少 core/index.db，无法确认数据库有效')
  if (!(await pathExists(resolveDbMasterKeyPath()))) throw new Error('当前数据目录缺少 core/db-master.key，无法确认数据库有效')

  migrationRunning = true
  migrationContext = { target, createdTarget, oldDir }
  // 先建好进度窗口，再关闭其它窗口：保证窗口数不为 0，避免触发 window-all-closed 退出应用
  createMigrationWindow()
  await waitMigrationReady()
  closeAllWindowsExceptMigration()

  try {
    const { oldDirRemoved } = await getMigration().migrateDataDir(oldDir, target, sendMigration)
    // 成功：配置已切到新目录 → 重启后端（读取新 DATA_DIR）→ 重开主窗口并弹出成功提示条
    sendMigration({ type: 'migration-done' })
    await new Promise((r) => setTimeout(r, 700))
    pendingMainNotification = { type: 'success', message: '数据库移动成功' }
    backend.startBackend()
    reopenAfterMigration()
    return { ok: true, dataDir: target, changed: true, oldDirRemoved }
  } catch (err) {
    console.error('[main] 数据目录搬迁失败:', err?.message || err)
    // 失败：旧目录与旧配置原样保留；新目录不再自动清理，交由用户在进度窗口确认后手动清除
    // 搬迁过程已停掉后端（migrateDataDir 内），这里必须把它重新拉起，否则用户返回主界面后
    // 前端将一直连不上后端。后端仍存活（失败发生在停后端之前）时不重复 fork 第二个进程。
    if (!backend.getBackendProcess()) backend.startBackend()
    // 失败提示条：用「提示」而非「错误」，语义为「搬迁未生效、数据安全」；用户关掉进度窗口后新主窗口展示
    pendingMainNotification = { type: 'info', message: '数据库移动失败，原数据库未发生改动' }
    sendMigration({ type: 'migration-error', message: err?.message || String(err), target })
    // 进度窗口渲染层未挂载（无法询问用户）时，直接重开主窗口，保留已复制内容待手动清理
    if (!migrationUiReady) reopenAfterMigration()
    throw new Error(err?.message || String(err))
  }
}))

// 变更「数据库加密方式」：复用数据目录迁移那套流程——关闭全部其它窗口、只留独立进度窗口，
// 完成后自动重开主窗口并经提示条反馈结果。实际转换由后端的 NDJSON 流接口执行
// （只有后端加载 SQLCipher 原生模块，且 rekey 是同步阻塞操作），进度窗口渲染层承接进度并回报结果。
//
// 注意：这条 IPC 目前**前端无调用方** —— 后端 POST /api/account/db-encryption 与迁移窗的 crypt 模式
// 都已就绪，但设置页没有「数据库加密切换」的入口（只有账号级安全等级，走另一条路）。
// 所以它是「能力已备好、入口未接」而不是死代码：**保留通道 + 授权给主窗口**，
// 将来补一个设置项即可直接用；真要删，得连后端接口与迁移窗的 crypt 分支一起删。
// 审查 v4 · B01-01 把这条记为死通道，与代码事实不符，已在台账更正。
IPC.handle(CH.SET_DB_ENCRYPTION, contract.safeReject(async (event, payload) => {
  if (migrationRunning) throw new Error('已有数据库任务正在进行，请稍候')
  const encrypt = !!(payload && payload.encrypt)
  // 先取当前登录令牌交给进度窗口调用后端接口：接口只从 JWT 取 slug，绝不接受客户端传入 slug
  let token = null
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      token = await mainWindow.webContents.executeJavaScript('localStorage.getItem("token")', true)
    }
  } catch (_) { token = null }
  if (!token) throw new Error('登录状态已失效，请重新登录后再试')

  migrationRunning = true
  migrationContext = { mode: 'crypt', encrypt }
  // 先建好进度窗口，再关闭其它窗口：保证窗口数不为 0，避免触发 window-all-closed 退出应用
  createMigrationWindow()
  await waitMigrationReady()
  if (!migrationUiReady) {
    // 进度窗口渲染层未就绪：无法执行转换，直接放弃并恢复（此时其它窗口尚未关闭）
    migrationRunning = false
    migrationContext = null
    if (migrationWindow && !migrationWindow.isDestroyed()) migrationWindow.close()
    throw new Error('进度窗口加载失败，请重试')
  }
  closeAllWindowsExceptMigration()
  // 通知进度窗口开始转换（携带目标状态与登录令牌），其完成后经 migration-dismiss 回报结果
  sendMigration({ type: 'crypt-start', encrypt, token })
  return { ok: true, started: true, encrypt }
}))

// 「缩略图缓存目录」「AI 技能目录」两个独立设置通道已移除：
// 数据目录统一为单一根，两者固定为 <dataDir>/album-thumbs 与 <dataDir>/ai-skills，
// 由 resolveThumbsDir / resolveSkillsDir 派生，随根目录一起搬迁，不再有独立路径可改。
// 旧 app-config.json 里的 thumbsDir / skillsDir 由 main.config.js 首次读取时一次性收敛。

// 图片/文件对话框、截屏、注释保存：见 dialogs.js（registerDialogsIpc）

app.isQuitting = false

// 应用退出收尾（shutdownBackend：置退出标志 + 杀后端 + 关闭日志流）已迁至 backend.js

app.on('window-all-closed', () => {
  // 托盘图标存在（主窗口关闭后进入后台运行）：保持进程与后端存活，
  // 由用户从托盘「打开主窗口」或「完全退出」决定后续。
  if (tray.isTrayAlive()) return
  backend.shutdownBackend()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    tray.destroyTray()
    createMainWindow()
    // 工具箱浮窗 / 桌面小组件不在此处直接创建：窗口归属 widget.js，
    // 新主窗口的渲染层挂载后会回报 widgets-ready，由 widget.js 按「是否启用」统一按需建窗
    // （与托盘「打开主窗口」路径一致，避免绕过会话级开关凭空拉起一个隐藏的浮窗渲染进程）。
  }
})

app.on('before-quit', () => {
  tray.destroyTray()
  backend.shutdownBackend()
})
