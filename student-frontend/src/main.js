import { getToken, clearAuth, isLoggingOut, markLoggingOut } from './utils/authStorage.js'
// 跨窗口登录态同步：别的窗口登出/换号时，本窗口的登录代次与用户级缓存要一起作废
import { installAuthSync } from './utils/authSync.js'
import { createApp } from 'vue'
// Vue 3.6 Vapor 混跑用的互操作插件。3.5 通道下这个模块是 null（见 vite.config.js 的
// vaporInteropShim），所以下面必须判空——两个通道跑的是同一份入口代码。
import vaporInterop from 'virtual:vapor-interop'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
// 彩色色块主题的 B 方案覆盖层已由 index.css 末尾统一引入，
// 主窗口与子窗口共用同一份，避免各窗口外观不一致。
import './styles/index.css'
import { loadThemeStyles } from './styles/themeLoader'
import { useThemeStore, PRESET_IDS } from './stores/theme'
import { setupApiClient, backendBaseUrl } from './utils/httpClient'
import { prewarmKeyPair } from './composables/secureChannel'
import { ensureMediaToken, clearMediaToken, resourceUrl } from './utils/apiUrl'
import { useNotification } from './composables/useNotification'
import { ensureDashboardData } from './composables/useDashboardData'
import { installInpProbe } from './utils/inpProbe'
import { installLongTaskMarks } from './utils/inpLongtask'
// 启动归因用（首屏导航链路）：mark() 会带上「事件真实发生时刻」的 epoch，
// 主进程按它打点，跨进程投递延迟不计入。纯诊断，不参与业务逻辑。
import { mark } from './utils/perfMark.js'
import { readFastStartup } from './utils/fastStartup.js'
// 数值型设置的唯一解析规则（不能用 `parseFloat(x) || 默认值`：滑块 min=0，0 是合法值）
import { readNumSetting, clampNumSetting } from './utils/numSetting.js'
// 失败原因 → 失败页文案（纯函数，与主进程 main.backend-fail.js 的 kind 枚举配套）
import { describeBackendFail } from './utils/backendFail.js'
import { SEND, INVOKE, RECEIVE } from './electronChannels.js'

// 401 提示条去重：记录最近一次已处理的 401 时间，避免同一瞬间并发 401 重复弹提示
let lastAuthPrompt = 0

// 运行期后端重连状态：主进程判定后端异常并开始重连时广播。
// 用于在重连期间禁用「写请求」的自动重试——重连意味着后端进程会被重启，
// 此时重发写请求，一旦原请求其实已经落库，就会产生重复数据（点名/成绩尤其敏感）。
// 只由运行期重连广播置位，启动阶段的等待重试不受影响。
let backendReconnecting = false
window.electron?.on?.(RECEIVE.FROM_MAIN, (msg) => {
  if (!msg) return
  if (msg.type === 'backend-reconnecting') backendReconnecting = !!msg.active
  else if (msg.type === 'backend-failed') backendReconnecting = !!msg.failed
  else if (msg.type === 'close-guard-blocked') {
    // 高危操作期间主进程吞掉了 Alt+F4 / 关闭按钮，这里给一次可见反馈。
    useNotification().warning('正在进行高危操作，已经阻止关闭窗口')
  }
})

// 统一装配 axios：baseURL、token 注入、401 处理、后端不可达探针与退避重试、安全通道加密。
// 主窗口在此注入三项专属行为：
//   - onAuthExpired：token 失效时清除过期 token、弹提示条并回到登录页（含时间戳去重）
//   - onUnreachable：请求失败即让主进程探测一次，把每次失败操作变成探针
//   - writeRetryGuard：主进程重连期间禁止写请求自动重发，避免重复落库
//   - announceDataChanged：写成功后广播给桌面挂件刷新（只有主窗口是业务写入方）
setupApiClient({
  baseURL: backendBaseUrl(),
  announceDataChanged: true,
  onAuthExpired: (error, config) => {
    // 刚点了「退出登录」：在途请求的 token 是我们自己吊销的，401 是预期结果，
    // 不能再弹「登录已过期」——那会把用户主动的动作说成出错，也会把「已退出登录」盖掉。
    if (isLoggingOut()) return
    // 超级隐私账号冷启动：库钥匙只在内存、进程重启即丢，但 JWT 还有效，
    // 于是带旧 token 请求首页拿到 401 DB_LOCKED。这不是「登录过期」或故障，
    // 是该安全档位的正常表现 —— 安静清登录态、回登录页重新解锁，给一条明确提示，
    // 不再弹「登录已过期」+「数据库已锁定」两条看着像出错的通知。
    const data = error?.response?.data
    if (data && data.code === 'DB_LOCKED' && Date.now() - lastAuthPrompt > 2000) {
      lastAuthPrompt = Date.now()
      // 这是自动登出，开一下静默窗口：clearAuth 会让在途的首屏请求重发/失败，
      // 它们回来时已不是 DB_LOCKED 形状（可能是无 token 的 401），别再弹第二条错。
      markLoggingOut()
      clearAuth()
      clearMediaToken()
      useNotification().info('超级隐私账号已自动退出登录，请重新登录', 5000)
      if (router.currentRoute.value.path !== '/login') router.push('/login')
      return
    }
    const url = (config?.url || '')
    // 恢复流程自身的入口（login/register/restore/recover）都要豁免；
    // 已删除的 set-initial-password 不能再留白名单，否则掩盖过期引用。
    const isAuthReq = /(login|register|restore|recover)/i.test(url)
    if (!config?.__skipAuth && !isAuthReq && Date.now() - lastAuthPrompt > 2000) {
      lastAuthPrompt = Date.now()
      // 用 clearAuth 而不是只清 token：currentUser 与用户级缓存（开学日 / 仪表盘快照）
      // 必须一起作废，同时把用户作用域代次 +1 —— 否则在途请求的响应会被当成「还属于
      // 当前用户」，而下一个登录的人（可能是别的账号）会看到上一个人的缓存（v7 §5-2）。
      // 与路由守卫、登出入口保持同一口径。
      clearAuth()
      clearMediaToken()
      useNotification().error('登录已过期，请重新登录', 5000)
      if (router.currentRoute.value.path !== '/login') {
        router.push('/login')
      }
    }
  },
  onUnreachable: () => {
    // 没拿到任何响应 = 后端可能已不可达。让主进程立刻探测一次，不必等下一个心跳周期。
    window.electron?.invoke?.(INVOKE.PROBE_BACKEND).catch(() => {}) // best-effort: 探测失败由下一个心跳周期兜底
  },
  writeRetryGuard: (config) => {
    // 读请求本身幂等，重试没有副作用；只有写请求在重连期间不能自动重发
    if (!backendReconnecting) return true
    const m = (config?.method || 'get').toLowerCase()
    return m === 'get' || m === 'head'
  },
})

// 跨窗口登录态：本窗口自己登出时 storage 事件不会回到自己（clearAuth 直接清），
// 但别的窗口（桌面组件/工具箱）换号时本窗口收得到 —— 由 authSync 统一换代次并广播，
// 否则本窗口里的在途请求仍会把旧账号数据写回缓存（v6 · 2-3b 缺口）。
installAuthSync()

// 媒体凭据（<img>/CSS 用）：已有登录态时补一份/续期，避免首屏图片缺少受限凭据而 401。
// 与启动流程并行执行，不阻塞首屏渲染。
if (getToken()) ensureMediaToken()

// ===== 关键路径优化：在 Vue 初始化之前就设置主题和预加载资源 =====

// 1. 立即设置主题 CSS 变量（不依赖 Pinia/Vue），防止 splash 到 Vue 渲染之间的闪烁
const THEME_KEY = 'app-theme'
const MODE_KEY = 'app-mode'
const BG_IMAGE_KEY = 'app-bg-image'
const GLASS_KEY = 'app-glass-opacity'
const BG_MASK_KEY = 'app-bg-mask-opacity'
// 只认预设主题 id：本地存着已移除的旧主题（win11 / minimal）时回落到默认毛玻璃，
// 避免启动首帧写一个没有任何主题 CSS 能匹配的 data-theme。
const storedTheme = localStorage.getItem(THEME_KEY)
const savedTheme = PRESET_IDS.includes(storedTheme) ? storedTheme : 'glass'
document.documentElement.dataset.theme = savedTheme
// 全局日/夜模式：与主题同批在 Vue 初始化前落地，避免日→夜首帧闪烁
const savedMode = localStorage.getItem(MODE_KEY) === 'night' ? 'night' : 'day'
document.documentElement.dataset.mode = savedMode
// 按需加载当前主题/模式的样式：与其余启动逻辑并行开始；占位移除前会等它就绪（见 whenSplashReady），
// 避免出现「入口样式已应用、主题样式还没到」时闪一下基础主题配色。
const themeStylesReady = loadThemeStyles(savedTheme, savedMode)
// 应用透明度
// 注意：这里不能用 `parseFloat(x) || 默认值` —— 滑块 min=0，0（完全透明）是合法值，
// 却会被 `||` 当成"没设置"而回退成默认值。规则统一在 utils/numSetting.js。
const glassOpacity = clampNumSetting(readNumSetting(GLASS_KEY, 0.4), 0.4)
const bgMaskOpacity = clampNumSetting(readNumSetting(BG_MASK_KEY, 0.6), 0.6)
document.documentElement.style.setProperty('--glass-opacity', glassOpacity)
document.documentElement.style.setProperty('--bg-mask-opacity', bgMaskOpacity)
// 应用背景图：glass 用「自选图 ?? 内置默认图」，glass2（新毛玻璃）只用自选图
// —— 它自带的 CSS 光斑底已经提供了可模糊的内容，不需要再挂一张图片。
// glass 内置默认图日/夜各一张：夜间图本身是深色风景图，遮罩要更轻（bg-night-default）。
const DEFAULT_GLASS_BG = import.meta.env.PROD
  ? window.location.origin + '/glass-bg-opt.webp'
  : `${import.meta.env.BASE_URL}glass-bg-opt.webp`
const DEFAULT_GLASS_BG_NIGHT = import.meta.env.PROD
  ? window.location.origin + '/glass-bg-night.webp'
  : `${import.meta.env.BASE_URL}glass-bg-night.webp`
const customBg = localStorage.getItem(BG_IMAGE_KEY) || ''
const startupBgUrl = () => {
  // 自定义背景图必须走 resourceUrl：它需要带鉴权凭据，
  // 直接用 localStorage 里的裸路径 → 首帧请求 401 → 背景图不显示，
  // 要等 applyTheme 之后才被修正（用户会看到"闪一下白底"）。
  if (customBg) return resourceUrl(customBg)
  if (savedTheme !== 'glass') return ''
  return savedMode === 'night' ? DEFAULT_GLASS_BG_NIGHT : DEFAULT_GLASS_BG
}
const startupBg = startupBgUrl()
// 仅「glass + 夜间 + 无自选图」时标记夜间内置底图，供玻璃夜间层（theme-glass-night / theme-glass2-night）配更轻遮罩
document.documentElement.classList.toggle(
  'bg-night-default',
  !customBg && savedTheme === 'glass' && savedMode === 'night'
)
// ===== 导航分段（默认组，写 startup.log）=====
// 口径：主进程「建窗完成 → 背景图 URL」稳定 120~147ms，是启动链上最大的单段，
// 但中间发生什么一直没有归属（v6 性能专题只标成「渲染层冷启动」）。
// Resource Timing 的 fetchStart / responseStart / responseEnd 在 Electron 下恒为 0
// （2026-12-02 实测，与 v6 0-1 结论一致），唯一可靠的只剩 domInteractive ——
// 它给出「导航开始 → HTML 解析完成」的真实耗时。配合 preload 的「导航已用 Nms」
// 与主进程「loadURL 已发起」，三段即可拆完那 120ms：
//   loadURL → preload（渲染进程创建 + 导航排队）
//   preload → domInteractive（HTML 请求 + asar 读 + 解析）
//   domInteractive → 本行（模块图加载 + 静态 import 求值）
try {
  const nav = performance.getEntriesByType('navigation')[0]
  if (nav && nav.domInteractive > 0) {
    console.log(`[startup] HTML 解析完成 domInteractive ${Math.round(nav.domInteractive)}ms @${Math.round(performance.timeOrigin + performance.now())}`)
  }
} catch (_) { /* best-effort: 导航计时不可用则跳过，不影响启动 */ }

// 首帧打点（默认组）：占位页移除只说明 DOM 变了，真正画到屏幕上还要过一次合成。
// paint 条目只能用 PerformanceObserver 取（getEntriesByType 拿不到 paint 类型），
// buffered 让它补到注册之前已经发生的 paint，所以放在这里不算晚。
// @epoch 由 startTime 换算（不是 now）：这两条要回答的是「事件何时发生」。
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.name !== 'first-paint' && e.name !== 'first-contentful-paint') continue
      console.log(`[startup] ${e.name} ${Math.round(e.startTime)}ms @${Math.round(performance.timeOrigin + e.startTime)}`)
    }
  }).observe({ type: 'paint', buffered: true })
} catch (_) { /* best-effort: 不支持 paint 观察器时跳过，不影响启动 */ }

// 同样必须带 @epoch：这条一直被当作「渲染层开始执行」的锚点，不带的时候按送达时刻打点，
// 会凭空多出几十毫秒（2026-11-14 由 startup-io 判据抓出）。
console.log(`[startup] 背景图 URL: ${startupBg} @${Math.round(performance.timeOrigin + performance.now())}`)
if (startupBg) {
  document.documentElement.style.setProperty('--bg-image', `url('${startupBg.replace(/'/g, "\\'")}')`)
  document.documentElement.classList.add('has-bg-image')
}

// 2. 预加载背景图到浏览器缓存（<link rel="preload"> 在 HTML 阶段已开始，此处再确保一次）
if (startupBg) { const img = new Image(); img.src = startupBg }

// 3. 预加载默认落地页组件（已登录→业务首页 DashboardView；未登录→登录页 Login），
//    与 Vue 初始化并行执行，命中路由实际首帧，避免首屏首帧多等一次 chunk 下载。
//    必须用静态字符串导入，保证 Vite/Rollup 能静态分析生成对应 chunk。
// 3. 预加载落地页组件。已登录时 DashboardView 已在 router 里**静态导入**（并入入口块，
//    不再需要提前拉）；未登录时登录页仍懒加载，这里提前拉一次，避免首帧多等一次下载。
//    必须用静态字符串导入，保证 Vite/Rollup 能静态分析生成对应 chunk。
const landingPreload = getToken()
  ? Promise.resolve()
  : import('./views/Login.vue')
// 归因（2-18）：chunk 早就下完了（协议层日志 0.1ms），但组件的模块求值晚得多，
// 这条点出「落地页模块真正被求值」的时刻，用来判断那段等待到底在等谁。
landingPreload.then(() => mark('落地页 chunk 已求值')).catch(() => {}) // best-effort: 落地页打点失败不影响应用启动

// ===== Vue 应用初始化 =====
const app = createApp(App)
// 必须在 mount 之前装：插件会包裹 app.mount，并给 app._context 挂上 vapor 互操作实现。
// 3.5 通道下 vaporInterop 是 null，这一行等于不存在。
if (vaporInterop) app.use(vaporInterop)
const pinia = createPinia()
app.use(pinia)
app.use(router)
// 归因（2-18）：vue-router 的首次导航在 install 里发起，挂载完到守卫进入那段约 50ms
// 一直没人拆开。这条与「路由守卫进入」配对，用来区分「导航发起晚了」还是「守卫执行晚了」。
mark('路由安装完成')

// 全局注册 IconGlyph：页面主标题图标跟随「图标样式」设置（彩色 lucide / emoji）
import IconGlyph from './components/base/IconGlyph.vue'
app.component('IconGlyph', IconGlyph)
// 密码框的小眼睛（v-pwd）：登录 / 设置 / 恢复等所有 type=password 输入框通用
import { vPwd } from './directives/passwordReveal.js'
app.directive('pwd', vPwd)
// 流式文本块的滚动跟随（v-follow-scroll）：AI 思考链 / 子助手轨迹等限高小窗，
// 输出时自动带到最新一行，用户上滑即停、滑回底部再跟随
import { vFollowScroll } from './directives/followScroll.js'
app.directive('followScroll', vFollowScroll)

// 用 Pinia 的 themeStore 与 localStorage 同步（仅覆盖变量，不重复设置背景图）
const themeStore = useThemeStore()
themeStore.applyTheme()

// 记录 Vue 挂载耗时（主进程通过 console-message 事件捕获 [startup] 前缀的日志）
// 全局橡皮筋滚动（轻回弹）+ 松手惯性滑行：暂时整体停用，全部恢复原生滚动。
// 恢复时取消下面两行注释即可（橡皮筋本身还需按 useElasticScroll.js 里的标记一并取消注释）
// import { startElasticScroll } from './composables/useElasticScroll'
// startElasticScroll()

// 弹窗遮罩点击脉冲（事件委托）：点遮罩本尊时卡片轻放大收回提示，点卡片内部不触发
import { initDialogOverlayPulse } from './utils/dialogOverlayPulse'
// 遮罩点击提示延后到「占位页移除」之后：首屏一个弹窗都没有，提前注册纯属占启动时间。
// app-visible 由 splash 逻辑在移除占位页时广播（没有占位页的窗口也会广播），
// 再挂一个 1.5s 兜底防异常路径；两条都幂等，用户点不到一个还没出现的遮罩。
let dialogPulseInited = false
const installDialogPulse = () => {
  if (dialogPulseInited) return
  dialogPulseInited = true
  initDialogOverlayPulse()
}
window.addEventListener('app-visible', installDialogPulse, { once: true })
setTimeout(installDialogPulse, 1500)

// INP 归因探针：仅开发模式安装。`import.meta.env.DEV` 在打包版被静态替换为 false，
// 该调用连同上方 import 一起被摇树删除——正式版既无探针代码也无可观察开销。
if (import.meta.env.DEV) installInpProbe()
// 打包版按需长任务采样：PERF_LONG_TASK=1 时 preload 注入开关；正常启动不安装观察器。
if (typeof window !== 'undefined' && window.__PERF_LONG_TASK__) installLongTaskMarks()

// 右键：只给输入框弹原生菜单（中文），其余区域一律不弹（2026-12-02 用户确认）。
// 包含三件事：输入框的撤销/剪切/粘贴要可用且是中文；选中文字、链接不再有系统菜单
// （链接项「在浏览器中打开 / 复制链接地址」已下线，外链统一走组件自己的 openExternal）；
// 组件自定义右键（表格行、更多操作、AI 图标等）在元素上 .prevent 自行处理，先 return 不重复弹。
window.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return
  e.preventDefault()
  const el = e.target
  const tag = el && el.tagName ? el.tagName.toLowerCase() : ''
  const isEditable = !!(el && (el.isContentEditable || tag === 'input' || tag === 'textarea'))
  const readOnly = !!(el && (el.readOnly === true || el.disabled === true))
  if (!isEditable || readOnly) return
  window.electron?.send(SEND.SHOW_NATIVE_CONTEXT_MENU)
})

// 弹窗懒加载预取：已从 v-preload 指令全量迁到模板 @mouseenter="prefetch(loader)"，
// 不再需要全局注册（见 utils/dialogPrefetch.js 顶部说明）。

// ===== 全局错误兜底 =====
// 目的：组件渲染、生命周期钩子、路由守卫里漏掉的异常，用户至少能看到一次提示，
// 控制台留下全量现场。这是「只覆盖常见用户路径」的前提——没有这层，漏掉的路径就是静默失效：
// 界面毫无反应，用户以为点错了，实际上后台已经报错。
//
// 为什么 unhandledrejection 只记日志、不弹提示：项目里有 91 处 fire-and-forget 的 `.catch(() => {})`
// （删临时文件、POST logout、打开外部链接），那里失败是常态而不是异常。
// 全局弹窗会变成噪音，反而把真正的错误淹没掉。
let lastVueErrorToast = 0
app.config.errorHandler = (err, instance, info) => {
  console.error('[vue-error]', info, err)
  // 渲染期错误可能在同一个 tick 内连发（同一份坏数据驱动多个组件重渲染）：
  // 2 秒内只提示一次，避免刷屏。同文案的合并由 useNotification 自身去重兜住。
  const now = Date.now()
  if (now - lastVueErrorToast > 2000) {
    lastVueErrorToast = now
    try {
      useNotification().error(`操作失败：${(err && err.message) || err}`)
    } catch (_) { // best-effort: 通知系统自身不可用时不能再抛，否则错误边界循环报错

    }
  }
}

window.addEventListener('unhandledrejection', (e) => {
  // 只记录，不 preventDefault：保留原始的「未处理」状态，便于开发者工具里定位。
  console.error('[unhandled-rejection]', e.reason)
})

// 首屏预热（已实测否决，2026-11-14）：把握手提前到挂载前发起看似能省 92ms，
// A/B 实测是负收益 —— 预热落在主进程最忙的时段（建窗 / 加载后端），拿 master key
// 的 IPC 被事件循环阻塞 71~94ms（首屏请求时是 0ms），握手从 48ms 涨到 145ms，
// 首屏汇总 269ms → 297ms。结论：握手时机本来就落在主进程空闲窗口，别再往前挪。
// 若以后要做，前提是先把 master key 改成主进程主动推送（去掉这条 IPC 往返）。
// ⚠️ 但「预生成临时密钥对」是另一回事，别混为一谈：它不碰 IPC、不碰网络，只在密码学
// 线程算 20~40ms（打包版实测 22~37ms），所以这里照做 —— 握手时直接取，keygen 段归零。
// 未登录不预热：登录页不发业务请求，多算一把密钥只是白花算力。
if (getToken()) prewarmKeyPair()

const mountStart = performance.now()
// 首屏占位保活：Vue 挂载会清空 #app，但此刻首次导航往往还没完成（$route.path 仍是 '/'），
// App 会先渲染出「标题栏 + 侧边栏 + 空内容区」的外壳。这里把 index.html 的占位节点移到
// body 顶层继续盖住窗口，等首屏内容真正就绪后再整体移除，全程不出现「空壳界面」。
const splashEl = document.querySelector('#app .app-splash')
if (splashEl) {
  splashEl.style.zIndex = '2147483000'
  document.body.appendChild(splashEl)
}

app.mount('#app')
// 必须带 @epoch：不带的话主进程退回「日志送达时刻」打点，console-message 的投递延迟
// 会被算进「挂载完成 → 路由守卫进入」这段耗时里，看起来像有几十毫秒的主线程开销。
// 2-18 归因时踩过这个坑（其它渲染层标记都带 @epoch，只有这条漏了）。
console.log(`[startup] Vue 挂载完成: ${Math.round(performance.now() - mountStart)}ms @${Math.round(performance.timeOrigin + performance.now())}`)
// A 段归因：挂载返回 → 路由守卫进入之间约 40ms 一直没归属。这两条判断主线程是否被占住：
//   宏任务能按时跑 = 微任务队列没被卡（导航不是被微任务饿死）
//   首帧能按时跑 = 布局/绘制已完成，那 40ms 就不是排版
setTimeout(() => mark('挂载后宏任务'), 0)
requestAnimationFrame(() => mark('挂载后首帧'))

// 样式就绪：构建产物里的 CSS 已改为非阻塞加载（media="print" + onload 切回 all），
// 移除占位前必须先确认它已应用，否则会露出一瞬间无样式界面。
// dev 下样式由 Vite 用 JS 注入、没有 link 标签，此等待立即完成。
const whenStylesReady = () => Promise.all(
  [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => new Promise((resolve) => {
    if (l.sheet) return resolve()
    const done = () => resolve()
    l.addEventListener('load', done)
    l.addEventListener('error', done)
    setTimeout(done, 2000)
  }))
)

// 占位页移除的 rAF 兜底时长（ms）。正常情况下 rAF 下一帧（~16ms）就提交，这个值只在
// 「页面 hidden、rAF 被 Chromium 暂停」时才用得上。取 400 ≈ 已知最坏帧边界（~180ms）的两倍多，
// 又明显小于实测的 900~1000ms 暂停时延 —— 既不会误伤重排卡顿，又能在暂停时及时收尾。
const SPLASH_RAF_FALLBACK_MS = 400

if (splashEl) {
  let dropped = false
  let backendFailed = false
  let backendOk = false
  let splashReady = false
  // 乐观退出开关（可回退）：
  //   true  = 不再等 main 的 backend-ready 信号：样式 + 路由就绪即移除占位页。后端稍后才起时，
  //           首屏那批请求由 axios 响应拦截器等到 backend-ready 后自动重试（isBackendUnreachable 分支），
  //           等待期间由首页骨架屏顶着——这段等待从「整窗被占位页挡住」变成「只挡住内容区」。
  //           占位页此时已不在，启动失败提示改由 App.vue 的 backend-overlay 承载。
  //   false = 旧方案：后端就绪后才允许移除（占位页兼作启动失败提示的载体）。当前取 false。
  const SPLASH_EXIT_BEFORE_BACKEND = false
  const dropSplash = () => {
    if (dropped || !splashEl.isConnected) return
    // 占位页同时是启动失败提示的载体：已失败时必须保留，否则失败提示没有落脚处
    // （该情形下改由 App.vue 的 backend-overlay 兜住）。后端尚未就绪是否放行见上方开关。
    if (backendFailed) return
    if (!backendOk && !SPLASH_EXIT_BEFORE_BACKEND) return
    dropped = true
    // 硬切：等路由组件真正绘制完成后直接移除占位，不做透明度过渡。
    // 过渡会让占位文案与下方页面同时可见（「层叠」观感），硬切则是一帧换一帧。
    // 只等一帧：DOM 早已被 Vue 渲染队列刷完（微任务），这一帧的绘制会把「移除占位」与
    // 「首屏内容」合并进同一帧，观感仍是硬切；多等第二帧只是白等一次帧边界——
    // 毛玻璃首次 raster 卡顿时，一次帧边界实测可达 ~180ms。
    //
    // ⚠ 但 rAF 不能是唯一出路：页面处于 hidden（窗口尚未 show / 启动后被最小化到托盘）时，
    // Chromium 会暂停 rAF。实测同一时刻注册的 setTimeout(0) 在 +509ms 正常执行，而 rAF 回调
    // 拖到 +1488ms 才跑（两次独立测量各复现一次）。只靠 rAF 会让占位页一直挂着，用户把窗口
    // 恢复出来时先看到的仍是占位页、而不是已经渲染好的内容。
    // 因此补两条不依赖 rAF 的提交路径：定时器（同样会被节流，但不会无限期不跑）与
    // 可见性变化（窗口一亮就立刻提交，用户零感知）。三条路径共用 commitSplashRemove，幂等。
    let committed = false
    let rafFallback = null
    const commitSplashRemove = () => {
      if (committed) return
      committed = true
      if (rafFallback) clearTimeout(rafFallback)
      document.removeEventListener('visibilitychange', onVisible)
      if (!splashEl.isConnected) return
      splashEl.remove()
      // 打点「界面真正可见」：占位移除的下一帧就是应用首屏被绘制的时刻。
      // 主进程的启动时间线会捕获这条（见 electron/main.js 的 console-message 监听）。
      // 尾部 @<epoch 毫秒> 是渲染层自报的事件时刻：主进程按它打点，剔除跨进程投递延迟。
      // performance.timeOrigin 为文档导航开始的 epoch 毫秒数，与主进程 Date.now() 同一把钟。
      console.log(`[startup] 占位页移除（界面可见） @${Math.round(performance.timeOrigin + performance.now())}`)
      // 广播给 App.vue：此刻才回报「小组件就绪」，避免主进程建窗的同步开销压在启动关键路径上。
      window.dispatchEvent(new Event('app-visible'))
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') commitSplashRemove()
    }
    requestAnimationFrame(commitSplashRemove)
    rafFallback = setTimeout(commitSplashRemove, SPLASH_RAF_FALLBACK_MS)
    document.addEventListener('visibilitychange', onVisible)
  }

  // ===== 启动失败兜底 =====
  // 后端长时间起不来（看门狗超时）或自动重启用尽时，主进程广播 from-main{type:'backend-failed'}；
  // 晚于失败才加载的窗口用 backend-failure 查询兜住竞态。给出「重启后端 / 退出应用」两条出路，
  // 避免用户被永久卡在「加载中」而没有任何自救手段。
  const tipEl = splashEl.querySelector('.tip')

  const buildFailBox = (reason) => {
    const view = describeBackendFail(reason)
    const box = document.createElement('div')
    box.className = 'fail-box'
    // 首屏只说两件事：出了什么事、现在做什么。错误码/路径全部收进下面的折叠详情，
    // 免得一屏红字把「重启后端」按钮挤下去（占位页是 fixed 全屏，不滚动）。
    const msg = document.createElement('div')
    msg.className = 'fail-msg'
    msg.textContent = view.title
    const hint = document.createElement('div')
    hint.className = 'fail-hint'
    hint.textContent = view.hint
    const row = document.createElement('div')
    row.className = 'fail-row'
    const retryBtn = document.createElement('button')
    retryBtn.className = 'fail-btn primary'
    retryBtn.textContent = '重启后端'
    const quitBtn = document.createElement('button')
    quitBtn.className = 'fail-btn'
    quitBtn.textContent = '退出应用'
    retryBtn.onclick = async () => {
      retryBtn.disabled = true
      quitBtn.disabled = true
      retryBtn.textContent = '重启中…'
      try { await window.electron?.invoke(INVOKE.RESTART_BACKEND) } catch (_) {} // best-effort: 重启后端失败仍走整页重载兜底
      // 后端已重新 fork：整页重载重走一遍启动流程（若仍起不来会再次显示本提示）
      setTimeout(() => location.reload(), 400)
    }
    quitBtn.onclick = () => window.electron?.send(SEND.QUIT_APP)
    row.appendChild(retryBtn)
    row.appendChild(quitBtn)
    box.appendChild(msg)
    box.appendChild(hint)
    box.appendChild(row)
    box.appendChild(buildFailDetail(view))
    return box
  }

  // 折叠详情 + 复制诊断：用户报「打不开」时，这一块能省掉「让他去翻 %APPDATA% 日志」的一整轮。
  // 全部用 textContent 写入：错误串里可能有 < > 和引号，拼 innerHTML 会破坏结构。
  // 用 button + grid 0fr↔1fr 代替 <details>：原生展开/收起没有过渡（内容瞬间出现），
  // 而这里要求与全局 .anim-collapse 同曲线的动画；aria-expanded 保留可访问性语义。
  const buildFailDetail = (view) => {
    const wrap = document.createElement('div')
    wrap.className = 'fail-detail'
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'fail-toggle'
    toggle.textContent = '详细信息'
    toggle.setAttribute('aria-expanded', 'false')
    const fold = document.createElement('div')
    fold.className = 'fail-fold'
    // 收起时内容仍在 DOM 里（网格 0fr 只是压扁），不让 Tab 键跑进看不见的按钮
    fold.inert = true
    const inner = document.createElement('div')
    inner.className = 'fail-fold-inner'
    const body = document.createElement('div')
    body.className = 'fail-detail-body'
    for (const [label, value] of view.detail) {
      const line = document.createElement('div')
      line.className = 'fail-line'
      const key = document.createElement('span')
      key.className = 'fail-k'
      key.textContent = label
      const val = document.createElement('span')
      val.className = 'fail-v'
      val.textContent = value
      line.appendChild(key)
      line.appendChild(val)
      body.appendChild(line)
    }
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'fail-copy'
    copyBtn.textContent = '复制诊断信息'
    copyBtn.onclick = () => copyFailDiagnostics(view.copyText, copyBtn)
    inner.appendChild(body)
    // 复制按钮放在滚动区外：日志很长时它不会被滚走（与运行期异常层同一结构）
    inner.appendChild(copyBtn)
    fold.appendChild(inner)
    wrap.appendChild(toggle)
    wrap.appendChild(fold)
    toggle.onclick = () => {
      const open = !wrap.classList.contains('is-open')
      wrap.classList.toggle('is-open', open)
      toggle.setAttribute('aria-expanded', String(open))
      fold.inert = !open
    }
    return wrap
  }

  const copyFailDiagnostics = (text, btn) => {
    const flash = (ok) => {
      btn.textContent = ok ? '已复制' : '复制失败，请手动选中上方文字'
      setTimeout(() => { btn.textContent = '复制诊断信息' }, 1800)
    }
    // 兜底：clipboard API 在个别环境（非安全上下文/权限被拒）不可用，退回 execCommand
    const fallback = () => {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        ta.remove()
        flash(ok)
      } catch (_) { flash(false) }
    }
    try {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(() => flash(true), fallback)
        return
      }
    } catch (_) { /* best-effort: navigator.clipboard 不可用或抛错，下面直接走 execCommand 兜底 */ }
    fallback()
  }

  // 失败框按「原因内容」做键：状态重复广播时不重建 DOM（避免折叠区被反复弹开），
  // 原因变了（比如点重启后又换了一种错）才重建。
  let failBoxKey = ''

  const setBackendFailed = (failed, reason) => {
    backendFailed = !!failed
    if (!splashEl.isConnected) return
    // 失败态已有「重启后端 / 退出应用」两条出路，藏掉常驻的「取消启动」避免两颗按钮并列
    const cancelBtn = splashEl.querySelector('#cancel-boot')
    if (cancelBtn) cancelBtn.style.display = backendFailed ? 'none' : ''
    // 失败态把转圈图标换成蓝色感叹号三角（与运行期异常页同一套观感）
    splashEl.classList.toggle('is-failed', backendFailed)
    const box = splashEl.querySelector('.fail-box')
    if (backendFailed) {
      const view = describeBackendFail(reason)
      const key = `${view.kind}|${view.title}|${view.detail.map((d) => d[1]).join('|')}`
      if (box && failBoxKey === key) return
      if (box) box.remove()
      failBoxKey = key
      if (tipEl) tipEl.style.display = 'none'
      splashEl.appendChild(buildFailBox(reason))
    } else {
      failBoxKey = ''
      if (box) box.remove()
      if (tipEl) tipEl.style.display = ''
      // 后端恢复后：若首屏早已就绪，补一次占位移除
      if (splashReady) dropSplash()
    }
  }

  // 后端状态轮询兜底（见下方 startBackendPoll）
  let backendPollTimer = null
  let backendPollTicks = 0

  const markBackendOk = () => {
    if (backendOk) return
    backendOk = true
    if (backendPollTimer) { clearInterval(backendPollTimer); backendPollTimer = null }
    if (splashReady) dropSplash()
  }

  window.electron?.on(RECEIVE.FROM_MAIN, (msg) => {
    if (!msg) return
    if (msg.type === 'backend-ready') markBackendOk()
    else if (msg.type === 'backend-failed') setBackendFailed(msg.failed, msg.reason)
  })
  // 兜住「先就绪/先失败、后加载」的竞态
  window.electron?.invoke(INVOKE.BACKEND_STATUS).then((ok) => { if (ok) markBackendOk() }).catch(() => {}) // best-effort: 就绪状态查询失败，由事件监听接管
  // 失败查询返回 { failed, reason }：reason 可能为 null（旧主进程 / 失败后原因已被清），
  // 此时页面退回「本地服务没能启动」的兜底文案，不影响按钮。
  window.electron?.invoke(INVOKE.BACKEND_FAILURE).then((res) => {
    if (res && res.failed) setBackendFailed(true, res.reason)
  }).catch(() => {}) // best-effort: 失败状态查询失败，由事件监听接管

  // 轮询兜底：实时事件 + 启动时单次查询都可能漏。
  // 实测（2026-10-31，安装后首次启动）后端冷启动 8356ms 才就绪，主进程时间线里明明有
  // 「后端就绪」，渲染层的 backendOk 却一直 false —— 占位页卡死到 12s 超时兜底才定稿，
  // 用户看到的就是「一直转圈」。所以这里主动隔 800ms 查一次状态，最多 25 次（20 秒），
  // 查到即停。单次是一次 IPC 往返，开销可忽略；这是最后一道保险，不替代事件。
  const BACKEND_POLL_MS = 800
  const BACKEND_POLL_MAX = 25
  if (window.electron) {
    backendPollTimer = setInterval(() => {
      if (backendOk || backendPollTicks >= BACKEND_POLL_MAX) {
        clearInterval(backendPollTimer)
        backendPollTimer = null
        return
      }
      backendPollTicks++
      window.electron.invoke(INVOKE.BACKEND_STATUS)
        .then((ok) => { if (ok) markBackendOk() })
        .catch(() => { /* best-effort: 查询失败：下一拍再试，最多 25 拍 */ })
    }, BACKEND_POLL_MS)
  }

  // 首屏呈现方式（性能面板 →「快速启动」开关，读写见 utils/fastStartup.js）：
  //   开启（默认）= 占位页在「路由 + 样式就绪」时即移除，首页数据还在路上这段由 Dashboard
  //                 各卡片自己显示加载中（组件直接挂载，外壳、时钟、班名立刻可见）。
  //   关闭        = 旧行为：占位页一直挡到首页聚合接口返回后才移除（整窗被多挡一段接口往返）。
  // 两者只影响「占位页何时移除」；Dashboard 内部两种模式共用同一套组件内加载态。
  // 必须同步读 localStorage：这个判断本身就在「要不要等数据」的路径上。
  const fastStartup = readFastStartup()

  // 启动归因打点：占位页依赖的三条路各自何时完成。
  // 只解决「不知道卡在哪一环」——以前时间线上只有「Vue 挂载」和「占位页移除」两个点，
  // 中间那几百毫秒无法归因（是等样式、等主题 CSS，还是等首页数据）。
  // 输出格式与其它启动日志一致（尾部 @<epoch> 供主进程按真实发生时刻打点）；
  // 这几条会被主进程的 LATE_STARTUP_LABELS 放行，因此即便晚于 did-finish-load 也能记录。
  const splashMark = (name) => {
    try {
      console.log(`[startup] ${name} @${Math.round(performance.timeOrigin + performance.now())}`)
    } catch (_) { /* best-effort: 打点失败绝不能影响启动 */ }
  }

  // 首屏内容就绪 = 首次导航完成 + 样式已应用 + （旧方案下，落地业务首页时）首页数据已到。
  // 新方案只等路由与样式：首页数据不再阻塞占位移除，未到的部分由 DashboardView 骨架屏先顶上，
  // 避免占位页长时间挡在整窗前。ensureDashboardData 各请求均有 .catch() 兜底，不会永久卡住。
  const whenSplashReady = router.isReady().catch(() => {}).then(() => { // best-effort: 路由未就绪时按空路由继续，首页数据各有兜底
    splashMark('路由就绪')
    const onHome = router.currentRoute.value.path === '/' && getToken()
    const waitData = onHome && !fastStartup
    // 打点包在两条路上：成功/失败都记，避免「数据没回来」被误读成「没等数据」
    const dataTask = waitData
      ? ensureDashboardData().then(
          () => splashMark('首页数据就绪'),
          () => splashMark('首页数据失败'),
        )
      : Promise.resolve()
    const dataReady = waitData
      ? Promise.race([dataTask, new Promise((r) => setTimeout(r, 2000))])
      : Promise.resolve()
    return Promise.all([
      whenStylesReady().then(() => splashMark('样式就绪')),
      dataReady,
      themeStylesReady.then(() => splashMark('主题样式就绪')),
    ])
  })

  // 失败也要走同一条落地路径：当前各依赖都自带 catch，但一旦哪一环改成 reject，
  // 只靠下面的 5 秒定时器会让首屏白等（SUPP-01）。catch 里再 dropSplash 是幂等的。
  whenSplashReady.then(() => { splashReady = true; dropSplash() }, () => { splashReady = true; dropSplash() })
  // 兜底：路由守卫抛错/卡住时也移除，避免界面被永久挡在占位页后面。
  setTimeout(dropSplash, 5000)
  // 最后保险：无论哪条依赖卡住（后端信号丢失、样式/路由异常），12 秒后占位页必须让位。
  // 这不是优化而是「不能永远挡住界面」—— 宁可先露出可能还不完整的界面，也不能让用户
  // 对着转圈无限等。触发时把三个状态打出来，便于事后定位到底哪条路没走通。
  setTimeout(() => {
    if (dropped || !splashEl.isConnected) return
    // 失败态不强制移除：此刻占位页上挂的是「重启后端 / 退出应用」和失败原因，
    // 不是转圈。把它移掉等于把用户唯一能自救的入口删了（只剩一个空壳界面）。
    // 真失败的场景由失败页自己兜底，不需要这条「别永远挡住界面」的保险。
    if (backendFailed) return
    dropped = true
    splashEl.remove()
    console.warn(`[startup] 占位页超时强制移除（12s）：backendOk=${backendOk} splashReady=${splashReady} backendFailed=${backendFailed} @${Math.round(performance.timeOrigin + performance.now())}`)
    console.log(`[startup] 占位页移除（界面可见） @${Math.round(performance.timeOrigin + performance.now())}`)
    window.dispatchEvent(new Event('app-visible'))
  }, 12000)
} else {
  // 没有占位页的窗口（理论上不会发生）：直接广播，否则小组件要等 App 里的兜底计时才建
  window.dispatchEvent(new Event('app-visible'))
}

