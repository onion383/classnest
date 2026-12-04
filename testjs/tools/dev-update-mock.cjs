// =========================================================================
// dev-update-mock.cjs —— 一条命令启动「本地 mock Release + 开发版班集」
//
// 用法：
//   npm run dev:update-mock                  # mock + Vite + Electron
//   npm run dev:update-mock -- --no-digest   # 演示发布资产无 digest 的 size-only 降级
//   npm run dev:update-mock -- --no-manifest   # 演示独立清单缺失时的用户可见告警
//   npm run dev:update-mock -- --tamper-manifest # 演示清单与资产摘要冲突 → 拒装
//   npm run dev:update-mock -- --electron-only  # Vite 已在跑时只起 mock + Electron
//
// 启动后进「关于软件 → 版本更新」即可看到完整流程。假包只会被定位、不会被执行。
// =========================================================================
const { spawn } = require('node:child_process')
const path = require('node:path')
const { createMockUpdateServer } = require('./mock-update-server.cjs')
const { killTree } = require('./killTree.cjs')

const ROOT = path.resolve(__dirname, '../..')

async function main() {
  const args = process.argv.slice(2)
  const electronOnly = args.includes('--electron-only')
  const withDigest = !args.includes('--no-digest')
  const manifestMode = args.includes('--tamper-manifest') ? 'tampered' : (args.includes('--no-manifest') ? 'absent' : 'ok')
  const mock = createMockUpdateServer({ withDigest, manifestMode })
  const origin = await mock.listen()

  console.log(`[dev-update-mock] mock Release：${origin}/releases/latest`)
  console.log('[dev-update-mock] 进「关于软件 → 版本更新」触发；「定位安装包」只定位假包，不执行。')

  // Windows 上 npm 是 .cmd，必须经 shell 才找得到；POSIX 上不需要 shell ——
  // 去掉后 npm 就是直接子进程，配合 detached（自成进程组）让 killTree 能整组收掉。
  const useShell = process.platform === 'win32'
  const child = spawn('npm', ['run', electronOnly ? 'electron' : 'electron:dev'], {
    cwd: ROOT,
    env: { ...process.env, CLASSNEST_UPDATE_MOCK_BASE: origin },
    stdio: 'inherit',
    shell: useShell,
    detached: !useShell,
  })

  let closing = false
  const shutdown = async (code) => {
    if (closing) return
    closing = true
    // 不能只对最外层单独发终止信号：npm → sh → electron 是一条链，
    // 单杀只结束最外层，孙进程继续占着端口（下次跑 EADDRINUSE）。连树收。
    killTree(child)
    try { await mock.close() } catch (_) { /* 已关闭 */ }
    process.exit(code)
  }
  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
  child.on('exit', (code) => shutdown(code == null ? 0 : code))
}

main().catch((err) => {
  console.error('[dev-update-mock] 启动失败：', err)
  process.exit(1)
})
