#!/usr/bin/env node
// ci-staged.cjs —— 提交前一键验证：在隔离 worktree 里模拟「提交后的 HEAD」跑 CI 闸门
//
// 用法：
//   npm run ci:staged              静态闸门 + 快测（默认，约 1 分钟；单测按改动选测）
//   npm run ci:staged -- --no-impact  单测跑全量（与 CI 完全同构，改动面大时用）
//   npm run ci:staged -- --full    再加 build + 冒烟（对齐 CI 的 test job，约 3 分钟）
//   npm run ci:staged -- --keep    失败时保留 worktree 供排查（默认无论成败都清理）
//
// 选测（默认开启）：
//   用 testjs/tools/test-impact.cjs 按暂存区改动挑相关单测，改一个 .vue 通常只剩几个文件。
//   四种情况自动退回全量，宁可慢也不给“只跑了 3 个测试就绿了”的假安全感：
//     · 暂存区含 testjs/ 改动（测试资产自身变了，选测依据本身失真）
//     · 改动文件超过 30 个
//     · 没有命中任何单测（零命中不等于改动安全）
//     · 命中超过 120 个（收益已被并行调度吃掉，全量反而更省心）
//   behavior / probe / 各静态闸门不受影响，永远全跑。
//
// 为什么需要它：
//   CI 跑的是提交后的 HEAD，不含工作区里未提交的改动。本地直接跑检查时，
//   并行会话的未提交文件会混进来，导致「本地绿、CI 红」或反之。
//   本脚本建一个 detach worktree，把暂存区 patch 应用上去，得到与 CI 一致的代码状态，
//   在那里跑全套闸门，全绿才让提交。
//
// 闸门清单与 CI（.github/workflows/ci.yml 的 test job）逐项对齐：
//   版本号一致性 / lint / boundaries / ipc-policy / channels / schema /
//   docs:verify / coverage / guards / 快测(units+behavior+probe)
//   --full 再加 build + 冒烟（需起 Vite，较慢）。
//
// 依赖：worktree 里没有 node_modules，脚本用 fs.symlinkSync 把它们 junction 到主仓库
//   （Windows junction / POSIX dir symlink），不额外装依赖。
// 清理：无论成败都 remove worktree（--keep 除外），主工作区完全不动。
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const args = process.argv.slice(2)
const full = args.includes('--full')
const keep = args.includes('--keep')
const impact = !args.includes('--no-impact')

// 选测阈值：改动面大 / 命中多时收益消失，直接全量
const CHANGE_LIMIT = 30
const HIT_LIMIT = 120


function run(cmd, args_, cwd, label) {
  const t = Date.now()
  // Windows 下 npm 是 npm.cmd 批处理，必须 shell:true 才找得到；POSIX 无需 shell
  const r = spawnSync(cmd, args_, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  return { ok: r.status === 0, ms: Date.now() - t, label }
}

function git(args_, cwd = ROOT) {
  const r = spawnSync('git', args_, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

// ---------- 0. 前置检查 ----------
const staged = git(['diff', '--cached', '--name-only'])
if (!staged.ok) { console.error('git diff --cached 失败:', staged.err); process.exit(2) }
if (!staged.out) {
  console.error('暂存区为空 —— 先 git add 要提交的文件，再跑 ci:staged。')
  process.exit(2)
}
const stagedFiles = staged.out.split('\n').filter(Boolean)
console.log(`暂存 ${stagedFiles.length} 个文件，开始隔离验证…\n`)

// ---------- 0.5 选测：按暂存区改动挑相关单测 ----------
// 工具本体在 testjs/tools/test-impact.cjs（仓库已有，此前没有任何入口调用它）。
// 返回 null 表示工具执行失败 —— 这种情况必须退回全量，不能把「没选中」当成「没问题」。
function selectUnits(paths) {
  const r = spawnSync(process.execPath,
    [path.join('testjs/tools/test-impact.cjs'), '--json', '--path=' + paths.join(',')],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (r.status !== 0) {
    console.error('选测工具执行失败：', (r.stderr || '').trim())
    return null
  }
  try {
    return JSON.parse(r.stdout).selected || []
  } catch (err) {
    console.error('选测工具输出无法解析：', err && err.message)
    return null
  }
}

let unitsOnly = []
{
  let note
  if (!impact) {
    note = '单测跑全量（--no-impact）'
  } else if (stagedFiles.some((f) => f.startsWith('testjs/'))) {
    note = '暂存区含 testjs/ 改动（测试资产自身变了）→ 单测跑全量'
  } else if (stagedFiles.length > CHANGE_LIMIT) {
    note = `改动 ${stagedFiles.length} 个文件（超过 ${CHANGE_LIMIT}）→ 单测跑全量`
  } else {
    const selected = selectUnits(stagedFiles)
    if (!selected) note = '选测失败 → 单测跑全量'
    else if (!selected.length) note = '改动未命中任何单测 → 单测跑全量（零命中不等于安全）'
    else if (selected.length > HIT_LIMIT) note = `命中 ${selected.length} 个单测（超过 ${HIT_LIMIT}）→ 全量更划算`
    else {
      unitsOnly = selected
      note = `选测：只跑 ${selected.length} 个单测（behavior / probe / 静态闸门仍全跑）`
    }
  }
  console.log(note + '\n')
}

// ---------- 1. 建 worktree ----------
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'classnest-ci-staged-'))
const wt = path.join(workdir, 'tree')
let created = false
try {
  const add = git(['worktree', 'add', '--detach', wt, 'HEAD'])
  if (!add.ok) { console.error('建 worktree 失败:', add.err); process.exit(2) }
  created = true

  // ---------- 2. 应用暂存 patch ----------
  const patchPath = path.join(workdir, 'staged.patch')
  const diff = spawnSync('git', ['diff', '--cached', '--binary'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (diff.status !== 0) { console.error('导出暂存 patch 失败:', diff.stderr); process.exit(2) }
  fs.writeFileSync(patchPath, diff.stdout, 'utf8')
  const apply = git(['apply', patchPath], wt)
  if (!apply.ok) { console.error('应用暂存 patch 失败:', apply.err); process.exit(2) }
  const applied = git(['status', '--short'], wt)
  console.log(`隔离副本已应用 ${applied.out.split('\n').filter(Boolean).length} 个文件（与提交后的 HEAD 一致）\n`)

  // ---------- 3. 链接 node_modules ----------
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  // 只链接 CI test job 真正会装的 3 处依赖。不要因为主仓有 vue36 就顺手链进来 ——
  // 那会让本地全绿、CI 全红（vue36 被 gitignore，CI 不装）；ci:staged 必须和 CI 同构。
  for (const rel of [
    'node_modules',
    'student-backend/node_modules',
    'student-frontend/node_modules',
  ]) {
    const src = path.join(ROOT, rel)
    const dst = path.join(wt, rel)
    if (!fs.existsSync(src) || fs.existsSync(dst)) continue
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.symlinkSync(src, dst, linkType)
  }

  // ---------- 4. 跑闸门 ----------
  // 闸门清单的唯一定义在 ci-test-job.cjs —— CI workflow 与这里都调它，
  // 不再各写一份（以前本地快测漏 build + 冒烟、冒烟漏 --require-pass，导致反复「本地绿 CI 红」）。
  // 默认 --fast 只跑快测；CI 走全量。本地想提前验全量用 `npm run ci:staged -- --full`。
  console.log('调用 CI 闸门脚本（与 .github/workflows/ci.yml 同一份定义）…\n')
  const ciArgs = ['testjs/tools/ci-test-job.cjs']
  if (!full) ciArgs.push('--fast')
  // 选测清单只透传 units，其余板块不受影响
  ciArgs.push(...unitsOnly.map((f) => `--units-only=${f}`))
  const ciRun = spawnSync(process.execPath, ciArgs, { cwd: wt, stdio: 'inherit' })
  const failed = ciRun.status !== 0 ? [{ label: 'CI 闸门' }] : []

  console.log('\n========================================================')
  console.log(failed.length
    ? `\n✗ CI 闸门未通过 —— 修好后重新 git add && npm run ci:staged`
    : '\n✓ 全部通过，可以提交')

  if (failed.length && keep) console.log(`\nworktree 保留在：${wt}`)
  process.exitCode = failed.length ? 1 : 0
} catch (err) {
  console.error('ci-staged 异常:', err && err.stack || err)
  process.exitCode = 2
} finally {
  if (created && !keep) {
    const rm = git(['worktree', 'remove', '--force', wt])
    if (!rm.ok) console.error('清理 worktree 失败:', rm.err)
  }
  if (!keep) fs.rmSync(workdir, { recursive: true, force: true })
}
