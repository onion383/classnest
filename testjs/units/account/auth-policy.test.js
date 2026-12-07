// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// auth-policy.test.js —— 登录保持天数（按账号）的正反用例
//
// 这套配置在**每一个鉴权请求**的路径上（签发 / 续期 / 名单清理都读它），
// 所以三类错都必须被这条测试挡住：
//   1. 默认值错 → 老用户升级后行为突变（本来 30 天，变成别的）
//   2. 按账号隔离失效 → 改 A 的设置在 B 上生效（键用错维度：dbSlug vs username）
//   3. 派生值不自洽 → 续签窗口 ≥ 天数（每请求都续签）或 名单 TTL ≤ token 寿命
//      （活跃用户被踢下线，V5-009 的同一类错误）
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BACKEND = abs('student-backend')

// 隔离 dataDir：必须早于 require dbManager（它在加载时校验主密钥）
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-auth-policy-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'auth-policy-test-key'
process.env.DATA_DIR = DATA_DIR

const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
assert.strictEqual(dbManager.dataDir, DATA_DIR, '隔离目录没生效，测试会写到真实数据目录')

const authPolicy = require(path.join(BACKEND, 'services', 'authPolicy'))
// registryUpsert 只在 base 里（门面没转发），与 albumScan.test.js 同一用法：
// 单测直接借 base 往 index.db 登记几行，不走完整的建库流程
const base = require(path.join(BACKEND, 'dbManager', 'dbManager.base'))
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

test('默认：没配置过的账号一律 30 天（与改动前行为一致）', () => {
  assert.strictEqual(authPolicy.DEFAULT_DAYS, 30)
  assert.strictEqual(authPolicy.daysFor('never-configured'), 30)
  assert.strictEqual(authPolicy.daysFor(null), 30, '缺账号名（老 token）不能抛错，走默认')
  assert.strictEqual(authPolicy.daysFor(''), 30)
})

test('正常：写入后读回同值，且签发参数跟着变', () => {
  assert.strictEqual(authPolicy.setDays('alice', 7), 7)
  assert.strictEqual(authPolicy.daysFor('alice'), 7)
  assert.deepStrictEqual(authPolicy.signOptsFor('alice'), { expiresIn: '7d' })
  assert.strictEqual(authPolicy.mediaTtlFor('alice'), '7d')
})

test('按账号隔离：改一个账号不影响另一个', () => {
  authPolicy.setDays('bob', 90)
  assert.strictEqual(authPolicy.daysFor('bob'), 90)
  assert.strictEqual(authPolicy.daysFor('alice'), 7, 'alice 不能被 bob 的设置带跑')
})

test('归一：越界 / 非数字一律退回默认，不抛错也不落盘', () => {
  assert.strictEqual(authPolicy.normalizeDays(9999), 30)
  assert.strictEqual(authPolicy.normalizeDays(0), 30)
  assert.strictEqual(authPolicy.normalizeDays(-5), 30)
  assert.strictEqual(authPolicy.normalizeDays('abc'), 30)
  assert.strictEqual(authPolicy.normalizeDays(undefined), 30)
  // 边界值本身合法
  assert.strictEqual(authPolicy.normalizeDays(1), 1)
  assert.strictEqual(authPolicy.normalizeDays(365), 365)
  // 小数四舍五入到整数天
  assert.strictEqual(authPolicy.normalizeDays(15.4), 15)

  // setDays 返回的是**实际生效**值：界面据此显示，不会出现「选 999 显示 999」
  assert.strictEqual(authPolicy.setDays('carol', 9999), 30)
  assert.strictEqual(authPolicy.daysFor('carol'), 30)
})

test('派生：续签窗口 = 天数/4，且永远小于天数（否则每请求都续签）', () => {
  authPolicy.setDays('dave', 30)
  assert.strictEqual(authPolicy.slideWindowMs('dave'), 7.5 * DAY, '30 天 → 7.5 天，与改动前的 7 天基本一致')

  // 逐个档位验证窗口严格小于 token 寿命 —— 相等就退化成「每个请求都续签」
  for (const days of [1, 7, 15, 30, 90, 180, 365]) {
    authPolicy.setDays('edge', days)
    assert.ok(
      authPolicy.slideWindowMs('edge') < days * DAY,
      `${days} 天的续签窗口必须小于 ${days} 天（实际 ${authPolicy.slideWindowMs('edge') / DAY} 天）`
    )
  }

  // 下限 1 小时：1 天 → 6 小时，本来就不会触发下限，这里只锁住「不会变成 0」
  authPolicy.setDays('edge', 1)
  assert.ok(authPolicy.slideWindowMs('edge') >= HOUR)
})

test('派生：名单清理期严格大于 token 寿命（否则活跃用户被踢下线）', () => {
  for (const days of [1, 7, 30, 90, 365]) {
    authPolicy.setDays('edge', days)
    assert.strictEqual(authPolicy.sessionTtlMs('edge'), (days + 5) * DAY)
    assert.ok(
      authPolicy.sessionTtlMs('edge') > days * DAY,
      `${days} 天：名单清理期必须比 token 长，否则名单先清掉 = 强制登出`
    )
  }
  // 预筛用的最短清理期 = 1 天配置对应的 6 天
  assert.strictEqual(authPolicy.MIN_SESSION_TTL_MS, 6 * DAY)
})

test('改名：配置跟着账号名搬过去，旧键不残留', () => {
  authPolicy.setDays('old-name', 180)
  assert.deepEqual(authPolicy.renameKey('old-name', 'new-name'), { changed: true, overwrittenResidual: false })
  assert.strictEqual(authPolicy.daysFor('new-name'), 180, '改名后不能退回默认 30 天')
  assert.strictEqual(authPolicy.daysFor('old-name'), 30, '旧名不能继续留着配置')

  // 没有配置的账号改名：无事发生，不报错
  assert.strictEqual(authPolicy.renameKey('no-such-account', 'whatever'), false)
  assert.strictEqual(authPolicy.renameKey('new-name', 'new-name'), false)
})

test('V9-I-47 改名撞残留：明确以改名者设置覆盖已删账号的旧设置', () => {
  // 场景：ghost 是已删账号，策略文件里残留 180 天；alive 是正在改名的活账号，7 天。
  authPolicy.setDays('ghost', 180)
  authPolicy.setDays('alive', 7)
  const r = authPolicy.renameKey('alive', 'ghost')
  assert.deepEqual(r, { changed: true, overwrittenResidual: true },
    '撞到残留必须显式回报 overwrittenResidual，不能静默')
  assert.strictEqual(authPolicy.daysFor('ghost'), 7,
    '改名后必须是改名者的 7 天，不是已删账号残留的 180 天 —— 反过来盖就错了')
  assert.strictEqual(authPolicy.daysFor('alive'), 30, '旧名不能留配置')

  // 落盘后重启仍在：不是只改了内存
  authPolicy.__test_reload()
  assert.strictEqual(authPolicy.daysFor('ghost'), 7, '覆盖结果必须落盘')
})

test('V9-I-47 删账号清键：策略跟着账号一起消失，同名新账号不继承旧设置', () => {
  authPolicy.setDays('doomed', 180)
  assert.strictEqual(authPolicy.daysFor('doomed'), 180)
  assert.strictEqual(authPolicy.deleteKey('doomed'), true, '有键时删除应回报 true')
  assert.strictEqual(authPolicy.daysFor('doomed'), 30, '删号后该键必须退回默认')
  authPolicy.__test_reload()
  assert.strictEqual(authPolicy.daysFor('doomed'), 30, '删除必须落盘，重启不能复活')

  // 幂等：没键 / 空账号删了不报错
  assert.strictEqual(authPolicy.deleteKey('doomed'), false, '已删的键再删应回报 false')
  assert.strictEqual(authPolicy.deleteKey(null), false)
  assert.strictEqual(authPolicy.daysFor('never-touched'), 30, '不能误伤其它账号')
})

test('[变异反证] 真编译改坏的 authPolicy：覆盖方向反转 / 不清键，判据必须红', () => {
  // loadMutated 真编译服务源码（复用已隔离的 fs / dbManager，DATA_DIR 仍是临时目录），
  // 两处变异分别真跑函数本体：
  //   A. 把「list[to] = list[from]」改成保留残留 → 改名后应读回 180，判据要抓到；
  //   B. 把 deleteKey 的 delete 去掉 → 删号后应仍读回 180，判据要抓到。
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/services/authPolicy.js'
  const src = fs.readFileSync(path.join(BACKEND, 'services', 'authPolicy.js'), 'utf8')
  // @pin student-backend/services/authPolicy.js#renameKey
  assert.ok(src.includes('list[to] = list[from];'), '变异锚点 A 变了，同步改测试')
  // @pin student-backend/services/authPolicy.js#deleteKey
  assert.ok(src.includes('delete list[k];'), '变异锚点 B 变了，同步改测试')

  const a = loadMutated(REL, (s) => s.replace('list[to] = list[from];', '/* 保留残留：故意不覆盖 */'))
  // 用独立账号名，避免和上面用例的缓存互相干扰
  a.setDays('mutant-ghost', 180)
  a.setDays('mutant-alive', 7)
  a.renameKey('mutant-alive', 'mutant-ghost')
  assert.strictEqual(a.daysFor('mutant-ghost'), 180,
    '变异后应读到残留的 180 —— 判据若仍说 7 就是假绿')

  const b = loadMutated(REL, (s) => s.replace('delete list[k];', '/* 不清键：故意留着 */'))
  b.setDays('mutant-doomed', 180)
  b.deleteKey('mutant-doomed')
  assert.strictEqual(b.daysFor('mutant-doomed'), 180,
    '变异后应仍读到 180 —— 判据若说 30 就是假绿')
})

test('V9-I-47 接线：删账号路由清键，删班级路由不清（账号还在不能清）', () => {
  // @pin student-backend/routes/account.js#*
  const src = fs.readFileSync(path.join(BACKEND, 'routes', 'account.js'), 'utf8')
  const delAccount = src.slice(src.indexOf("router.delete('/',"), src.indexOf("router.get('/login-policy'"))
  const delClass = src.slice(src.indexOf("router.delete('/class'"), src.indexOf("router.delete('/',"))
  assert.ok(delAccount.includes('authPolicy.deleteKey('), '删账号路由必须清策略键')
  assert.ok(!delClass.includes('deleteKey'), '删班级路由绝不能清键 —— 账号还在，设置还要用')
  assert.ok(delAccount.indexOf('authPolicy.deleteKey(') > delAccount.indexOf('for (const slug of slugs) dbManager.deleteTeacher(slug)'),
    '必须等全部班级删除成功后才清键，中途失败账号还在')
})

test('落盘：配置写进 core/.auth-policy.json，重启（重新加载）后还在', () => {
  authPolicy.setDays('persisted', 15)
  const raw = fs.readFileSync(dbManager.authPolicyPath, 'utf8')
  const obj = JSON.parse(raw)
  assert.strictEqual(obj.persisted.days, 15)
  assert.ok(obj.persisted.updatedAt > 0, '记录更新时间，便于排查「设置什么时候被改的」')
})

test('异常数据：文件损坏时按默认策略处理，不让所有人登不进去', () => {
  const p = dbManager.authPolicyPath
  const backup = fs.readFileSync(p, 'utf8')
  try {
    fs.writeFileSync(p, '{ this is not json', 'utf8')
    // 清缓存重新读盘，模拟「重启后读到坏文件」的那一刻
    authPolicy.__test_reload()
    assert.strictEqual(authPolicy.daysFor('anyone'), 30, '坏文件必须退回默认 30 天，而不是抛错 500')
    assert.deepStrictEqual(authPolicy.signOptsFor('alice'), { expiresIn: '30d' })
  } finally {
    fs.writeFileSync(p, backup, 'utf8')
    authPolicy.__test_reload()
  }
  // 恢复后原配置仍在（坏文件没有把好数据覆盖掉）
  assert.strictEqual(authPolicy.daysFor('alice'), 7)
})

test('按班级 slug 反查：未知 slug 退回默认；登记过的走账号配置', () => {
  // 未登记的 slug（班级已删/库损坏）
  assert.strictEqual(authPolicy.daysForSlug('no-such-slug'), 30)
  assert.strictEqual(authPolicy.daysForSlug(null), 30)

  // 登记一个班给 erin，再看按 slug 取到的天数
  authPolicy.setDays('erin', 90)
  base.registryUpsert('@erin-class1', 'erin', '', 1)
  assert.strictEqual(authPolicy.daysForSlug('@erin-class1'), 90)
  assert.strictEqual(authPolicy.sessionTtlMsForSlug('@erin-class1'), 95 * DAY)

  // 同一个账号的第二个班：天数跟着账号走，而不是跟着班走（切班不应改变设置）
  base.registryUpsert('@erin-class2', 'erin', '', 1)
  assert.strictEqual(authPolicy.daysForSlug('@erin-class2'), 90, '一个账号多个班必须共用同一套天数')
})

test('V10-K04-01：策略文件原子写——失败时原文件不动，不整体回退默认', () => {
  const file = dbManager.authPolicyPath
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ atomic_keep: { days: 120, updatedAt: 1 } }), { encoding: 'utf8', mode: 0o600 })
  const original = fs.readFileSync(file, 'utf8')

  // 假 fs：writeFileSync 成功写到 tmp，renameSync 抛错（模拟掉电/占用）
  let wroteTmp = ''
  const failing = {
    writeFileSync: (p, data) => { if (String(p).endsWith('.tmp')) wroteTmp = data },
    renameSync: () => { throw new Error(' simulated rename failure') },
    unlinkSync: () => {},
  }
  // console.warn 会打到测试输出，临时静音
  const realWarn = console.warn
  console.warn = () => {}
  try { authPolicy.__test_save(failing) } finally { console.warn = realWarn }

  assert.ok(wroteTmp, '必须先写临时文件')
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'rename 失败时原文件必须保持完整，不能被半截 JSON 覆盖')
  assert.equal(authPolicy.daysFor('atomic_keep'), 30, '缓存里仍是本次内存值（120 天不应被读回）')

  // 正常路径：真 save 用 rename，内容可解析且保留原账号
  authPolicy.__test_reload()
  assert.equal(authPolicy.daysFor('atomic_keep'), 120, '原文件完整就能读回 120 天')
})

test.after(() => {
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {}
})

// V11-Q-04：覆盖事件必须传达到前端。
// renameKey 自己已经返回 overwrittenResidual，但返回值没人接就等于没发生 ——
// 用户改个名字，凭空少了「登录保持 180 天」，界面上一点交代都没有。
//
// V11.2-14：原判据是 read 源码 + 正则钉「const policyMove = ...」与响应字段，
// 函数体被掏空/字段拼错但文本形态还在就假绿。改为真挂 PUT /username 发请求，
// 直接断言响应体里的 overwrittenPolicyReset —— 断言对象是路由**输出**，不是源码文本。
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

function loadRenameRouter(renameKeyResult) {
  const dbm = new Proxy({
    registryFindBySlug: () => ({}),
    registryRename: () => {},
    registryFindAllByUsername: () => [],
    accountFindByUsername: () => null,
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })
  const authMw = () => (req, _res, next) => {
    req.user = { username: 'oldname', userId: 1, dbSlug: '@a', sid: 'sid-1' }
    next()
  }
  const userStore = { findById: () => ({ id: 1, username: 'oldname', password: '' }), findIdByUsername: () => null, updateUsername: () => {} }
  const bcrypt = { compare: async () => true }
  const secLevel = { resolveSecurityLevel: () => 'plain', securityLevelForBundle: () => 'plain', bundleNeedsNewPassword: () => false }
  const cred = { revokeAccountSessions: () => {}, rotateAccountSessions: () => ({ sid: 'sid-1' }) }
  const authPolicyStub = { renameKey: () => renameKeyResult, signOptsFor: () => ({}), daysFor: () => 30 }
  const acctRename = { renameUsernameWithCompensation: () => ({ ok: true }) }
  const jwt = { sign: () => 'signed-token' }
  const sc = { bindAuth: () => {} }

  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]account\.js$/.test(parent.filename || '')) {
      if (req === '../middleware/auth') return { auth: authMw, SECRET: 's', TOKEN_COOKIE_MAX_AGE: 1, signMediaToken: () => 'media' }
      if (req === '../services/userStore') return userStore
      if (req === '../dbManager/dbManager') return dbm
      if (req === '../utils/securityLevel') return secLevel
      if (req === '../services/bcryptAsync') return bcrypt
      if (req === '../services/credentialChange') return cred
      if (req === '../services/authPolicy') return authPolicyStub
      if (req === '../services/accountRename') return acctRename
      if (req === '../services/secureChannel') return sc
      if (req === 'jsonwebtoken') return jwt
    }
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve('../../../student-backend/routes/account.js')
  delete require.cache[file]
  try { return require('../../../student-backend/routes/account.js') } finally { Module._load = orig }
}

test('V11-Q-04 真挂：改名路由把 overwrittenResidual 放进响应体', async () => {
  // renameKey 返回带残留标记 → 响应必须带 overwrittenPolicyReset: true
  const fx = createBackendDb({ label: 'auth-policy-rename' })
  try {
    const router = loadRenameRouter({ overwrittenResidual: true })
    await fx.mount('/api/account', router)
    const r = await fx.call('PUT', '/username', { newUsername: 'newname', password: '' })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    // @pin student-backend/routes/account.js#renameKey
    assert.equal(r.json.overwrittenPolicyReset, true, '残留标记必须真的回传，不能只在源码里写个字段')
  } finally { fx.close() }
})

test('V11-Q-04 变异反证：renameKey 返回无残留时响应标记必须为 false', async () => {
  const fx = createBackendDb({ label: 'auth-policy-rename-neg' })
  try {
    const router = loadRenameRouter({ overwrittenResidual: false })
    await fx.mount('/api/account', router)
    const r = await fx.call('PUT', '/username', { newUsername: 'newname', password: '' })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.overwrittenPolicyReset, false, '没有残留时不能误报覆盖（真跑能区分两种返回）')
  } finally { fx.close() }
})
