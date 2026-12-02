// =========================================================================
// V11-P-01 —— 回收站文件类出口必须按当前登录班分桶
//
// 背景：f194a57 把收据/相册写入改成 *DirFor(slug) 分桶，但空间管理的
// list/stats/preview/clear/applyNow/trash-file/restore-receipt 七个出口
// 仍递归全局根，A 班可以列举/预览/恢复/删除 B 班的归档。
//
// 判据：真跑服务层与 express 路由（注入 req.user.dbSlug），不做源码正则比对。
// 变异反证：摘掉 findTrashFile 的首段守卫 / 把路由 slug 写死，跨班用例必须变红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'retention-cross-class' })
const dbm = require('../../../student-backend/dbManager/dbManager')
const retention = require('../../../student-backend/services/retentionStore')

const A = '@class-a'
const B = '@class-b'
const PHOTO = '12_照片.jpg'
const RECEIPT = '1700000000000-123456-照片.jpg'

function seedBuckets() {
  for (const [makeDir, name] of [[dbm.trashDirFor, PHOTO], [dbm.receiptTrashDirFor, RECEIPT]]) {
    for (const slug of [A, B]) {
      const dir = makeDir(slug)
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile()) fs.rmSync(path.join(dir, e.name), { force: true })
      }
      fs.writeFileSync(path.join(dir, name), slug)
    }
  }
}

// 路由层接线：每个请求按当前用例注入 dbSlug（可变闭包，测两个班的差异）
let currentSlug = A
test.before(async () => {
  const express = backendRequire('express')
  const gate = (req, _res, next) => { req.user = { dbSlug: currentSlug }; next() }
  const wrapped = express.Router()
  wrapped.use(gate)
  wrapped.use(require('../../../student-backend/routes/retention.js'))
  await fx.mount('/api/retention', wrapped)
})
test.after(() => fx.close())

test('V11-P-01 服务层：list / stats 只返回当前班的桶', () => {
  seedBuckets()
  assert.deepEqual(retention.list('albumTrash', 50, A).map(x => x.key), [`${A}/${PHOTO}`])
  assert.deepEqual(retention.list('albumTrash', 50, B).map(x => x.key), [`${B}/${PHOTO}`])
  assert.equal(retention.stats(A).albumTrash.count, 1)
  assert.equal(retention.stats(B).albumTrash.count, 1)
  assert.equal(retention.findTrashFile('albumTrash', `${A}/${PHOTO}`, A).name, PHOTO)
})

test('V11-P-01 服务层：别班 key 不能定位，也不能恢复', () => {
  seedBuckets()
  const bKey = `${B}/${RECEIPT}`
  // @pin student-backend/services/retentionStore.js#findTrashFile
  assert.equal(retention.findTrashFile('receiptTrash', bKey, A), null, '跨班 key 定位必须拒绝')
  // @pin student-backend/services/retentionStore.js#restoreReceipt
  const r = retention.restoreReceipt(bKey, A)
  assert.equal(r.ok, false)
  assert.equal(r.crossClass, true, '跨班恢复要明确标记，供路由回 403')
  assert.ok(fs.existsSync(path.join(dbm.receiptTrashDirFor(B), RECEIPT)), '别班文件不能被搬走')
})

test('V11-P-01 服务层：deleteAll 只删当前班，别班文件不动', () => {
  seedBuckets()
  // @pin student-backend/services/retentionStore.js#deleteAll
  const r = retention.deleteAll('albumTrash', A)
  assert.equal(r.deleted, 1)
  assert.equal(fs.existsSync(path.join(dbm.trashDirFor(A), PHOTO)), false)
  assert.equal(fs.existsSync(path.join(dbm.trashDirFor(B), PHOTO)), true, 'B 班归档不能被 A 班清空')
})

test('V11-P-01 路由层：list / 总览 / clear 都按 req.user.dbSlug 取数', async () => {
  seedBuckets()
  currentSlug = A
  const ra = await fx.call('GET', '/list?kind=albumTrash')
  assert.equal(ra.status, 200)
  assert.deepEqual(ra.json.items.map(x => x.key), [`${A}/${PHOTO}`])
  const overview = await fx.call('GET', '/')
  assert.equal(overview.json.stats.albumTrash.count, 1)

  const cleared = await fx.call('POST', '/clear', { kind: 'albumTrash' })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.json.deleted, 1)
  assert.equal(cleared.json.stats.albumTrash.count, 0)
  assert.equal(fs.existsSync(path.join(dbm.trashDirFor(B), PHOTO)), true, '清空不能跨班')

  currentSlug = B
  const rb = await fx.call('GET', '/list?kind=albumTrash')
  assert.deepEqual(rb.json.items.map(x => x.key), [`${B}/${PHOTO}`], 'B 班仍能看见自己的归档')
})

test('V11-P-01 路由层：跨班预览与恢复 403，本班正常', async () => {
  seedBuckets()
  currentSlug = A
  // @pin student-backend/routes/retention.js#slugOf
  const preview = await fx.call('GET', `/trash-file?kind=albumTrash&key=${encodeURIComponent(`${B}/${PHOTO}`)}`)
  assert.equal(preview.status, 403, '跨班预览必须 403，不能 200 吐出别班文件')
  // @pin student-backend/routes/retention.js#slugOf
  const restore = await fx.call('POST', '/restore-receipt', { key: `${B}/${RECEIPT}` })
  assert.equal(restore.status, 403, '跨班恢复必须 403')
  const own = await fx.call('GET', `/trash-file?kind=albumTrash&key=${encodeURIComponent(`${A}/${PHOTO}`)}`)
  assert.equal(own.status, 200, '本班文件仍可预览')
})

test('V11-P-01 路由层：preview / applyNow 只统计当前班超期文件', async () => {
  seedBuckets()
  const old = Date.now() - 30 * 86400000
  fs.utimesSync(path.join(dbm.trashDirFor(A), PHOTO), new Date(old), new Date(old))
  currentSlug = A
  const pa = await fx.call('POST', '/preview', { albumTrash: '7d' })
  assert.equal(pa.json.willDelete.albumTrash, 1)
  currentSlug = B
  const pb = await fx.call('POST', '/preview', { albumTrash: '7d' })
  assert.equal(pb.json.willDelete.albumTrash, 0, 'B 班的新文件不能被 A 班的档位算进去')

  currentSlug = A
  const applied = await fx.call('PUT', '/', { albumTrash: '7d', applyNow: true })
  assert.equal(applied.json.deleted.albumTrash, 1)
  assert.equal(fs.existsSync(path.join(dbm.trashDirFor(B), PHOTO)), true, '立即清理不能跨班')
})
