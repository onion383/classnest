// =========================================================================
// migration-engine.test.js —— 迁移引擎的「真跑」判据（不是读源码找字符串）
//
// 为什么补这份：runMigrations 自 0.1.0 起真的接进了启动路径（索引库），
// 但此前全仓没有任何单测调用它 —— 清单里写的 lifecycle-migration.test.js
// 是 disposables 的用例，名字对不上内容。接线后它就是「库打不开 = 程序起不来」的闸门，
// 必须有真库上的判据。
//
// 判据都指向真实行为：真 sqlite 连接、真 user_version、真 schema_migrations 行。
// 变异反证：把 STEPS 改回 [] → 「一次运行 applied [1]」变红；
//           去掉 migrationError 里的 err.code → 三条 err.code 判据全红（code 是
//           routes/auth.js 与 main.backend-fail.js 唯一认得出来的契约）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { runMigrations, STEPS, MIGRATION_FAILED } = require('../../../student-backend/migrations')
const { EXPECTED } = require('../../../student-backend/migrations/snapshot.js')

const fx = createBackendDb({ label: 'migration-engine' })
test.after(() => fx.close())

// 每个用例前把库退回「从未升级」：版本清零 + 删掉账本表
function resetToFresh(db) {
  db.exec('DROP TABLE IF EXISTS schema_migrations')
  db.pragma('user_version = 0')
}

function ledgerRows(db) {
  return db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all()
}

function columnNames(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
}

test('v1 空基线：一次运行记账 + 推版本，二次运行跳过', () => {
  const db = fx.conn
  resetToFresh(db)

  const first = runMigrations(db, { expected: null })
  assert.equal(first.skipped, false)
  assert.deepEqual(first.applied, [1])
  assert.equal(db.pragma('user_version', { simple: true }), 1)

  const rows = ledgerRows(db)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].version, 1)
  assert.equal(rows[0].name, '0.1.0 基线')
  assert.match(rows[0].checksum, /^[0-9a-f]{64}$/)

  const second = runMigrations(db, { expected: null })
  assert.equal(second.skipped, true)
  assert.deepEqual(second.applied, [])
  // 二次运行不改账本：applied_at / checksum 都不能被覆盖
  assert.deepEqual(ledgerRows(db), rows)
})

// 2026-12-11 审查 SCH-01：旧库的账本已经在 v1、结构却缺列。
// 真实成因：这一列直接写进了建表语句（schema.ai.js 的 page），没有对应的迁移步骤 ——
// 新库建出来就有，所以单测夹具走「user_version=0」的升级分支时一帆风顺；
// 已记账的旧库走 skipped 分支，以前只终检不保底 → 打开即 MIGRATION_FAILED。
test('版本已对齐但库缺列：skipped 分支也要自愈（SCH-01）', () => {
  const db = fx.conn
  resetToFresh(db)
  runMigrations(db, { expected: EXPECTED })
  db.exec('ALTER TABLE ai_messages DROP COLUMN page')
  assert.ok(!columnNames(db, 'ai_messages').includes('page'), '夹具没造出缺列状态')

  const r = runMigrations(db, { expected: EXPECTED })
  assert.equal(r.skipped, true, '版本已对齐，不应重跑版本步骤')
  assert.ok(columnNames(db, 'ai_messages').includes('page'),
    'skipped 分支没有补列 —— 已记账 v1 的旧库会直接拒启')
  assert.equal(db.pragma('user_version', { simple: true }), 1, '保底补列不该推进版本号')
  assert.deepEqual(ledgerRows(db).map((x) => x.version), [1], '保底补列不该改账本')
})

test('库版本高于程序：抛 MIGRATION_FAILED 并提示升级/恢复', () => {
  const db = fx.conn
  resetToFresh(db)
  runMigrations(db, { expected: null })
  db.pragma('user_version = 99')

  assert.throws(
    () => runMigrations(db, { expected: null }),
    (e) => e.code === MIGRATION_FAILED && /高于当前程序支持/.test(e.message),
  )
})

test('账本与代码不一致：抛 MIGRATION_FAILED（不是通用 Error）', () => {
  const db = fx.conn
  resetToFresh(db)
  runMigrations(db, { expected: null })
  // 篡改已应用版本的指纹 —— 等价于「发布后回头改了 v1 的脚本」
  db.prepare('UPDATE schema_migrations SET checksum = ? WHERE version = 1').run('deadbeef')
  // 让 todo 非空，才会走到 drift 校验
  db.pragma('user_version = 0')

  assert.throws(
    () => runMigrations(db, { expected: null }),
    (e) => e.code === MIGRATION_FAILED && /迁移账本与代码不一致/.test(e.message),
  )
})

test('结构声明做不了（只有列名、没有定义）：抛 MIGRATION_FAILED', () => {
  const db = fx.conn
  resetToFresh(db)
  const steps = [{ version: 1, name: 'only-name', structure: { students: ['没有定义的列'] } }]

  assert.throws(
    () => runMigrations(db, { steps, expected: null }),
    (e) => e.code === MIGRATION_FAILED && /结构声明无法自动执行/.test(e.message),
  )
})

test('STEPS 里必须有 0.1.0 基线，且版本号是整数（不是 0.1.0 这种字符串）', () => {
  const v1 = STEPS.find((s) => s.version === 1)
  assert.ok(v1, '缺 v1 基线：0.1.0 发布后用户库将没有「已发布」锚点')
  assert.equal(v1.name, '0.1.0 基线')
  assert.equal(v1.structure, undefined)
  assert.equal(v1.data, undefined)
})
