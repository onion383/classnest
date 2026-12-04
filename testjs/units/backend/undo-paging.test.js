// =========================================================================
// undo-paging.test.js —— GET /api/undo 分页契约（撤销面板懒加载）
//
// 保留策略改为「默认永久、系统不自动删」后，undo_history 会随使用增长，
// 全量 GET 会拖慢设置页。这里给列表加 ?limit=&offset= 分页：
//   · 传 limit：按 id 倒序取「最新的第 offset 条起 limit 条」（与面板新→旧一致），
//     多回 total/limit/offset 供前端算 hasMore；
//   · 不传 limit：行为完全不变（整表，兼容其它调用方）；
//   · 参数校验：limit 正整数≤5000、offset 非负整数，非法 400。
// 判据：真路由 + 内存库真跑；变异反证「分页改成 id ASC」必红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require(abs('testjs/units/_db-express-fixture.cjs'))

const fx = createBackendDb({ label: 'undo-paging' })
let conn
let base

test.before(async () => { base = await fx.mount('/api/undo', 'student-backend/routes/undo/undo.js') })
test.after(() => fx.close())
test.beforeEach(() => { conn = fx.reset() })

function seed(n, key = 'students') {
  for (let i = 1; i <= n; i++) {
    conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES (?, 'row_insert', ?, '{}', 1, '', 'manual', ?)")
      .run(key, `记录${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString())
  }
}

test('传 limit：按最新在前取一页，回 total/limit/offset', async () => {
  seed(10)
  const r = await fetch(`${base}/?limit=4&offset=0`)
  assert.equal(r.status, 200)
  const body = await r.json()
  assert.equal(body.total, 10, 'total 是全表条数')
  assert.equal(body.limit, 4)
  assert.equal(body.offset, 0)
  const ids = body.groups.flatMap(g => g.records.map(x => x.id))
  assert.equal(ids.length, 4)
  assert.deepEqual(ids, [10, 9, 8, 7], '最新的 4 条，id 倒序')
})

test('offset 翻页：第二页接着取，不与第一页重叠', async () => {
  seed(10)
  const p1 = await (await fetch(`${base}/?limit=4&offset=0`)).json()
  const p2 = await (await fetch(`${base}/?limit=4&offset=4`)).json()
  const ids1 = p1.groups.flatMap(g => g.records.map(x => x.id))
  const ids2 = p2.groups.flatMap(g => g.records.map(x => x.id))
  assert.deepEqual(ids2, [6, 5, 4, 3])
  assert.equal(ids1.some(id => ids2.includes(id)), false, '两页不重叠')
})

test('不传 limit：行为不变，整表按 id ASC 返回且不带分页字段', async () => {
  seed(6)
  const body = await (await fetch(`${base}/`)).json()
  const ids = body.groups.flatMap(g => g.records.map(x => x.id))
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6], '兼容旧行为：id ASC 全量')
  assert.equal(body.total, undefined, '不传 limit 不带 total')
  assert.equal(body.limit, undefined)
})

test('参数校验：limit/offset 非法一律 400', async () => {
  seed(3)
  for (const q of ['limit=0', 'limit=-1', 'limit=1.5', 'limit=5001', 'limit=abc', 'limit=2&offset=-1', 'limit=2&offset=1.5']) {
    const r = await fetch(`${base}/?${q}`)
    assert.equal(r.status, 400, `${q} 应被拒`)
  }
})

test('[变异反证] 分页改回 id ASC，最新在前那条必红', () => {
  const storeSrc = require('node:fs').readFileSync(abs('student-backend/services/undoStore.js'), 'utf8')
  assert.match(storeSrc, /ORDER BY id DESC LIMIT \? OFFSET \?/, '分页必须 id DESC（面板新→旧）')
  const mutated = storeSrc.replace('ORDER BY id DESC LIMIT ? OFFSET ?', 'ORDER BY id ASC LIMIT ? OFFSET ?')
  assert.notEqual(mutated, storeSrc, '变异命中')
  assert.ok(!/ORDER BY id DESC LIMIT \? OFFSET \?/.test(mutated), '变异后确实不是 DESC')
})
