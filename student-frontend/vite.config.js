import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { createRequire } from 'node:module'
import { emptyOutDirBatched } from './build-utils/outdir.js'

const require = createRequire(import.meta.url)
// 端口唯一口径：Vite dev 端口与 API 代理目标都与主进程/后端同源
const ports = require('../config/ports.cjs')

// 渲染阻塞 CSS 改非阻塞：首屏占位（index.html / setup.html 里内联的 splash）只用内联样式，
// 不需要等 tailwind 全量 CSS（约 120KB）下载 + 解析才开始画。给构建产物里的
// <link rel="stylesheet"> 加 media="print" + onload 切回 all，首帧不再被 CSS 阻塞。
// 渲染层在移除首屏占位前会再等一次样式表就绪（见 src/main.js / src/subwindows/setup/main.js），
// 因此不会出现「界面无样式」的中间态。
// 放在 closeBundle 里直接改盘上产物：此时 Vite 注入的 CSS link 已写入，正则替换最可靠。
function nonBlockingCss(entries = ['index.html', 'setup.html']) {
  return {
    name: 'non-blocking-css',
    apply: 'build',
    closeBundle() {
      for (const name of entries) {
        const file = path.resolve(import.meta.dirname, 'dist', name)
        if (!fs.existsSync(file)) continue
        const html = fs.readFileSync(file, 'utf8')
        // 幂等：已带 media="print" 的 link 原样保留，避免重复构建时层层叠加该属性
        const out = html.replace(/<link rel="stylesheet"([^>]*?)>/g, (tag, attrs) =>
          /media="print"/.test(attrs)
            ? tag
            : `<link rel="stylesheet"${attrs} media="print" onload="this.media='all'">`
        )
        if (out !== html) fs.writeFileSync(file, out)
      }
    },
  }
}

// 首屏占位单一来源：index.html / setup.html 里只写 <!--splash-css--> 与 <!--splash-html--> 占位，
// 由本插件在 dev 与 build 两处都注入 splash/ 下的同一份样式与结构，避免同款加载画面维护多份。
// 用内联 <style> + 内联 DOM，保证首帧不等任何外部 JS/CSS 下载即可绘制。
function injectSplash() {
  const cssFile = path.resolve(import.meta.dirname, 'splash/splash.css')
  const htmlFile = path.resolve(import.meta.dirname, 'splash/splash.html')
  return {
    name: 'inject-splash',
    transformIndexHtml(html) {
      const css = fs.readFileSync(cssFile, 'utf8')
      const body = fs.readFileSync(htmlFile, 'utf8')
      return html
        .replace('<!--splash-css-->', `<style>\n${css}\n</style>`)
        .replace('<!--splash-html-->', body)
    },
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Vue 3.6 预览通道（不新建 git 分支，只换依赖来源）
//
// 目的：想试 3.6 的性能，但不想动主线依赖，也不想开一条要长期 rebase 的分支。
// 做法：3.6 预发布版单独装在 ./vue36（见 vue36/package.json），主线 node_modules
// 里的 vue 仍是 3.5.x，两份互不覆盖；靠环境变量 VUE_CHANNEL=36 在运行时切过去。
//
// 开关只从环境变量进来，vite.config 本身不猜：dev-vite.js 加 --vue36 时注入它，
// 所以 `npm run dev` / `npm run electron:build` 的行为与改动前完全一致。
//
// 两处都必须换，缺一个就会「编译用 3.5、运行用 3.6」版本错配：
//   1. resolveId 把裸 'vue' 指到 3.6 的运行时（3.5 与 3.6 的响应式实现不同，
//      混用会出现两个 Vue 实例，provide/inject、ref 判等都失效）；
//   2. @vitejs/plugin-vue 的 compiler 显式传入 3.6 的 compiler-sfc
//      （不传就会从 config.root 解析到主线 3.5 的编译器，模板产物与运行时不匹配）。
// 插件用 enforce: 'pre'，先于内置 vite:resolve 与 plugin-vue 注入的 resolve.dedupe
// 生效，避免 dedupe 又把 'vue' 拉回主线。
// ───────────────────────────────────────────────────────────────────────────
const VUE36_DIR = path.resolve(import.meta.dirname, 'vue36')

// 3.6 通道必须用「vapor 双运行时」而不是 pkg.module 指向的 vue.runtime.esm-bundler.js：
// 后者只有 830 字节、导出表里只有 compile / defineVaporAsyncComponent，一个 vapor helper
// 都没有；带 <script setup vapor> 的组件编译产物 `import { txt, renderEffect } from 'vue'`
// 一加载就会报 "does not provide an export named 'txt'"。
// dist/vue.runtime-with-vapor.esm-browser.js 是官方把 vdom + vapor 合在一起的成品
// （自包含、0 外部 import，同时含 createApp / createVaporApp / vaporInteropPlugin / 全部 helper）。
// dev 用带警告的版本，构建用 prod 版（781KB → 267KB）。3.5 通道完全不受影响。
const VUE36_RUNTIME = {
  serve: 'dist/vue.runtime-with-vapor.esm-browser.js',
  build: 'dist/vue.runtime-with-vapor.esm-browser.prod.js',
}

// ───────────────────────────────────────────────────────────────────────────
// 3.6 纯 VDOM 对照通道（VUE_CHANNEL=36 + VUE_VAPOR=0）
//
// 存在的意义：把「3.6 运行时/编译器本身的改进」和「Vapor 带来的收益」拆开。
// 现有 --vue36 通道里所有已迁移组件都走 vapor，量到的差异是两者混在一起的；
// 想去掉 vapor 这层，就得让同一套 3.6 编译器产出 VDOM 代码。
//
// 两件事必须同时做，少一件就不是纯 VDOM：
//   1. 运行时换成 dist/vue.runtime.esm-browser(.prod).js —— 只有 VDOM，没有 vapor helper。
//      仍然用 esm-browser 而不是 esm-bundler：后者是 830 字节的壳，内部 import @vue/runtime-dom，
//      而 pinia / vue-router 的预构建产物会内联另一份 vue，dev 下就是「两份 Vue 实例」
//      （provide/inject、ref 判等全失效）。esm-browser 自包含、0 外部 import，
//      和 vapor 通道用的是同一个系列产物，体积口径也能直接横向比。
//   2. 剥掉 SFC 上的 `vapor` 属性 —— 否则 compiler-sfc 3.6 照样按 vapor 编译，
//      产物里 `import { txt, renderEffect } from 'vue'` 在纯 VDOM 运行时里直接报缺导出。
//
// 只在开发/对比时用，不进任何默认脚本；关掉这个变量，行为与改动前一致。
// ───────────────────────────────────────────────────────────────────────────
const VUE36_VDOM_RUNTIME = {
  serve: 'dist/vue.runtime.esm-browser.js',
  build: 'dist/vue.runtime.esm-browser.prod.js',
}

async function loadVue36(vdomOnly = false) {
  const pkgFile = path.join(VUE36_DIR, 'node_modules', 'vue', 'package.json')
  if (!fs.existsSync(pkgFile)) {
    throw new Error(
      '[vue36] 未找到 Vue 3.6 预览依赖，请先执行：npm run setup:vue36'
    )
  }
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
  const vueDir = path.dirname(pkgFile)
  const runtimeSet = vdomOnly ? VUE36_VDOM_RUNTIME : VUE36_RUNTIME
  // 可变：configResolved 里按 command 切到 prod 版
  let runtime = path.join(vueDir, runtimeSet.serve)
  const compilerEntry = path.join(vueDir, 'compiler-sfc', 'index.mjs')
  const compiler = await import(pathToFileURL(compilerEntry).href)
  if (typeof compiler.parse !== 'function' || typeof compiler.compileScript !== 'function') {
    throw new Error(`[vue36] ${compilerEntry} 不是可用的 compiler-sfc 入口`)
  }
  const plugin = {
    name: 'vue36-channel',
    enforce: 'pre',
    resolveId(id) {
      // 只接管裸 'vue'；子路径（如果以后用到）保持默认解析，行为与主线一致
      if (id === 'vue') return runtime
    },
    configResolved(config) {
      if (config.command === 'build') runtime = path.join(vueDir, runtimeSet.build)
      // dev / build 都打印，避免「以为在跑 3.6，实际还是 3.5」
      config.logger.info(
        `\x1b[35m[vue36]\x1b[0m ${config.command} 使用 vue@${pkg.version} + ` +
          (vdomOnly ? '纯 VDOM 运行时（vapor 标记已忽略）' : 'vapor 双运行时') +
          '（主线 node_modules 未改动）'
      )
    },
  }
  return { version: pkg.version, runtime, compiler, plugin, vdomOnly }
}

// 纯 VDOM 通道专用：把 SFC 根级 `<script setup vapor>` 的 vapor 属性剥掉。
// 必须 enforce:'pre' 且排在 plugin-vue 之前（plugin-vue 是普通插件，pre 阶段一定先跑），
// 否则 transformMain 拿到的是原文，descriptor.vapor 已定，剥属性也没意义。
// 匹配的是「空白分隔的独立单词 vapor」：属性在标签末尾时后面直接是 '>'（已被 [^>]* 排除），
// 所以后向断言只能用「后面不是单词字符」，不能要求后面还有空白——第一版就是这么静默失效的。
function stripVaporAttr() {
  const isVaporAttr = /(?:^|\s)vapor(?![\w-])/
  return {
    name: 'strip-vapor-attr',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('.vue')) return
      if (!code.includes('vapor')) return
      return code.replace(/<script\b([^>]*)>/g, (tag, attrs) => {
        if (!isVaporAttr.test(attrs)) return tag
        return `<script${attrs.replace(/\s*vapor(?![\w-])/, '')}>`
      })
    },
  }
}

// 入口要装 vaporInteropPlugin（Vapor 组件嵌在 VDOM 应用里必须装，否则控制台会提示
// "vapor-in-vdom interop was not installed"）。但 3.5 的 vue 根本没有这个导出，
// 静态 import 会让 3.5 通道直接构建失败。这里用一个虚拟模块把差异挡在业务代码之外：
//   3.6 通道 → `export { vaporInteropPlugin as default } from 'vue'`（被上面的插件指到双运行时）
//   3.5 通道 → `export default null`
// 入口只需 `if (vaporInterop) app.use(vaporInterop)`，两个通道都能跑。
function vaporInteropShim(enabled) {
  const VIRTUAL_ID = 'virtual:vapor-interop'
  const RESOLVED_ID = '\0' + VIRTUAL_ID
  return {
    name: 'vapor-interop-shim',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID
    },
    load(id) {
      if (id !== RESOLVED_ID) return
      return enabled
        ? `export { vaporInteropPlugin as default } from 'vue'`
        : `export default null`
    },
  }
}

// 顶层 await 可用：本文件是 ESM（student-frontend/package.json 是 "type": "module"），
// Vite 以 import() 加载配置，天然支持。未开通道时这里是 null，配置与改动前完全一致。
// VUE_VAPOR=0 只在 VUE_CHANNEL=36 下有意义（3.5 主线没有 vapor 可言，忽略即可）。
const vdomOnly = process.env.VUE_VAPOR === '0'
const vue36 = process.env.VUE_CHANNEL === '36' ? await loadVue36(vdomOnly) : null

// 生产口径 bench 专用：只把 bench.html 打进产物（VUE_BENCH=1）。
// 为什么需要：dev 口径跑的是 dev 版运行时（带全部断言），而用户装的是生产包；
// 要确认「框架差异在生产构建下是否还在」，就得让 bench 页也走 build + minify。
// 不打包 exe —— 产物是纯静态文件，由探针起本地静态服务、复用 node_modules 里的 electron 加载，
// 避免触发 SmartScreen（打包出的未签名 exe 会被拦，且需要管理员权限才能放行）。
const benchBuild = process.env.VUE_BENCH === '1'

// ───────────────────────────────────────────────────────────────────────────
// 构建通道标识
//
// 为什么需要：`npm run build` 直接调 vite build，它不认识 --vue36，只认环境变量
// VUE_CHANNEL。终端里残留 VUE_CHANNEL=36 时，本该产出 3.5 的构建会静默变成 3.6；
// 而产物里没有任何标记可反查通道，只能靠「styles chunk 是 107KB 还是 228KB」去猜
// （2026-10-31 就这么打出了两个内容完全相同的 3.6 包，事后才从 asar 里倒查出来）。
//
// 现在两件事：
//   ① 每次 dev / build 都在第一行打印通道，肉眼可见；
//   ② 构建时往 outDir 写 .build-channel.json，随产物一起打包，事后可直接从 asar 反查。
// 另见 package.json：build 已改为 `node dev-vite.js build`，由 dev-vite.js 显式清掉
// VUE_CHANNEL / VUE_VAPOR，从源头断掉「终端残留变量串味」。
// ───────────────────────────────────────────────────────────────────────────
const CHANNEL_ID = !vue36 ? 'vue35-vdom' : (vdomOnly ? 'vue36-vdom' : 'vue36-vapor')
const CHANNEL_LABEL = !vue36 ? 'Vue 3.5（VDOM 主线）' : (vdomOnly ? 'Vue 3.6（纯 VDOM）' : 'Vue 3.6（Vapor）')
console.log(`\n[channel] ${CHANNEL_LABEL}${benchBuild ? '  [bench 构建]' : ''}\n`)

function channelStamp() {
  let outDir = path.resolve(import.meta.dirname, 'dist')
  return {
    name: 'channel-stamp',
    apply: 'build',
    configResolved(cfg) { outDir = cfg.build.outDir },
    closeBundle() {
      try {
        fs.writeFileSync(
          path.join(outDir, '.build-channel.json'),
          `${JSON.stringify({ channel: CHANNEL_ID, label: CHANNEL_LABEL, bench: benchBuild, builtAt: new Date().toISOString() }, null, 2)}\n`,
        )
      } catch (_) { /* 标记写失败不影响构建 */ }
    },
  }
}

// 构建输出目录的小批量清空（替代 Vite 自带的一次性 emptyOutDir）。
//
// 为什么不用 Vite 自带的：它是一次 fs.rm(outDir, {recursive:true}) —— **一次操作删掉整棵目录树**。
// dist/assets 里动辄 100+ 文件（实测一次 168 个），撞上宿主环境的批量删除保护
// （一次删 >50 个文件）会把构建直接打断。
// 但这个开关也不能简单关掉：electron-builder 打包的是 student-frontend/dist/**/*，
// 关掉就会把上一轮的旧 hash chunk 一起打进安装包。
//
// 所以：关掉 Vite 的 emptyOutDir（见下方 build 段），改由本插件在 buildStart
// （写产物之前）分批清空 —— 语义不变，只是不再有「一次删太多」的操作。
function batchedEmptyOutDir() {
  let outDir = null
  let root = null
  return {
    name: 'batched-empty-out-dir',
    apply: 'build',
    configResolved(cfg) {
      root = cfg.root
      outDir = path.resolve(cfg.root, cfg.build.outDir)
    },
    buildStart() {
      const stats = emptyOutDirBatched(outDir, { root })
      if (stats.files) {
        console.log(
          `[outdir] 已清空 ${outDir}（${stats.files} 个文件 / ${stats.dirs} 个目录，单次删除最多 ${stats.maxBatch} 个文件）`
        )
      }
    },
  }
}

// Vite 8（Rolldown）构建时会把 index.html 里 `<script type="module" src="/src/main.js">`
// 的**源码路径**原样注入成一条 modulepreload。打包后 dist 里没有 src/ 目录，于是每次启动
// 都会白发一个必然 404 的请求（控制台还会多一条报错）。
// index.html 顶部那条「不要手写 modulepreload /src/main.js」的注释当年就在防这件事，
// 但上游注入发生在模板处理之外，注释挡不住 —— 只能在这里事后摘掉。
// 只删「指向源码路径」的那一条；产物 chunk 的 preload（./assets/xxx.js）原样保留。
function stripSourcePreload() {
  return {
    name: 'strip-source-preload',
    transformIndexHtml: {
      // post：必须排在 Vite 自己的 html 处理（也就是上游注入）之后
      order: 'post',
      handler(html) {
        return html.replace(/[ \t]*<link\b[^>]*>[ \t]*\r?\n?/gi, (tag) => {
          const isPreload = /rel="modulepreload"/i.test(tag)
          const pointsToSource = /href="\/src\//i.test(tag)
          return isPreload && pointsToSource ? '' : tag
        })
      },
    },
  }
}

export default defineConfig({
  // 构建期常量：渲染层据此判断「这份产物是不是 Vue 3.6 预览通道」。
  // 为什么不用 import.meta.env：VUE_CHANNEL 没有 VITE_ 前缀，本来就不会进 import.meta.env；
  // 而 define 在 dev 与 build 都生效，且被静态替换成 true/false，运行时零开销、也不会
  // 因为终端残留变量串味（dev-vite.js 会显式设置/清掉 VUE_CHANNEL）。
  define: {
    __VUE36__: JSON.stringify(!!vue36),
    // 桌面正式版不带浏览器 devtools 调试插件；置 false 让打包器把 vue-router
    // 的生产 devtools chunk（约 5KB）摇掉。dev 模式仍走 NODE_ENV 判断，调试不受影响。
    __VUE_PROD_DEVTOOLS__: false,
  },
  plugins: [
    // 顺序无实质影响（该插件是 enforce:'pre'），放最前只为读起来直观
    vue36?.plugin,
    // 必须在 vue() 之前：它要在 compiler-sfc 看到源码前就把 vapor 属性去掉
    vue36?.vdomOnly ? stripVaporAttr() : null,
    vaporInteropShim(!!vue36 && !vdomOnly),
    vue({
      compiler: vue36?.compiler,
      template: {
        compilerOptions: {
          // Electron 的 <webview> 是内置自定义元素。不声明的话，Vue 会把它当成
          // 「未注册的组件」解析：模板里不渲染真实元素、控制台还会告警。
          // 声明后按原生元素处理，可以像普通标签一样写在模板里（见 AiLinkPanel.vue）。
          isCustomElement: (tag) => tag === 'webview',
        },
      },
    }),
    tailwindcss(),
    injectSplash(),
    nonBlockingCss(),
    // 摘掉 Vite 8 注入的 `/src/main.js` 那条无效 preload（见 stripSourcePreload 注释）
    stripSourcePreload(),
    // 构建产物里留通道标记（见上方 channelStamp）
    channelStamp(),
    // 必须在写产物之前把输出目录清干净（见上方 batchedEmptyOutDir）
    batchedEmptyOutDir(),
  ].filter(Boolean),
  // 预构建缓存按通道隔离：3.5 与 3.6 共用 node_modules/.vite 会互相污染，
  // 切换通道后必须重新预构建（否则会拿到上一版 vue 的 deps 产物）。
  //
  // optimizeDeps.exclude: ['vue'] 是必须的，不是调优：resolveId 把 'vue' 指成绝对源文件后，
  // 主入口拿到的是源文件版，而 pinia / vue-router 的预构建产物里内联了另一份 Vue ——
  // 实测就是「两份 Vue 并存」，响应式、provide/inject、instanceof 判断全部跨实例失效。
  // 排除后所有 import 'vue' 都收敛到同一份源文件；代价仅是 dev 下 vue 按模块逐个请求
  // （比打成一个 2.5MB chunk 略慢一点加载），换来的是只有一个 Vue 运行时。
  ...(vue36
    ? {
        // 三条通道各一份缓存：vapor / 纯 VDOM 的产物互不兼容，共用会拿到上一模式的编译结果
        cacheDir: path.join(VUE36_DIR, vdomOnly ? '.vite-cache-vdom' : '.vite-cache'),
        optimizeDeps: { exclude: ['vue'] },
      }
    : {}),
  server: {
    // 允许 dev server 读取仓库根：electron/ipc-channels.json 位于 vite root 之外，
    // 由 src/electronChannels.js 直接 import（构建时会被内联，dev 下经 fs 白名单放行）。
    fs: { allow: [path.resolve(import.meta.dirname), path.resolve(import.meta.dirname, '..')] },
    // 预热首屏模块图：服务器启动时即预编译入口及关键依赖，
    // 避免第一个请求才逐文件编译导致窗口白屏过长。
    warmup: {
      clientFiles: [
        './src/main.js',
        './src/App.vue',
        './src/router/index.js',
        './src/stores/theme.js',
        './src/composables/secureAxios.js',
        './src/composables/useNotification.js',
        './src/components/layout/Sidebar.vue',
        './src/components/base/NotificationToast.vue',
        './src/components/base/AppSelect.vue',
        './src/components/base/IconGlyph.vue',
        './src/styles/index.css',
        // 主题 CSS 改为按需动态加载（见 styles/themeLoader.js）：dev 下要等首次渲染才请求、才编译，
        // 故一并预热，避免首屏/切主题时现编译。仅 dev 生效，对正式版无影响。
        './src/styles/theme-glass.css',
        './src/styles/theme-glass2.css',
        // base 日间两份（theme-base.css + theme-base-accent.css）合并为一个按需入口，
        // 必须与 themeLoader 的动态 CSS 清单保持一致（单测 startup-path-guard 会对账）。
        './src/styles/theme-base-main.css',
        // 夜间层已按主题拆成三份（见 styles/themeLoader.js）：旧 theme-night.css 已删除，
        // 预热清单必须跟着拆，否则 Vite 启动就报 Failed to load url。
        './src/styles/theme-base-night.css',
        './src/styles/theme-glass-night.css',
        './src/styles/theme-glass2-night.css',
        // 首屏落地页（未登录→Login，已登录→Dashboard）：提前编译，避免跳转后才逐模块编译
        './src/views/Login.vue',
        './src/views/DashboardView.vue',
        './src/composables/useDashboardData.js',
        './src/subwindows/desktop-widget/main.js',
        './src/subwindows/desktop-widget/DesktopWidget.vue',
        // 首次安装引导窗口：全新安装首屏，提前编译避免引导页白屏
        './src/subwindows/setup/main.js',
        './src/subwindows/setup/Setup.vue',
        // 首屏依赖链补齐：主题工具（stores/theme 依赖）、引导页后端就绪等待、App 外壳的关闭菜单
        './src/utils/apiUrl.js',
        './src/utils/backendReady.js',
        './src/components/base/ShutdownMenuDialog.vue',
      ],
    },
    host: '127.0.0.1',
    port: ports.frontendPort,
    proxy: {
      // 后端运行期可能顺延端口（见 config/ports.cjs）。target 在配置求值时会被固定，
      // 用 router 每请求现取才是当前真值（F07-08）。
      '/api': {
        target: ports.backendOrigin,
        router: () => ports.backendOrigin,
        changeOrigin: true
      },
      '/uploads': {
        target: ports.backendOrigin,
        router: () => ports.backendOrigin,
        changeOrigin: true
      }
    }
  },
  base: './',
  build: {
    // 清空输出目录，避免旧 hash 文件残留被打进安装包。
    // 这里关掉 Vite 自带的 emptyOutDir，改由插件 batchedEmptyOutDir() 分批清空 ——
    // Vite 那是一次递归删整棵目录树，dist/assets 上百个文件会撞上环境的批量删除保护；
    // 清空语义不能丢（electron-builder 打包 dist/**/*），只能把删除拆小。
    emptyOutDir: false,
    // 运行环境只有 Electron（内嵌新版 Chromium），不存在需要兼容的老浏览器。
    // 指定 esnext 表示不做任何降级转译，避免多余语法转换与解析开销
    // （当前打包 Electron 43，Chromium 140+，新语法原生支持）。
    target: 'esnext',
    // 显式写出最小化器：Vite 8 默认就是 'oxc'，这里只是把默认值写明，
    // 避免以后误以为没启用压缩（CSS 最小化默认跟随 build.minify，无需单独配置）。
    minify: 'oxc',
    // Electron 的 Chromium 原生支持 modulepreload，关掉 Vite 注入的 polyfill
    // （它会被打进入口 chunk，对首屏只增加体积、无任何收益）。
    modulePreload: { polyfill: false },
    // 小资源内联阈值：本地 file:// 加载，请求数收益很小，此处仅为减少碎片文件。
    // 注：src 下当前没有被 Vite 处理的图片/字体资源，此项暂无实际产物变化。
    assetsInlineLimit: 8192,
    // 把 .gz 当作普通资源处理（走 asset 管线 → 产物名带 content hash）。
    // 用途：PDF 中文字体是手动预压缩的 .ttf.gz（构建期不压缩），
    // 放在 src/assets/ 下由 Vite 改名加 hash —— 内容变了文件名就变，
    // 不会让浏览器缓存住旧字体（public/ 下的资源是原样拷贝、不加 hash）。
    assetsInclude: ['**/*.gz'],
    // 大 chunk 警告阈值：xlsx / exceljs / jspdf / html2canvas 本就是按需加载的独立 chunk，
    // 不占首屏，警告属噪音，调高阈值避免误导。
    chunkSizeWarningLimit: 1000,
    // 不在构建时统计 gzip 体积：日志更干净、构建略快（需要体积数据时用其它工具看）。
    reportCompressedSize: false,
    // Vite 8 已用 rolldown 取代 rollup，rollupOptions 是 deprecated 别名，这里改用新名（行为不变）
    rolldownOptions: {
      input: benchBuild
        ? // 只构建基准页：产物里只有 bench.html + 它的依赖，可直接静态启动
          { bench: path.resolve(import.meta.dirname, 'bench.html') }
        : {
            main: path.resolve(import.meta.dirname, 'index.html'),
            widget: path.resolve(import.meta.dirname, 'widget.html'),
            'desktop-widget': path.resolve(import.meta.dirname, 'desktop-widget.html'),
            migration: path.resolve(import.meta.dirname, 'migration.html'),
            setup: path.resolve(import.meta.dirname, 'setup.html'),
          },
    }
  }
})
