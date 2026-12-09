// =========================================================================
// restore-sidecar-order.test.js —— 恢复换库后「旧 -wal/-shm 必须紧跟 rename 清掉」
//
// 根因：restoreBundle 原来把清侧车循环放在 try/finally 之外，中间隔着
// cleanPending / pruneDbBackups / cleanTmp。强杀落在「新库已 rename、旧 WAL 还在」
// 的窗口里，下次启动 SQLite 会把旧库日志重放到新库：加密库 file is not a database；
// 明文库静默回到恢复前的数据（integrity_check 仍报 ok）。
//
// 判据真跑：在 rename 的瞬间故意制造一份「旧 WAL 残留」，观察 pruneDbBackups
// 介入时侧车是否已经被清掉。变异反证：把循环挪回 finally 之后，prune 时 WAL 必在。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { createRequire } = require('node:module')
const { abs } = require('#testjs/paths')

const BACKEND = abs('student-backend')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-sidecar-order-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'restore-sidecar-order-key'
process.env.DATA_DIR = DATA_DIR

const backendRequire = createRequire(path.join(BACKEND, 'package.json'))
const Database = backendRequire('better-sqlite3-multiple-ciphers')
const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
const BACKUP_FILE = path.join(BACKEND, 'dbManager', 'dbManager.backup.js')
const REAL_SOURCE = fs.readFileSync(BACKUP_FILE, 'utf8')

test.after(() => {
  try { dbManager.evictConn(slugOfReal, { force: true }) } catch (_) {}
  try { dbManager.evictConn(slugOfMutated, { force: true }) } catch (_) {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {}
})

let slugOfReal = null
let slugOfMutated = null

function makeValidDbBytes(tag) {
  const p = path.join(DATA_DIR, `valid-${tag}.db`)
  const c = new Database(p)
  try { c.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t (id) VALUES (1)') } finally { c.close() }
  return fs.readFileSync(p).toString('base64')
}

// 在 rename 落位的瞬间造出「旧库 WAL 残留」；并用 readdirSync（pruneDbBackups 的
// 第一步）作为观察点，记录那一刻库旁是否还有 -wal。
async function observeSidecarAtPrune({ tag, source }) {
  const slug = dbManager.createTeacher(`sidecar-${tag}`, 'hash', 'teacher', false).slug
  const filePath = dbManager.dbFilePath(slug)
  const fakeWal = path.join(DATA_DIR, `stale-${tag}-wal`)
  fs.writeFileSync(fakeWal, Buffer.from('stale-wal-from-old-db'))

  const origRename = fs.renameSync
  const origReaddir = fs.readdirSync
  let walAtPrune = null
  const rename = (src, dst) => {
    if (typeof src === 'string' && src.endsWith('.restore-tmp') && dst === filePath) {
      fs.copyFileSync(fakeWal, filePath + '-wal')
    }
    return origRename.call(fs, src, dst)
  }
  const readdir = (...args) => {
    if (args[0] === path.dirname(filePath) && walAtPrune === null) {
      walAtPrune = fs.existsSync(filePath + '-wal')
    }
    return origReaddir.apply(fs, args)
  }
  fs.renameSync = rename
  fs.readdirSync = readdir
  try {
    let impl
    if (source) {
      const m = new Module(BACKUP_FILE, null)
      m.filename = BACKUP_FILE
      m.paths = Module._nodeModulePaths(path.dirname(BACKUP_FILE))
      m._compile(source, m.filename)
      impl = m.exports
    } else {
      impl = require(BACKUP_FILE)
    }
    await impl.restoreBundle({
      slug,
      username: `sidecar-${tag}`,
      data: makeValidDbBytes(tag),
      dbKey: null,
      encrypted: false,
    })
  } finally {
    fs.renameSync = origRename
    fs.readdirSync = origReaddir
  }
  assert.equal(walAtPrune !== null, true, '前置：必须观察到 pruneDbBackups 的介入')
  return { slug, filePath, walAtPrune }
}

// 把「紧跟 rename 的清侧车循环」整段挪回 finally 之后 —— 即修复前的原始顺序。
// 用代码锚点切片，不依赖注释文案；锚点找不到就红，变异反证才有效。
function moveCleanupBackAfterFinally(src) {
  // 源码可能是 CRLF；统一成 LF 再切片，编译后的 JS 语义不变。
  src = src.replace(/\r\n/g, '\n')
  const renameAnchor = '    fs.renameSync(tmpPath, filePath);\n'
  const pendingAnchor = '    cleanPending();\n    pruneDbBackups(filePath, bakPath);\n'
  const a = src.indexOf(renameAnchor)
  const b = src.indexOf(pendingAnchor, a)
  assert.ok(a >= 0 && b > a, 'rename / cleanPending 锚点没找到')
  const block = src.slice(a + renameAnchor.length, b)
  assert.match(block, /fs\.rmSync\(filePath \+ suffix/, '固定段必须就是清侧车循环')
  const withoutBlock = src.slice(0, a + renameAnchor.length) + src.slice(b)
  const finallyAnchor = '  } finally {\n    cleanTmp();\n    cleanPending();\n  }\n'
  const f = withoutBlock.indexOf(finallyAnchor)
  assert.ok(f >= 0, 'finally 锚点没找到')
  const mutated = withoutBlock.slice(0, f + finallyAnchor.length) + block + withoutBlock.slice(f + finallyAnchor.length)
  assert.notEqual(mutated, withoutBlock, '变异必须真的改动了源码')
  return mutated
}

test('真跑：新库落位后，prune 介入前旧 WAL 必须已经清掉', async () => {
  const r = await observeSidecarAtPrune({ tag: 'real' })
  slugOfReal = r.slug
  assert.equal(r.walAtPrune, false, 'rename 之后必须立刻清掉旧库 WAL，不能留到 prune/finally 之后')
  assert.equal(fs.existsSync(r.filePath + '-wal'), false, '恢复结束时库旁不应残留旧 WAL')
})

test('变异反证：把清侧车挪回 finally 之后，prune 时旧 WAL 仍在', async () => {
  const mutated = moveCleanupBackAfterFinally(REAL_SOURCE)
  const r = await observeSidecarAtPrune({ tag: 'mutated', source: mutated })
  slugOfMutated = r.slug
  assert.equal(r.walAtPrune, true, '变异体必须在 prune 时仍留着旧 WAL，否则判据没生效')
})
