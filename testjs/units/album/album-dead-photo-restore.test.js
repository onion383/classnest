// =========================================================================
// album-dead-photo-restore.test.js —— 强杀半状态「死图」在读取时自愈
//
// 背景：DELETE /photo/:id 先 moveToTrash、再 deletePhotoRow。进程在两步之间被杀，
// 文件进了回收站、索引行却还在 → 相册里是一张点不开的死图。
//
// 修法：读源文件（/file、/save-as）时先 stat；stat 失败说明可能处于半状态，
// 归档名带 photoId + 原名，可精确认出，于是从回收站搬回、再 stat 一次。
// 不写库（索引本就指向该文件）、不扫全表、不碰用户主动挪走的文件（无归档则 404）。
//
// 判据：
//   ① 行为：statOrRestore 三种输入（源文件在 / 有归档可搬回 / 无归档仍缺）真跑；
//   ② 真 HTTP：模拟半状态后 GET /file 与 /save-as 都 200 且文件回到原位；
//   ③ 真 HTTP（DS-11）：/info 与 /thumb 同样自愈 —— 前者按磁盘真实大小返回元数据，
//      后者能拿回收站里的源文件现场重建缩略图（此前这两条只裸 stat，半状态恒失败）；
//   ④ 接线 + 变异反证：两个读源文件 handler 都调用 statOrRestore，换回裸 stat 必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { abs } = require('#testjs/paths')

const BACKEND = abs('student-backend')
const ALBUM = path.join(BACKEND, 'routes', 'album.js')
const OPS = path.join(BACKEND, 'albumOps.js')

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-album-dead-'))
process.on('exit', () => {
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) {}
})
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'album-dead-test-key'
process.env.DATA_DIR = DATA_DIR

const { statOrRestore, moveToTrash, trashPathFor } = require(path.join(BACKEND, 'albumOps'))
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
// 缩略图用例要真图：sharp 是后端依赖，用后端的 require 解析，避免宿主目录找不到
const sharp = backendRequire('sharp')

const fx = createBackendDb({ label: 'album-dead', currentSlug: '@dead', dataDir: DATA_DIR })
test.before(async () => { await fx.mount('/api/album', 'student-backend/routes/album.js') })
test.after(() => fx.close())

function seedPhoto(id, file) {
  fx.reset({ seed: (c) => {
    c.prepare("INSERT INTO albums (id, name, folder_path, kind) VALUES (1, '测试相册', '', 'folder')").run()
    c.prepare("INSERT INTO album_photos (id, album_id, file_path, file_name, file_size) VALUES (?, 1, ?, ?, ?)")
      .run(id, file, path.basename(file), fs.statSync(file).size)
  } })
}

function makeSource(name, bytes) {
  const file = path.join(DATA_DIR, 'photo-file', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return file
}

test('statOrRestore：源文件在时直接返回 stat，不碰回收站', async () => {
  const file = makeSource('present.jpg', 'present-bytes')
  const photo = { id: 1, file_name: 'present.jpg', file_path: file }
  const st = await statOrRestore(photo)
  assert.ok(st, '源文件在应返回 stat')
  assert.equal(st.size, Buffer.byteLength('present-bytes'))
  assert.ok(fs.existsSync(file))
  assert.ok(!fs.existsSync(trashPathFor(photo)), '不该凭空在回收站留下归档')
})

test('statOrRestore：半状态（文件已移入回收站、索引还在）自动搬回', async () => {
  const file = makeSource('half.jpg', 'half-bytes')
  const photo = { id: 2, file_name: 'half.jpg', file_path: file }
  assert.equal(await moveToTrash(photo), true)
  assert.ok(!fs.existsSync(file), '前置条件：源文件已进回收站')
  assert.ok(fs.existsSync(trashPathFor(photo)), '前置条件：回收站有归档')

  const st = await statOrRestore(photo)
  assert.ok(st, '搬回后应返回 stat')
  assert.equal(st.size, Buffer.byteLength('half-bytes'))
  assert.ok(fs.existsSync(file), '文件必须回到原路径')
  assert.equal(fs.readFileSync(file, 'utf8'), 'half-bytes', '内容不能丢')
  assert.ok(!fs.existsSync(trashPathFor(photo)), '归档应已被搬走，不留双份')
})

test('statOrRestore：无归档（用户自己挪走文件）返回 null，不猜不造文件', async () => {
  const file = makeSource('gone.jpg', 'gone-bytes')
  const photo = { id: 3, file_name: 'gone.jpg', file_path: file }
  fs.unlinkSync(file)
  assert.equal(await statOrRestore(photo), null, '回收站无归档必须返回 null')
  assert.ok(!fs.existsSync(file), '不能凭空造一个文件')
})

test('真 HTTP：模拟强杀半状态后 GET /file 自愈并返回 200', async () => {
  const file = makeSource('dead-file.jpg', 'file-bytes')
  const photo = { id: 4, file_name: 'dead-file.jpg', file_path: file }
  seedPhoto(4, file)
  assert.equal(await moveToTrash(photo), true)
  assert.ok(!fs.existsSync(file))

  const r = await fx.call('GET', '/api/album/photo/4/file')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.ok(fs.existsSync(file), '读取后文件必须已搬回原位')
  assert.equal(fs.readFileSync(file, 'utf8'), 'file-bytes')
})

test('真 HTTP：模拟强杀半状态后 GET /save-as 自愈并返回 200', async () => {
  const file = makeSource('dead-save.jpg', 'save-bytes')
  const photo = { id: 5, file_name: 'dead-save.jpg', file_path: file }
  seedPhoto(5, file)
  assert.equal(await moveToTrash(photo), true)
  assert.ok(!fs.existsSync(file))

  const r = await fx.call('GET', '/api/album/photo/5/save-as')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.ok(fs.existsSync(file), '另存后文件必须已搬回原位')
  assert.equal(fs.readFileSync(file, 'utf8'), 'save-bytes')
})

test('真 HTTP（DS-11）：模拟强杀半状态后 GET /info 自愈，返回磁盘真实大小', async () => {
  const file = makeSource('dead-info.jpg', 'info-bytes')
  const photo = { id: 6, file_name: 'dead-info.jpg', file_path: file }
  seedPhoto(6, file)
  assert.equal(await moveToTrash(photo), true)
  assert.ok(!fs.existsSync(file))

  const r = await fx.call('GET', '/api/album/photo/6/info')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.ok(fs.existsSync(file), '信息面板读取后文件必须已搬回原位')
  assert.equal(r.json.data.fileSize, Buffer.byteLength('info-bytes'), '以磁盘实际大小为准 → 确实按搬回后的文件读')
})

test('真 HTTP（DS-11）：模拟强杀半状态后 GET /thumb 仍能现场重建缩略图', async () => {
  const file = path.join(DATA_DIR, 'photo-file', 'dead-thumb.jpg')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  await sharp({ create: { width: 320, height: 240, channels: 3, background: '#336699' } })
    .jpeg({ quality: 80 }).toFile(file)
  const photo = { id: 7, file_name: 'dead-thumb.jpg', file_path: file }
  seedPhoto(7, file)
  assert.equal(await moveToTrash(photo), true)
  assert.ok(!fs.existsSync(file), '前置条件：源文件已进回收站')

  const r = await fx.call('GET', '/api/album/photo/7/thumb')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.ok(fs.existsSync(file), '现场生成缩略图前必须先把源文件搬回原位')
})

function readHandler(method, route) {
  const src = fs.readFileSync(ALBUM, 'utf8')
  const parts = src.split(/(?=router\.(?:get|post|put|patch|delete)\s*\()/)
  const h = parts.find((p) => p.startsWith(`router.${method}('${route}'`))
  assert.ok(h, `未找到 ${method.toUpperCase()} ${route} handler`)
  return h
}

function wiringGuard(h) {
  if (!/await statOrRestore\(photo\)/.test(h)) return { ok: false, why: '读源文件要先尝试搬回' }
  if (/let stat;\s*try\s*\{\s*stat = await fsp\.stat\(photo\.file_path\)/.test(h)) {
    return { ok: false, why: '还在用裸 stat，半状态会直接 404' }
  }
  if (!/if \(!stat\) return res\.status\(404\)/.test(h)) return { ok: false, why: '搬不回仍要照旧 404' }
  return { ok: true }
}

test('接线：/file 与 /save-as 都走 statOrRestore，不在原地裸 stat', () => {
  const file = readHandler('get', '/photo/:photoId/file')
  const save = readHandler('get', '/photo/:photoId/save-as')
  // @pin student-backend/routes/album.js#*
  assert.ok(wiringGuard(file).ok, '/file: ' + wiringGuard(file).why)
  // @pin student-backend/routes/album.js#*
  assert.ok(wiringGuard(save).ok, '/save-as: ' + wiringGuard(save).why)
  const src = fs.readFileSync(ALBUM, 'utf8')
  // @pin student-backend/routes/album.js#*
  assert.match(src, /statOrRestore, deleteThumb \} = require\('\.\.\/albumOps'\)/, '入口要引入补偿函数')
  const ops = fs.readFileSync(OPS, 'utf8')
  // @pin student-backend/albumOps.js#statOrRestore
  assert.match(ops, /async function statOrRestore\(photo\)/, '补偿函数要在共享模块里')
})

test('变异反证：换回裸 stat 后，两个接线判据都必须红', () => {
  const mutate = (h) => h.replace(
    /let stat = await statOrRestore\(photo\);\s*if \(!stat\) return res\.status\(404\)\.json\(\{ error: '源文件已不存在' \}\);/,
    "let stat; try { stat = await fsp.stat(photo.file_path); } catch (_) { return res.status(404).json({ error: '源文件已不存在' }); }"
  )
  for (const route of ['/photo/:photoId/file', '/photo/:photoId/save-as']) {
    const h = readHandler('get', route)
    const bad = mutate(h)
    assert.notEqual(bad, h, `${route}: 变异串没匹配到，判据可能假绿`)
    assert.equal(wiringGuard(bad).ok, false, `${route}: 换回裸 stat 后判据必须红`)
  }
})
