// =========================================================================
// trash-slug-bucket.test.js —— 全局回收站归档跨班碰撞（2-8 / #7）
//
// 原缺陷：trashPathFor 用 `{photoId}_{name}` 全局路径，各库 album_photos.id 都从 1 自增，
// 两班同 id + 同名照片归档到同一路径 → 后删覆盖先删，先删那张的原文件丢失、撤销无法还原。
// 修法：归档路径按当前库 slug 分桶（删除与 undo 都在同一班上下文，路径一致）；
// restoreToOriginal 兼容升级前无分桶的旧归档（新路径找不到退回旧路径）。
//
// 判据：① 行为：两班同 id 同名照片归档到不同 slug 子目录、文件都在；各自 restore 还原自己的；
//       ② 兼容：旧全局路径的归档仍可还原；③ 变异反证：去掉 slug 分桶后碰撞用例失败。
//       ④ DS-03：原路径已有同名文件时 restoreToOriginal 不覆盖、返回 false 且保留回收站副本；
//          变异反证：去掉存在性判断后 rename 静默覆盖用户文件。
// =========================================================================
const test = require('node:test')
const { ROOT } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const BACKEND = path.join(ROOT, 'student-backend')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-trash-slug-'))
process.on('exit', () => { try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {} })
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'trash-slug-test-key'
process.env.DATA_DIR = DATA_DIR

const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))
const { TRASH_DIR, trashPathFor, legacyTrashPathFor, moveToTrash, restoreToOriginal } = require(path.join(BACKEND, 'albumOps'))
const realCurrentSlug = dbManager.currentSlug
test.after(() => { dbManager.currentSlug = realCurrentSlug })

function makePhoto(id, slug) {
  const dir = path.join(DATA_DIR, 'src', slug)
  fs.mkdirSync(dir, { recursive: true })
  const src = path.join(dir, `pic-${id}.jpg`)
  fs.writeFileSync(src, `content-of-${slug}`)
  return { id, file_name: 'pic.jpg', file_path: src }
}

test('行为：两班同 id 同名照片归档到不同 slug 目录，互不覆盖', async () => {
  const slugA = '@aaaaaaaaaaaa'; const slugB = '@bbbbbbbbbbbb'
  const a = makePhoto(1, slugA); const b = makePhoto(1, slugB)

  dbManager.currentSlug = () => slugA
  const pathA = trashPathFor(a)
  await moveToTrash(a)
  dbManager.currentSlug = () => slugB
  const pathB = trashPathFor(b)
  await moveToTrash(b)

  assert.notEqual(pathA, pathB, '两班归档路径必须不同，否则互相覆盖')
  assert.ok(pathA.includes(slugA) && pathB.includes(slugB), '路径应含 slug 分桶')
  assert.equal(fs.readFileSync(pathA, 'utf8'), 'content-of-' + slugA, 'A 班原文件不能被 B 班冲掉')
  assert.equal(fs.readFileSync(pathB, 'utf8'), 'content-of-' + slugB)

  // 各自撤销：在自己的 slug 上下文里还原自己的文件
  dbManager.currentSlug = () => slugA
  assert.equal(await restoreToOriginal(a), true)
  assert.equal(fs.readFileSync(a.file_path, 'utf8'), 'content-of-' + slugA)
  dbManager.currentSlug = () => slugB
  assert.equal(await restoreToOriginal(b), true)
  assert.equal(fs.readFileSync(b.file_path, 'utf8'), 'content-of-' + slugB)
})

test('兼容：升级前无 slug 分桶的旧归档仍可还原', async () => {
  const slug = '@cccccccccccc'
  const photo = makePhoto(9, slug)
  dbManager.currentSlug = () => slug
  fs.unlinkSync(photo.file_path) // 模拟当初删除：原位置已无文件
  const legacy = legacyTrashPathFor(photo)
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, 'old-content')
  assert.equal(await restoreToOriginal(photo), true, '新路径找不到时应退回旧路径')
  assert.equal(fs.readFileSync(photo.file_path, 'utf8'), 'old-content')
})

test('DS-03：原路径已有同名文件时不覆盖，返回 false 并保留回收站副本', async () => {
  const slug = '@dddddddddddd'
  const photo = makePhoto(11, slug)
  dbManager.currentSlug = () => slug
  await moveToTrash(photo)
  const archived = trashPathFor(photo)
  // 原位置被另一份同名文件占住（用户自己放回的 / 另一路并发搬回的）
  fs.writeFileSync(photo.file_path, 'user-new-file')

  assert.equal(await restoreToOriginal(photo), false, '目标已存在时按恢复失败返回，不静默覆盖')
  assert.equal(fs.readFileSync(photo.file_path, 'utf8'), 'user-new-file', '原位置那份文件必须原样保留')
  assert.ok(fs.existsSync(archived), '回收站副本不能丢，留给调用方按已归位处理')
})

test('变异反证：去掉目标存在性判断后，rename 静默覆盖原位置文件（数据丢失复现）', async () => {
  const mutated = loadMutated('student-backend/albumOps.js', (s) =>
    s.replace(/if \(fs\.existsSync\(photo\.file_path\)\) \{[^}]*\}/, ''))
  const slug = '@eeeeeeeeeeee'
  const photo = makePhoto(12, slug)
  dbManager.currentSlug = () => slug
  const archived = trashPathFor(photo)
  fs.mkdirSync(path.dirname(archived), { recursive: true })
  fs.writeFileSync(archived, 'old-content')
  fs.writeFileSync(photo.file_path, 'user-new-file')

  assert.equal(await mutated.restoreToOriginal(photo), true, '变异实现直接搬回')
  assert.equal(fs.readFileSync(photo.file_path, 'utf8'), 'old-content', '用户文件被静默覆盖 → 证明判据真跑')
})

test('变异反证：去掉 slug 分桶后，两班同 id 同名归档到同一路径（碰撞复现）', () => {
  // 原 bug 形态：trashPathFor 不再取当前库 slug → 路径与班无关
  const mutated = loadMutated('student-backend/albumOps.js', (s) =>
    s.replace("const slug = String(dbManager.currentSlug() || '')", "const slug = String('')"))
  const photo = { id: 1, file_name: 'pic.jpg', file_path: '/x/pic.jpg' }

  dbManager.currentSlug = () => '@aaaaaaaaaaaa'
  const pathA = mutated.trashPathFor(photo)
  dbManager.currentSlug = () => '@bbbbbbbbbbbb'
  const pathB = mutated.trashPathFor(photo)

  assert.equal(pathA, pathB, '无分桶时两班同 id 同名照片归档到同一路径 → 后删覆盖先删')
  assert.equal(pathA, legacyTrashPathFor(photo), '变异后应与无分桶的旧路径一致')
})

// ---- V11.2-02：写侧桶名与读侧同一套白名单 ----
test('V11.2-02 行为：写侧复用 trashDirFor，非法 slug 直接抛不静默落桶', () => {
  // @pin student-backend/albumOps.js#trashPathFor
  const photo = { id: 3, file_name: 'p.jpg', file_path: '/x/p.jpg' }
  dbManager.currentSlug = () => '@good1234567'
  const good = trashPathFor(photo)
  assert.ok(good.includes('@good1234567'), '合法 slug 仍按班分桶')
  assert.equal(path.dirname(good), dbManager.trashDirFor('@good1234567'), '写侧目录必须就是读侧那个函数')

  dbManager.currentSlug = () => 'bad/slug'
  assert.throws(() => trashPathFor(photo), /非法的库标识/, '写侧非法 slug 必须抛，不能剔字符静默落桶')
})

test('V11.2-02 变异反证：写侧改回自算桶名后，非法 slug 不再抛（口径分裂复现）', () => {
  const mutated = loadMutated('student-backend/albumOps.js', (s) =>
    s.replace('path.join(dbManager.trashDirFor(slug), base + name)',
      "path.join(TRASH_DIR, String(slug).replace(/[^\\w@-]/g, ''), base + name)"))
  dbManager.currentSlug = () => 'bad/slug'
  const photo = { id: 3, file_name: 'p.jpg', file_path: '/x/p.jpg' }
  const p = mutated.trashPathFor(photo)
  assert.doesNotThrow(() => mutated.trashPathFor(photo), '变异后非法 slug 被剔字符吞掉')
  assert.ok(!p.includes('bad/slug'), '变异后落到一个被剔过的桶（与读侧 safeSlug 分裂）')
})
