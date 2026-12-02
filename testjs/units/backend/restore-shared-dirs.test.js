// =========================================================================
// restore-per-class-dirs.test.js —— 内容目录按班隔离，账号包恢复时各班互不覆盖（1-8 / #11 / C-041）
//
// 演进：早年为「全局 uploads + merge」——#11 修的是恢复 A 班旧备份整体替换掉 B 班文件。
// 现在物理目录按班分桶（uploads/@班/、album-trash/@班/、receipt-trash/@班/），
// 备份包是「这个班的自包含快照」，恢复时整份 replaceDir + .bak：
//   · 恢复 A 班仍不碰 B 班（目录天然隔离，不再需要 merge）
//   · 失败可整体回滚（C-041：库 + 目录都退回恢复前，不留孤儿文件）
// =========================================================================
const path = require('node:path')
const { abs } = require('#testjs/paths')
const fs = require('node:fs')
const os = require('node:os')
const test = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { loadMutated, analyze, walk } = require('#testjs/units/_mechanism.cjs')

const backendRequire = createRequire(abs('student-backend/package.json'))
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-restore-perclass-'))
process.on('exit', () => { try { fs.rmSync(WORK, { recursive: true, force: true }) } catch (_) {} })
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'restore-perclass-test-key'
process.env.DATA_DIR = WORK

// ---- 假 dbManager：全局目录 + 三个按 slug 的目录都指向 WORK 子目录 ----
const fakeDbManager = {
  dataDir: WORK,
  uploadsDir: path.join(WORK, 'uploads'),
  trashDir: path.join(WORK, 'album-trash'),
  receiptTrashDir: path.join(WORK, 'receipt-trash'),
  uploadsDirFor: (slug) => path.join(WORK, 'uploads', slug),
  trashDirFor: (slug) => path.join(WORK, 'album-trash', slug),
  receiptTrashDirFor: (slug) => path.join(WORK, 'receipt-trash', slug),
  skillsDir: (slug) => path.join(WORK, 'ai-skills', slug),
  snapshotsDir: (slug) => path.join(WORK, 'snapshots', slug),
  decryptBundleKey: () => Buffer.from('fake-db-key-32-bytes-long-xxxxx'),
  restoreBundle: (a) => ({ slug: a.slug, username: a.username }),
  writeMemory: () => {},
}
const dbManagerPath = require.resolve(abs('student-backend/dbManager/dbManager.js'))
require.cache[dbManagerPath] = { id: dbManagerPath, filename: dbManagerPath, loaded: true, exports: fakeDbManager }

const { replaceDir } = require('../../../student-backend/services/backupArchive')
const { dirPlanOf } = require('../../../student-backend/services/bundleRestore')
const RESTORE_SRC = abs('student-backend/services/bundleRestore.js')
const w = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }

// ————————————————————————— ① 目录分流 —————————————————————————

test('dirPlanOf：五个内容目录全部按 slug 隔离，且不标 merge（走整份替换 + .bak）', () => {
  const slug = '@aaaaaaaaaaaa'
  const plan = dirPlanOf(slug)
  const byPrefix = Object.fromEntries(plan.map((p) => [p.prefix, p]))
  for (const shared of ['uploads', 'album-trash', 'receipt-trash', 'ai-skills', 'snapshots']) {
    assert.ok(!byPrefix[shared].merge, `${shared} 不该再 merge —— 按班隔离后应整份替换可回滚`)
    assert.equal(byPrefix[shared].dest, path.join(WORK, { uploads: 'uploads', 'album-trash': 'album-trash', 'receipt-trash': 'receipt-trash', 'ai-skills': 'ai-skills', snapshots: 'snapshots' }[shared], slug),
      `${shared} 的 dest 必须落在该班的子目录`)
  }
})

test('dirPlanOf：不同 slug 得到不同 dest（A 班与 B 班物理隔离）', () => {
  const a = Object.fromEntries(dirPlanOf('@classA').map((p) => [p.prefix, p.dest]))
  const b = Object.fromEntries(dirPlanOf('@classB').map((p) => [p.prefix, p.dest]))
  for (const k of ['uploads', 'album-trash', 'receipt-trash']) {
    assert.notEqual(a[k], b[k], `${k} 两个班必须不同目录，否则恢复会串班`)
  }
})

test('对照：replaceDir 会整体替换并留 .bak（失败可据此回滚）', () => {
  const root = path.join(WORK, 'replace-case')
  const src = path.join(root, 'src'); const dest = path.join(root, 'dest')
  w(path.join(src, 'A.txt'), 'a')
  w(path.join(dest, 'B.txt'), 'b')
  const bak = replaceDir(src, dest, 123)
  assert.ok(!fs.existsSync(path.join(dest, 'B.txt')), 'replaceDir 会整份替换掉旧内容')
  assert.ok(bak, 'replaceDir 返回备份路径，供失败回滚（C-041）')
})

// V11-INCR-26：真跑两个班的目录替换，验证串班隔离不是只靠 AST 接线
test('INCR-26 真跑：A 班恢复产物落 A 目录，不碰 B 班同名文件', () => {
  const aSlug = '@classA', bSlug = '@classB'
  const aDest = dirPlanOf(aSlug).find((p) => p.prefix === 'uploads').dest
  const bDest = dirPlanOf(bSlug).find((p) => p.prefix === 'uploads').dest
  assert.notEqual(aDest, bDest, '前置：两个班必须是不同目录')

  // B 班先有一份自己的文件，A 班后恢复 —— 老实现用全局 uploads + merge 会把它冲掉
  w(path.join(bDest, 'b-only.jpg'), 'B-BBB')
  const aSrc = path.join(WORK, 'incoming-a')
  w(path.join(aSrc, 'a-only.jpg'), 'A-AAA')
  replaceDir(aSrc, aDest, 456)

  assert.equal(fs.readFileSync(path.join(aDest, 'a-only.jpg'), 'utf8'), 'A-AAA')
  assert.equal(fs.readFileSync(path.join(bDest, 'b-only.jpg'), 'utf8'), 'B-BBB',
    '恢复 A 班不许覆盖 B 班同名目录里的文件')

  // 变异：dirPlanOf 退回全局 uploads，真跑立刻串班
  const mut = loadMutated('student-backend/services/bundleRestore.js', (s) =>
    s.replace("{ prefix: name('uploads'), dest: dbManager.uploadsDirFor(slug) }",
      "{ prefix: name('uploads'), dest: dbManager.uploadsDir }"))
  const badDest = mut.dirPlanOf(aSlug).find((p) => p.prefix === 'uploads').dest
  assert.equal(badDest, fakeDbManager.uploadsDir, '退回全局目录后 A/B 会写到同一处 → 原判据确实在防这件事')
})

// ————————————————————————— ② 接线层 —————————————————————————

function wiringGuard(source) {
  let ast
  try { ast = analyze(source).ast } catch (e) { return { ok: false, why: '解析失败：' + e.message } }
  // 两阶段提交后：dirPlanOf 循环在 prepare 阶段只收集目录，replaceDir 在 commit 阶段调用。
  // 判据看整个 applyVerifiedAccountBundle 函数，而不是某个循环体 —— 语义仍是
  // 「只用 replaceDir、不用 mergeDir」，但不再依赖代码落在哪个循环里。
  let fn = null
  walk(ast.program, (n) => {
    if (fn || n.type !== 'FunctionDeclaration') return
    if (n.id && n.id.name === 'applyVerifiedAccountBundle') fn = n
  })
  if (!fn) return { ok: false, why: '找不到 applyVerifiedAccountBundle' }
  let calls = []
  walk(fn.body, (n) => {
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier') calls.push(n.callee.name)
  })
  let dirPlanLoop = false
  walk(fn.body, (n) => {
    if (n.type !== 'ForOfStatement') return
    const r = n.right
    if (r && r.type === 'CallExpression' && r.callee.type === 'Identifier' && r.callee.name === 'dirPlanOf') dirPlanLoop = true
  })
  if (!dirPlanLoop) return { ok: false, why: '找不到 for (… of dirPlanOf(slug)) 循环' }
  if (!calls.includes('replaceDir')) return { ok: false, why: '恢复流程里没有 replaceDir' }
  if (calls.includes('mergeDir')) return { ok: false, why: '恢复流程里还有 mergeDir —— 按班隔离后不该再走合并分支' }
  return { ok: true, why: '' }
}

test('applyVerifiedAccountBundle：恢复循环只对目录走 replaceDir，不再有 merge 分支（接线）', () => {
  const r = wiringGuard(fs.readFileSync(RESTORE_SRC, 'utf8'))
  assert.ok(r.ok, r.why)
})

test('接线判据对格式化免疫：插注释、换行都不误红', () => {
  const src = fs.readFileSync(RESTORE_SRC, 'utf8')
  const reformatted = src.replace('for (const it of dirPlanOf(slug, base)) {', 'for (const it of dirPlanOf(slug, base)) {\n      // 见 https://example.com/docs#restore {\n')
  assert.notEqual(reformatted, src, '构造的格式化变异没匹配到目标')
  assert.deepEqual(wiringGuard(reformatted), { ok: true, why: '' }, '格式化不该改变结论')
})

// ————————————————————————— ③ 变异反证 —————————————————————————

test('变异反证：恢复循环退回 mergeDir 后，接线判据必须红', () => {
  const src = fs.readFileSync(RESTORE_SRC, 'utf8')
  const mutated = src.replace(
    'for (const it of p.dirs) replaced.push({ dir: it.prefix, dest: it.dest, backup: replaceDir(it.src, it.dest, stamp) })',
    'for (const it of p.dirs) replaced.push({ dir: it.prefix, mergedFiles: mergeDir__(it.src, it.dest) })')
  assert.notEqual(mutated, src, '变异没匹配到恢复循环')
  const r = wiringGuard(mutated)
  assert.equal(r.ok, false, '退回合并后判据仍 PASS —— 判据假绿')
  assert.match(r.why, /replaceDir|mergeDir/, '判据应因「无 replaceDir / 有 mergeDir」而红')
})

test('变异反证：dirPlanOf 退回全局 uploads 后，按班隔离判据必须红', () => {
  const mut = loadMutated('student-backend/services/bundleRestore.js', (s) =>
    s.replace("{ prefix: name('uploads'), dest: dbManager.uploadsDirFor(slug) }",
      "{ prefix: name('uploads'), dest: dbManager.uploadsDir }"))
  const up = mut.dirPlanOf('@classA').find((p) => p.prefix === 'uploads')
  const upB = mut.dirPlanOf('@classB').find((p) => p.prefix === 'uploads')
  assert.equal(up.dest, fakeDbManager.uploadsDir, '变异后应退回全局目录')
  assert.equal(up.dest, upB.dest, '变异后两个班共用同一目录 —— 判据必须能抓到串班')
})
