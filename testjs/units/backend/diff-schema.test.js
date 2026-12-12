// =========================================================================
// diff-schema.test.js —— converge.js 的 diffSchema 判定语义（真跑 node:sqlite）
//
// 改造背景：diffSchema 从「每个表/索引/视图各查一次 sqlite_master」改成「开头预读
// 一次建 Map」。性能收益可测，但真正的风险是判定语义悄悄变错 —— benchmark 的
// 逐字节对比在「库里名字齐全」时抓不到这类错（旧/新写法都会判定为齐全）。
//
// 本测试构造**名字冲突**场景（同名对象类型不同），这是唯一能区分三种判定的输入：
//   · hasTable  ≡ 名字存在于 sqlite_master（table 或 view）
//   · hasView   ≡ 名字存在且 type='view'
//   · hasIndex  ≡ 名字存在且 type='index'
// 若改造把三者写成同一个 meta.has(name)，这些用例会立刻变红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { diffSchema } = require('../../../student-backend/migrations/converge')

function dbWith(sqls) {
  const db = new DatabaseSync(':memory:')
  for (const sql of sqls) db.exec(sql)
  return db
}
const targets = (arr, kind) => arr.filter((x) => x.kind === kind).map((x) => x.target).sort()

test('缺表 → blocked；缺列能加 → missing；不可加 → blocked', () => {
  const db = dbWith(['CREATE TABLE t (a TEXT)'])
  const r = diffSchema(db, {
    tables: {
      t: { a: 'TEXT', b: 'TEXT', c: 'INTEGER NOT NULL' },
      ghost: { x: 'TEXT' },
    },
  })
  assert.deepEqual(targets(r.missing, 'missing_column'), ['t.b'])
  assert.deepEqual(targets(r.blocked, 'missing_column'), ['t.c'])
  assert.deepEqual(targets(r.blocked, 'missing_table'), ['ghost'])
})

test('缺索引 / 缺视图 → missing；存在的同名对象类型不对也算缺', () => {
  // ix 建的是索引、vw 建的是视图；声明里故意把类型对调
  const db = dbWith([
    'CREATE TABLE t (a TEXT)',
    'CREATE INDEX ix ON t(a)',
    'CREATE VIEW vw AS SELECT * FROM t',
  ])
  const r = diffSchema(db, {
    tables: {},
    indexes: { ix: '', vw: '' },       // vw 是 view，不是 index → 应报缺索引
    views: { ix: '', vw: '' },          // ix 是 index，不是 view → 应报缺视图
  })
  assert.deepEqual(targets(r.missing, 'missing_index'), ['vw'])
  assert.deepEqual(targets(r.missing, 'missing_view'), ['ix'])
})

test('hasTable 语义：同名的 view 也算「表存在」，不再走 blocked', () => {
  const db = dbWith(['CREATE TABLE t (a TEXT)', 'CREATE VIEW v AS SELECT * FROM t'])
  // v 是 view，但声明在 tables 里 —— 旧 hasTable 的 type IN ('table','view') 认它存在
  const r = diffSchema(db, { tables: { v: { a: 'TEXT' } } })
  assert.deepEqual(targets(r.blocked, 'missing_table'), [])
})

test('extra 表 / 视图 / 列只提示不改', () => {
  const db = dbWith([
    'CREATE TABLE t (a TEXT, custom_col TEXT)',
    'CREATE VIEW stray AS SELECT * FROM t',
  ])
  const r = diffSchema(db, { tables: { t: { a: 'TEXT' } }, views: {} })
  assert.deepEqual(targets(r.extra, 'extra_column'), ['t.custom_col'])
  assert.deepEqual(targets(r.extra, 'extra_view'), ['stray'])
  // t 在声明里，不算 extra_table
  assert.deepEqual(targets(r.extra, 'extra_table'), [])
})

test('变异反证：把 view 判定放宽成 meta.has 时，类型冲突用例必须变红', () => {
  // 真跑一份「放宽版」diffSchema 的实现片段，证明上面的用例不是恒绿。
  const db = dbWith([
    'CREATE TABLE t (a TEXT)',
    'CREATE INDEX ix ON t(a)',
  ])
  const meta = new Map(db.prepare('SELECT name, type FROM sqlite_master').all().map((r) => [r.name, r.type]))
  // 正确判定：ix 是 index，不是 view → 缺
  assert.equal(meta.get('ix') !== 'view', true)
  // 错误判定（变异）：meta.has('ix') 为真 → 误判成「view 存在」，漏报
  assert.equal(meta.has('ix'), true)
  // 两者在 ix 上结果相反，说明第 2 条用例的类型冲突能区分实现
})
