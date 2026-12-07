// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// mcp-token-store.test.js —— U4：令牌明文可复制（明文存加密班级库，core 只留索引）
//
// 为什么要专门测：mcp-server.test.js 把 tokenStore.verify stub 掉了，测不到真实
// create/getPlain/revoke。这里用真实 tokenStore + 夹具内存库：
//   · create 后 core/.mcp-tokens.json 只有 hash，不含明文（文件落盘检查）
//   · 班级库 mcp_tokens 表有明文副本，getPlain 能读回
//   · 刷新页面后仍可复制（getPlain 是独立入口，不依赖「创建那一次」）
//   · 撤销后 getPlain 返回 null，库里明文也被删
//   · 跨 slug 拿明文被拒（A 班 id 读不到 B 班令牌）
//   · verify 口径不变：仍是 sha256(hash) 比对，明文不进鉴权路径
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createBackendDb, ROOT, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const BACKEND = abs('student-backend')

test('方向B U4：令牌明文可复制（core 只留索引 + 班级库存明文）', (t) => {
  // 夹具必须先建：tokenStore 顶层用 dbManager.coreDir（受 DATA_DIR 影响）算 FILE，
  // 且 require('../db') 要拿到夹具替换后的 Proxy。
  const fx = createBackendDb({ label: 'mcp-token-store' })

  // create/getPlain/revoke 里用 dbManager.withDb(slug, ...) 进班级库写明文。
  // 本测试不挂路由，夹具不会自动 stub withDb；手动 stub 成直接执行，让 db Proxy 命中内存库。
  const dbManager = backendRequire(path.join(BACKEND, 'dbManager/dbManager.js'))
  const origWithDb = dbManager.withDb
  dbManager.withDb = (_slug, fn) => fn()
  // create 要查 registryFindBySlug；补一个「slug 存在」的返回。
  const origFind = dbManager.registryFindBySlug
  dbManager.registryFindBySlug = (slug) => (slug === 'class-a' || slug === 'class-b' ? { slug } : null)

  const tokenStore = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))
  const FILE = tokenStore.FILE
  t.after(() => {
    dbManager.registryFindBySlug = origFind
    dbManager.withDb = origWithDb
    try { fs.rmSync(FILE, { force: true }) } catch (_) {}
    fx.close()
  })
  try { fs.rmSync(FILE, { force: true }) } catch (_) {}

  // 造两个班级库里的 mcp_tokens 表结构（夹具 initSchema 已建，这里确认）
  assert.ok(fx.conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mcp_tokens'").get(), 'mcp_tokens 表必须存在')

  const created = tokenStore.create({ slug: 'class-a', label: 'Claude' })
  assert.ok(created.token && created.token.startsWith('mcp_'), 'create 返回明文')
  assert.ok(created.id, 'create 返回短 id')

  // 反证点 1：core 索引文件里绝不能出现明文
  const coreText = fs.readFileSync(FILE, 'utf8')
  // @pin student-backend/services/mcpTokenStore.js#create
  assert.ok(!coreText.includes(created.token), 'core 文件不许含明文令牌')
  // @pin student-backend/services/mcpTokenStore.js#create
  assert.ok(coreText.includes(tokenStore.hashToken(created.token)), 'core 文件存的是 hash')
  // @pin student-backend/services/mcpTokenStore.js#create
  assert.ok(!/token_plain/.test(coreText), 'core 索引不含明文字段名')

  // 反证点 2：明文副本落在班级库，getPlain 能读回（模拟刷新页面后重新复制）
  const row = fx.conn.prepare('SELECT token_plain, slug FROM mcp_tokens WHERE hash = ?').get(tokenStore.hashToken(created.token))
  assert.ok(row, '班级库 mcp_tokens 必须有明文副本')
  assert.equal(row.token_plain, created.token)
  assert.equal(row.slug, 'class-a')
  assert.equal(tokenStore.getPlain(created.id, 'class-a'), created.token, 'getPlain 读回同一明文')

  // 反证点 3：跨 slug 拿不到（A 班 id 不能从 B 班复制出来）
  assert.equal(tokenStore.getPlain(created.id, 'class-b'), null, '跨库复制被拒')

  // 反证点 4：verify 口径不变——明文可验、hash 比对，且不因明文副本改变
  assert.equal(tokenStore.verify(created.token).ok, true, '明文能验过')
  assert.equal(tokenStore.verify(created.token).slug, 'class-a')
  assert.equal(tokenStore.verify('mcp_' + '0'.repeat(32)).ok, false, '错误令牌验不过')

  // 反证点 5：撤销后不能再复制，库里明文也被清掉
  assert.equal(tokenStore.revoke(created.id), true)
  assert.equal(tokenStore.getPlain(created.id, 'class-a'), null, '撤销后不返回明文')
  assert.equal(fx.conn.prepare('SELECT token_plain FROM mcp_tokens WHERE hash = ?').get(tokenStore.hashToken(created.token)), undefined, '撤销后删库明文')
  assert.equal(tokenStore.verify(created.token).ok, false, '撤销后验不过')

  // ---- 有效期：与上面共用夹具/模块（backendRequire 有缓存，换夹具会拿到已关闭的库） ----
  // 1. 带有效期创建：core 索引和班级库明文行都记下 expires_at，list 也对外暴露
  const expCreated = tokenStore.create({ slug: 'class-a', label: '短期', validDays: 1 })
  assert.ok(expCreated.expires_at, 'create 返回过期时间')
  const expCore = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  const expItem = expCore.find((x) => x.hash === tokenStore.hashToken(expCreated.token))
  assert.equal(expItem.expires_at, expCreated.expires_at, 'core 索引写入 expires_at')
  const expRow = fx.conn.prepare('SELECT expires_at FROM mcp_tokens WHERE hash = ?').get(expItem.hash)
  assert.equal(expRow.expires_at, expCreated.expires_at, '班级库明文行也写入 expires_at')
  assert.ok(tokenStore.list().some((t) => t.expires_at === expCreated.expires_at), 'list 暴露有效期')
  assert.equal(tokenStore.verify(expCreated.token).ok, true, '未过期能验过')

  // 2. 变异反证：把 core 索引里的过期时间改到过去，verify 和 getPlain 都必须拒绝
  expItem.expires_at = new Date(Date.now() - 1000).toISOString()
  fs.writeFileSync(FILE, JSON.stringify(expCore, null, 2), { encoding: 'utf8', mode: 0o600 })
  assert.equal(tokenStore.verify(expCreated.token).ok, false, '过期令牌验不过')
  assert.equal(tokenStore.getPlain(expCreated.id, 'class-a'), null, '过期令牌不给复制明文')

  // 3. 老令牌没有 expires_at → 永远不过期（向后兼容）
  const legacy = tokenStore.create({ slug: 'class-a', label: '老令牌' })
  assert.equal(legacy.expires_at, null, '不带 validDays 时不过期')
  assert.equal(tokenStore.verify(legacy.token).ok, true, '无有效期字段仍能验过')

  // 4. 白名单外的天数兜底成不过期，别让乱填的值变成「立刻过期」
  const bad = tokenStore.create({ slug: 'class-a', validDays: 999 })
  assert.equal(bad.expires_at, null, '非五档天数按不过期处理')

  // ---- 去除记录 remove：与 revoke 的区别是「整条抹掉，list 不再显示」 ----
  // 反证点 1：仍有效的令牌不能 remove（防误删后失去追溯），必须先 revoke
  assert.equal(tokenStore.remove(bad.id), false, '有效令牌拒绝去除记录')
  assert.ok(tokenStore.list().some((t) => t.id === bad.id), '被拒后记录仍在')

  // 反证点 2：revoke 只标记、留条目（界面据此显示「已失效」）
  const doomed = tokenStore.create({ slug: 'class-a', label: '待去除' })
  assert.equal(tokenStore.revoke(doomed.id), true, '先撤销')
  assert.ok(tokenStore.list().some((t) => t.id === doomed.id && t.revoked), 'revoke 后条目仍在、标记 revoked')

  // 反证点 3：remove 后 core 文件里整条消失、list 查不到、verify 也失败
  assert.equal(tokenStore.remove(doomed.id), true, '失效令牌可去除')
  assert.ok(!tokenStore.list().some((t) => t.id === doomed.id), 'remove 后 list 不再显示')
  const afterRemove = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  assert.ok(!afterRemove.some((x) => x.hash.startsWith(doomed.id)), 'core 文件里整条记录被抹掉')
  assert.equal(tokenStore.verify(doomed.token).ok, false, '去除后验不过')

  // 反证点 4：重复 remove 返回 false（幂等，不误删别人）
  assert.equal(tokenStore.remove(doomed.id), false, '重复去除返回 false')
})

test('方向B U4 源码判据：鉴权只读 core 索引、明文只在 getPlain 经 withDb 读', () => {
  const code = fs.readFileSync(path.join(BACKEND, 'services/mcpTokenStore.js'), 'utf8')
  const verifyBody = code.slice(code.indexOf('function verify('), code.indexOf('function list('))
  // @pin student-backend/services/mcpTokenStore.js#verify
  assert.ok(!/mcp_tokens|token_plain|withDb/.test(verifyBody), 'verify 不碰班级库/明文，保证鉴权路径最快')
  const plainBody = code.slice(code.indexOf('function getPlain('), code.indexOf('function list('))
  // @pin student-backend/services/mcpTokenStore.js#getPlain
  assert.match(plainBody, /withDb/, 'getPlain 经 withDb 进班级库')
  // @pin student-backend/services/mcpTokenStore.js#getPlain
  assert.match(plainBody, /token_plain/, 'getPlain 读明文列')
  // @pin student-backend/services/mcpTokenStore.js#getPlain
  assert.match(plainBody, /item\.slug !== slug/, 'getPlain 校验 slug 一致，防跨库')
})


test('B-006 孤儿清理：只删「DB 有、core 无」的明文，不动「core 有、DB 无」的老令牌', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/services/mcpTokenStore.js'
  const orphanHash = 'orphan-' + 'a'.repeat(58)
  const validHash = 'valid-' + 'b'.repeat(58)
  // 假库：一行孤儿明文（core 无）+ 一行合法令牌明文（core 有）
  const rows = [{ hash: orphanHash }, { hash: validHash }]
  let deleted = []
  const fakeDb = {
    prepare(sql) {
      return {
        all: () => rows.slice(),
        run: (h) => { deleted.push(h); rows.splice(rows.findIndex((r) => r.hash === h), 1); return { changes: 1 } },
      }
    },
  }
  const fakeMgr = { registryListValid: () => [{ slug: 's1' }], withDb: (_s, fn) => fn() }
  const fakeRead = () => [{ hash: validHash, slug: 's1' }]
  const store = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))
  const n = store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: fakeRead })
  assert.equal(n, 1, '只应清掉 1 条孤儿明文')
  assert.deepEqual(deleted, [orphanHash])
  assert.deepEqual(rows.map((r) => r.hash), [validHash], 'core 里合法的那条不能被删')

  // 幂等：再扫一次没有孤儿，返回 0
  assert.equal(store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: fakeRead }), 0)
})

test('V11-P-04：core 索引读不出来时 sweep 不删任何明文，真为空才清孤儿', () => {
  const orphanHash = 'orphan-' + 'c'.repeat(58)
  const rows = [{ hash: orphanHash }]
  let deleted = []
  const fakeDb = {
    prepare: () => ({
      all: () => rows.slice(),
      run: (h) => { deleted.push(h); return { changes: 1 } },
    }),
  }
  const fakeMgr = { registryListValid: () => [{ slug: 's1' }], withDb: (_s, fn) => fn() }
  const store = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))
  const broken = () => ({ ok: false, list: [] })

  // 文件损坏 / 缺失：known 不可信，fail-closed
  // @pin student-backend/services/mcpTokenStore.js#sweepOrphanPlain
  assert.equal(store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAllStatus: broken }), 0)
  assert.deepEqual(deleted, [], '索引读不出来不能把所有明文令牌当孤儿删光')
  // 索引确实为空：原有的清孤儿语义必须保留
  // @pin student-backend/services/mcpTokenStore.js#sweepOrphanPlain
  assert.equal(store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAllStatus: () => ({ ok: true, list: [] }) }), 1)
  assert.deepEqual(deleted, [orphanHash])
})

test('B-006 启动钩子：延迟 4 秒异步调用，不进启动同步路径', () => {
  const { read } = require('#testjs/paths')
  const src = read('student-backend/app.js')
  // @pin student-backend/app.js#startServer
  assert.match(src, /setTimeout\(\(\) => \{[\s\S]{0,220}sweepOrphanPlain\(\)[\s\S]{0,120}\}, 4000\)/,
    '必须在启动后用 4 秒延迟调 sweepOrphanPlain')
  // @pin student-backend/app.js#startServer
  assert.match(src, /\}, 4000\)\.unref\?\.\(\)/, '延迟任务要 unref，不能钉住进程退出')
  // @pin student-backend/services/mcpTokenStore.js#sweepOrphanPlain
  assert.match(read('student-backend/services/mcpTokenStore.js'), /function sweepOrphanPlain\(/)
})

test('[变异反证] 真编译反向清理逻辑（删 core 有、留 DB 孤儿的明文）时，判据必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const { read } = require('#testjs/paths')
  const REL = 'student-backend/services/mcpTokenStore.js'
  assert.ok(read(REL).includes('if (known.has(r.hash)) continue'), '变异锚点变了，同步改测试')
  const mut = loadMutated(REL, (s) => s.replace('if (known.has(r.hash)) continue', 'if (!known.has(r.hash)) continue'))
  const knownHash = 'k'.repeat(64)
  let deleted = []
  const fakeDb = {
    prepare: () => ({
      all: () => [{ hash: knownHash }],
      run: (h) => { deleted.push(h); return { changes: 1 } },
    }),
  }
  const fakeMgr = { registryListValid: () => [{ slug: 's' }], withDb: (_s, fn) => fn() }
  mut.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: () => [{ hash: knownHash, slug: 's' }] })
  assert.deepEqual(deleted, [knownHash],
    '变异后删掉了 core 里的合法令牌 —— 这正是要防的方向，判据必须抓到')
})

// ---------- V11-E-03 / P-05 / P-06：sweep 的三个口径 ----------

test('V11-E-03：宽限期内的新行不判孤儿，超期的照清', () => {
  const now = Date.now()
  const fresh = 'fresh-' + 'd'.repeat(58)
  const old = 'old-' + 'e'.repeat(58)
  const rows = [
    { hash: fresh, created_at: new Date(now - 60 * 1000).toISOString() },          // 1 分钟前
    { hash: old, created_at: new Date(now - 60 * 60 * 1000).toISOString() },       // 1 小时前
  ]
  const deleted = []
  let rowsNow = rows.slice()
  const fakeDb = {
    prepare: () => ({
      all: () => rowsNow.slice(),
      run: (h) => { deleted.push(h); rowsNow = rowsNow.filter((r) => r.hash !== h); return { changes: 1 } },
    }),
    pragma: () => {},
  }
  const fakeMgr = { registryListValid: () => [{ slug: 's1' }], withDb: (_s, fn) => fn() }
  const store = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))

  const n = store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: () => [] })
  assert.equal(n, 1)
  assert.deepEqual(deleted, [old],
    '刚建的那条可能正处在「DB 已写、索引未落」之间，删了就永远复制不出明文')

  // 宽限期可注入：设 0 就退回「见孤儿就删」的旧行为
  deleted.length = 0
  rowsNow = rows.slice()
  store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: () => [], graceMs: 0 })
  assert.deepEqual(deleted, [fresh, old], 'graceMs=0 时两条都算孤儿')
})

test('V11-P-05：onlySlugs 只扫刚解锁的那个库', () => {
  const seen = []
  const fakeMgr = {
    registryListValid: () => [{ slug: 'locked' }, { slug: 'unlocked' }],
    withDb: (s, fn) => { seen.push(s); fn() },
  }
  const fakeDb = { prepare: () => ({ all: () => [], run: () => ({ changes: 0 }) }), pragma: () => {} }
  const store = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))

  store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: () => [], onlySlugs: ['unlocked'] })
  assert.deepEqual(seen, ['unlocked'], '启动时扫不到的隐私库，解锁后只补扫它自己')
})

test('V11-P-05 接线：登录成功（库已解锁）后补扫本班', () => {
  const { read } = require('#testjs/paths')
  const src = read('student-backend/routes/auth.js')
  assert.match(src, /sweepOrphanAfterUnlock\(dbSlug\)/,
    '登录成功点必须补扫刚解锁的库 —— 否则孤儿明文要等下次重启')
  // @pin student-backend/routes/auth.js#sweepOrphanAfterUnlock
  assert.match(src, /function sweepOrphanAfterUnlock\(slug\)[\s\S]{0,240}sweepOrphanPlain\(\{ onlySlugs: \[slug\] \}\)/,
    '补扫函数必须限定在刚解锁的那个库')
})

test('V11-P-06：真删过行的库才 checkpoint，没删的不做', () => {
  const orphan = 'orphan-' + 'f'.repeat(58)
  let rowsNow = [{ hash: orphan }]
  const marks = []
  const fakeDb = {
    prepare: () => ({
      all: () => rowsNow.slice(),
      run: (h) => { rowsNow = rowsNow.filter((r) => r.hash !== h); return { changes: 1 } },
    }),
    pragma: (p) => { marks.push(p) },
  }
  const fakeMgr = { registryListValid: () => [{ slug: 's1' }], withDb: (_s, fn) => fn() }
  const store = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))

  store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: () => [] })
  assert.deepEqual(marks, ['wal_checkpoint(TRUNCATE)'],
    '明文库 WAL 页没过加密，删掉的令牌会留在 -wal 里，必须刷掉')

  marks.length = 0
  store.sweepOrphanPlain({ dbManager: fakeMgr, db: fakeDb, readAll: () => [] })
  assert.deepEqual(marks, [], '没有要清的行就别 fsync')
})

test('[变异反证] 摘掉宽限期 / onlySlugs / checkpoint，三条判据各自必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const { read } = require('#testjs/paths')
  const REL = 'student-backend/services/mcpTokenStore.js'
  const src = read(REL)
  const GRACE = 'if (!Number.isNaN(created) && created > cutoff) continue'
  const ONLY = 'if (onlySlugs && !onlySlugs.has(slug)) continue'
  const CKPT = "try { database.pragma('wal_checkpoint(TRUNCATE)') }"
  for (const a of [GRACE, ONLY, CKPT]) assert.ok(src.includes(a), '变异锚点变了：' + a)

  const now = Date.now()
  const fresh = 'fresh-' + 'g'.repeat(58)
  // ageMs 控制这一行「多新」：① 要宽限期内的，②③ 要过期的（否则宽限期先把它们挡住了）
  const mk = (deleted, marks, ageMs = 60 * 1000) => {
    let rowsNow = [{ hash: fresh, created_at: new Date(now - ageMs).toISOString() }]
    return {
      prepare: () => ({
        all: () => rowsNow.slice(),
        run: (h) => { deleted.push(h); rowsNow = rowsNow.filter((r) => r.hash !== h); return { changes: 1 } },
      }),
      pragma: (p) => { marks.push(p) },
    }
  }
  const mgrMany = { registryListValid: () => [{ slug: 'a' }, { slug: 'b' }], withDb: (_s, fn) => fn() }

  // ① 摘掉宽限期 → 刚建的那条被删
  let d1 = []; let m1 = []
  const mu1 = loadMutated(REL, (s) => s.replace(GRACE, 'if (false) continue'))
  mu1.sweepOrphanPlain({ dbManager: mgrMany, db: mk(d1, m1), readAll: () => [], onlySlugs: ['a'] })
  assert.deepEqual(d1, [fresh], '摘掉宽限就误删在途令牌的明文 —— 正是 E-03')

  // ② 摘掉 onlySlugs → 两个库都扫
  const visited = []
  let d2 = []; let m2 = []
  const mu2 = loadMutated(REL, (s) => s.replace(ONLY, 'if (false) continue'))
  mu2.sweepOrphanPlain({
    dbManager: { registryListValid: () => [{ slug: 'a' }, { slug: 'b' }], withDb: (s, fn) => { visited.push(s); fn() } },
    db: mk(d2, m2, 60 * 60 * 1000), readAll: () => [], onlySlugs: ['a'],
  })
  assert.deepEqual(visited, ['a', 'b'], '摘掉限定就跑去开没钥匙的库 —— 正是 P-05 要省的那趟')

  // ③ 摘掉 checkpoint → 不留残页回收点
  let d3 = []; let m3 = []
  const mu3 = loadMutated(REL, (s) => s.replace(CKPT, 'try { void 0 }'))
  mu3.sweepOrphanPlain({ dbManager: mgrMany, db: mk(d3, m3, 60 * 60 * 1000), readAll: () => [], onlySlugs: ['a'] })
  assert.equal(d3.length, 1, '行还是删掉了')
  assert.deepEqual(m3, [], '但 WAL 残页没人刷 —— 正是 P-06')
})
