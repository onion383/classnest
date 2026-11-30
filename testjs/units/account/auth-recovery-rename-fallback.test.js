// V10-U02-01：/db-recover handler 抽出来真跑（模拟改名），反证把定位/兜底改坏后真跑一遍。
// =========================================================================
// auth-recovery-rename-fallback.test.js —— 改名后本机恢复通道仍可用（2-2 / 第二轮 N4）
//
// 原缺陷：/db-recover 用 resolveByDbFile 返回的 r.username 二次 resolveByUsername，
// 但改名只同步 registry + accounts，各库 users.username 故意留旧名（挨个开库改名要 N 次 KDF）。
// r.username 来自库内 users 表 = 旧名 → 拿它查 registry（已是新名）返回 null → 400，
// 改名班无法用本机 .db 恢复。登录分支早有 findFirstUser 兜底，这里没有。
//
// 判据：
//   ① 行为：模拟改名（registry 新名 / 库内 users 旧名），按文件 slug 能拿到登记新名并打开库、
//      按库内旧名查 user、findFirstUser 兜底；
//   ② 接线：/db-recover 用 registryFindBySlug(r.slug) 取账号名、user 查询带 findFirstUser 兜底；
//   ③ 变异反证：把兜底/按 slug 定位去掉后，接线判据必须失败。
// =========================================================================
const test = require('node:test')
const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BACKEND = abs('student-backend')
const AUTH = path.join(BACKEND, 'routes', 'auth.js')

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-recover-rename-'))
process.on('exit', () => {
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {}
})
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'recover-rename-test-key'
process.env.DATA_DIR = DATA_DIR

const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
const userStore = require(path.join(BACKEND, 'services', 'userStore'))
assert.strictEqual(dbManager.dataDir, DATA_DIR, '隔离目录没生效，测试会写真实数据')

const recoverHandlerBody = (src) => extractBlockByAnchor(src, "router.post('/db-recover'")
const handler = () => recoverHandlerBody(fs.readFileSync(AUTH, 'utf8'))

// ————————————————————————— ① 行为层 —————————————————————————

test('模拟改名：按文件 slug 拿到登记新名，能打开库并兜底取到用户', () => {
  const OLD = 'recover-old-name'
  const NEW = 'recover-new-name'
  const { slug } = dbManager.createTeacher(OLD, 'h', 'teacher', false, 'A班')

  // 模拟改名只改 registry（各库 users.username 留旧名，与真实 account.js 一致）
  dbManager.registryRename(slug, NEW)

  // resolveByDbFile 返回的是库内旧名 + 可靠 slug
  const r = dbManager.resolveByDbFile(slug + '.db')
  assert.equal(r.username, OLD, '库内 users 表仍是旧名 —— 这正是 bug 的输入')
  assert.equal(r.slug, slug)

  // 修复口径：按 slug 取登记行的当前账号名
  const rec = dbManager.registryFindBySlug(r.slug)
  assert.equal(rec.username, NEW, 'registry 已是新名')
  const resolved = dbManager.resolveByUsername(rec.username)
  assert.ok(resolved, '按登记新名能打开库（旧名会返回 null）')

  // 库内按旧名能查到，按新名查不到；findFirstUser 是统一兜底
  assert.ok(userStore.findByUsername(resolved.conn, r.username), '旧名能查到用户')
  assert.equal(userStore.findByUsername(resolved.conn, NEW), undefined, '新名查不到（未同步）')
  assert.ok(userStore.findFirstUser(resolved.conn), 'findFirstUser 兜底能取到唯一账号')
})

// ————————————————————————— ②③ handler 真跑 + 变异反证 —————————————————————————

// 抽 /db-recover handler 真跑：模拟「registry 已改名、库内 users 还是旧名」，
// 看它是不是拿登记新名定位、库内查不到时兜底、token 签账号维度名。
// 源码正则只数写法，定位改回库内旧名后照样有 registryFindBySlug 字样。
function loadDbRecover(src = fs.readFileSync(AUTH, 'utf8'), keepOldName = true) {
  const block = extractBlockByAnchor(src, "router.post('/db-recover'")
  const body = block.slice(block.indexOf('{') + 1, -1)
  const calls = { looked: [], issued: [], json: [], fallback: 0 }
  const deps = {
    dbManager: {
      resolveByDbFile: () => ({ username: 'OLD', slug: '@recover001' }), // 库内旧名
      registryFindBySlug: (slug) => {
        calls.looked.push(slug)
        return slug === '@recover001' ? { username: 'NEW' } : null
      },
      resolveByUsername: (name) => name === 'NEW' ? { conn: {} } : null,
    },
    userStore: {
      findByUsername: (conn, name) => (keepOldName && name === 'OLD')
        ? { id: 7, username: 'OLD', role: 'teacher', password: 'hash' } : undefined,
      findFirstUser: (conn) => {
        calls.fallback += 1
        return conn ? { id: 7, username: 'OLD', role: 'teacher', password: 'hash' } : undefined
      },
    },
    resolveSecurityLevel: () => 'password',
    issueSession: (req, user) => { calls.issued.push(user); return { token: 't', mediaToken: 'm' } },
    setAuthCookie: () => {},
  }
  const res = {
    status: (code) => { calls.status = code; return res },
    json: (v) => { calls.json.push(v); return res },
  }
  const run = new Function(...Object.keys(deps),
    `return function dbRecover(req, res) {\n${body}\n};`)(...Object.values(deps))
  return { run, calls, req: { body: { file: 'backup.db', username: 'NEW' } }, res }
}

test('[行为] 改名后：按 slug 取登记新名、库内查不到时兜底、token 签新名', () => {
  const h = loadDbRecover()
  h.run(h.req, h.res)
  assert.deepEqual(h.calls.looked, ['@recover001'], '必须按文件 slug 定位，不能拿库内旧名查登记表')
  assert.equal(h.calls.issued.length, 1, '恢复要签发完整登录态')
  assert.equal(h.calls.issued[0].username, 'NEW', 'token 必须是账号维度名，旧名会让切班归属校验失败')
  assert.equal(h.calls.fallback, 0, '库内旧名能查到，不该走兜底')
})

test('[行为] 库内旧名也查不到时走 findFirstUser 兜底', () => {
  const h = loadDbRecover(fs.readFileSync(AUTH, 'utf8'), false)
  h.run({ body: { file: 'backup.db' } }, h.res)
  assert.equal(h.calls.fallback, 1, '按库内名查不到时必须真的退回第一条')
  assert.equal(h.calls.issued[0].username, 'NEW', '兜底后签发的仍是账号维度名')
})

test('[变异反证] 定位改错 / 去掉兜底后，签名与恢复结果必须红', () => {
  const norm = fs.readFileSync(AUTH, 'utf8').replace(/\r\n/g, '\n')
  const wrongSlug = norm.replace('registryFindBySlug(r.slug)', 'registryFindBySlug("wrong")')
  const noFallback = norm.replace('findFirstUser(resolved.conn)', 'findFirstUser(null)')
  assert.notEqual(wrongSlug, norm, '变异未匹配：slug 定位写法变了')
  assert.notEqual(noFallback, norm, '变异未匹配：兜底写法变了')

  const a = loadDbRecover(wrongSlug)
  a.run(a.req, a.res)
  assert.equal(a.calls.issued.length, 0, '定位错 → 按旧名 resolve 返回 null → 恢复失败')
  assert.equal(a.calls.status, 400)

  // 去掉兜底：让库内旧名也查不到，必须恢复失败（不能签出一个查不到用户的 token）
  const b = loadDbRecover(noFallback, false)
  b.run({ body: { file: 'backup.db' } }, b.res)
  assert.equal(b.calls.status, 400, '兜底被摘后查不到用户，必须报失败')
  assert.equal(b.calls.issued.length, 0)
})
