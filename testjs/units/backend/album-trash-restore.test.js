// =========================================================================
// album-trash-restore.test.js —— 相册回收站「恢复」按撤销记录还原，不猜原路径
//
// 背景：相册归档名只有 {photoId}_{原名}，正常删除时索引行也删了，
// 单看回收站文件无法知道原目录。所以恢复不能猜路径：按归档名里的 id 找到
// 删除时登记的 photo_trash 撤销记录，复用它的 undo 执行器（搬回文件 + 插回索引）。
//
// 判据：
//   ① 前端真函数体：restore() 按 kind 分流，相册走 restore-album-file，收据走老接口；
//   ② 后端服务层：归档名解析、撤销记录定位（只认 dir=1 的待撤销记录）；
//   ③ 真 HTTP：删除→归档→恢复，文件回原位、索引还原、撤销记录翻面；跨班 403、
//      无记录/无归档时失败且不造死索引；
//   ④ 变异反证：把相册恢复接口改回收据接口后，前端行为判据必须变红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const DIALOG = abs('student-frontend/src/components/dialogs/TrashPreviewDialog.vue')
const dialogSrc = fs.readFileSync(DIALOG, 'utf8')
const SLUG = '@restore-a'
const OTHER = '@restore-b'

// ---------- 前端：抽 restore() 真跑，按 kind 分流 ----------
function buildRestore(src, kind, fail = false) {
  const calls = []
  const notices = []
  const keys = ['busyRestore', 'props', 'axios', 'notifySuccess', 'notifyError', 'load', 'emit']
  const axios = {
    post: async (url, body) => {
      calls.push([url, body])
      if (fail) {
        const err = new Error('x')
        err.response = { data: { error: '找不到对应的撤销记录，无法恢复' } }
        throw err
      }
      return { data: { ok: true, name: '照片.jpg' } }
    },
  }
  const fn = new Function(...keys, `${extractFunctionDecl(src, 'restore')}\nreturn restore;`)(
    { value: false }, { kind }, axios,
    (m) => notices.push(['ok', m]), (m) => notices.push(['err', m]),
    async () => {}, () => {},
  )
  return { fn, calls, notices }
}

async function expectAlbumEndpoint(src) {
  const env = buildRestore(src, 'albumTrash')
  await env.fn({ key: `${SLUG}/21_照片.jpg` })
  assert.equal(env.calls[0][0], '/api/retention/restore-album-file',
    '相册恢复必须走 restore-album-file（靠撤销记录还原原路径+索引）')
  return env
}

test('前端恢复：相册走新接口、收据仍走老接口，失败提示不误报成功', async () => {
  const album = await expectAlbumEndpoint(dialogSrc)
  assert.deepEqual(album.calls[0][1], { kind: 'albumTrash', key: `${SLUG}/21_照片.jpg` })
  assert.deepEqual(album.notices, [['ok', '已恢复：照片.jpg']])

  const receipt = buildRestore(dialogSrc, 'receiptTrash')
  await receipt.fn({ key: `${SLUG}/1700-1-收据.jpg` })
  assert.equal(receipt.calls[0][0], '/api/retention/restore-receipt', '收据恢复不能改走相册接口')
  assert.deepEqual(receipt.calls[0][1], { kind: 'receiptTrash', key: `${SLUG}/1700-1-收据.jpg` })

  const failed = buildRestore(dialogSrc, 'albumTrash', true)
  await failed.fn({ key: `${SLUG}/21_照片.jpg` })
  assert.deepEqual(failed.notices, [['err', '恢复失败：找不到对应的撤销记录，无法恢复']])
})

test('变异反证：相册恢复改回收据接口后，前端行为判据必须红', async () => {
  const mutated = dialogSrc.replace("? '/api/retention/restore-album-file'", "? '/api/retention/restore-receipt'")
  assert.notEqual(mutated, dialogSrc, '变异串没匹配到 restore() 的分流，判据可能假绿')
  await assert.rejects(expectAlbumEndpoint(mutated), /相册恢复必须走 restore-album-file/)
})

// ---------- 后端：真库 + 真 HTTP ----------
const fx = createBackendDb({ label: 'album-trash-restore', currentSlug: SLUG })
const dbm = require('../../../student-backend/dbManager/dbManager')
const { trashPathFor } = require('../../../student-backend/albumOps')
const retention = require('../../../student-backend/services/retentionStore')
const undoStore = require('../../../student-backend/services/undoStore')

test.before(async () => {
  const express = backendRequire('express')
  const wrapped = express.Router()
  wrapped.use((req, _res, next) => { req.user = { dbSlug: SLUG }; next() })
  wrapped.use(require('../../../student-backend/routes/retention.js'))
  await fx.mount('/api/retention', wrapped)
  await fx.mount('/api/album', 'student-backend/routes/album.js')
})
test.after(() => fx.close())

function cleanTrash(slug) {
  const dir = dbm.trashDirFor(slug)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
}
function makeSource(name) {
  const file = path.join(dbm.contentDir, 'restore-photo-src', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'pic-bytes')
  return file
}
function seedAlbumPhoto(id, name, file) {
  fx.reset({ seed: (c) => {
    c.prepare("INSERT INTO albums (id, name, folder_path, kind) VALUES (1, '测试相册', '', 'folder')").run()
    c.prepare('INSERT INTO album_photos (id, album_id, file_path, file_name, file_size) VALUES (?, 1, ?, ?, ?)')
      .run(id, file, name, fs.statSync(file).size)
  } })
}
function photoCount(id) {
  return fx.conn.prepare('SELECT COUNT(*) AS n FROM album_photos WHERE id = ?').get(id).n
}

test('服务层：albumArchiveInfo 只认 {正整数id}_{原名}，不猜路径', () => {
  assert.deepEqual(retention.albumArchiveInfo('7_照片.jpg'), { photoId: 7, name: '照片.jpg' })
  assert.equal(retention.albumArchiveInfo('照片.jpg'), null, '没有 id 前缀不能恢复')
  assert.equal(retention.albumArchiveInfo('0_照片.jpg'), null, 'id 不能是 0')
  assert.equal(retention.albumArchiveInfo('-1_照片.jpg'), null, 'id 必须是正整数')
  assert.equal(retention.albumArchiveInfo(''), null)
})

test('服务层：findPendingPhotoTrash 只认待撤销记录，且按文件名精确匹配', () => {
  fx.reset()
  const photo = { id: 11, file_path: path.join(dbm.contentDir, '11.jpg'), file_name: '11.jpg' }
  const id = undoStore.push({
    key: 'album', type: 'photo_trash', label: '删除照片：11.jpg', payload: { photo },
  })
  assert.equal(undoStore.findPendingPhotoTrash(11, '11.jpg'), id)
  assert.equal(undoStore.findPendingPhotoTrash(11, '别的.jpg'), null, '文件名不同不能套用别张的撤销记录')
  assert.equal(undoStore.findPendingPhotoTrash(12, '11.jpg'), null, 'id 不同不能套用')
  undoStore.claimDir(id, 0, 1)
  assert.equal(undoStore.findPendingPhotoTrash(11, '11.jpg'), null, '已撤销的记录不能再当恢复源')
})

test('真 HTTP：删除→归档→恢复，文件回原位、索引还原、撤销记录翻面', async () => {
  cleanTrash(SLUG)
  const file = makeSource('restore-http.jpg')
  seedAlbumPhoto(21, 'restore-http.jpg', file)
  const photo = { id: 21, album_id: 1, file_name: 'restore-http.jpg', file_path: file }
  const spec = {
    key: 'album', type: 'photo_trash', label: '删除照片：restore-http.jpg', payload: { photo },
  }
  const del = await fx.call('DELETE', '/api/album/photo/21', { _undoSpec: spec })
  assert.equal(del.status, 200, del.text)
  assert.ok(!fs.existsSync(file), '前置条件：源文件已进回收站')
  assert.ok(fs.existsSync(trashPathFor(photo)), '前置条件：归档在回收站')
  const undoId = undoStore.findPendingPhotoTrash(21, 'restore-http.jpg')
  assert.ok(undoId, '前置条件：删除登记了可撤销记录')

  const r = await fx.call('POST', '/api/retention/restore-album-file', {
    kind: 'albumTrash', key: `${SLUG}/21_restore-http.jpg`,
  })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.ok, true)
  assert.equal(r.json.name, 'restore-http.jpg')
  assert.ok(fs.existsSync(file), '文件必须回到原路径')
  assert.equal(fs.readFileSync(file, 'utf8'), 'pic-bytes', '内容不能丢')
  assert.ok(!fs.existsSync(trashPathFor(photo)), '归档应被搬走，不留双份')
  assert.equal(photoCount(21), 1, '索引行必须一并还原，否则照片躺在磁盘上却看不到')
  assert.equal(undoStore.findById(undoId).dir, 0, '撤销记录翻到 redo 侧，避免重复恢复')
})

test('真 HTTP：跨班 key 403，别班归档不动', async () => {
  cleanTrash(SLUG); cleanTrash(OTHER)
  const foreign = path.join(dbm.trashDirFor(OTHER), '99_别班.jpg')
  fs.writeFileSync(foreign, 'x')
  const r = await fx.call('POST', '/api/retention/restore-album-file', {
    kind: 'albumTrash', key: `${OTHER}/99_别班.jpg`,
  })
  assert.equal(r.status, 403, '别班 key 必须拒绝')
  assert.ok(fs.existsSync(foreign), '拒绝时不能碰别班文件')
})

test('真 HTTP：无撤销记录时明确失败，不凭文件名造死索引', async () => {
  cleanTrash(SLUG)
  const name = '88_孤儿.jpg'
  const archived = path.join(dbm.trashDirFor(SLUG), name)
  fs.writeFileSync(archived, 'x')
  const r = await fx.call('POST', '/api/retention/restore-album-file', {
    kind: 'albumTrash', key: `${SLUG}/${name}`,
  })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /撤销记录/, '要说清失败原因是找不到撤销记录')
  assert.ok(fs.existsSync(archived), '失败不能把归档弄丢')
})

test('真 HTTP：归档已被清空时恢复失败，不插指向空文件的索引', async () => {
  cleanTrash(SLUG)
  const file = makeSource('gone-archive.jpg')
  seedAlbumPhoto(31, 'gone-archive.jpg', file)
  const photo = { id: 31, album_id: 1, file_name: 'gone-archive.jpg', file_path: file }
  const del = await fx.call('DELETE', '/api/album/photo/31', {
    _undoSpec: { key: 'album', type: 'photo_trash', label: '删除照片：gone-archive.jpg', payload: { photo } },
  })
  assert.equal(del.status, 200, del.text)
  assert.equal(photoCount(31), 0, '前置条件：正常删除已清索引')
  fs.rmSync(trashPathFor(photo), { force: true })
  const r = await fx.call('POST', '/api/retention/restore-album-file', {
    kind: 'albumTrash', key: `${SLUG}/31_gone-archive.jpg`,
  })
  assert.equal(r.status, 404, '归档都没了，按文件不存在处理')
  assert.match(r.json.error, /文件不存在/)
  assert.equal(photoCount(31), 0, '归档不在了就不能插一条点不开的索引')
})

test('真 HTTP：非相册类型不能走相册恢复接口', async () => {
  const r = await fx.call('POST', '/api/retention/restore-album-file', {
    kind: 'receiptTrash', key: `${SLUG}/1_x.jpg`,
  })
  assert.equal(r.status, 400)
})

test('接线：恢复出口复用撤销执行器，不在路由里另写一份搬文件逻辑', () => {
  const routeSrc = fs.readFileSync(abs('student-backend/routes/retention.js'), 'utf8')
  // @pin student-backend/routes/retention.js#*
  assert.match(routeSrc, /router\.post\('\/restore-album-file'/, '缺相册恢复出口')
  // @pin student-backend/routes/retention.js#*
  assert.match(routeSrc, /flip\(undoId, 1, 0, 'undo'\)/, '必须复用撤销执行器，不能自己猜路径搬文件')
  const storeSrc = fs.readFileSync(abs('student-backend/services/retentionStore.js'), 'utf8')
  // @pin student-backend/services/retentionStore.js#albumArchiveInfo
  assert.match(storeSrc, /function albumArchiveInfo\(archived\)/, '归档名解析要在存储层，路由不重复写正则')
})
