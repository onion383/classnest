// =========================================================================
// seed-safety-guard.test.js —— C-053：数据灌库脚本的误写保护
//
// 问题：seed-test-data.js 会覆盖运行中后端的座位/课表/值日/分组/班级信息，
// 且无清理/回滚入口。若对「真实账号 / 远程后端」也能无确认直接跑，就会毁掉
// 用户正在使用的班级库。早轮加了三重守卫（loopback + 默认测试账号 + --yes），
// 这里用**子进程真跑**坐实守卫生效 —— 不是钉源码正则。
//
// 判据只验「守卫阶段」：守卫在前、后端预检在后，所以被拒的场景根本不会发请求；
// 放行的场景会在后端预检处失败（本机没起后端），但错误必须是「连不上后端」而不是
// 「拒绝写入」，据此区分守卫是否放行。
// =========================================================================
const test = require('node:test')
const { ROOT, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

const TOOL = abs('testjs/tools/seed-test-data.js')

// 真跑脚本，返回 { status, out }。cwd 固定 ROOT，避免相对 config/ports.cjs 解析漂移。
function run(env = {}, args = []) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    encoding: 'utf8',
    cwd: ROOT,
    env: { ...process.env, SEED_ASSUME_YES: '', ...env },
    timeout: 15000,
  })
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

const REJECT = /拒绝写入/
const REASON = /--yes/

test('[行为·C-053] 远程后端 + 默认账号：无 --yes 必须拒绝，且给出 --yes 指引', () => {
  const r = run({ SEED_BASE: 'http://example.com:3000' })
  assert.equal(r.status, 1, '应 exit 1')
  assert.match(r.out, REJECT, '必须明确拒绝写入')
  assert.match(r.out, REASON, '拒绝文案要告诉用户加 --yes')
  assert.match(r.out, /example\.com/, '拒绝文案要带出目标地址，便于确认打到了哪')
})

test('[行为·C-053] 本机回环 + 非默认账号：无 --yes 也要拒绝', () => {
  const r = run({ SEED_BASE: 'http://127.0.0.1:3000', SEED_USER: '班主任的真实姓名' })
  assert.equal(r.status, 1)
  assert.match(r.out, REJECT, '真实账号名即使用回环地址也不得无确认覆盖')
})

// 放行场景用 loopback 的死端口（127.0.0.1:1 —— 必定立即 ECONNREFUSED，不依赖外网），
// 配非默认账号 + --yes：守卫放行后在后端预检处快速失败，整个测试不受 DNS 拖累。
test('[行为·C-053] 显式 --yes：越过守卫（后续失败应是后端预检而非拒绝）', () => {
  const r = run({ SEED_BASE: 'http://127.0.0.1:1', SEED_USER: '非默认账号' }, ['--yes'])
  assert.match(r.out, /已显式确认覆盖/, '带 --yes 应放行到守卫之后')
  assert.doesNotMatch(r.out, REJECT, '放行后不该再出现拒绝文案')
  assert.equal(r.status, 1, '无后端时仍应失败退出')
})

test('[行为·C-053] SEED_ASSUME_YES=1（CI 口径）与 --yes 等价放行', () => {
  const r = run({ SEED_BASE: 'http://127.0.0.1:1', SEED_USER: '非默认账号', SEED_ASSUME_YES: '1' })
  assert.match(r.out, /已显式确认覆盖/, '环境变量确认应等价于 --yes')
  assert.doesNotMatch(r.out, REJECT)
})
