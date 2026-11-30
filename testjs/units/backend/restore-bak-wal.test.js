// =========================================================================
// restore-bak-wal.test.js —— D-027 / V9-K01-03：恢复失败回滚壳必须含 WAL 尾页
//
// 根因：restoreBundle 在 evictConn(force) 后只把旧库主 .db 拷成 .bak-*.
// 而 evictConn 只 conn.close()，不保证把 -wal 尾页 checkpoint 回主库；随后代码又
// 把同名 -wal/-shm 删掉。目录阶段失败走 rollbackDbAfterFailedRestore 时，
// 从 .bak 恢复的库缺最近提交 —— 「回滚成功」却丢了数据。
//
// 修法：备份旧库时把 -wal/-shm 按同 stamp 留底（.bak-<stamp>-wal），
// 回滚时按同 basename 落位，SQLite 打开时自动重放。
//
// 判据真跑：明文库 + 常驻连接写一条唯一标记（确保尾页只在 WAL）→ restoreBundle
// 合法恢复拿到 bak 侧车 → rollback → 独立连接读到那条标记。变异反证：删掉侧车
// 留底/落位 → 标记丢失，用例红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { abs } = require('#testjs/paths')

const BACKEND = abs('student-backend')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-bak-wal-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'restore-bak-wal-key'
process.env.DATA_DIR = DATA_DIR

const backendRequire = createRequire(path.join(BACKEND, 'package.json'))
const Database = backendRequire('better-sqlite3-multiple-ciphers')
const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
const bundleRestore = require(path.join(BACKEND, 'services', 'bundleRestore'))

const { slug } = dbManager.createTeacher('bak-wal-test', 'hash', 'teacher', false /* 明文库便于直读 */)
test.after(() => {
  try { dbManager.evictConn(slug, { force: true }) } catch (_) {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {}
})

function dbFile() { return dbManager.dbFilePath(slug) }

// 造一个合法明文库字节，作为restoreBundle的备份源
function makeValidDbBytes() {
  const p = path.join(DATA_DIR, 'valid-source.db')
  const c = new Database(p)
  try { c.exec('CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY); INSERT OR IGNORE INTO t (id) VALUES (1)') } finally { c.close() }
  return fs.readFileSync(p).toString('base64')
}

test('真跑：旧库 WAL 尾页在回滚壳里留底，回滚后重放、最近提交不丢', async () => {
  // 建库 + 常驻连接写一条只在 WAL 的标记
  dbManager.withDb(slug, () => { dbManager.current().prepare('SELECT 1').get() })
  const mark = 'D027-WAL-TAIL-' + Date.now()
  dbManager.withDb(slug, () => {
    dbManager.current().prepare('INSERT INTO students (id, 姓名) VALUES (?, ?)').run(9201, mark)
  })
  const wal = dbFile() + '-wal'
  assert.ok(fs.existsSync(wal) && fs.statSync(wal).size > 0, '前置：尾页必须在 WAL 里')

  // 走合法恢复：restoreBundle 会先留 .bak 侧车，再换库
  const r = await dbManager.restoreBundle({ slug, username: 'bak-wal-test', data: makeValidDbBytes(), dbKey: null, encrypted: false })
  assert.ok(r.bakPath && fs.existsSync(r.bakPath), '应留回滚壳')
  assert.ok(r.bakWalPath && fs.existsSync(r.bakWalPath), '应留 WAL 尾页侧车（否则回滚丢数据）')

  // 模拟目录阶段失败：回滚到恢复前
  bundleRestore.rollbackDbAfterFailedRestore(slug, r)

  // 独立连接读回：回滚壳 + WAL 侧车重放后，最近提交必须还在
  const reader = new Database(dbFile())
  try {
    const row = reader.prepare('SELECT 姓名 AS name FROM students WHERE id = 9201').get()
    assert.equal(row && row.name, mark, '回滚后 WAL 尾页里的最近提交必须还在')
  } finally {
    reader.close()
  }
})

test('变异反证：去掉回滚侧的 WAL 落位，侧车文件不会落到库旁（证明落位判据生效）', () => {
  const src = fs.readFileSync(path.join(BACKEND, 'services', 'bundleRestore.js'), 'utf8')
  const anchor = "if (src && fs.existsSync(src)) fs.copyFileSync(src, dst)\n      else { try { fs.rmSync(dst, { force: true }) } catch (_) { /* best-effort */ } }"
  const mutated = src.replace(anchor, "try { fs.rmSync(dst, { force: true }) } catch (_) {}")
  assert.notEqual(mutated, src, '变异锚点没找到')
  const Module = require('node:module')
  const m = new Module(path.join(BACKEND, 'services', 'bundleRestore.js'), null)
  m.filename = path.join(BACKEND, 'services', 'bundleRestore.js')
  m.paths = Module._nodeModulePaths(path.dirname(m.filename))
  m._compile(mutated, m.filename)
  const mutatedRollback = m.exports.rollbackDbAfterFailedRestore

  const dir = path.dirname(dbFile())
  const baks = fs.readdirSync(dir).filter((n) => n.startsWith(path.basename(dbFile()) + '.bak-') && !n.endsWith('-wal') && !n.endsWith('-shm'))
  assert.ok(baks.length, '前置：第一条用例应留下 bak 壳')
  const bak = path.join(dir, baks.sort().pop())
  const bakWal = bak + '-wal'
  assert.ok(fs.existsSync(bakWal), '前置：bak 应带 WAL 侧车')
  const liveWal = dbFile() + '-wal'
  try { fs.rmSync(liveWal, { force: true }) } catch (_) {}

  mutatedRollback(slug, { bakPath: bak, bakWalPath: bakWal, prevRec: null })
  assert.equal(fs.existsSync(liveWal), false, '变异体不落位侧车 → 库旁不应出现 WAL')

  // 真实实现会落位：作为正向对照
  bundleRestore.rollbackDbAfterFailedRestore(slug, { bakPath: bak, bakWalPath: bakWal, prevRec: null })
  assert.equal(fs.existsSync(liveWal), true, '真实实现必须把侧车落位到库旁')
})
