// =========================================================================
// restore-shared-dirs.test.js —— 恢复单班备份不覆盖全局共享文件（1-8 / #11）
//
// 原缺陷：备份把 uploads / album-trash / receipt-trash 这些**全局共享**目录
// 打进单班包；恢复时 dirPlanOf 用同样的全局目录作 dest，replaceDir 整体替换，
// 于是恢复 A 班旧备份会让 B 班引用的收据/上传/回收文件凭空消失。
// 修法：共享目录改 merge（同名覆盖、不删包里没有的）；per-slug 目录仍整体替换。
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
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-restore-shared-'))
process.on('exit', () => { try { fs.rmSync(WORK, { recursive: true, force: true }) } catch (_) {} })
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'restore-shared-test-key'
process.env.DATA_DIR = WORK

// ---- 假 dbManager：落点指向 WORK 子目录 ----
const fakeDbManager = {
  dataDir: WORK,
  uploadsDir: path.join(WORK, 'uploads'),
  trashDir: path.join(WORK, 'album-trash'),
  receiptTrashDir: path.join(WORK, 'receipt-trash'),
  skillsDir: (slug) => path.join(WORK, 'ai-skills', slug),
  snapshotsDir: (slug) => path.join(WORK, 'snapshots', slug),
  decryptBundleKey: () => Buffer.from('fake-db-key-32-bytes-long-xxxxx'),
  restoreBundle: (a) => ({ slug: a.slug, username: a.username }),
  writeMemory: () => {},
}
const dbManagerPath = require.resolve(abs('student-backend/dbManager/dbManager.js'))
require.cache[dbManagerPath] = { id: dbManagerPath, filename: dbManagerPath, loaded: true, exports: fakeDbManager }

const { mergeDir, replaceDir } = require('../../../student-backend/services/backupArchive')
const { dirPlanOf } = require('../../../student-backend/services/bundleRestore')
const w = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }

// ————————————————————————— ① 行为层：mergeDir —————————————————————————

test('mergeDir：合并共享目录，保留目标是包里没有的文件（B 班数据不丢）', () => {
  const root = path.join(WORK, 'merge-case')
  const src = path.join(root, 'src'); const dest = path.join(root, 'dest')
  // 包里（A 班备份）：一份新收据 + 一张同名文件（要覆盖）
  w(path.join(src, 'receipt-A.pdf'), 'A班新收据')
  w(path.join(src, 'shared.png'), 'new')
  // 目标（本机现有）：B 班的收据 + 同名文件（旧内容）
  w(path.join(dest, 'receipt-B.pdf'), 'B班收据')
  w(path.join(dest, 'shared.png'), 'old')

  const n = mergeDir(src, dest)

  assert.equal(n, 2)
  assert.equal(fs.readFileSync(path.join(dest, 'receipt-B.pdf'), 'utf8'), 'B班收据', '包里没有的 B 班文件必须保留')
  assert.equal(fs.readFileSync(path.join(dest, 'receipt-A.pdf'), 'utf8'), 'A班新收据', 'A 班文件应合入')
  assert.equal(fs.readFileSync(path.join(dest, 'shared.png'), 'utf8'), 'new', '同名文件应被包内版本覆盖')
})

test('mergeDir：递归子目录也合并，不改动无关文件', () => {
  const root = path.join(WORK, 'merge-nested')
  const src = path.join(root, 'src'); const dest = path.join(root, 'dest')
  w(path.join(src, '2026/Jan/a.png'), 'a')
  w(path.join(dest, '2025/Dec/old.png'), 'old')
  mergeDir(src, dest)
  assert.ok(fs.existsSync(path.join(dest, '2026/Jan/a.png')))
  assert.ok(fs.existsSync(path.join(dest, '2025/Dec/old.png')), '子目录里的旧文件不能被删')
})

test('对照：replaceDir 确实会整体替换（证明为何共享目录不能用它）', () => {
  const root = path.join(WORK, 'replace-case')
  const src = path.join(root, 'src'); const dest = path.join(root, 'dest')
  w(path.join(src, 'A.txt'), 'a')
  w(path.join(dest, 'B.txt'), 'b')
  replaceDir(src, dest, 123)
  assert.ok(!fs.existsSync(path.join(dest, 'B.txt')), 'replaceDir 会删掉 B 班文件 —— 这正是 #11 的根因')
})

// ————————————————————————— ② 接线层 —————————————————————————

test('dirPlanOf：三个全局共享目录标 merge，per-slug 目录不标', () => {
  const plan = dirPlanOf('@aaaaaaaaaaaa')
  const byPrefix = Object.fromEntries(plan.map((p) => [p.prefix, p]))
  for (const shared of ['uploads', 'album-trash', 'receipt-trash']) {
    assert.equal(byPrefix[shared].merge, true, `${shared} 是共享目录，必须 merge 不替换`)
  }
  for (const perSlug of ['ai-skills', 'snapshots']) {
    assert.ok(!byPrefix[perSlug].merge, `${perSlug} 按 slug 隔离，应整体替换`)
  }
})

// ---- 接线判据：用 AST 定位「循环 → it.merge 分支 → 各自调哪个函数」----
// 旧版靠 stripComments + 字符窗口正则（`[\s\S]{0,120}`）：注释剥离会把 'http://…' 这类
// 字符串里的 `//` 当注释删掉（C-036），窗口长度也会被格式化/多写一行注释挤爆（C-045）。
// 现在直接看结构：谁的 if 分支里调了 mergeDir、谁的 else 里调了 replaceDir。
function wiringGuard(source) {
  let ast
  try {
    ast = analyze(source).ast
  } catch (e) {
    return { ok: false, why: '解析失败：' + e.message }
  }
  let loop = null
  walk(ast.program, (n) => {
    if (loop || n.type !== 'ForOfStatement') return
    const r = n.right
    if (r && r.type === 'CallExpression' && r.callee.type === 'Identifier' && r.callee.name === 'dirPlanOf') loop = n
  })
  if (!loop) return { ok: false, why: '找不到 for (… of dirPlanOf(slug)) 循环' }

  let branch = null
  walk(loop.body, (n) => {
    if (branch || n.type !== 'IfStatement') return
    const t = n.test
    if (t && t.type === 'MemberExpression' && t.property && t.property.name === 'merge') branch = n
  })
  if (!branch) return { ok: false, why: '循环里没有按 it.merge 分流的分支' }

  const callsIn = (node, name) => {
    let hit = false
    walk(node, (n) => {
      if (!hit && n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === name) hit = true
    })
    return hit
  }
  if (!callsIn(branch.consequent, 'mergeDir')) return { ok: false, why: '合并分支里没有 mergeDir（共享目录会被整体替换）' }
  if (!callsIn(branch.alternate, 'replaceDir')) return { ok: false, why: '非共享分支里没有 replaceDir' }
  return { ok: true, why: '' }
}

test('applyVerifiedBundle 对共享目录走 merge、对 per-slug 走 replace（接线）', () => {
  const src = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  const r = wiringGuard(src)
  assert.ok(r.ok, r.why)
})

test('接线判据对格式化免疫：插注释、换行、加空行都不误红', () => {
  const src = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  // 注释里写一个 URL 和一对花括号 —— 旧版 stripComments 会把 // 之后全删、把 /* */ 整段删，
  // 若它正好落在判据窗口里就会假红；AST 版不受影响。
  const reformatted = src
    .replace('for (const it of dirPlanOf(slug)) {', 'for (const it of dirPlanOf(slug)) {\n      // 见 https://example.com/docs#restore 说明 {\n')
    .replace('if (it.merge) {', 'if (\n        it.merge\n      ) {')
  assert.notEqual(reformatted, src, '构造的格式化变异没匹配到目标')
  assert.deepEqual(wiringGuard(reformatted), { ok: true, why: '' }, '格式化不该改变结论')
})

// ————————————————————————— ③ 变异反证 —————————————————————————

test('变异反证：把共享目录分支改成 replaceDir 后，同一接线判据必须失败', () => {
  const src = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  const mutated = src.replace('mergedFiles: mergeDir(src, it.dest)', 'backup: replaceDir(src, it.dest, stamp)')
  assert.notEqual(mutated, src, '变异没匹配到共享目录分支')
  const r = wiringGuard(mutated)
  assert.equal(r.ok, false, '共享目录改成整体替换后判据仍 PASS —— 判据假绿')
  assert.match(r.why, /mergeDir/)
})

test('变异反证：把 it.merge 分流拿掉后，同一接线判据必须失败', () => {
  const src = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  const mutated = src.replace('if (it.merge) {', 'if (true) {')
  assert.notEqual(mutated, src, '变异没匹配到 it.merge 分流')
  const r = wiringGuard(mutated)
  assert.equal(r.ok, false, '没有 it.merge 分流时判据仍 PASS —— 判据假绿')
  assert.match(r.why, /it\.merge/)
})
