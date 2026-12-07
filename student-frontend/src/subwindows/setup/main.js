import { createApp } from 'vue'
import { createPinia } from 'pinia'
import Setup from './Setup.vue'
// 复用全局主题变量（:root 默认值），使引导窗口与主界面配色一致
import '../../styles/index.css'
import { loadThemeStyles } from '../../styles/themeLoader'
import { useThemeStore } from '../../stores/theme'
import { setupApiClient, backendBaseUrl } from '../../utils/httpClient'
import { INVOKE } from '../../electronChannels.js'
import { vPwd } from '../../directives/passwordReveal.js'

// 各窗口共用的 axios 装配：baseURL、登录态注入、后端重启期间的退避重试、安全通道加密。
// 引导页「改储存目录」会重启后端，期间的网络错误由拦截器等就绪后自动重试。
setupApiClient({ baseURL: backendBaseUrl() })

// 挂载前等样式就绪：构建产物里的 CSS 已改为非阻塞加载（media="print" + onload 切回 all），
// 等它应用后再渲染，避免界面一闪无样式。dev 下样式由 Vite 用 JS 注入、没有 link 标签，立即完成；
// 2s 兜底避免极端情况把界面卡在未挂载状态。
const stylesReady = Promise.all(
  [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => new Promise((resolve) => {
    if (l.sheet) return resolve()
    const done = () => resolve()
    l.addEventListener('load', done)
    l.addEventListener('error', done)
    setTimeout(done, 2000)
  }))
)

// 解析首屏画面：低版本提示优先（主进程 launch-plan），否则欢迎页。
// 支持 URL ?screen=warning|welcome|wizard 直接预览——浏览器打开 setup.html 也能看指定画面。
// 结果同步存到 lastLaunch：挂载链失败时兜底重建应用也要用**真实**的首屏，
// 不能硬编码 welcome —— 否则低版本警告会被吞掉，用户被当成正常首次启动（审查 v5 · V5-045）。
let lastLaunch = { screen: 'welcome', plan: { warn: false, setup: true } }
async function resolveLaunch() {
  let plan = { warn: false, setup: true }
  let forced = ''
  try {
    forced = new URLSearchParams(location.search).get('screen') || ''
    const p = await window.electron?.invoke?.(INVOKE.LAUNCH_PLAN)
    if (p) plan = p
  } catch (_) {} // best-effort: 启动计划读不到时用默认方案
  if (forced === 'warning' || forced === 'recover' || forced === 'welcome' || forced === 'wizard') {
    lastLaunch = { screen: forced, plan }
    return lastLaunch
  }
  // 数据疑似被移动优先于欢迎页：有标记但找不到库时，先让用户决定指回旧目录还是重新引导
  lastLaunch = { screen: plan.warn ? 'warning' : plan.recover ? 'recover' : 'welcome', plan }
  return lastLaunch
}

// 先解析画面、再等样式，二者就绪后才挂载：避免先渲染欢迎页再跳到提示页的闪动。
//
// ⚠️ 这条链失败时不能静默：链尾无 catch → unhandled rejection，且 app 永不 mount
// → 用户看到**空白初始化窗口**，不知道出了什么事。
// 兜底：样式加载失败也照样挂载（退回基础主题配色），错误打控制台。
Promise.all([stylesReady, resolveLaunch()]).then(async ([, launch]) => {
  const app = createApp(Setup, { initialScreen: launch.screen, plan: launch.plan })
  const pinia = createPinia()
  app.use(pinia)
  app.directive('pwd', vPwd)
  // 套用当前主题：默认「毛玻璃（glass）」，用户在引导内切换后即时生效。
  // applyTheme 内的 theme-chrome 通知来自非主窗口，主进程会直接忽略（见 electron/main.js）。
  useThemeStore(pinia).applyTheme()
  // 等当前主题的按需样式就绪（applyTheme 已触发加载）后再挂载，避免闪一下基础主题配色。
  await loadThemeStyles(document.documentElement.dataset.theme, document.documentElement.dataset.mode)
  app.mount('#setup-app')
}).catch((err) => {
  console.error('[setup] 初始化失败，按基础主题继续挂载', err)
  // 用 resolveLaunch 已解析出的真实首屏与 launch-plan（低版本警告不能因为样式加载失败被吞掉）
  const app = createApp(Setup, { initialScreen: lastLaunch.screen, plan: lastLaunch.plan })
  const pinia = createPinia()
  app.use(pinia)
  app.directive('pwd', vPwd)
  useThemeStore(pinia).applyTheme()
  app.mount('#setup-app')
})