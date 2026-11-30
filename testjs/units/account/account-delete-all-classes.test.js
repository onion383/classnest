// V10-U02-01：删号 handler 抽出来真跑，反证改坏真源码后真跑一遍看是否只删当前班。
// =========================================================================
// account-delete-all-classes.test.js —— 删账号销毁全部班级（1-11 / #4）
//
// 原缺陷：DELETE /api/account 只 deleteTeacher(当前 dbSlug)，多班账号删号后
// 其它班仍留在 registry 且凭证未清 —— 用户退出后还能用别的班登录。
// 修法：删库前收集账号名下全部 slug，逐个 deleteTeacher（最后一个会自动清 accounts），
// 再按全部 slug 吊销会话。
// =========================================================================
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-delete-account-'))
// 进程退出统一清理，避免每次跑测试在 %TEMP% 留下目录（tmp-leak 判据）
process.on('exit', () => {
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* 仍被占用留给系统清理 */ }
})
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'delete-account-test-key'
process.env.DATA_DIR = DATA_DIR

const BACKEND = abs('student-backend')
const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
assert.strictEqual(dbManager.dataDir, DATA_DIR, '隔离目录没生效，测试会删真实数据')
const sessions = require(path.join(BACKEND, 'services', 'sessions'))
const { revokeAccountSessions } = require(path.join(BACKEND, 'services', 'credentialChange'))

// ————————————————————————— ① 行为层 —————————————————————————

test('逐个 deleteTeacher 后：全部班级库文件与账号凭证都消失', () => {
  const NAME = 'delete-all-user'
  const a = dbManager.createTeacher(NAME, 'h', 'teacher', false, 'A班')
  const b = dbManager.createTeacher(NAME, 'h', 'teacher', false, 'B班')
  const cls = dbManager.registryFindAllByUsername(NAME).map((c) => c.slug)
  assert.equal(cls.length, 2)
  const acc = dbManager.accountFindByUsername(NAME)
  assert.ok(acc, '建班后应有 accounts 行')

  // 模拟新 handler：收集全部 slug → 逐个删
  for (const slug of cls) dbManager.deleteTeacher(slug)

  for (const slug of [a.slug, b.slug]) {
    assert.ok(!fs.existsSync(dbManager.dbFilePath(slug)), `${slug} 的库文件没删掉`)
  }
  assert.equal(dbManager.registryFindAllByUsername(NAME).length, 0, 'registry 还有残留班')
  assert.equal(dbManager.accountFindByUsername(NAME), undefined, '最后一个班删完应清掉 accounts 凭证')
})

test('只删当前班（旧行为）会留下其它班与凭证 —— 反证 bug 成立', () => {
  const NAME = 'delete-one-user'
  const a = dbManager.createTeacher(NAME, 'h', 'teacher', false, 'A班')
  dbManager.createTeacher(NAME, 'h', 'teacher', false, 'B班')
  dbManager.deleteTeacher(a.slug) // 旧行为：只删当前班
  assert.ok(dbManager.registryFindAllByUsername(NAME).length >= 1, '旧行为会留下其它班')
  assert.ok(dbManager.accountFindByUsername(NAME), '旧行为下账号凭证还在 —— 仍能登录')
})

test('按全部 slug 吊销：两个班的旧会话都失效', () => {
  const uid = 77
  const slugA = '@dela00000001'; const slugB = '@delb00000001'
  sessions.__test_insert('sa1', uid, Date.now(), slugA)
  sessions.__test_insert('sb1', uid, Date.now(), slugB)
  revokeAccountSessions(uid, [slugA, slugB])
  assert.equal(sessions.has('sa1'), false)
  assert.equal(sessions.has('sb1'), false)
})

// ————————————————————————— ② 接线层 —————————————————————————

// 删号 handler 真跑：把全部班级塞进假 registry，看真 handler 是不是逐个删、按数组吊销。
// 源码正则只数有没有那行循环；把循环换成只删当前班后照样有「deleteTeacher」字样。
function loadDeleteHandler(src = read('student-backend/routes/account.js')) {
  const block = extractBlockByAnchor(src, "router.delete('/'")
  const body = block.slice(block.indexOf('{') + 1, -1)
  const calls = { deleted: [], revoked: [], json: [], policyCleared: [] }
  const deps = {
    dbManager: {
      registryFindAllByUsername: () => [{ slug: '@a00000000001' }, { slug: '@b00000000001' }],
      deleteTeacher: (slug) => calls.deleted.push(slug),
    },
    // 删号路由 2026-12-01 起会清登录保持策略（V9-I-47）；真 handler 用到，补齐注入。
    authPolicy: { deleteKey: (name) => calls.policyCleared.push(name) },
    revokeAccountSessions: (uid, slugs) => calls.revoked.push({ uid, slugs }),
    sendError: (res, err) => res.status(500).json({ error: err.message }),
  }
  const res = {
    clearCookie: () => {},
    status: (code) => { calls.status = code; return res },
    json: (v) => { calls.json.push(v); return res },
  }
  const req = { user: { username: 'delete-all-user', dbSlug: '@a00000000001', userId: 77 } }
  const run = new Function(...Object.keys(deps),
    `return function removeAccount(req, res) {\n${body}\n};`)(...Object.values(deps))
  return { run, calls, req, res }
}

test('[行为] 删号 handler 逐个删全部班级，并按全部 slug 吊销', () => {
  const h = loadDeleteHandler()
  h.run(h.req, h.res)
  assert.deepEqual(h.calls.deleted, ['@a00000000001', '@b00000000001'],
    '只删当前班会让别的班还能登录')
  assert.deepEqual(h.calls.revoked, [{ uid: 77, slugs: ['@a00000000001', '@b00000000001'] }],
    '吊销必须按全部 slug，不能只吊当前班')
  assert.equal(h.calls.json[0].deletedClasses, 2)
  assert.deepEqual(h.calls.policyCleared, ['delete-all-user'],
    '账号删掉后必须清登录保持策略键，否则同名新账号会继承旧设置')
})

test('[变异反证] 真改回只删当前班后，同一行为判据必须红', () => {
  const norm = read('student-backend/routes/account.js').replace(/\r\n/g, '\n')
  const broken = norm.replace('for (const slug of slugs) dbManager.deleteTeacher(slug);',
    'dbManager.deleteTeacher(u.dbSlug);')
  assert.notEqual(broken, norm, '变异未匹配：逐个删的循环写法变了')
  const h = loadDeleteHandler(broken)
  h.run(h.req, h.res)
  assert.deepEqual(h.calls.deleted, ['@a00000000001'], '退回只删当前班后必须抓到')
})
