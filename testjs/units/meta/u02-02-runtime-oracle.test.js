// =========================================================================
// u02-02-runtime-oracle.test.js —— V10-U02-02 的「不许退回纯静态」守卫
//
// 背景：审查点名 14 个测试文件「全程 read() 源码后正则/indexOf/AST 切片断言」，
// 判据在源码改名/格式化时假红，而在「回放被删掉、只剩正则」时反而假绿。
// 复核下来 13 个已在这一年陆续补了真跑回放（new Function / AsyncFunction /
// await import / 挂真 express），只有 logout-toast 靠行为文件代管。
//
// 但这件事没有任何强制力：谁把那段 `new Function` 删掉，测试照样全绿，
// 「真跑」就悄悄退回纯静态 —— 正好是这条审查意见本身的失效方式。
// 所以这里把「14 个文件各自的行为 oracle 在哪」变成机器可查的不变量：
//   · 文件内必须有一处真的执行产品代码（不是读文本比对）；
//   · 或者用 `@oracle <相对路径>` 指名一个**自己确实在真跑**的文件代管，
//     且该文件必须存在。
// 两个条件都不满足就红，并直接说清缺哪一种。
//
// 判据自身也做了变异反证：把某一行的回放抹掉后，判定函数必须改判为「不合规」。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ROOT } = require('#testjs/paths')

// 审查点名的 14 个文件（V11 · V10-U02-02）。少列一个，这条守卫就漏掉一个。
const AUDITED = [
  'testjs/units/account/account-data-dialog.test.js',
  'testjs/units/account/login-file-picker.test.js',
  'testjs/units/account/logout-toast.test.js',
  'testjs/units/ai/ai-busy-queue.test.js',
  'testjs/units/ai/ai-stream-class-scope.test.js',
  'testjs/units/student/activities-import-undo-key.test.js',
  'testjs/units/student/cadre-tab-no-flicker.test.js',
  'testjs/units/student/cadre-tree-member-remove.test.js',
  'testjs/units/student/class-scope.test.js',
  'testjs/units/student/group-dim-naming-guard.test.js',
  'testjs/units/student/multi-class.test.js',
  'testjs/units/student/score-full-inflight.test.js',
  'testjs/units/student/student-ref-frontend-wiring.test.js',
  'testjs/units/student/todo-center.test.js',
]

// 真跑产品的四种手法。刻意不认 `read()` / 正则 / indexOf —— 那些就是被点名的形态。
// 动态 import 不要求带 await：有的文件把它包在 `load()` 里再 await 调用。
const RUNTIME_SIGNS = [
  /\bnew Function\s*\(/,
  /\bnew AsyncFunction\s*\(/,
  /\bimport\s*\(/,
  /\bcreateBackendDb\s*\(/,
]

function hasRuntime(text) {
  return RUNTIME_SIGNS.some((re) => re.test(text))
}

// 只吃路径字符：注释里 @oracle 后面常紧跟中文说明（「（真跑 …）」），
// 用 \S+ 会把中文括号一起吃进路径里，判定结果变成「文件不存在」。
const ORACLE_RE = /@oracle\s+([\w./-]+)/g
function oraclePaths(text) {
  return [...text.matchAll(ORACLE_RE)].map((m) => m[1])
}

// 判定一个文件是否合规。returns { ok, mode, why }
// 抽成纯函数是为了让「抹掉回放就变红」能被变异反证真跑一遍。
function audit(text) {
  if (hasRuntime(text)) return { ok: true, mode: 'runtime', why: '' }
  const owners = oraclePaths(text)
  if (!owners.length) {
    return { ok: false, mode: 'none', why: '既没有真跑回放，也没有 @oracle 指名行为归属' }
  }
  for (const rel of owners) {
    const abs = path.join(ROOT, rel)
    let ownerText
    try { ownerText = fs.readFileSync(abs, 'utf8') } catch (_) {
      return { ok: false, mode: 'missing', why: `@oracle 指向的文件不存在：${rel}` }
    }
    // 代管的文件必须自己真的在跑产品代码，否则只是把纯静态搬了个家
    if (!hasRuntime(ownerText)) {
      return { ok: false, mode: 'oracle-static', why: `@oracle 指向的 ${rel} 自己也是纯静态` }
    }
  }
  return { ok: true, mode: 'oracle', why: '' }
}

test('14 个被点名文件都存在（清单不能指向空气）', () => {
  for (const rel of AUDITED) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `清单里的文件不存在：${rel}`)
  }
})

test('每个文件都得有真跑回放，或用 @oracle 指名一个真的在跑的人', () => {
  const bad = []
  for (const rel of AUDITED) {
    const verdict = audit(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
    if (!verdict.ok) bad.push(`${rel}：${verdict.why}`)
  }
  assert.deepEqual(bad, [], '有文件退回了纯静态断言（这正是 V10-U02-02 要防的失效方式）')
})

// V10-U02-01：审查点名的 12 件变异用例，逐件机检「变异反证走真模块回放」。
// 上一轮把它们从字符串副本改成 new Function / loadMutated 真跑，这里防止回潮。
const MUTATION_CASES = [
  'testjs/units/account/account-delete-all-classes.test.js',
  'testjs/units/account/auth-recover-hash-sync.test.js',
  'testjs/units/account/auth-recover-revoke-all.test.js',
  'testjs/units/account/auth-recovery-rename-fallback.test.js',
  'testjs/units/account/login-days-sign-key.test.js',
  'testjs/units/ai/ai-stream-class-scope.test.js',
  'testjs/units/ai/ai-rollback-busy.test.js',
  'testjs/units/student/activities-import-undo-key.test.js',
  'testjs/units/student/cadre-tab-no-flicker.test.js',
  'testjs/units/student/group-dim-naming-guard.test.js',
  'testjs/units/student/score-full-inflight.test.js',
  'testjs/units/student/schedule-import-save.test.js',
]

test('V10-U02-01 十二件变异用例：每件都有真模块回放，不许退回字符串副本', () => {
  const bad = []
  for (const rel of MUTATION_CASES) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `清单里的文件不存在：${rel}`)
    const verdict = audit(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
    if (!verdict.ok) bad.push(`${rel}：${verdict.why}`)
  }
  assert.deepEqual(bad, [], '有变异用例退化成只跑源码副本 → 变异反证假绿')
})

test('V10-U02-01 反证的反证：抹掉一件的全部真跑形态后审计必须红', () => {
  const rel = 'testjs/units/account/account-delete-all-classes.test.js'
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  // @pin testjs/units/account/account-delete-all-classes.test.js#*
  assert.ok(audit(text).ok, '基线样本必须先过')
  const stripped = text
    .replace(/new Function\s*\(/g, 'Function(')
    .replace(/\bimport\s*\(/g, 'noImport(')
    .replace(/\bcreateBackendDb\s*\(/g, 'noDb(')
  assert.equal(audit(stripped).ok, false, '全部真跑形态抹掉后仍判绿 = 审计器假绿')
})

// V10-U03-01：家族 7 件逐件机检真跑回放，防止退回纯串副本。
const FAMILY_CASES = [
  'testjs/units/duty/duty-template-delete.test.js',
  'testjs/units/meta/async-scope-guard.test.js',
  'testjs/units/seat/seat-same-cell-order.test.js',
  'testjs/units/ui/layout-shift-hint.test.js',
  'testjs/units/ui/layout-shift-resize.test.js',
  'testjs/units/ui/sidebar-collapse-freeze.test.js',
  'testjs/units/ui/tab-chunk-split.test.js',
]

test('V10-U03-01 家族七件：每件都有真跑回放，不许退回字符串副本', () => {
  const bad = []
  for (const rel of FAMILY_CASES) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `清单里的文件不存在：${rel}`)
    const verdict = audit(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
    if (!verdict.ok) bad.push(`${rel}：${verdict.why}`)
  }
  assert.deepEqual(bad, [], '有家族用例退化成只跑源码副本 → 变异反证假绿')
})

test('reports：统计口径可复核（真跑 vs 代管），避免「看起来都覆盖了」', () => {
  const tally = { runtime: 0, oracle: 0 }
  for (const rel of AUDITED) {
    const { mode } = audit(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
    assert.ok(mode === 'runtime' || mode === 'oracle', `${rel} 的判定结果是 ${mode}`)
    tally[mode] += 1
  }
  assert.equal(tally.runtime + tally.oracle, AUDITED.length)
  // 代管的数量必须与带 @oracle 标注的文件数一致：多一个说明有文件靠「自称」过关
  const declared = AUDITED.filter((rel) => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    return !hasRuntime(text) && oraclePaths(text).length > 0
  })
  assert.equal(tally.oracle, declared.length, '代管计数与显式标注对不上')
})

test('变异反证：把唯一一处回放删掉后，判定必须变红', () => {
  const rel = 'testjs/units/student/score-full-inflight.test.js'
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  assert.equal(audit(text).ok, true, '基线应当是合规的')

  const stripped = text.replace(/new Function\s*\(/g, 'Function(')
  assert.notEqual(stripped, text, '变异没匹配到回放（写法变了要同步改这里）')
  const verdict = audit(stripped)
  assert.equal(verdict.ok, false, '抹掉回放后仍判合规 = 这条守卫是假绿')
  assert.match(verdict.why, /既没有真跑回放/)
})

test('变异反证：@oracle 指向不存在的文件 / 指向另一个纯静态文件，都要红', () => {
  const text = '// @oracle testjs/units/nope/missing.test.js\n'

  const missing = audit(text)
  assert.equal(missing.ok, false)
  assert.match(missing.why, /不存在/)

  // 找一个真实存在、但自己没有任何回放形态的文件当假代管。
  // 早期这里从 AUDITED 里挑纯静态文件；14 个全部真跑之后那个池子空了，
  // 反证会假红。改成固定的纯数据文件，仍然验的是同一条「代管方必须自己真跑」。
  const STATIC_ASSET = 'testjs/units/_guard-baseline.json'
  assert.ok(fs.existsSync(path.join(ROOT, STATIC_ASSET)))
  assert.equal(hasRuntime(fs.readFileSync(path.join(ROOT, STATIC_ASSET), 'utf8')), false)

  const fake = audit(`// @oracle ${STATIC_ASSET}\n`)
  assert.equal(fake.ok, false)
  assert.match(fake.why, /自己也是纯静态/)
})


// ---------------------------------------------------------------------------
// V11.2-23：原 audit() 只正则扫测试文件里有没有 `new Function(` 等签名字符串，
// 签名在但函数体被掏空 / import 的是桩模块时仍判 ok:true —— 元守卫自身假绿。
// 补一层「真执行」判据：
//   ① 真跑一个被守卫测试文件（node --test 子进程），断言它确实执行了用例（退出 0、tests>0）；
//   ② 变异反证：把该文件的真跑函数体掏空（保留 new Function 签名），跑子进程必须失败 ——
//      证明"签名存在≠回放有效"这次被真正抓住，而不只是文本匹配。
// ---------------------------------------------------------------------------
const { spawnSync } = require('node:child_process')

// 抽样：纯函数真跑、无 DB/env 依赖，子进程几毫秒完成
const PROBE_REL = 'testjs/units/ui/frontend-static-wiring.test.js'

function runTestFile(file) {
  // 清掉父测试进程注入的 NODE_TEST_CONTEXT：否则子进程会按 TAP 子测试模式改输出格式，
  // 且 runner 会把它当成父测试的一部分，# tests 统计行消失。
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, ['--test', file], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, env,
  })
  return { status: r.status, output: (r.stdout || '') + (r.stderr || '') }
}

test('V11.2-23 真执行：抽样被守卫文件跑起来确实有用例在执行（非只看签名）', () => {
  const file = path.join(ROOT, PROBE_REL)
  assert.ok(fs.existsSync(file), '抽样文件不存在')
  const r = runTestFile(file)
  assert.equal(r.status, 0, `抽样文件应 PASS：${r.output.slice(-400)}`)
  // Node 22 默认 TAP（`# tests N`），Node 24 默认 spec（`ℹ tests N`）。
  // 两种都要认，否则 CI 用 Node 24 时这行匹配不到、把真跑了的文件误判成空跑。
  const m = r.output.match(/^[#ℹ] tests (\d+)/m)
  assert.ok(m && Number(m[1]) > 0, `必须真的执行了用例，不是空跑（输出尾部：${r.output.slice(-200)}）`)
})

test('V11.2-23 变异反证：掏空真跑函数体但保留 new Function 签名 → 子进程必须失败', () => {
  const src = fs.readFileSync(path.join(ROOT, PROBE_REL), 'utf8')
  // 保留 `new Function(...)` 这一行（签名在），只把函数体里的真跑逻辑换成空操作
  const emptied = src.replace(
    /`return async function downloadTemplate\(\) \{\\n\$\{body\}\\n\};`/,
    '`return async function downloadTemplate() { /* 回放被掏空，签名仍在 */ };`',
  )
  assert.notEqual(emptied, src, '变异锚点没命中（写法变了要同步改这里）')
  // audit 只扫签名 → 仍判绿（正是原守卫的假绿点）
  assert.equal(audit(emptied).ok, true, '变异体签名还在，原 audit 仍会误判合规')

  const tmp = path.join(path.dirname(path.join(ROOT, PROBE_REL)), '.oracle-probe-emptied.test.js')
  try {
    fs.writeFileSync(tmp, emptied, 'utf8')
    const r = runTestFile(tmp)
    assert.notEqual(r.status, 0, '回放被掏空后子进程必须失败 —— 证明签名≠回放有效，这次被真抓到')
  } finally {
    try { fs.unlinkSync(tmp) } catch (_) {}
  }
})
