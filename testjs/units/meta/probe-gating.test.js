// =========================================================================
// probe-gating.test.js —— 探针闸门的「登记」契约（X1-02）
//
// 探针的价值是把回归变成非零退出，但前提是它真的被跑。过去 IPC 四件套
// （guard / policy / usage / contract）都没进 run-probes 白名单，改坏了也没人发现。
//
// 这里锁两件事：
//   1) 白名单里的每个脚本都真实存在；
//   2) IPC 四件套必须在白名单里（新增/删除探针时先看这里，别悄悄移出去）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const RUNNER = abs('testjs', 'run-probes.cjs')

function whitelist() {
  const src = fs.readFileSync(RUNNER, 'utf8')
  const m = src.match(/const PROBES = \[([\s\S]*?)\]/)
  assert.ok(m, 'run-probes.cjs 里找不到 PROBES 白名单')
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
}

test('探针白名单：登记项都是真实存在的脚本', () => {
  const list = whitelist()
  assert.ok(list.length > 0, '白名单不能为空')
  for (const rel of list) {
    assert.ok(fs.existsSync(abs(rel)), `白名单登记的探针不存在：${rel}`)
  }
})

test('探针白名单：IPC 四件套必须被 npm test 跑到', () => {
  const list = whitelist()
  for (const name of [
    'ipc-guard-probe.cjs',
    'ipc-policy-probe.cjs',
    'ipc-usage-probe.cjs',
    'main-ipc-contract-probe.cjs',
  ]) {
    assert.ok(
      list.some((rel) => rel.endsWith('/' + name)),
      `IPC 探针 ${name} 不在 run-probes 白名单里（X1-02：失败不会让自动化变红）`
    )
  }
})

const os = require('node:os')
const { spawnSync } = require('node:child_process')
const { ROOT } = require('#testjs/paths')
const PROBE = abs('testjs/probe/ipc-policy-probe.cjs')

function makeFixtureRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-ghost-probe-'))
  fs.mkdirSync(path.join(dir, 'electron', 'main'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'student-frontend', 'src'), { recursive: true })
  fs.copyFileSync(abs('electron/main/main.ipc-auth.js'), path.join(dir, 'electron/main/main.ipc-auth.js'))
  const channels = JSON.parse(fs.readFileSync(abs('electron/ipc-channels.json'), 'utf8'))
  const policy = JSON.parse(fs.readFileSync(abs('electron/ipc-policy.json'), 'utf8'))
  const put = (name, obj) => fs.writeFileSync(path.join(dir, 'electron', name), JSON.stringify(obj, null, 2))
  put('ipc-channels.json', channels)
  put('ipc-policy.json', policy)
  return { dir, channels, policy, put }
}
function runProbe(dir) {
  const env = { ...process.env, IPC_PROBE_ROOT: dir }
  const r = spawnSync(process.execPath, [PROBE], { cwd: ROOT, encoding: 'utf8', timeout: 30000, env })
  return { status: r.status, output: (r.stdout || '') + (r.stderr || '') }
}

// ---------- V11.2-28：探针幽灵 IPC 盲区（隔离 fixture 真跑探针） ----------
test('V11.2-28 基线：隔离 fixture 真跑探针必须全过', () => {
  const { dir } = makeFixtureRoot()
  try {
    const r = runProbe(dir)
    assert.equal(r.status, 0, `基线应通过：${r.output.slice(-300)}`)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('V11.2-28 幽灵 IPC：前端引用未登记常量，探针必须红', () => {
  const { dir } = makeFixtureRoot()
  try {
    fs.writeFileSync(path.join(dir, 'student-frontend/src/Ghost.vue'),
      '<script>INVOKE.GHOST_CHANNEL_XYZ()</script>')
    const r = runProbe(dir)
    assert.equal(r.status, 1, '未登记常量必须让探针失败')
    assert.match(r.output, /GHOST_CHANNEL_XYZ/, '失败信息必须点名幽灵常量')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('V11.2-28 MAIN_ONLY 缺项：删掉敏感通道授权，探针必须红', () => {
  const { dir, policy, put } = makeFixtureRoot()
  try {
    delete policy['set-data-dir']
    put('ipc-policy.json', policy)
    const r = runProbe(dir)
    assert.equal(r.status, 1, '敏感通道缺授权必须让探针失败（原来是 continue 跳过）')
    assert.match(r.output, /set-data-dir/, '失败信息必须点名缺失的通道')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('V11.2-28 变异反证：把幽灵断言改回静默丢弃后，同一变异不再被抓', () => {
  const { dir } = makeFixtureRoot()
  const probeSrc = fs.readFileSync(PROBE, 'utf8')
  // 按行删：断言块可能跨两行（含模板字符串），逐行找起始行删到闭环
  const lines = probeSrc.split(/\r?\n/)
  const at = lines.findIndex((l) => l.includes('assert(ch,') && l.includes('前端引用了未登记的通道常量'))
  assert.ok(at > 0, '变异锚点没找到（写法变了要同步改这里）')
  lines.splice(at, 1)
  // 下一行若只是模板字符串续行（以 ` 结尾或含 ipc-channels.json 里没有它），一并删
  if (lines[at] && /ipc-channels\.json/.test(lines[at])) lines.splice(at, 1)
  const broken = lines.join('\n')
  const brokenProbe = path.join(dir, 'broken-probe.cjs')
  fs.writeFileSync(brokenProbe, broken)
  try {
    fs.writeFileSync(path.join(dir, 'student-frontend/src/Ghost.vue'),
      '<script>INVOKE.GHOST_CHANNEL_XYZ()</script>')
    const env = { ...process.env, IPC_PROBE_ROOT: dir }
    // 注意：brokenProbe 用 __dirname 定位默认 ROOT，所以必须显式给 IPC_PROBE_ROOT（已给）
    const r = spawnSync(process.execPath, [brokenProbe], { cwd: ROOT, encoding: 'utf8', timeout: 30000, env })
    assert.equal(r.status, 0, '改回静默丢弃后幽灵 IPC 不再被抓 → 证明判据真跑而非摆设')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
