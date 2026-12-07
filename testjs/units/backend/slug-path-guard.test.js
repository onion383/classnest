// =========================================================================
// slug-path-guard.test.js —— 五条 slug 路径入口同一口径（V12-05）
//
// 原先 dbFilePath / uploadsDirFor / trashDirFor / receiptTrashDirFor 非法即抛，
// 而 snapshotsDir / skillsDir 非法静默兜底 'default' —— 同一个 slug 两套口径，
// 脏 slug 会把 A 班数据写进公共桶且没人察觉。统一走 safeSlug 抛错。
//
// 判据在隔离 DATA_DIR 下真 require paths 模块，逐个入口传合法/非法 slug，
// 断言：合法各自落对目录、非法全部抛错（不落 default）。变异反证：把
// snapshotsDir 改回 default 兜底，守卫必须红。
// =========================================================================
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const PATHS = abs('student-backend/dbManager/dbManager.paths.js')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-slug-paths-'))
process.env.DATA_DIR = DATA_DIR
process.on('exit', () => { try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {} })

// paths 模块在 require 时按 DATA_DIR 建四层目录，取到的是真模块
const P = require(PATHS)

const FIVE = [
  ['dbFilePath', (s) => P.dbFilePath(s)],
  ['uploadsDirFor', (s) => P.uploadsDirFor(s)],
  ['trashDirFor', (s) => P.trashDirFor(s)],
  ['receiptTrashDirFor', (s) => P.receiptTrashDirFor(s)],
  ['snapshotsDir', (s) => P.snapshotsDir(s)],
  ['skillsDir', (s) => P.skillsDir(s)],
]

test('V12-05 六个 slug 入口：合法 slug 各自落对目录', () => {
  for (const [name, fn] of FIVE) {
    const out = fn('classA')
    assert.ok(typeof out === 'string' && out.includes('classA'), `${name} 没按 slug 分桶：${out}`)
    assert.ok(!out.includes('default'), `${name} 合法 slug 却落进 default 桶`)
  }
  // dbFilePath 落 .db 文件，其余落目录
  assert.ok(P.dbFilePath('classA').endsWith('classA.db'))
  assert.ok(fs.existsSync(P.snapshotsDir('classA')), 'snapshotsDir 应建目录')
  assert.ok(fs.existsSync(P.skillsDir('classA')), 'skillsDir 应建目录')
})

test('V12-05 六个 slug 入口：非法 slug 全部抛错，不静默兜底', () => {
  const BAD = ['../escape', 'a/b', '', null, 'class A', 'a\\b']
  for (const bad of BAD) {
    for (const [name, fn] of FIVE) {
      assert.throws(() => fn(bad), /非法的库标识/, `${name} 对 ${JSON.stringify(bad)} 没抛错（可能已落 default 桶）`)
    }
  }
})

// 变异反证：把 snapshotsDir 改回 default 兜底写法，直接编译该分支真跑必红
test('变异反证：snapshotsDir 改回 default 兜底，守卫必红', () => {
  const src = fs.readFileSync(PATHS, 'utf8')
  const decl = extractFunctionDecl(src, 'snapshotsDir')
  const mutated = decl.replace(
    'return ensureDir(path.join(snapshotsDirRoot, safeSlug(slug)));',
    "const safe = /^[A-Za-z0-9_@-]+$/.test(String(slug || '')) ? String(slug) : 'default';\n  return ensureDir(path.join(snapshotsDirRoot, safe));"
  )
  assert.notEqual(mutated, decl, '变异锚点没命中')
  const run = new Function('path', 'safeSlug', 'ensureDir', 'snapshotsDirRoot', `${mutated}\nreturn snapshotsDir;`)(
    path,
    (s) => {
      const v = String(s == null ? '' : s)
      if (!/^[A-Za-z0-9_@-]+$/.test(v)) throw new Error('非法的库标识')
      return v
    },
    (p) => p,
    path.join(DATA_DIR, 'content', 'snapshots')
  )
  assert.doesNotThrow(() => run('../escape'), '变异体不再抛错 = 判据确实抓住了口径差异')
  assert.ok(run('../escape').includes('default'), '变异体静默落进 default 桶')
})
