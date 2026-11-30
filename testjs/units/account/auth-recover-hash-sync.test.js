// V10-U02-01：正例真跑账号库 + 两条恢复分支抽 handler 真跑；反证抹掉真源码的同步块后真跑。
// =========================================================================
// auth-recover-hash-sync.test.js —— 恢复改密必须同步账号权威哈希（1-1 / #3 / 独立 H1）
//
// 原缺陷：/recover-password 的两条分支（超级隐私用恢复词、普通恢复词哈希）
// 只写库内 users.password，没同步 accounts.password_hash。登录校验以
// accounts.password_hash 为权威（auth.js 的 hashSource），于是「恢复改密成功」
// 后新密码登录仍被旧哈希判 401，旧密码又因库钥匙已换行开不了库 —— 账号锁死。
// 对照：account.js 普通改密 (:607) 早已写对，这里正是「一处修了、兄弟没修」。
//
// 判据分三层：
//   ① 行为：accountSetPassword 真的改账号表权威哈希（底座不假绿）；
//   ② 接线：两条恢复分支各自在写 users.password 后同步账号表（防只修一条）；
//   ③ 变异反证：临时抹掉源码里的同步调用，②必须失败 —— 证明判据不是恒真。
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

// 隔离 dataDir：必须早于 require dbManager
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-recover-hash-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'recover-hash-test-key'
process.env.DATA_DIR = DATA_DIR
process.on('exit', () => { try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* ignore */ } })

const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
const base = require(path.join(BACKEND, 'dbManager', 'dbManager.base'))
assert.strictEqual(dbManager.dataDir, DATA_DIR, '隔离目录没生效，测试会写到真实数据目录')

function cleanSrc() {
  return fs.readFileSync(AUTH, 'utf8')
    // 统一成 LF：Windows 上 git 的 core.autocrlf=true 会 checkout 成 CRLF，
    // 下面的变异正则用 \n 锚点，不归一化的话在 CI（windows-latest）上匹配不到。
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
}

// 函数体切片：从 router.post('/recover-password' 起按花括号深度切到 handler 结束。
// 不能用「全文含 accountSetPassword」判据 —— 普通改密也在同文件，会假绿。
const recoverHandlerBody = (src) => extractBlockByAnchor(src, "router.post('/recover-password'")

// 数「写 users.password 后紧跟同步账号表」的分支数：
// 每个 setPasswordByName 之后的窗口里必须出现 accountSetPassword。
function syncBranchCount(body) {
  const writes = [...body.matchAll(/setPasswordByName\s*\(/g)]
  let synced = 0
  for (const m of writes) {
    const window = body.slice(m.index, m.index + 500)
    if (/accountSetPassword\s*\(/.test(window)) synced += 1
  }
  return { writes: writes.length, synced }
}

// ————————————————————————— ① 行为层 —————————————————————————

test('accountSetPassword 真的改 accounts.password_hash（底座不假绿）', () => {
  const id = base.accountCreate('recover-sync-user', 'hash-old', 'teacher')
  assert.equal(dbManager.accountFindByUsername('recover-sync-user').password_hash, 'hash-old')

  dbManager.accountSetPassword(id, 'hash-new')

  assert.equal(dbManager.accountFindByUsername('recover-sync-user').password_hash, 'hash-new',
    '同步函数没改权威列，接线再对也没用')
})

// ————————————————————————— ②③ 两条分支真跑 + 变异反证 —————————————————————————

// 抽 recover-password 的 handler 真跑：注入假的 dbManager / userStore / bcrypt，
// 看两条分支写进 users.password 的哈希有没有同步到 accounts.password_hash。
// 源码切片判据只数「账户同步块出现几次」，抹掉同步后照样能写完 users.password。
function loadRecoverHandler(src = cleanSrc(), protectedMode = false) {
  const block = extractBlockByAnchor(src, "router.post('/recover-password'")
  const body = block.slice(block.indexOf('{') + 1, -1) // 锚点块含 router.post(...) 头，从第一个 { 起才是函数体
  const calls = { synced: [], userWrites: [], revoked: [] }
  const NAME = 'recover-sync-user'
  const deps = {
    findAccountsByPhrase: () => [NAME],
    dbManager: {
      isProtected: () => protectedMode,
      resolveByUsername: () => ({ conn: {}, slug: '@recover001' }),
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
    revokeAccountSessions: (...a) => calls.revoked.push(a),
    accountSlugsForRevoke: () => ['@recover001'],
    sendError: (res, err) => res.status(500).json({ error: err.message }),
  }
  const run = new Function(...Object.keys(deps),
    `return async function recover(req, res) {\n${body}\n};`)(...Object.values(deps))
  return {
    run, calls,
    req: { body: { username: NAME, phrase: '短语', newPassword: 'newpass' } },
  }
}

const RES = () => {
  const r = fakeRes()
  r.res.status = (code) => { r.calls.status.push(code); return r.res }
  return r
}

for (const protectedMode of [false, true]) {
  const label = protectedMode ? '超级隐私库' : '普通恢复词'
  test(`[行为] ${label}分支：写 users.password 后同步账号权威哈希`, async () => {
    const h = loadRecoverHandler(cleanSrc(), protectedMode)
    const res = RES()
    await h.run(h.req, res.res)
    assert.equal(h.calls.userWrites.length, 1, '必须写库内密码')
    assert.equal(h.calls.synced.length, 1, '还要写 accounts.password_hash，否则新密码登录仍 401')
    assert.equal(h.calls.synced[0].hash, h.calls.userWrites[0].hash, '两处必须是同一个哈希')
    assert.equal(h.calls.synced[0].id, 42, '按权威账号名查到的 acc.id')
    assert.equal(h.calls.revoked.length, 1, '改密后必须吊销该账号全部班级会话')
  })
}

test('[变异反证] 真抹掉两条同步块后，两条分支都不再同步', async () => {
  const original = cleanSrc()
  const syncBlock = /\n\s*try\s*\{\s*\n\s*const acc = dbManager\.accountFindByUsername\([^\n]*\);\s*\n\s*if \(acc\) dbManager\.accountSetPassword\([^\n]*\);\s*\n\s*\}\s*catch \(err\) \{\s*\n\s*console\.warn\('\[auth\] 恢复改密同步账号密码失败:'[^\n]*\n\s*\}\n/g
  const mutated = original.replace(syncBlock, '\n')
  const { writes, synced } = syncBranchCount(recoverHandlerBody(mutated))
  assert.equal(writes, 2, '变异只该抹同步，不该动写密码的分支')
  assert.equal(synced, 0, '同步块没被抹干净，反证失效')

  for (const protectedMode of [false, true]) {
    const h = loadRecoverHandler(mutated, protectedMode)
    const res = RES()
    await h.run(h.req, res.res)
    assert.equal(h.calls.userWrites.length, 1, '库内密码照写')
    assert.deepEqual(h.calls.synced, [], '同步被摘后账号权威哈希没更新 —— 判据必须抓到')
  }
})
