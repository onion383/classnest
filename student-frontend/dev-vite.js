// =========================================================================
// dev-vite.js —— 直连 Vite 开发服务器（跳过 npm 套娃）
//
// 为什么需要这个文件：根 package.json 的脚本是 `cd student-frontend && npm run dev`，
// 在 Windows 上这要拉两层 npm（根 npm → 子 npm → 才轮到 vite）。实测（v8.3.4）：
//   · 经两层 npm：墙钟 2683ms（vite 自报 ready 仅 1223ms）→ 白等 1460ms
//   · 直连 vite  ：墙钟 1544ms（vite 自报 ready 1347ms）→ 开销仅 197ms
// 差额约 1.1s 全是进程启动开销，跟编译无关。concurrently 直接 spawn node 可完全省掉。
//
// 用法：
//   node student-frontend/dev-vite.js            # 等价于原来的 npm run dev
//   node student-frontend/dev-vite.js --port 5175 --strictPort
//   node student-frontend/dev-vite.js --vue36    # 走 Vue 3.6 预览通道（npm run dev:new）
//   node student-frontend/dev-vite.js --vue36 build  # 用 3.6 构建（npm run build:new）
//   node student-frontend/dev-vite.js --vue36 --vdom build  # 3.6 纯 VDOM 对照组（忽略 vapor 标记）
//
// --vue36 由本启动器翻译成环境变量 VUE_CHANNEL=36 传给 Vite（见 vite.config.js），
// 自己并不传给 vite —— Vite 不认识这个参数，会直接报错退出。
// --vdom 同理翻译成 VUE_VAPOR=0，只在与 --vue36 同用时有效。
// 其余参数（含 build 子命令）原样透传。
//
// 调用位置随意：从仓库根要写全路径 node student-frontend/dev-vite.js build；
// cd 进 student-frontend 后写 node dev-vite.js build 与之等价。
// 本启动器已把子进程 cwd 固定为脚本所在目录（见下方 cwd: dir），
// 且 vite.config.js 用 import.meta.dirname 解析 splash/ 与 dist/，与调用方 cwd 无关。
// =========================================================================
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const viteBin = path.join(dir, 'node_modules', 'vite', 'bin', 'vite.js')

const rawArgs = process.argv.slice(2)
const useVue36 = rawArgs.includes('--vue36')
const vdomOnly = rawArgs.includes('--vdom')
const viteArgs = rawArgs.filter((arg) => arg !== '--vue36' && arg !== '--vdom')

if (vdomOnly && !useVue36) {
  console.error('[dev-vite] --vdom 只用于 3.6 纯 VDOM 对照，必须与 --vue36 同用')
  process.exit(1)
}

// 显式设置或清掉 VUE_CHANNEL：否则在已 export VUE_CHANNEL=36 的终端里跑普通 dev，
// 会莫名其妙用上 3.6，排查起来很费时间。
const env = { ...process.env }
if (useVue36) env.VUE_CHANNEL = '36'
else delete env.VUE_CHANNEL
// 同理清掉 VUE_VAPOR，避免上一条命令的 --vdom 残留到下一次普通 dev
if (vdomOnly) env.VUE_VAPOR = '0'
else delete env.VUE_VAPOR

// stdio: 'inherit' 保留 vite 的彩色输出与 Ctrl+C 行为，与直接跑 npm run dev 观感一致
const child = spawn(process.execPath, [viteBin, ...viteArgs], {
  cwd: dir,
  stdio: 'inherit',
  env,
  windowsHide: false,
})

// 依赖没装时 spawn 直接 ENOENT（没有子进程可 exit），不监听就是一句难懂的堆栈。
child.on('error', (err) => {
  const hint = err && err.code === 'ENOENT'
    ? '找不到 Vite，请先在项目根目录执行 npm install'
    : (err && err.message) || '未知错误'
  console.error(`[dev-vite] 启动失败：${hint}`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  // concurrently 的 --kill-others 会发信号；被信号杀掉时按 0 退出，避免刷一屏错误码
  process.exit(code ?? (signal ? 0 : 1))
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (!child.killed) child.kill()
  })
}
