#!/usr/bin/env node
// =========================================================================
// ci-test-job.cjs —— CI「测试」job 的全部闸门，唯一定义
//
// 为什么要有这一层：以前 .github/workflows/ci.yml 的 test job 和本地 ci:staged 各写
// 一份闸门清单，反复漂移 —— 本地快测不含 build + 冒烟、冒烟又漏 --require-pass，
// 于是「本地全绿、CI 红」。这里把 CI test job 的每道闸门写成一份跨平台脚本，
// CI workflow 与 ci:staged 都调它，物理上只有一处定义，不会再缺斤少两。
//
// 与 CI 的对应关系（ci.yml test job）：
//   检出 / npm ci / setup-node —— GitHub Actions 专属，留在 workflow（含缓存）
//   其余全部由本脚本承担，顺序与 CI 一致：
//     版本号一致性 / ESLint / 错误边界 strict / ipc-policy / channels /
//     schema / npm test / build / 起 Vite + 带 require-pass 冒烟
//   docs:verify / coverage / guards 由 npm test 内的 run-all.js 跑（同一脚本同参数），
//   此处不再重复跑一遍；错误边界只保留 strict 版（run-all 里是非 strict 版，两者不同）。
//
// 用法：
//   node testjs/tools/ci-test-job.cjs          全量（CI 原样）
//   node testjs/tools/ci-test-job.cjs --fast   跳过 build + 冒烟（本地日常快测）
// 退出码：0 = 全过；1 = 有闸门失败。
// =========================================================================
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const args = process.argv.slice(2)
const fast = args.includes('--fast')
// --units-only=a,b：本地按改动选测时由 ci-staged 传入，只喂给快测里的 units 板块。
// 不透传其它参数，避免把上游的 --full/--impact 之类误塞进 npm test。
const unitsOnlyArgs = args.filter((a) => a.startsWith('--units-only='))

const checks = []
function run(label, cmd, args_, cwd = ROOT) {
  const t = Date.now()
  const r = spawnSync(cmd, args_, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  checks.push({ label, ok: r.status === 0, ms: Date.now() - t })
  return r.status === 0
}
function checkVersion() {
  const t = Date.now()
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  const iss = fs.readFileSync(path.join(ROOT, 'electron/inno/setup.iss'), 'utf8')
  const m = /#define MyAppVersion "([^"]+)"/.exec(iss)
  const hasIsl = fs.existsSync(path.join(ROOT, 'electron/inno/ChineseSimplified.isl'))
  const ok = !!m && m[1] === pkg && hasIsl
  if (!m) console.log('版本号检查失败：setup.iss 中未找到 MyAppVersion')
  else if (m[1] !== pkg) console.log(`版本号不一致：package.json=${pkg} setup.iss=${m[1]}`)
  else if (!hasIsl) console.log('缺少 electron/inno/ChineseSimplified.isl')
  else console.log(`版本号一致：${pkg}`)
  checks.push({ label: '版本号一致性', ok, ms: Date.now() - t })
}

// 冒烟闸门：起 Vite → 等端口 → 带 require-pass 跑 smoke → 停 Vite。
// 与 CI 原 pwsh 步骤逐项对齐：secure-channel-retry 用裸 ESM import，只有 Vite 实时转译能跑。
function runSmoke() {
  const t = Date.now()
  const port = require(path.join(ROOT, 'config/ports.cjs')).frontendPort
  // detached + 进程组终止：Vite 会派生子进程，只 kill 主进程会留下孤儿占端口。
  const vite = spawn(process.execPath, [path.join(ROOT, 'student-frontend/dev-vite.js')],
    { cwd: ROOT, stdio: 'ignore', detached: process.platform !== 'win32' })
  let ok = false
  try {
    let ready = false
    for (let i = 0; i < 60; i++) {
      const probe = spawnSync(process.execPath, ['-e',
        `require('node:http').get('http://127.0.0.1:${port}/',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))`,
      ], { cwd: ROOT, timeout: 3000 })
      if (probe.status === 0) { ready = true; break }
      spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},500)'], { cwd: ROOT })
    }
    if (!ready) {
      console.log(`Vite 开发服务器 30s 内未就绪（端口 ${port}），冒烟测试无法运行`)
    } else {
      ok = run('冒烟 smoke', 'npm', ['run', 'smoke', '--',
        '--require-pass=secure-channel-retry',
        '--require-pass=undo-batch-test',
        '--require-pass=cadre-undo-test',
        '--require-pass=unzip-safe-test',
        '--require-pass=api-routes-test',
      ])
    }
  } finally {
    if (!vite.killed) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(vite.pid), '/T', '/F'], { stdio: 'ignore' })
      } else if (vite.pid) {
        try { process.kill(-vite.pid, 'SIGTERM') } catch (_) { /* 进程已退出 */ }
      }
      vite.killed = true
    }
  }
  if (!checks.some((c) => c.label === '冒烟 smoke')) checks.push({ label: '冒烟 smoke', ok, ms: Date.now() - t })
}

console.log('========================================================')
console.log(fast ? 'CI 闸门（快测：跳过 build + 冒烟）' : 'CI 闸门（全量，与 ci.yml test job 一致）')
console.log('========================================================\n')

checkVersion()
run('ESLint', 'npm', ['run', 'lint'])
run('错误边界 strict', 'npm', ['run', 'check:boundaries:strict'])
run('IPC 策略同源', 'npm', ['run', 'check:ipc-policy'])
run('IPC 通道同源', 'npm', ['run', 'channels:gen', '--', '--check'])
run('schema 对账', 'npm', ['run', 'check:schema'])
// docs:verify / 覆盖矩阵 / 守卫台账由下面 npm test 内的 run-all.js 承担（同一脚本同参数）。
// 选测模式（--units-only）只收窄 units 板块，behavior/probe/静态闸门照常全跑。
// 无选测时保持原样 ['test']：units/meta/audit-coverage.test.js 用 /['test']/ 钉住这一行。
const testArgs = unitsOnlyArgs.length ? ['test', '--', ...unitsOnlyArgs] : ['test']
run('快测 units/behavior/probe', 'npm', testArgs)

if (!fast) {
  const buildOk = run('build', 'npm', ['run', 'build'])
  if (buildOk) runSmoke()
}

console.log('\n========================================================')
for (const c of checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.label.padEnd(26)} ${c.ok ? 'PASS' : 'FAIL'}  (${c.ms}ms)`)
const failed = checks.filter((c) => !c.ok)
console.log(failed.length ? `\n✗ ${failed.length} 项未通过` : '\n✓ 全部通过')
process.exitCode = failed.length ? 1 : 0
