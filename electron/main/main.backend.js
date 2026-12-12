// =========================================================================
// backend.js —— 后端子进程的全生命周期管理
//
// 汇总主进程里与「后端 fork 子进程」相关的一切：
//   - 后端日志文件（userData/data/backend.log）
//   - 启动/停止（开发用系统 node、打包用 Electron 内置 Node 纯 Node 模式）
//   - 启动阶段状态（boot-status）与就绪检测（backend-ready）
//   - 启动失败兜底看门狗（backend-failed）
//   - 运行期心跳 + 假死判定 + 重连（backend-reconnecting）
//   - 即时健康探测（probe-backend）与各查询通道（backend-status / boot-status）
//
// 依赖注入：所有渲染窗口引用由 main.js 通过 registerBackendIpc 注入（getter 闭包，
// 调用时取当前值），用于向窗口广播启动状态/就绪/失败/重连事件。
//
// 与 perf.js 的耦合：后端内存自报 / GC 的一次性等待者归 perf.js 所有，本模块的
// onBackendMessage 把 mem-report / gc-report 转发给 perf.handleBackendMemReport / GcReport。
// 这条依赖**必须惰性取**（见下方 getPerf）：perf.js 会连带 disk-usage / eventloop /
// privateWorkingSet 一串模块，而这两条消息只可能在性能面板采样期间出现。顶层 require
// 等于把这一串重新拉回启动关键路径，让 main.js 的 lazyModule('./main.perf') 白做。
// =========================================================================

const { app } = require('electron')
const { CH, IPC } = require('./channels')
const path = require('path')
// 启动单飞守卫（纯 Promise，自身不 require electron，可单独单测）
const { createSingleFlight } = require('./main.single-flight')
const fs = require('fs')
const { rotateIfNeeded } = require('./main.logRotator')
const { atomicWriteFileSync } = require('./main.atomic-write')
const startupTimer = require('./main.startup-timer')
// 用到再取：mem-report / gc-report 都在「性能面板已开始采样」之后才会出现，
// 首次调用时再加载，不占启动关键路径（热盘实测：混在启动序列里增量约 2ms，单独加载约 8ms）。
let _perf = null
const getPerf = () => {
  if (!_perf) _perf = require('./main.perf')
  return _perf
}
const { getMasterKey, resolveDataDir, resolveLogsDir, getDbMasterKey, resolveCompileCacheDir, resolveRuntimePortPath } = require('./main.config')
const { sweepStaleWriteProbes } = require('./main.write-probe')
// 失败原因归一化（纯函数，不 require electron，可单测）
const { normalizeBackendFail, classifyFatalBackendOutput } = require('./main.backend-fail')
const { sweepExportTmp } = require('../../student-backend/services/exportCleanup')
const ports = require('../../config/ports.cjs')
const contract = require('./main.ipc-contract')

const { isDev, aiDevPromptEnv } = require('./main.env')

// 【启动剖析打点·仅开发模式】只在 dev 生效，打包版是空操作（不写控制台也不写时间线）
const _profMark = (name) => { if (isDev) startupTimer.mark(name) }

// 窗口引用出口：由 registerBackendIpc 注入（均为 getter，调用时取当前值）
let getMainWindow = () => null
let getWidgetWindow = () => null
let getDesktopWidgetWindow = () => null
let getMigrationWindow = () => null
let getSetupWindow = () => null

// 当前后端子进程句柄
let backendProcess = null
// 后端就绪状态：由后端子进程的 backend-ready 上报置位；供两种场景使用——
// 1) 就绪瞬间向所有已存在的渲染窗口广播；2) 晚于就绪才加载的窗口用 backend-status 查询兜住竞态
let backendReady = false
// 主进程侧的「等后端就绪」等待者：就绪上报到来时统一唤醒（见 waitForBackendReadySignal）
const backendReadyWaiters = new Set()
// 启动失败兜底：后端长时间起不来（看门狗超时）或自动重启用尽后置位，
// 向所有窗口广播 from-main{type:'backend-failed'}，由启动占位页给出「重启后端 / 退出应用」。
let backendFailed = false
let backendFailTimer = null
// 看门狗时长：SIM_BACKEND_FAIL 为测试开关（故意让后端起不来），用短超时便于快速看到失败提示
const BACKEND_FAIL_TIMEOUT = process.env.SIM_BACKEND_FAIL ? 3000 : 30000

// 最近一次「后端起不来」的原因，只保留白名单字段 { kind, message, at }（见 main.backend-fail.js）。
// 失败页据此显示「怎么了 / 该怎么处理」，不再只有一句「启动失败」。
// 每次 startBackend 复位：一次启动尝试对应一条原因，避免把上一轮的陈年错误当成这一轮的。
let lastBackendFailReason = null

// stderr 致命标记 → 给人看的一行原因。主进程不写 UI 文案（措辞在渲染层），
// 但这句会进「复制诊断信息」，所以必须说清是哪一类，不能一律写成主密钥。
const FatalKindMessages = {
  master_key_unavailable: '后端进程报告主密钥缺失或不可用',
  // classifyFatalBackendOutput 会把「[fatal] 索引库…失败」按文本细分成下面三类。
  // 漏一个就会落到调用点的 `|| '后端进程报告致命错误'`，失败页详情又变成看不出所以然。
  db_too_new: '后端进程报告：数据来自更新版本的程序',
  migration_schema_mismatch: '后端进程报告：数据结构与程序对不上',
  migration_failed: '后端进程报告数据库结构升级失败',
}

/** 记一条失败原因（只保留第一条有效原因时抛出的那条，后来的只补 message 不覆盖 kind）。 */
function noteBackendFail(code, message) {
  const next = normalizeBackendFail({ code, message })
  if (!next) return
  // 已经有具体原因（ENOENT / EADDRINUSE）时，后续的「退出码 1」「超时」不再覆盖：
  // 那些是结果不是原因，覆盖会把真正可解释的信息冲掉。
  if (lastBackendFailReason && lastBackendFailReason.kind !== 'unknown') {
    // 唯一例外：backend_exit 只是「起来就退了」的结果，不是原因。stderr 的 data 事件
    // 与 exit 的先后顺序不保证（进程快速退出时 stderr buffer 可能晚于 exit flush），
    // 若结果先到，必须让真因（尤其主密钥缺失）覆盖它，否则失败页又退回通用文案（V12.1-43）。
    if (lastBackendFailReason.kind !== 'backend_exit' || next.kind === 'unknown') return
  }
  lastBackendFailReason = next
}

/** 对外暴露的原因（附日志路径，便于用户复制给开发者）。失败态之外返回 null。 */
function getBackendFailReason() {
  if (!backendFailed && !lastBackendFailReason) return null
  const base = lastBackendFailReason || { kind: 'unknown', message: '', at: new Date().toISOString() }
  return { ...base, logPath: getBackendLogPath() }
}

// 后端日志文件：位于用户数据目录，用于持久化记录后端启动/崩溃原因，方便排查无需再抓终端
let backendLogStream = null
// 建流是异步的（1-1）：建好之前产生的日志先入队，按顺序补写，不丢行也不阻塞启动。
let backendLogOpening = null
const backendLogQueue = []
// 运行期巡检定时器（体积兜底），unref 不拖住进程退出
let backendLogRotateTimer = null

/**
 * 清掉历史遗留的写探针空文件（`.write-probe-<pid>`）。
 *
 * 写探针只用来验证「数据目录可写」，正常路径随即 rmSync 删掉；但强杀、断电、蓝屏时进程
 * 走不到删除那一步，就会在数据目录留下 0 字节文件，之后没有任何入口会清它（V9-E01-02）。
 * 实现抽在 main.write-probe.js：那段逻辑只依赖 fs/path，抽出来才能被单测真跑
 * （本文件顶层 require('electron')，测试加载不了）。
 */

function getBackendLogPath() {
  // v2 布局：日志统一进 <数据根>/logs/，随数据目录一起搬迁
  return path.join(resolveLogsDir(), 'backend.log')
}

// 后端日志的建流/截断全部异步（1-1）。旧实现在 startBackend 的关键路径上同步做
// statSync / readFileSync(≤1MB) / writeFileSync / appendFileSync，冷启动时这段阻塞
// 直接压在 fork 之前。现在改成 fs.promises，且截断只读尾部（句柄定点读，不整份进内存）。
function ensureBackendLogStream() {
  if (backendLogStream) return Promise.resolve()
  if (backendLogOpening) return backendLogOpening
  backendLogOpening = (async () => {
    const logPath = getBackendLogPath()
    try {
      await fs.promises.mkdir(path.dirname(logPath), { recursive: true })
      // 体积兜底：后端每次启动都追加一段、运行期还继续写，不设上限会无限增长。
      // 超过 2MB 只保留最近 1MB（最新一次启动一定在末尾）。截断在流打开之前完成，
      // 避免与写入交错；首次启动没有文件时 rotateIfNeeded 静默返回 false。
      await rotateIfNeeded(logPath, { maxBytes: 2 * 1024 * 1024, keepBytes: 1024 * 1024 })
      backendLogStream = fs.createWriteStream(logPath, { flags: 'a' })
      backendLogStream.on('error', (err) => console.error('[main] 后端日志写入失败:', err.message))
      backendLogStream.write(`\n===== Electron 启动后端 @ ${new Date().toISOString()} =====\n`)
      flushBackendLogQueue()
    } catch (err) {
      console.error('[main] 无法创建后端日志文件:', err.message)
      backendLogStream = null
      backendLogQueue.length = 0
    }
  })().finally(() => { backendLogOpening = null })
  return backendLogOpening
}

function flushBackendLogQueue() {
  if (!backendLogStream) return
  while (backendLogQueue.length) backendLogStream.write(backendLogQueue.shift())
}

function backendLog(text) {
  if (backendLogStream) {
    backendLogStream.write(text)
  } else {
    // 建流窗口内的日志先入队；上限 200 条，异常情况下也不无限堆积
    if (backendLogQueue.length < 200) backendLogQueue.push(text)
    ensureBackendLogStream()
  }
  process.stdout.write(`[backend] ${text}`)
}

// 运行期低频巡检：长时间不重启的会话里 backend.log 也可能涨过 2MB（旧实现只在启动时查一次）。
// 5 分钟看一次，超限则先关流再截断再重开 —— 顺序不能反，边写边读会把尾部读乱。
function startBackendLogRotateCheck() {
  if (backendLogRotateTimer) return
  backendLogRotateTimer = setInterval(() => { rotateBackendLogIfNeeded() }, 5 * 60 * 1000)
  if (backendLogRotateTimer.unref) backendLogRotateTimer.unref()
}

async function rotateBackendLogIfNeeded() {
  if (!backendLogStream) return
  try {
    const logPath = getBackendLogPath()
    const st = await fs.promises.stat(logPath)
    if (st.size <= 2 * 1024 * 1024) return
    const old = backendLogStream
    backendLogStream = null
    await new Promise((resolve) => old.end(resolve))
    await rotateIfNeeded(logPath, { maxBytes: 2 * 1024 * 1024, keepBytes: 1024 * 1024 })
    await ensureBackendLogStream()
  } catch (_) { /* best-effort: 巡检失败不影响后端 */ }
}

let backendRestartCount = 0
let backendRestartTimer = null

// ===== 运行期心跳（检测「假死」）=====
// 后端可能「假死」：进程还在，但事件循环被同步操作（如 better-sqlite3 慢查询/锁等待）卡住，
// 既不退出也不响应。exit 事件不会触发，只能靠主进程主动探测。
// 每 30s 发一次 ping，单次等待 pong 上限 4s，连续 2 次无响应（约 1 分钟）才判定异常 ——
// 给合法长任务留足余量，避免误判后重启进程打断写库。
// 安全余量 = 间隔 × 次数，两个旋钮可互换：这里取「低频 + 少次」，误杀窗口约 1 分钟。
// 代价是纯周期检测最坏要等 ~1 分钟，所以另有「请求失败触发即时探测」兜住体验（见 probe-backend）。
const HEARTBEAT_INTERVAL = 30000
const HEARTBEAT_TIMEOUT = 4000
const HEARTBEAT_FAIL_LIMIT = 2
// 运行期崩溃测试开关（SIM_BACKEND_CRASH，默认关闭）：
//   once — 后端就绪 N 秒后杀掉它，重连的实例正常 → 验证「提示条 → 自动恢复」
//   dead — 同上，但此后重连实例的就绪上报一律忽略 → 验证「5 次失败 → 全屏失败页」
const SIM_BACKEND_CRASH = process.env.SIM_BACKEND_CRASH || ''
const SIM_BACKEND_CRASH_MS = Number(process.env.SIM_BACKEND_CRASH_MS) || 5000
let simCrashFired = false
// 运行期异常后最多重连 5 次，仍失败则复用「启动失败」页面（重启后端 / 退出应用）
const RECONNECT_MAX = 5
// dead 模式下必然等不到就绪，缩短单次等待让测试更快走到全屏
const RECONNECT_READY_TIMEOUT = SIM_BACKEND_CRASH === 'dead' ? 3000 : 10000
let heartbeatTimer = null
let heartbeatAwaitTimer = null
let heartbeatPending = false
let heartbeatFailStreak = 0
let heartbeatRunning = false
let reconnecting = false
// 一次性即时探测（probe-backend）的状态：与周期性心跳互不干扰
let probeWaiter = null
let probing = false
// 性能面板：后端内存自报 / GC 的一次性等待者已迁至 perf.js（memWaiter / gcWaiter）

// 后端就绪检测：仅用于 stdout 分片匹配 + 日志，不再作为建窗信号
// （主窗口在 whenReady 后立即创建，与后端并行启动）
let readyBuffer = ''
// 后端 stderr 致命输出缓冲：分片同样要滚动拼接。后端进程在 require 阶段抛主密钥
// 缺失时 fork catch 拿不到（错误在子进程），只有 stderr 这行能带出真因（V12.1-43）。
let fatalErrBuffer = ''

// 项目根目录（含 node_modules 里的 electron 等）：本模块位于 electron/main/，向上两级
const appRootDir = path.join(__dirname, '..', '..')

// 启动期历史残留清扫：以「占位页移除（首屏可见）」为锚点，而不是固定等 4 秒。
//   · 占位页移除 = startupTimer 的 final 锚点，此时启动关键路径已结束；
//   · 再等 8 秒，避开首屏数据请求、桌面小组件建窗与启动后的首批交互；
//   · 冷启动后端慢时，不会出现「用户还盯着占位页、主进程已经在扫盘」；
//   · 热启动后端快时，也不会过早和首屏抢 IO。
// 清扫内容：数据根目录下上一轮强杀/断电遗留的 `.write-probe-<pid>`（0 字节），
// 以及系统临时目录里超过 2 小时的 `export_<时间戳>_<pid>.zip`。
// 注意：数据目录的 mkdir 与「写一个探针再删」仍留在 fork 前（那是可写性前置检查，
// 失败必须尽早报「数据目录不可写」），这里只挪走「扫历史残留」。
const CLEANUP_DELAY_AFTER_VISIBLE = 8000
let deferredCleanupScheduled = false
let deferredCleanupTimer = null

function scheduleDeferredCleanup(dataDir) {
  if (deferredCleanupScheduled) return
  deferredCleanupScheduled = true
  // onFinal 在锚点已定稿时会立即执行；后端重启等晚到场景同样能得到一次清扫。
  startupTimer.onFinal(() => {
    deferredCleanupTimer = setTimeout(() => {
      deferredCleanupTimer = null
      if (app.isQuitting) return
      try { sweepStaleWriteProbes(dataDir) } catch (_) { /* best-effort: 清扫失败不影响运行 */ }
      try { sweepExportTmp() } catch (_) { /* best-effort: 清扫失败不影响运行 */ }
    }, CLEANUP_DELAY_AFTER_VISIBLE)
    if (deferredCleanupTimer.unref) deferredCleanupTimer.unref()
  })
}

function getBackendPaths() {
  const backendDir = isDev
    ? path.join(appRootDir, 'student-backend')
    : path.join(process.resourcesPath, 'app.asar.unpacked', 'student-backend')
  // v6 · 2-17：生产优先用单文件 bundle（student-backend/build.bundle.mjs 产出）。
  // 它把 160+ 个模块合成 1 个文件，启动期文件读取/编译次数大幅减少；缺失时回退源码，
  // 保证「没跑打包脚本」时仍能正常启动。
  const bundledPath = path.join(backendDir, 'app.bundle.js')
  const backendPath = !isDev && fs.existsSync(bundledPath) ? bundledPath : path.join(backendDir, 'app.js')
  return { backendDir, backendPath }
}

// 开发模式子进程：使用系统 node（child_process.fork）。开发环境本就安装 Node，
// 用它启动稳定、可打印「服务器已启动」，也避免 Electron 内置 Node 在开发机上
// 的 crashpad 进程级崩溃。
// 打包模式子进程：child_process.fork + execPath=electron.exe + ELECTRON_RUN_AS_NODE=1，
// 以 Electron 内置 Node 的纯 Node 模式运行后端，目标机无需安装 Node.js，
// 实现免依赖分发（原生模块已通过 @electron/rebuild 针对 Electron ABI 重编译）。
// 2-21：后端子进程启动空档拆段（仅 PERF_STARTUP=1）。
// 主进程的「后端就绪」只覆盖 fork→listen 一整段，中间是黑盒：这里补「fork 发起」与
// 子进程 `spawn` 事件两戳，配合后端 app.js 的「入口 @epoch / 监听成功 @epoch」拆成：
//   fork→spawn（进程创建） / spawn→入口（Electron-as-Node 引导 + bundle 加载） / 入口→listen（后端自身）。
// 默认零开销（开关不开时一个 Date.now() 都不取）。
const _bootPerfOn = () => process.env.PERF_STARTUP === '1'
function _bootMark(stage, forkAt) {
  if (!_bootPerfOn()) return
  try {
    const now = Date.now()
    console.log(`[boot] ${stage} @${now}${forkAt ? `（fork→${stage} ${now - forkAt}ms）` : ''}`)
  } catch (_) { /* best-effort: 打点失败静默 */ }
}
function _markSpawned(child, forkAt) {
  if (!_bootPerfOn() || !child || typeof child.once !== 'function') return
  child.once('spawn', () => _bootMark('子进程 spawn', forkAt))
}

async function compileBackendProcess() {
  _profMark('【prof】compileBackendProcess 进入')
  // 46 适配：主密钥来自 safeStorage 的异步 API。ready 时已由 main.js 发起预热（与建窗并行），
  // 这里通常只等一个已 resolve 的 Promise；即便预热还没完成，也会复用同一个单飞 Promise，
  // 不会解析出第二把钥匙。dev / 打包两条 fork 分支共用这一份值。
  const dbKey = await getDbMasterKey()
  const { backendDir, backendPath } = getBackendPaths()
  // 目录模型：只注入唯一的数据根目录 dataDir。缩略图与技能文件固定为它的子目录，
  // 由后端从 DATA_DIR 派生（见 dbManager.base.js / dbManager.skills.js），不再单独传路径。
  const dataDir = resolveDataDir()
  // 启动前置预检：mkdir 成功不代表能写（只读目录、断开的网盘、权限受限时都可能通过）。
  // 这里建一个探针文件再删，失败时抛出带路径与原因的中文错误，
  // 让启动失败页直接告诉用户「数据目录不可写」，而不是笼统的「后端启动失败」（N4-04）。
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    const probe = path.join(dataDir, `.write-probe-${process.pid}`)
    fs.writeFileSync(probe, '')
    fs.rmSync(probe, { force: true })
  } catch (err) {
    throw new Error(`数据目录不可写：${dataDir}\n请检查该路径是否存在、所在磁盘/网盘是否可用，或换一个有写权限的位置。（${err.message}）`)
  }
  // 历史写探针残留的清扫挪到启动后 4 秒（见上方 scheduleDeferredCleanup）。
  scheduleDeferredCleanup(dataDir)
  // 后端进程的 V8 编译缓存。为什么必须用环境变量而不是 enableCompileCache()：
  // 那是进程级 API，fork 出来的子进程不会继承主进程的设置（main.js 里那份只管主进程自己），
  // 所以后端一直没享受到，每次启动都要重新解析 163 个模块的源码（实测约 150ms）。
  // NODE_COMPILE_CACHE 由 Node 在启动时自己读，子进程一进来就生效；缓存按文件路径分片，
  // 与主进程共用同一目录是安全的。Electron 44 内置 Node v24 支持（实测返回 <dir>/v24.22.0-x64-<hash>）。
  // 这是目前唯一「跨重启也有效」的启动优化：装在装的目录里，重启后字节码还在。
  const compileCacheDir = resolveCompileCacheDir()
  try { fs.mkdirSync(compileCacheDir, { recursive: true }) } catch (_) { /* best-effort: 建不出目录就退回不缓存，不影响启动 */ }
  _profMark('【prof】后端路径/目录准备完成')

  // 统一的输出/退出处理
  const onData = (chunk) => {
    backendLog(chunk)
    detectBackendReady(chunk)
  }
  const onErrData = (chunk) => {
    backendLog(`[err] ${chunk}`)
    process.stderr.write(`[backend:err] ${chunk}`)
    // 后端进程自身的致命输出回喂分类：这类错误发生在子进程 require 阶段，
    // 主进程 fork catch 收不到，只能在 stderr 里认（V12.1-43）。分片用滚动缓冲拼接。
    fatalErrBuffer += String(chunk)
    if (fatalErrBuffer.length > 4096) fatalErrBuffer = fatalErrBuffer.slice(-4096)
    const fatalKind = classifyFatalBackendOutput(fatalErrBuffer)
    // message 必须随 kind 走：写死一句「主密钥缺失」会把结构升级失败讲成别的事，
    // 而失败页的标题就是按 kind 取的、hint 又按 message 补充 —— 两处对不上就是在误导用户。
    if (fatalKind) noteBackendFail(fatalKind, FatalKindMessages[fatalKind] || '后端进程报告致命错误')
  }
  const onProcessorError = (err) => {
    const msg = `后端启动失败(error): ${err?.message || err}\n`
    backendLog(`[fatal] ${msg}`)
    console.error('[main]', msg)
    // 「Channel closed」不是启动失败原因，而是进程已退出后仍往断开的 IPC 写的副作用
    // （2026-12 排查过：真因在它前一行）。记进失败页会把 ENOENT 这类真原因盖掉。
    const text = String(err?.message || '')
    if (err?.code === 'ERR_IPC_CHANNEL_CLOSED' || /Channel closed/i.test(text)) return
    noteBackendFail(err?.code, text)
  }
  const onExit = (code, signal) => {
    const msg = `后端进程退出，码: ${code}, signal: ${signal} @ ${new Date().toISOString()}\n`
    backendLog(`[exit] ${msg}`)
    console.log(`[main] ${msg}`)
    // 启动阶段非零退出（没起来就退了）也算一种原因；被信号杀掉通常是主动 stop，不记。
    // 主动重启会在随后的 startBackend 里复位，不会残留到失败页。
    if (!backendReady && !app.isQuitting && typeof code === 'number' && code !== 0) {
      noteBackendFail('backend_exit', `进程退出，码 ${code}`)
    }
  }
  const onDisconnect = () => {
    const msg = `后端进程已断开连接 @ ${new Date().toISOString()}\n`
    backendLog(`[disconnect] ${msg}`)
    console.log(`[main] ${msg}`)
  }

  if (isDev) {
    // 开发模式：托管系统 node。注意：Electron 主进程中 child_process.fork 默认
    // execPath 是 process.execPath（electron.exe），会导致子进程用 Electron 内置
    // Node 运行后端并崩溃。必须显式指定系统 node 的可执行文件路径。
    // 用异步 exec 探测系统 node（而非 execFileSync 同步阻塞主线程），
    // 让后端 fork 与 createMainWindow 的初始化真正并行推进。
    const { fork, execFile } = require('child_process')
    const spawnDev = (execPath) => {
      _profMark('【prof】fork(dev) 调用前')
      const forkAt = _bootPerfOn() ? Date.now() : 0
      _bootMark('fork 发起（dev）')
      const child = fork(backendPath, [], {
        cwd: backendDir,
        execPath,
        // 性能面板：让后端进程也暴露 global.gc，用于「回收」按钮
        execArgv: ['--expose-gc'],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: {
          ...process.env,
          DATA_DIR: dataDir,
          // bundle 后所有模块共用一个 __dirname，后端根目录必须由主进程显式注入
          BACKEND_ROOT: backendDir,
          NODE_COMPILE_CACHE: compileCacheDir,
          SECURE_MASTER: getMasterKey(),
          DB_MASTER_KEY: dbKey,
          // 产品版本：打包后后端读不到 package.json，MCP 的 serverInfo 只能靠这里注入
          APP_VERSION: app.getVersion(),
          ...aiDevPromptEnv(),
        },
      })
      backendProcess = child
      _markSpawned(child, forkAt)
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onErrData)
      child.on('error', onProcessorError)
      child.on('exit', onExit)
      child.on('exit', scheduleBackendRestart)
      child.on('disconnect', onDisconnect)
      child.on('message', onBackendMessage)
      _profMark('【prof】fork(dev) 返回')
    }
    if (process.env.NODE_EXEC_PATH) {
      spawnDev(process.env.NODE_EXEC_PATH)
      return
    }
    // 探测结果缓存到 userData：避免每次 dev 启动都先 spawn 一个 node 去问自己的路径
    //（约 0.3–1s）。缓存的路径失效（node 被卸载/移动）时自动回退到重新探测。
    const nodePathCache = path.join(app.getPath('userData'), 'dev-node-path.txt')
    try {
      const cached = fs.readFileSync(nodePathCache, 'utf8').trim()
      if (cached && fs.existsSync(cached)) {
        console.log('[main] 复用缓存的 node 路径:', cached)
        spawnDev(cached)
        return
      }
    } catch (_) { /* best-effort: 无缓存，走探测 */ }
    execFile('node', ['-p', 'process.execPath'], { encoding: 'utf8' }, (err, out) => {
      const execPath = err ? 'node' : out.trim()
      if (!err) {
        try { fs.writeFileSync(nodePathCache, execPath) } catch (_) { /* best-effort: 写缓存失败不影响启动 */ }
      }
      spawnDev(execPath)
    })
    return
  }

  // 打包模式：用 Electron 内置 Node 以「纯 Node 模式」运行后端。
  // 关键：execPath 指向 process.execPath（electron.exe）+ ELECTRON_RUN_AS_NODE=1，
  // 让子进程以纯 Node.js 运行时启动，不连接 Electron crashpad，也不初始化界面，
  // 因此不会出现 utilityProcess 在 Windows 上的「not connected」进程级崩溃。
  // 原生模块已针对 Electron ABI 重编译（@electron/rebuild），目标机无需安装 Node.js。
  const { fork } = require('child_process')
  const forkAt = _bootPerfOn() ? Date.now() : 0
  _bootMark('fork 发起')
  backendProcess = fork(backendPath, [], {
    cwd: backendDir,
    execPath: process.execPath,
    // 性能面板：让后端进程也暴露 global.gc，用于「回收」按钮
    execArgv: ['--expose-gc'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      // 后端子进程只认 PORT；端口口径来自 config/ports.cjs，主进程与子进程不会各读一套
      PORT: String(ports.backendPort),
      ELECTRON_RUN_AS_NODE: '1',
      // bundle 后所有模块共用一个 __dirname，后端根目录必须由主进程显式注入
      BACKEND_ROOT: backendDir,
      NODE_COMPILE_CACHE: compileCacheDir,
      SECURE_MASTER: getMasterKey(),
      DB_MASTER_KEY: dbKey,
      // 产品版本：打包后后端读不到 package.json，MCP 的 serverInfo 只能靠这里注入
      APP_VERSION: app.getVersion(),
      ...aiDevPromptEnv(),
    },
  })

  backendProcess.stdout?.on('data', onData)
  _markSpawned(backendProcess, forkAt)
  backendProcess.stderr?.on('data', onErrData)
  backendProcess.on('error', onProcessorError)
  backendProcess.on('exit', onExit)
  backendProcess.on('exit', scheduleBackendRestart)
  backendProcess.on('disconnect', onDisconnect)
  backendProcess.on('message', onBackendMessage)
}

// 启动后端（**单飞**）：在途期间的重复调用复用同一个启动任务。
//
// 为什么必须单飞：这个函数是 fire-and-forget（10 处调用点），而真正 fork 的
// compileBackendProcess 是 async（fork 前要 await 主密钥）。两处近似同时的调用
// （用户连点「重启后端」、或重启定时器与 IPC 同时触发）会在 await 那段各跑一遍，
// fork 出两个后端抢同一端口 → EADDRINUSE → 启动卡死/白屏。
// createSingleFlight 保证任务体的**同步副作用**（置 backendReady、广播）仍在调用当场发生。
const startBackend = createSingleFlight(async () => {
  try {
    // 一次启动尝试 = 一条原因：先清掉上一轮，再让本次的真实错误写进来
    lastBackendFailReason = null
    // 重启保护：仅当应用仍在运行时才重启，且限制最多 10 次，避免无限崩溃循环刷屏
    if (backendRestartCount >= 10) {
      const msg = `后端在启动阶段连续崩溃 ${backendRestartCount} 次，已停止自动重启。请查看日志：${getBackendLogPath()}\n`
      backendLog(`[fatal] ${msg}`)
      console.error(`[main] ${msg}`)
      noteBackendFail('crash_loop', `连续崩溃 ${backendRestartCount} 次`)
      // 自动重启用尽：直接进入失败态，让用户能手动重试或退出，而不是静默卡在加载页
      markBackendFailed()
      return
    }

    ensureBackendLogStream()
    startBackendLogRotateCheck()
    backendLog(`[main] 正在启动后端 (第 ${backendRestartCount + 1} 次)...\n`)

    // 每次 fork 前复位就绪标记：重启期间前端应重新等待新的 backend-ready
    backendReady = false
    // 同步告知渲染层「就绪已失效」，避免前端缓存的 ready 一直为 true 而跳过等待
    broadcast({ type: 'backend-resetting' })
    setBootStatus('正在启动本地服务…')
    armBackendFailWatchdog()
    await compileBackendProcess()
  } catch (err) {
    // 调用点都是 fire-and-forget：这里必须兜住，否则变成 unhandled rejection；
    // 统一落到失败态，让用户看到「启动失败 + 可重试」而不是卡在加载页。
    console.error('[main] 后端 fork 失败:', err?.message || err)
    // 主密钥解不开/缺失：重试后端无用。传异常类名作主判据（CODE_KIND_MAP），
    // message 只作文本兜底；其他错误仍按文本规则分类（V12.1-42）。
    noteBackendFail(String(err?.name || ''), String(err?.message || ''))
    markBackendFailed()
  }
})

// 向所有已存在的渲染窗口广播 from-main 事件
function broadcast(payload) {
  const wins = [getMainWindow(), getWidgetWindow(), getDesktopWidgetWindow(), getMigrationWindow(), getSetupWindow()]
  for (const w of wins) {
    try { if (w && !w.isDestroyed()) w.webContents.send(CH.FROM_MAIN, payload) } catch (_) { /* best-effort: 目标窗口已销毁时无法接收消息，跳过该窗口 */ }
  }
}

// 启动阶段状态：加载页（inline loading 页 / setup.html 占位）的灰色副标题实时显示
// 「程序正在干嘛」。渲染层订阅 from-main 的 boot-status 事件，也可用 boot-status 查询兜住
// 「页面先加载、状态后更新」的竞态。文案只在变化时广播。
let bootStatusText = ''
function setBootStatus(text) {
  if (!text || text === bootStatusText) return
  bootStatusText = text
  broadcast({ type: 'boot-status', text })
}

function getBootStatusText() {
  return bootStatusText
}

// 端口发现文件：MCP 转发器是 Claude Desktop 拉起的独立进程，读不到本进程内存，
// 只能靠这个文件跟随真实端口。每次后端就绪都重写（幂等）—— 首次创建、顺延后更新、
// 用户手动删掉都能自愈；写入失败只记日志，不能让启动路径挂掉。
function writeRuntimePortFile(port) {
  if (!Number.isInteger(port)) return
  try {
    const file = resolveRuntimePortPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const origin = ports.originFor(port)
    // 原子写：外部 MCP 转发器随时可能读这个文件，不能让它读到半截 JSON（E02-01）
    atomicWriteFileSync(file, JSON.stringify({
      port,
      origin,
      mcpUrl: `${origin}/mcp`,
      pid: process.pid,
      updatedAt: new Date().toISOString(),
    }, null, 2) + '\n')
  } catch (err) {
    backendLog(`[main] 写运行时端口文件失败：${err && err.message}\n`)
  }
}

// 后端子进程消息：心跳应答（pong）与就绪上报（backend-ready）。
// 就绪后广播给所有已存在的渲染窗口（广播 + backend-status 查询两者并存：广播覆盖
// 「窗口先存在」，查询覆盖「窗口后加载」）
function onBackendMessage(msg) {
  if (!msg) return
  // 心跳应答：清掉等待计时并复位连续失败计数
  if (msg.type === 'pong') {
    // 只认当前子进程的应答：进程替换的窗口里，旧进程残留的 pong 会清新进程的
    // 等待定时器，让心跳看起来「还活着」（E01-09）。没有 pid 的老后端消息保守放行。
    if (msg.pid && backendProcess && msg.pid !== backendProcess.pid) return
    heartbeatPending = false
    heartbeatFailStreak = 0
    clearTimeout(heartbeatAwaitTimer)
    heartbeatAwaitTimer = null
    // 同时唤醒可能正在等待的即时探测
    if (probeWaiter) probeWaiter(true)
    return
  }
  // 性能面板：唤醒后端内存自报等待者
  if (msg.type === 'mem-report') {
    getPerf().handleBackendMemReport(msg.mem || null)
    return
  }
  // 性能面板：唤醒后端 GC 等待者
  if (msg.type === 'gc-report') {
    getPerf().handleBackendGcReport(!!msg.ok)
    return
  }
  if (msg.type !== 'backend-ready') return
  // 端口对齐：后端遇到 EADDRINUSE 会向后顺延，实际端口只能以这里回报的为准。
  // 放在测试开关之前 —— 即使模拟启动失败，也让 CSP / 媒体地址对准真实端口，
  // 否则「后端能起但前端拿不到图」这种假故障会污染模拟结果。
  if (Number.isInteger(msg.port)) {
    // 即使端口没变也写一次：首次创建、文件被删后自愈都靠这句（幂等覆盖）。
    writeRuntimePortFile(msg.port)
    if (msg.port !== ports.backendPort) {
      const from = ports.backendPort
      if (ports.setBackendPort(msg.port)) {
        backendLog(`[main] 首选端口 ${from} 被占用，后端已顺延到 ${msg.port}\n`)
        // 广播给已存在的窗口：CSP 与 app:// 代理在下次请求时自己读新值，
        // 渲染层的媒体基址要跟着换，否则相册/背景图整批 404。
        broadcast({ type: 'backend-origin', origin: ports.backendOrigin })
      }
    }
  }
  // 测试开关：SIM_BACKEND_FAIL 下故意忽略就绪上报，模拟「后端一直起不来」，用于验证失败提示
  if (process.env.SIM_BACKEND_FAIL) return
  // dead 模式：首次崩溃之后，重连实例的就绪上报全部忽略 → 重连必然超时失败 → 走满 5 次进全屏
  if (SIM_BACKEND_CRASH === 'dead' && simCrashFired) return
  backendReady = true
  // 已成功启动过：累计的重启计数清零，避免长生命周期里累计到上限后不再自动恢复
  backendRestartCount = 0
  clearBackendFailure()
  setBootStatus('本地服务已就绪')
  startHeartbeat()
  if (SIM_BACKEND_CRASH) armSimCrash()
  // 唤醒主进程侧「等后端就绪」的等待者（引导页的 detectFirstRun / runSetupWarmup 等）
  for (const fn of [...backendReadyWaiters]) fn()
  broadcast({ type: 'backend-ready' })
}

// 后端子进程退出（非主动停止）→ 走与心跳异常相同的重连流程。
// 用一个短延迟把退出与重连解耦，避免同一个 exit 触发多次重连。
// 绑定发生在「实际 fork 成立后」（见 compileBackendProcess 内两种 fork 分支），
// 兼容开发模式下「异步探测 system node 后才 fork」的场景。
function scheduleBackendRestart() {
  clearTimeout(backendRestartTimer)
  backendRestartTimer = setTimeout(() => {
    if (app.isQuitting || reconnecting) return
    backendProcess = null
    handleBackendDown('后端进程意外退出')
  }, 1500)
}

// ===== 启动失败兜底 =====
// 场景一：后端进程不退出但始终起不来（如端口被占，后端自身在无限重试）→ 靠看门狗超时判定。
// 场景二：后端反复崩溃、自动重启次数用尽（见 startBackend）→ 直接判定。
// 判定后广播 backend-failed，启动占位页显示「重启后端 / 退出应用」；后端恢复时广播 failed:false。
function broadcastBackendFailed(failed, reason = null) {
  broadcast({ type: 'backend-failed', failed, reason })
}

function markBackendFailed() {
  if (backendFailed) return
  backendFailed = true
  clearTimeout(backendFailTimer)
  backendFailTimer = null
  backendLog('[main] 后端启动失败（超时或自动重启用尽），已提示用户重试或退出\n')
  const reason = getBackendFailReason()
  // 原因同时写一条日志：失败页只有用户看得到，日志要能对上「页面显示的那句话」
  backendLog(`[main] 失败原因: ${reason.kind}${reason.message ? ` — ${reason.message}` : ''}\n`)
  setBootStatus('本地服务启动失败')
  broadcastBackendFailed(true, reason)
}

function clearBackendFailure() {
  clearTimeout(backendFailTimer)
  backendFailTimer = null
  lastBackendFailReason = null
  if (!backendFailed) return
  backendFailed = false
  broadcastBackendFailed(false)
}

function armBackendFailWatchdog() {
  clearTimeout(backendFailTimer)
  backendFailTimer = setTimeout(() => {
    if (app.isQuitting || backendReady) return
    // 超时是「结果」：只有在没有更具体原因（ENOENT / 端口占用）时才用它兜底
    noteBackendFail('startup_timeout', '')
    markBackendFailed()
  }, BACKEND_FAIL_TIMEOUT)
}

// ===== 运行期心跳 + 重连 =====
// 探测：每 HEARTBEAT_INTERVAL 发一次 ping，单次等待 HEARTBEAT_TIMEOUT；
// 连续 HEARTBEAT_FAIL_LIMIT 次超时判定后端异常（假死），进入重连流程。
function startHeartbeat() {
  if (heartbeatRunning) return
  heartbeatRunning = true
  heartbeatFailStreak = 0
  heartbeatPending = false
  clearInterval(heartbeatTimer)
  clearTimeout(heartbeatAwaitTimer)
  heartbeatTimer = setInterval(heartbeatTick, HEARTBEAT_INTERVAL)
}

function stopHeartbeat() {
  heartbeatRunning = false
  heartbeatPending = false
  heartbeatFailStreak = 0
  clearInterval(heartbeatTimer)
  clearTimeout(heartbeatAwaitTimer)
  heartbeatTimer = null
  heartbeatAwaitTimer = null
}

function heartbeatTick() {
  if (app.isQuitting || reconnecting || heartbeatPending) return
  const proc = backendProcess
  if (!proc) return
  heartbeatPending = true
  try {
    proc.send({ type: 'ping', t: Date.now() })
  } catch (_) {
    heartbeatPending = false
    return
  }
  clearTimeout(heartbeatAwaitTimer)
  heartbeatAwaitTimer = setTimeout(() => {
    if (app.isQuitting || reconnecting || !heartbeatPending) return
    heartbeatPending = false
    // 进程已被替换（主动重启 / 迁移中停后端 / 已崩走重连），本次超时不计入
    if (proc !== backendProcess) return
    heartbeatFailStreak += 1
    backendLog(`[main] 后端心跳超时（第 ${heartbeatFailStreak}/${HEARTBEAT_FAIL_LIMIT} 次）\n`)
    if (heartbeatFailStreak >= HEARTBEAT_FAIL_LIMIT) handleBackendDown('后端无响应（疑似假死）')
  }, HEARTBEAT_TIMEOUT)
}

// 运行期崩溃测试：就绪后 N 秒杀掉后端进程，模拟「跑着跑着后端崩了」，
// 用来验证心跳/重连/全屏失败页整条链路。仅在设置 SIM_BACKEND_CRASH 时生效。
function armSimCrash() {
  if (simCrashFired) return
  simCrashFired = true
  backendLog(`[main] SIM_BACKEND_CRASH=${SIM_BACKEND_CRASH}：${SIM_BACKEND_CRASH_MS}ms 后杀掉后端\n`)
  setTimeout(() => {
    if (app.isQuitting) return
    const proc = backendProcess
    if (!proc) return
    backendLog('[main] SIM：模拟后端崩溃\n')
    killBackendTree(proc) // 模拟真崩溃要连孙进程一起没，否则残留的 worker 会被当成"后端还活着"
  }, SIM_BACKEND_CRASH_MS)
}

// 广播运行期重连状态：渲染层据此显示「后端异常，正在重新连接（n/5）」，恢复后隐藏
function broadcastBackendReconnecting(active, attempt) {
  broadcast({ type: 'backend-reconnecting', active, attempt, max: RECONNECT_MAX })
}

// 后端异常（假死或意外退出）统一入口：最多重连 RECONNECT_MAX 次，每次 fork 后等就绪信号，
// 任一次成功即恢复心跳并广播解除提示；全部失败则复用「启动失败」页面（重启后端 / 退出应用）。
async function handleBackendDown(reason) {
  if (reconnecting || app.isQuitting) return
  reconnecting = true
  stopHeartbeat()
  backendLog(`[main] ${reason}，开始重连（最多 ${RECONNECT_MAX} 次）\n`)
  for (let attempt = 1; attempt <= RECONNECT_MAX; attempt++) {
    if (app.isQuitting) { reconnecting = false; return }
    broadcastBackendReconnecting(true, attempt)
    setBootStatus(`后端异常，正在重新连接（${attempt}/${RECONNECT_MAX}）…`)
    try { await stopBackendProcess() } catch (_) { /* best-effort: 停止后端进程失败时继续重连流程 */ }
    if (app.isQuitting) { reconnecting = false; return }
    backendRestartCount = 0
    startBackend()
    setBootStatus(`后端异常，正在重新连接（${attempt}/${RECONNECT_MAX}）…`)
    const ok = await waitForBackendReadySignal(RECONNECT_READY_TIMEOUT)
    if (ok) {
      // 就绪后 onBackendMessage 已重启心跳并广播 backend-ready
      reconnecting = false
      backendLog(`[main] 后端第 ${attempt} 次重连成功\n`)
      broadcastBackendReconnecting(false, 0)
      return
    }
    backendLog(`[main] 后端第 ${attempt} 次重连失败\n`)
  }
  reconnecting = false
  broadcastBackendReconnecting(false, 0)
  markBackendFailed()
}

// 单次 ping：等 pong 回来的同时校验进程身份，避免把「已被替换的进程」算成成功
function pingOnce(proc) {
  return new Promise((resolve) => {
    if (!proc || proc !== backendProcess) return resolve(false)
    let timer = null
    const finish = (v) => {
      if (probeWaiter !== finish) return
      probeWaiter = null
      clearTimeout(timer)
      resolve(v)
    }
    probeWaiter = finish
    timer = setTimeout(() => finish(false), HEARTBEAT_TIMEOUT)
    try { proc.send({ type: 'ping', t: Date.now() }) } catch (_) { finish(false) }
  })
}

// 后端就绪检测：后端 app.listen 回调会打印「服务器已启动」，这里仅作日志提示，
// 不再触发建窗（主窗口已提前创建）。stdout 可能被分片，做滚动缓冲 + 子串匹配。
function detectBackendReady(chunk) {
  readyBuffer += String(chunk)
  if (readyBuffer.length > 4096) readyBuffer = readyBuffer.slice(-4096)
  if (!/服务器已启动|listening|server started/i.test(readyBuffer)) return
  readyBuffer = ''
  startupTimer.mark('后端就绪')
  console.log('[main] 后端已就绪')
  // stdout 这条是「后端已 listen」的最早信号，必须同时广播给渲染层。
  // 只靠子进程的 IPC backend-ready 会有漏网场景：实测首次启动（后端冷启动 8.3s）
  // 时渲染层的 backendOk 一直是 false，占位页卡死到 12s 超时兜底才定稿 ——
  // 因为那条 IPC 消息在渲染层注册监听前/迁移过程中丢了，而这行 stdout 恰好稳稳到达。
  // 渲染层 markBackendOk 幂等，与 IPC 路径重复广播无副作用（心跳等副作用仍只在 IPC 分支做）。
  broadcast({ type: 'backend-ready' })
}

// 停止后端子进程（不清 isQuitting 标志，便于随后重启）。
// 返回 Promise：等进程真正退出后再 resolve。Windows 上 kill() 是异步的，若不等它
// 退出就立刻拷贝/删除数据库文件，会因 .db/.db-wal/.db-shm 句柄尚未释放而 EBUSY/EPERM 失败。
// 同时摘掉 exit→scheduleBackendRestart 监听：本次是「主动停止」，不应再被自动重启拉起来
// （否则会和调用方的 startBackend() 一起 fork 出两个后端）。
function stopBackendProcess() {
  clearTimeout(backendRestartTimer)
  // 主动停止后端（迁移 / 加密转换 / 重连 / 退出）时一并停掉心跳，
  // 避免探测一个已不在的进程而被误判为「后端无响应」
  stopHeartbeat()
  backendReady = false
  const proc = backendProcess
  backendProcess = null
  if (!proc) return Promise.resolve()
  try { proc.removeListener('exit', scheduleBackendRestart) } catch (_) { /* best-effort: 监听器已移除时重复移除失败可忽略 */ }
  return new Promise((resolve) => {
    let settled = false
    const done = () => { if (settled) return; settled = true; resolve() }
    proc.once('exit', done)
    killBackendTree(proc)
    // 兜底：进程迟迟不退出也不能无限等待
    setTimeout(done, 3000)
  })
}

// 整树结束后端子进程：后端是 fork 出来的长生命周期 Node 进程，自己还会起扫描/OCR/ffmpeg
// 孙进程。裸 proc.kill() 只杀直接子进程，孙进程残留占端口/文件句柄。
//   · Windows：taskkill /PID /T /F 连整个进程树一起杀
//   · POSIX：fork 没有 detached（不是组 leader），kill(-pid) 只会 ESRCH 不误伤，
//     失败再退回单杀 —— 不会误杀别的进程组。
// 清理路径永不抛异常（抛了会掩盖真正的错误）。
function killBackendTree(proc) {
  if (!proc || !proc.pid) return
  if (proc.exitCode !== null || proc.signalCode !== null) return
  try {
    if (process.platform === 'win32') {
      const { spawn } = require('child_process')
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
      return
    }
    try { process.kill(-proc.pid, 'SIGKILL'); return } catch (_) { /* best-effort: 不是组 leader */ }
    try { proc.kill('SIGKILL') } catch (_) { /* best-effort: 已退出 */ }
  } catch (_) { /* best-effort: 清理路径不抛 */ }
}

// 等待后端就绪信号（主进程侧）：已就绪立即返回 true；否则等 backend-ready 上报，
// 超时返回 false（此时由调用方继续退避重试兜底）。与渲染层 utils/backendReady.js 契约一致。
function waitForBackendReadySignal(timeout = 15000) {
  if (backendReady) return Promise.resolve(true)
  return new Promise((resolve) => {
    let done = false
    let timer = null
    const onReady = () => finish(true)
    const finish = (v) => {
      if (done) return
      done = true
      backendReadyWaiters.delete(onReady)
      clearTimeout(timer)
      resolve(v)
    }
    backendReadyWaiters.add(onReady)
    timer = setTimeout(() => finish(backendReady), timeout)
  })
}

// 应用退出时收尾：置退出标志、杀后端、关闭日志流
function shutdownBackend() {
  app.isQuitting = true
  clearTimeout(backendRestartTimer)
  if (deferredCleanupTimer) { clearTimeout(deferredCleanupTimer); deferredCleanupTimer = null }
  if (backendProcess) {
    killBackendTree(backendProcess)
    backendProcess = null
  }
  if (backendLogStream) {
    try { backendLogStream.end() } catch (_) {} // best-effort: 日志流已关闭时结束失败可忽略
    backendLogStream = null
  }
}

function getBackendProcess() {
  return backendProcess
}

function isBackendReady() {
  return backendReady
}

function registerBackendIpc(opts = {}) {
  if (typeof opts.getMainWindow === 'function') getMainWindow = opts.getMainWindow
  if (typeof opts.getWidgetWindow === 'function') getWidgetWindow = opts.getWidgetWindow
  if (typeof opts.getDesktopWidgetWindow === 'function') getDesktopWidgetWindow = opts.getDesktopWidgetWindow
  if (typeof opts.getMigrationWindow === 'function') getMigrationWindow = opts.getMigrationWindow
  if (typeof opts.getSetupWindow === 'function') getSetupWindow = opts.getSetupWindow

  // 用户点「重启后端」：复位重试计数与失败标记，先停掉旧进程再重新 fork，并重新武装看门狗
  IPC.handle(CH.RESTART_BACKEND, contract.safeReject(async () => {
    clearBackendFailure()
    backendRestartCount = 0
    backendReady = false
    try { await stopBackendProcess() } catch (_) { /* best-effort: 停止后端进程失败时继续重启流程 */ }
    startBackend()
    return { ok: true }
  }))

  // 失败态查询：兜住「主进程先失败、窗口后加载」的竞态。
  // 返回 { failed, reason }（reason 已白名单化，见 main.backend-fail.js）：
  // 只给布尔会让后加载的窗口拿到失败态却拿不到原因，页面只能显示通用的「启动失败」。
  IPC.handle(CH.BACKEND_FAILURE, () => ({ failed: backendFailed, reason: backendFailed ? getBackendFailReason() : null }))

  // 渲染层上报「请求没拿到响应」（连接被拒/中断）时调用：立刻做一次健康探测。
  // 把用户的每一次失败操作变成探针，不必等下一个 30s 心跳周期才发现后端不可达。
  // 探测成功 → 只是偶发（如请求被取消），不做任何处理；探测失败 → 后端确实不可达，立即走重连。
  // 启动阶段（backendReady 为假）一律不介入：那时该由启动看门狗与失败页负责，避免两套机制并行。
  IPC.handle(CH.PROBE_BACKEND, contract.safeReject(async () => {
    if (app.isQuitting || !backendReady) return { ok: false, skipped: true }
    if (reconnecting) return { ok: false, reconnecting: true }
    if (probing) return { ok: false, skipped: true }
    const proc = backendProcess
    if (!proc) return { ok: false, reconnecting: true }
    probing = true
    let alive = false
    try {
      alive = await pingOnce(proc)
    } finally {
      probing = false
    }
    if (alive) return { ok: true }
    backendLog('[main] 前端上报请求无响应，即时探测亦失败，进入重连\n')
    // 不 await：立即把结果还给渲染层，重连在后台推进
    handleBackendDown('后端不可达（前端请求失败触发）')
    return { ok: false, reconnecting: true }
  }))

  // 后端就绪状态查询：兜住「后端先就绪、渲染层后注册监听」的竞态（广播事件会漏掉这类窗口）
  IPC.handle(CH.BACKEND_STATUS, () => backendReady)

  // 启动阶段状态查询：加载页据此补齐当前「程序正在干嘛」（兜住「页面后加载」的竞态）
  IPC.handle(CH.BOOT_STATUS, () => bootStatusText)

  // MCP 客户端配置：软件自己知道装在哪，转发器路径与后端同源（getBackendPaths），
  // 渲染层直接拿来填 mcpServers，不让用户手改「安装目录」。
  // 开发版用系统 node 跑源码；打包版用自带运行时 exe + ELECTRON_RUN_AS_NODE=1。
  IPC.handle(CH.GET_MCP_LAUNCH_INFO, () => {
    const { backendDir } = getBackendPaths()
    return {
      command: isDev ? 'node' : app.getPath('exe'),
      forwarderPath: path.join(backendDir, 'mcp-forwarder.cjs'),
      useElectronAsNode: !isDev,
      // 端口发现文件：后端顺延端口后，已配好的客户端仍能靠它找到真实端口。
      // 转发器优先用 env 里的 URL，连不上再读这个文件。
      runtimeFilePath: resolveRuntimePortPath(),
    }
  })
}

module.exports = {
  registerBackendIpc,
  startBackend,
  stopBackendProcess,
  shutdownBackend,
  waitForBackendReadySignal,
  killBackendTree,
  setBootStatus,
  getBootStatusText,
  getBackendProcess,
  isBackendReady,
}