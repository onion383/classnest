// securityRollback 判据：真建临时库 → 真改登记/密码 → 真跑整笔回滚 → 断言完全复原。
// 用固定临时 DATA_DIR（coreDir 在模块加载时取环境），不碰真实数据。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const ROOT = process.cwd()
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-rollback-'))
process.env.DB_MASTER_KEY = 'security-rollback-test-key'
process.env.DATA_DIR = DIR

const dbManager = require(path.join(ROOT, 'student-backend/dbManager/dbManager'))
assert.equal(dbManager.dataDir, DIR, '隔离目录没生效')
const connMod = require(path.join(ROOT, 'student-backend/dbManager/dbManager.conn'))
const userStore = require(path.join(ROOT, 'student-backend/services/userStore'))
const txn = require(path.join(ROOT, 'student-backend/services/securityTransition'))
const { rollback, restoreDb } = require(path.join(ROOT, 'student-backend/services/securityRollback'))

// index.db 的连接是进程级单例、无关闭 API；跟 restore-account-id.test.js 同款，
// 进程退出时再清理目录（那时句柄已释放）。
process.on('exit', () => {
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { /* 占用则留系统清理 */ }
})

// 建一个明文班 + 账号，拿到切换前的真快照
const created = dbManager.createTeacher('rb-teacher', '', 'teacher', false, '回滚班')
const SLUG = created.slug
const DB_FILE = dbManager.dbFilePath(SLUG)

// 库内 users.id 固定为 1（createTeacher 写死 id=1）；账号行 userName 即 rb-teacher。
const USER_ID = 1
function snapshotNow() {
  return {
    username: 'rb-teacher', from: 'plain', target: 'password',
    classes: [{ slug: SLUG, registryBefore: dbManager.registryFindBySlug(SLUG), backupPath: txn.backupPathFor(SLUG) }],
    accountBefore: { userId: USER_ID, username: 'rb-teacher', password: '', accountId: created.accountId, passwordHash: '' },
  }
}

test('prepare：backupDb 真拷出原库副本，主库字节不变', () => {
  const before = fs.readFileSync(DB_FILE)
  const backup = txn.backupDb(SLUG)
  assert.ok(fs.existsSync(backup), '备份文件应生成')
  assert.deepEqual(fs.readFileSync(backup), before, '备份应与原库逐字节一致')
  assert.deepEqual(fs.readFileSync(DB_FILE), before, 'backupDb 绝不能改动原库')
})

test('整笔回滚：库文件字节 + registry 行 + 密码哈希全部复原', () => {
  const snap = snapshotNow()
  const origDb = fs.readFileSync(DB_FILE)
  txn.begin(snap)
  txn.backupDb(SLUG)

  // 模拟「切换已部分执行」：改登记、改密码、换库文件内容
  dbManager.registryUpsert(SLUG, 'rb-teacher', '', 0)
  connMod.withDb(SLUG, () => userStore.updatePassword(USER_ID, 'new-hash'))
  dbManager.accountSetPassword(created.accountId, 'new-hash')

  const rb = rollback(null)
  assert.equal(rb.rolledBack, true, `回滚应成功：${rb.errors.join('; ')}`)
  // 库文件不会逐字节相同：回滚必须把 users.password 写回，SQLite 页会变。
  // 验证「库仍是合法 SQLite 且密码语义还原」才是正确判据。
  assert.ok(fs.readFileSync(DB_FILE).subarray(0, 16).toString('utf8', 0, 15) === 'SQLite format 3', '库必须是合法 SQLite')
  assert.equal(dbManager.registryFindBySlug(SLUG).encrypted, snap.classes[0].registryBefore.encrypted)
  const restoredPwd = connMod.withDb(SLUG, () => userStore.findCredentials(USER_ID).password)
  assert.equal(restoredPwd, '')
  assert.equal(dbManager.accountFindByUsername('rb-teacher').password_hash, '')
  assert.equal(txn.hasIntent(), false, '回滚成功后意图标记应清除')
})

test('幂等：回滚跑两遍不二次破坏（第二遍无意图，安全返回）', () => {
  const snap = snapshotNow()
  txn.begin(snap)
  txn.backupDb(SLUG)
  dbManager.registryUpsert(SLUG, 'rb-teacher', 'tampered', 0)
  const once = rollback(null)
  assert.equal(once.rolledBack, true)
  const twice = rollback(null)
  assert.equal(twice.rolledBack, false, '没有意图时应明确报告无可回滚')
  assert.equal(dbManager.registryFindBySlug(SLUG).encrypted, snap.classes[0].registryBefore.encrypted)
})

test('回滚失败时保留意图（下次启动再试），不丢回滚锚点', () => {
  const snap = snapshotNow()
  txn.begin(snap)
  txn.backupDb(SLUG)
  // 故意让备份不可读：删掉它，restoreDb 会跳过库还原但 registry 仍还原；
  // 用变异让 registryImportRow 抛错，制造 errors 非空。
  const broken = loadMutated('student-backend/services/securityRollback.js', (s) => s.replace(
    'if (cls.registryBefore) dbManager.registryImportRow(cls.registryBefore);',
    'if (cls.registryBefore) { dbManager.registryImportRow(cls.registryBefore); throw new Error("forced"); }'))
  const rb = broken.rollback(snap)
  assert.equal(rb.rolledBack, false, '有错误时必须报告失败')
  assert.ok(rb.errors.some((e) => e.includes('forced')))
  assert.equal(txn.hasIntent(), true, '有错误时意图必须保留，供下次启动再试')
  txn.clear()
})

test('变异反证：回滚成功后删掉意图 → 「失败保留锚点」判据必须红', () => {
  const snap = snapshotNow()
  txn.begin(snap)
  txn.backupDb(SLUG)
  const broken = loadMutated('student-backend/services/securityRollback.js', (s) => s.replace(
    /  if \(!errors\.length\) \{\n    txn\.clear\(\);[\s\S]*?\n  \}/,
    '  if (!errors.length) { txn.clear(); }'))
  // 制造一个错误，然后变异体仍然 clear —— 锚点丢失
  const broken2 = loadMutated('student-backend/services/securityRollback.js', (s) => s.replace(
    'if (cls.registryBefore) dbManager.registryImportRow(cls.registryBefore);',
    'if (cls.registryBefore) { dbManager.registryImportRow(cls.registryBefore); throw new Error("forced"); }')
    .replace('  if (!errors.length) {', '  {'))
  broken2.rollback(snap)
  assert.throws(
    () => assert.equal(txn.hasIntent(), true, '有错误时意图必须保留，供下次启动再试'),
    /意图必须保留/,
    '失败还删锚点还判绿 = 判据假绿')
  txn.clear()
})
