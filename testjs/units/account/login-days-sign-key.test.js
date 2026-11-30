// V10-U02-01：签发接线也改成抽产品函数真跑（注入假 JWT/会话），反证是真编译后的行为差异。
// =========================================================================
// login-days-sign-key.test.js —— 登录保持天数签发键（2-3 / 第二轮 N3）
//
// 原缺陷：issueSession 用 authPolicy.signOptsFor(user.dbSlug)，但 authPolicy 的键是
// 账号名 username（一个账号多个班各有 slug，按 slug 存会切班就「重置」）。传 dbSlug
// 查不到键 → daysFor 返回默认 30，用户设的 180 天静默失效。其余 7 处签发点全用 username。
//
// 判据：
//   ① 行为：给账号设 180 天，signOptsFor(username) 出的 expiresIn 是 180d，
//      signOptsFor(dbSlug) 是默认 30d（证明键用错就会失效）；
//   ② 接线：issueSession 里 signOptsFor(user.username)；
//   ③ 变异反证：改回 dbSlug 后接线判据失败。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BACKEND = abs('student-backend')
const AUTH = path.join(BACKEND, 'routes', 'auth.js')

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-login-days-'))
process.on('exit', () => {
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {}
})
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'login-days-test-key'
process.env.DATA_DIR = DATA_DIR

const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
assert.strictEqual(dbManager.dataDir, DATA_DIR)
const authPolicy = require(path.join(BACKEND, 'services', 'authPolicy'))

test('行为：按 username 存 180 天，signOptsFor(username)=180d，dbSlug=默认 30d', () => {
  const NAME = 'login-days-user'
  const slug = '@logindays001'
  authPolicy.setDays(NAME, 180)
  assert.deepEqual(authPolicy.signOptsFor(NAME), { expiresIn: '180d' }, '按账号名签发才拿到设置值')
  assert.deepEqual(authPolicy.signOptsFor(slug), { expiresIn: '30d' },
    '按 dbSlug 签发退回默认 30 天 —— 这正是原缺陷的失效机制')
})

// 签发接线真跑：抽 issueSession 函数体，注入假 JWT 记录真正传进去的过期选项。
// 原来只数源码里有没有 user.username，把键改成 dbSlug 后源码检查能红、但没人
// 验证「用户设的 180 天会不会真的变回 30 天」—— 这里直接看签发结果。
function loadIssueSession(src = fs.readFileSync(AUTH, 'utf8')) {
  const calls = { signed: [], bound: [] }
  const deps = {
    tokenStore: { setSuspendedByAccount: () => {} },
    sessions: { create: () => 'sid1' },
    authPolicy,
    useJwt: () => ({ sign: (payload, secret, opts) => { calls.signed.push({ payload, secret, opts }); return 'token' } }),
    SECRET: 'test-secret',
    secureChannel: { bindAuth: (sid, token) => calls.bound.push([sid, token]) },
    signMediaToken: () => 'media-token',
  }
  const run = new Function(...Object.keys(deps),
    `return function issueSession(req, user, extra = {}) {\n${extractFunctionInner(src, 'issueSession')}\n};`)(...Object.values(deps))
  return { run, calls }
}
const signUser = (username) => ({ userId: 7, username, role: 'teacher', dbSlug: '@logindays001' })

test('[行为] 登录签发真的用账号名取保持天数（180 天不缩水）', () => {
  const NAME = 'login-days-sign-user'
  authPolicy.setDays(NAME, 180)
  const g = loadIssueSession()
  g.run({}, signUser(NAME))
  assert.equal(g.calls.signed.length, 1, '必须真的签发一次')
  assert.deepEqual(g.calls.signed[0].opts, { expiresIn: '180d' }, '按 dbSlug 取键会静默变回 30 天')
  assert.equal(g.calls.signed[0].payload.username, NAME)
  assert.deepEqual(g.calls.bound, [], '没传 sessionId 时不该绑定信道')
})

test('[变异反证] 签发键换成 dbSlug 后，同一行为判据必须红', () => {
  const norm = fs.readFileSync(AUTH, 'utf8').replace(/\r\n/g, '\n')
  const broken = norm.replace('signOptsFor(user.username)', 'signOptsFor(user.dbSlug)')
  assert.notEqual(broken, norm, '变异未匹配：签发键写法变了')
  const NAME = 'login-days-sign-user'
  authPolicy.setDays(NAME, 180)
  const g = loadIssueSession(broken)
  g.run({}, signUser(NAME))
  assert.deepEqual(g.calls.signed[0].opts, { expiresIn: '30d' },
    '键换成 dbSlug 后 180 天静默失效 —— 判据必须抓到')
})
