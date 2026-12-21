#!/usr/bin/env node
// run-all.js —— 全板块总闸：units + behavior + probe + 静态小板块（+ 全量时冒烟最后）
//
// 用法：
//   node testjs/run-all.js          全量（含冒烟），打包前用
//   node testjs/run-all.js --fast   快测（不含冒烟），每次提交用（即 npm test）
//   node testjs/run-all.js --units-only=a.test.js,b.test.js
//                                   只跑点名的单元测试（本地按改动选测用），其余板块照常全跑
//   其余参数（--only= / --skip= / --bail）原样透传给各板块 runner
//
// 调度：
//   · 多核机器（>=8 核）默认把除冒烟外的板块**并行**跑：units 本身已吃满 8 路，
//     剩下的 9 个静态/小板块串行还要白占 ~12s，多出来的核不利用等于浪费。
//   · 4 核（CI）保持串行：并行只会互相抢 CPU，把 units 拖慢。
//   · 冒烟永远最后单独跑（它自己内部已并行，再叠加板块间并行会打满磁盘）。
//   · RUN_ALL_SERIAL=1 可强制串行（排查“并行导致某板块偶发失败”时用）。
//
// 各板块打印自己的 per-file 明细与汇总；本脚本只负责串联与板块级记分。
const { spawn } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')

const args = process.argv.slice(2)
const fast = args.includes('--fast')
// --units-only 只喂给 units：behavior/probe 没有同名文件，转发过去会被判成
// 「没有匹配的测试文件」直接 exit(2)，所以必须在这里剥掉，不能进 passThrough。
const unitsOnly = args
  .filter((a) => a.startsWith('--units-only='))
  .flatMap((a) => a.slice('--units-only='.length).split(',').map((s) => s.trim()).filter(Boolean))
const passThrough = args.filter((a) => a !== '--fast' && !a.startsWith('--units-only='))

const boards = [
  // 守卫台账先跑：它是纯静态扫描（~0.2s），失败信息最具体（哪个文件第几行加了散点守卫），
  // 放在最前面可以最快给出「这次提交是否在给测试资产加债」的结论。
  { name: '守卫台账 guards', script: 'tools/guard-ledger.cjs' },
  { name: '单元 units', script: 'run-units.js' },
  { name: '行为 behavior', script: 'run-behavior.js' },
  // 探针必须进快测：它们是外键/守卫这类「只有故意改坏才看得见」的判据，
  // 不进 npm test 就等于没有闸门（v8 · T01-01）。
  { name: '探针 probe', script: 'run-probes.cjs' },
  // 文档核验、覆盖矩阵、错误处理边界进总闸（C-004）：CI 里虽有独立步骤，但本地只跑
  // npm test 时这些漂移要等 push 才红。三者合计约 11s（相对总闸 ~110s 只多 10%），
  // 慢不构成排除理由；CI 独立步骤保留，便于分开看诊断。
  // boundaries 是静默 catch 的闸门（error-boundary-check.cjs --strict）：
  // 曾因没挂进总闸，10 处漏标 best-effort 一路混到 CI 才炸。
  { name: '文档一致 docs:verify', script: 'tools/docs-verify.mjs' },
  { name: '覆盖矩阵 coverage', script: 'tools/audit-coverage.mjs' },
  { name: '错误边界 boundaries', script: 'tools/error-boundary-check.cjs' },
  // tools 审计（V9-I-04 三类缺口里真正没进总闸的一类）：这些是纯静态、
  // 命中即报的守卫，已清到 0 违规才挂进来。radius-audit 仍有硬编码圆角存量，
  // 不进拦截闸（另行清理）。
  { name: '审计 comment', script: 'tools/comment-audit.js' },
  { name: '审计 模板绑定', script: 'tools/template-binding-audit.mjs' },
  { name: '审计 Vapor 组件', script: 'tools/component-vapor-audit.mjs' },
]
if (!fast) boards.push({ name: '冒烟 smoke', script: 'run-smoke.cjs' })

// 选测清单只喂 units（--only 可重复传，命中任一即选中）。
// 必须写在数组字面量外面：units/meta/audit-coverage.test.js 会把 `const boards = [...]`
// 这段源码抽出来在隔离作用域里 eval（核对闸门清单没丢），字面量里引用外部变量会让它 ReferenceError。
if (unitsOnly.length) {
  boards.find((b) => b.script === 'run-units.js').extra = unitsOnly.map((f) => `--only=${f}`)
}

const CORE_COUNT = os.cpus().length
const PARALLEL = process.env.RUN_ALL_SERIAL !== '1' && CORE_COUNT >= 8

// 单个板块跑一次。buffer=true 时先收进内存，由调用方按 boards 顺序一次吐出，
// 避免几个板块的 PASS 行交错成看不懂的输出（与 run-smoke 的处理口径一致）。
function runBoard(b, { buffer }) {
  const argv = [path.join(__dirname, b.script), ...(b.extra || []), ...passThrough]
  const t = Date.now()
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, {
      cwd: path.join(__dirname, '..'),
      stdio: buffer ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let out = ''
    if (buffer) {
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
    }
    const done = (code) => resolve({ name: b.name, ok: code === 0, ms: Date.now() - t, out })
    child.on('error', () => done(-1))
    child.on('close', (code) => done(code))
  })
}

async function main() {
  const results = []
  const t0 = Date.now()

  // 冒烟永远单独跑：它内部已经 8 路并行，再和别的板块抢磁盘只会互相拖慢
  const smoke = boards.filter((b) => b.name === '冒烟 smoke')
  const head = boards.filter((b) => b.name !== '冒烟 smoke')

  if (PARALLEL) {
    console.log(`（${CORE_COUNT} 核：${head.length} 个板块并行，冒烟最后串行）\n`)
    const rs = await Promise.all(head.map((b) => runBoard(b, { buffer: true })))
    for (const r of rs) {
      if (r.out) process.stdout.write(r.out)
      results.push({ name: r.name, ok: r.ok, ms: r.ms })
    }
  } else {
    for (const b of head) {
      const r = await runBoard(b, { buffer: false })
      results.push({ name: r.name, ok: r.ok, ms: r.ms })
    }
  }
  for (const b of smoke) {
    const r = await runBoard(b, { buffer: false })
    results.push({ name: r.name, ok: r.ok, ms: r.ms })
  }

  console.log('\n========================================================')
  console.log(fast ? '板块汇总（快测）：' : '板块汇总（全量）：')
  for (const x of results) {
    console.log(`  ${x.ok ? '✓' : '✗'} ${x.name.padEnd(16)} ${x.ok ? 'PASS' : 'FAIL'}  (${x.ms}ms)`)
  }
  console.log(`合计 ${Date.now() - t0}ms`)
  process.exit(results.every((x) => x.ok) ? 0 : 1)
}

main()
