// V10-U02-01：恢复 handler 抽出来真跑，反证把吊销参数退回单 slug 后再真跑一遍。
// =========================================================================
// auth-recover-revoke-all.test.js —— 恢复改密吊销账号全部班级会话（1-2 / N1 / H7）
//
// 原缺陷：/recover-password 两条分支只 revokeAccountSessions(userId, resolved.slug)
// —— 只吊销当前班那一个。多班账号在另一班窗口的旧 token 带各自的 dbSlug，
// 在 JWT 有效期内仍可读写，等于密码没改。
// 对照：account.js 普通改密用 accountSlugsForRevoke(user) 拿全部班级 slug 传数组。
//
// 判据三层：
//   ① 行为：revokeAccountSessions 传 slug 数组时真的清空所有班（底座支持数组）；
//   ② 接线：两条恢复分支的第二参数是 accountSlugsForRevoke(...)，不是裸 resolved.slug；
//   ③ 变异反证：把参数退回单 slug 后，②必须失败。
// =========================================================================
const test = require('node:test')
const { extractBlockByAnchor, fakeRes } = require('#testjs/units/_mechanism.cjs')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BACKEND = abs('student-backend')
const AUTH = path.join(BACKEND, 'routes', 'auth.js')

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-recover-revoke-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'recover-revoke-test-key'
process.env.DATA_DIR = DATA_DIR
process.on('exit', () => { try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* ignore */ } })

const sessions = require(path.join(BACKEND, 'services', 'sessions'))
const { revokeAccountSessions } = require(path.join(BACKEND, 'services', 'credentialChange'))

function cleanSrc() {
  return fs.readFileSync(AUTH, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
}

const recoverHandlerBody = (src) => extractBlockByAnchor(src, "router.post('/recover-password'")

// 接线判据（供主用例与变异反证共用）：两条吊销都要用全班级数组口径。
function checkRevokeWiring(body) {
  const calls = [...body.matchAll(/revokeAccountSessions\([^\n]*\)/g)].map((m) => m[0])
  if (calls.length !== 2) return { ok: false, why: `吊销调用数 ${calls.length} ≠ 2` }
  for (const c of calls) {
    // 第二参数整体是 accountSlugsForRevoke(...) 即数组口径。
    // 不能额外写 /,\s*resolved\.slug\s*\)/ 的 doesNotMatch：helper 入参本身就带
    // resolved.slug，会误伤。变异反证（换成裸 resolved.slug）已能锁住这条判据。
    if (!/accountSlugsForRevoke\s*\(/.test(c)) return { ok: false, why: `${c} 没用全班级数组口径` }
  }
  return { ok: true, calls }
}

// ————————————————————————— ① 行为层 —————————————————————————

test('revokeAccountSessions 传 slug 数组时清空该账号全部班级会话', () => {
  const uid = 55
  const slugA = '@revokeaaa0001'; const slugB = '@revokebbb0001'
  const inA1 = 'ra-a1'; const inA2 = 'ra-a2'; const inB = 'ra-b'; const otherUser = 'ra-other'
  sessions.__test_insert(inA1, uid, Date.now(), slugA)
  sessions.__test_insert(inA2, uid, Date.now(), slugA)
  sessions.__test_insert(inB, uid, Date.now(), slugB)
  sessions.__test_insert(otherUser, uid + 1, Date.now(), slugA) // 别的账号同 slug，不能误伤

  const n = revokeAccountSessions(uid, [slugA, slugB])

  assert.equal(n, 3, '两个班的该账号会话共 3 个都应被吊销')
  assert.equal(sessions.has(inA1), false)
  assert.equal(sessions.has(inA2), false)
  assert.equal(sessions.has(inB), false, '只吊销当前班会放过另一班 token')
  assert.equal(sessions.has(otherUser), true, '不能误伤同 slug 的其它账号')
})

// ————————————————————————— ②③ 两条分支真跑 + 变异反证 —————————————————————————

// 抽 recover-password handler 真跑：假 dbManager/userStore，记录吊销的第二参数。
// 源码正则只检查「写了 accountSlugsForRevoke」，把参数换成裸 resolved.slug 后
// 行为差别很大（另一班窗口的 token 还活着），这里直接看传进去的是什么。
function loadRecoverRevoke(src = cleanSrc(), protectedMode = false) {
  const block = extractBlockByAnchor(src, "router.post('/recover-password'")
  const body = block.slice(block.indexOf('{') + 1, -1)
  const calls = { revoked: [], userWrites: [], synced: [] }
  const NAME = 'recover-revoke-user'
  const deps = {
    findAccountsByPhrase: () => [NAME],
    dbManager: {
      isProtected: () => protectedMode,
      resolveByUsername: () => ({ conn: {}, slug: '@rva000000001' }),
      rewrapPassword: () => {},
      accountFindByUsername: (n) => ({ id: 42, username: n }),
      accountSetPassword: (id, hash) => calls.synced.push({ id, hash }),
    },
    userStore: {
      setPasswordByName: (conn, n, hash) => calls.userWrites.push({ name: n, hash }),
      findByUsername: () => ({ id: 7, username: NAME, recovery_hash: 'hash' }),
    },
    bcryptHash: async (p) => `HASH:${p}`,
    verifyRestoreHash: () => true,
    normalizePhrase: (s) => s,
    revokeAccountSessions: (uid, slugs) => calls.revoked.push({ uid, slugs }),
    accountSlugsForRevoke: () => ['@rva000000001', '@rvb000000001'],
    sendError: (res, err) => res.status(500).json({ error: err.message }),
  }
  const run = new Function(...Object.keys(deps),
    `return async function recover(req, res) {\n${body}\n};`)(...Object.values(deps))
  return {
    run, calls,
    req: { body: { username: NAME, phrase: '短语', newPassword: 'newpass' } },
    res: fakeRes().res,
  }
}

for (const protectedMode of [false, true]) {
  const label = protectedMode ? '超级隐私库' : '普通恢复词'
  test(`[行为] ${label}分支：按账号全部班级吊销会话`, async () => {
    const h = loadRecoverRevoke(cleanSrc(), protectedMode)
    await h.run(h.req, h.res)
    assert.equal(h.calls.revoked.length, 1)
    assert.deepEqual(h.calls.revoked[0].slugs, ['@rva000000001', '@rvb000000001'],
      '只传当前班会让另一班窗口的旧 token 继续有效')
    assert.equal(h.calls.revoked[0].uid, 7)
  })
}

test('[变异反证] 真把吊销参数换成单 slug 后，两条分支都只吊当前班', async () => {
  const original = cleanSrc()
  // V12-01 起调用多传一个失败收集器（第三参可选）；变异要连它一起换成单 slug
  const mutated = original.replace(/revokeAccountSessions\(([^,]+),\s*accountSlugsForRevoke\([^)]*\)(?:,\s*mcpFailures)?\)/g,
    'revokeAccountSessions($1, resolved.slug)')
  assert.notEqual(mutated, original, '变异没匹配到吊销参数')
  const result = checkRevokeWiring(recoverHandlerBody(mutated))
  assert.equal(result.ok, false, '源码接线判据应该先红（旁证）')

  for (const protectedMode of [false, true]) {
    const h = loadRecoverRevoke(mutated, protectedMode)
    await h.run(h.req, h.res)
    assert.deepEqual(h.calls.revoked[0].slugs, '@rva000000001',
      '退回单 slug 后另一班会话没被吊销 —— 判据必须抓到')
  }
})
