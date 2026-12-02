#!/usr/bin/env node
// =========================================================================
// run-probes.cjs —— 探针板块总闸
//
// 为什么要单独一层：探针的价值在于「发现问题就非零退出」，但过去它们散在
// testjs/probe 下、谁跑谁看输出，从不进 npm test。结果外键被放宽成静默脏写、
// 路由把 400 降成 500 时，自动化视角一直是绿的（v8 · T01-01 / Q4-02）。
//
// 约定：
//   · 只有「自带 assert + 失败 exit 非 0」且无 GUI 依赖的探针才登记进白名单；
//   · 未登记的探针不会被 npm test 执行（避免把需要 Electron/截屏的探针拖进 CI）；
//   · 任一探针非零退出 → 本板块失败 → npm test 失败。
//
// 跑法：node testjs/run-probes.cjs
// =========================================================================
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.join(__dirname, '..')

// 白名单：新增探针时先补断言与退出码，再登记到这里
const PROBES = [
  'testjs/probe/fk-reject-probe.cjs',
  // IPC 四件套（X1-02）：都自带断言 + 失败非零退出、不依赖 Electron 运行时
  'testjs/probe/ipc-guard-probe.cjs',
  'testjs/probe/ipc-policy-probe.cjs',
  'testjs/probe/ipc-usage-probe.cjs',
  'testjs/probe/main-ipc-contract-probe.cjs',
  // 写入路径审计：未建档 / 改名未重认 / 成员未回填 id 都必须让自动化变红（T02-07）
  'testjs/probe/student-write-paths-probe.cjs',
  // 异步竞态守卫的静态回归：自带 AST 断言 + 自检、失败 exit 1、无 GUI 依赖（C-031）
  'testjs/probe/race-guard-probe.cjs',
  // 失败后 UI 回滚（V9-T02a-01）：自带断言 + 失败 exit 1、无 GUI 依赖
  'testjs/probe/rollback-probe.cjs',
  // 跨库裸 id 状态回归（V9-T02a-01）：自带断言 + 自检、失败 exit 1、无 GUI 依赖
  'testjs/probe/slug-scope-probe.cjs',
  // 数据管理导出链路（V9-T02a-07）：表清单→取数→打 zip（含收据进包）全走真路由，
  // 自带断言、失败 exit 1、无 GUI 依赖。此前一直没入口，收据目录按旧布局写死也没人发现。
  'testjs/probe/data-export-probe.cjs',
  // 部分更新 / 跨字段校验 / 名额上限：真 express 路由 + 内存库，自带断言与失败退出码。
  'testjs/probe/data-write-guards-probe.cjs',
]

const results = []
const t0 = Date.now()
for (const rel of PROBES) {
  const t = Date.now()
  console.log(`\n----- probe: ${rel} -----`)
  // 白名单登记了但文件不存在，必须与「探针跑起来断言失败」分开报：
  // 两者原因完全不同（一个是登记写错/文件被删，一个是真回归），
  // 以前都打 FAIL，看日志的人会朝错误方向查（V9-T03-04）。退出码也分开。
  if (!fs.existsSync(path.join(ROOT, rel))) {
    console.log('!! 白名单登记了但文件不存在（不是断言失败）')
    results.push({ rel, status: 'MISSING', ok: false, ms: Date.now() - t })
    continue
  }
  const r = spawnSync(process.execPath, [path.join(ROOT, rel)], { cwd: ROOT, stdio: 'inherit' })
  const ok = r.status === 0
  results.push({ rel, status: ok ? 'PASS' : 'FAIL', ok, ms: Date.now() - t })
}

console.log('\n========================================================')
console.log('探针汇总：')
for (const x of results) {
  const mark = x.status === 'PASS' ? '✓' : (x.status === 'MISSING' ? '?' : '✗')
  console.log(`  ${mark} ${x.rel.padEnd(42)} ${x.status}  (${x.ms}ms)`)
}
console.log(`合计 ${Date.now() - t0}ms`)
const missing = results.filter((x) => x.status === 'MISSING')
const failed = results.filter((x) => x.status === 'FAIL')
if (missing.length) console.log(`\n⚠ 白名单有 ${missing.length} 个文件不存在：${missing.map((x) => x.rel).join('、')}`)
// 退出码分开：2 = 白名单登记错误（脚本/配置问题），1 = 探针真失败（代码回归）
process.exit(missing.length ? 2 : (failed.length ? 1 : 0))
