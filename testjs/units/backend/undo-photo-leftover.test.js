// A-002：照片撤销的两次写（文件 + 索引）跨 async，补偿失败不能只打日志。
// 这里真跑执行器，验证补偿失败时抛出的错误带 leftover 标记，路由据此给 400 + 标记。
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const Module = require('node:module')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'undo-photo-leftover' })
test.after(() => fx.close())

const EXEC = 'student-backend/routes/undo/undo.executors.js'
const PHOTO = { id: 7, file_path: 'pictures/7.jpg', file_name: '7.jpg' }

function loadExecutors(overrides = {}, source = null) {
  const calls = { restore: 0, trash: 0, insert: 0, delete: 0, reconcile: 0 }
  const albumOps = {
    restoreToOriginal: async () => { calls.restore += 1; return overrides.restoreMissing ? false : true },
    moveToTrash: async () => {
      calls.trash += 1
      if (overrides.trashFails) throw new Error('磁盘被占用')
    },
    // V11-P-02：回收站没文件但原位有文件 = 上次补偿失败留下的半状态
    originalFileExists: () => !!overrides.originalExists,
    deleteThumb: async () => {},
  }
  const store = new Proxy({
    insertPhotoIndex: () => {
      calls.insert += 1
      if (overrides.insertFails) throw new Error('索引写入失败')
    },
    deletePhotoIndex: () => {
      calls.delete += 1
      if (overrides.deleteFails) throw new Error('索引删除失败')
    },
    reconcilePhotoIndex: () => {
      calls.reconcile += 1
      if (overrides.reconcileFails) throw new Error('索引补写失败')
    },
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })

  const full = abs(EXEC)
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (req === '../../albumOps') return albumOps
    if (req === '../../services/undoStore') return store
    if (req === '../../dbManager/dbManager') return { currentSlug: () => 'default', current: () => fx.conn }
    return orig.call(this, req, parent, isMain)
  }
  const m = new Module(full, null)
  m.filename = full
  m.paths = Module._nodeModulePaths(full.replace(/[^\\/]+$/, ''))
  try {
    m._compile(source || read(EXEC), full)
  } finally {
    Module._load = orig
  }
  return { executors: m.exports.executors, calls }
}

test('撤销：索引写入失败且回退搬文件也失败 → leftover=true', async () => {
  const { executors, calls } = loadExecutors({ insertFails: true, trashFails: true })
  await assert.rejects(() => executors.photo_trash.undo({ photo: PHOTO }), (err) => {
    assert.equal(err.leftover, true, '补偿失败必须带 leftover 标记')
    assert.match(err.message, /可稍后重试/, '文案要说清文件还在原位置')
    return true
  })
  assert.equal(calls.restore, 1)
  assert.equal(calls.trash, 1, '确实尝试过把文件搬回回收站')
})

test('重做：搬文件失败且回退索引也失败 → leftover=true', async () => {
  const { executors, calls } = loadExecutors({ trashFails: true, deleteFails: false, insertFails: true })
  await assert.rejects(() => executors.photo_trash.redo({ photo: PHOTO }), (err) => {
    assert.equal(err.leftover, true)
    assert.match(err.message, /文件仍在原位置/)
    // @pin student-backend/routes/undo/undo.executors.js#photo_trash
    assert.doesNotMatch(err.message, /索引也未更新/, '索引在第一步已删，不能再声称没更新')
    return true
  })
  assert.equal(calls.delete, 1)
  assert.equal(calls.insert, 1, '确实尝试过把索引插回去')
})

test('[变异反证] redo 文案说回「索引也未更新」：真跑变异模块 → 判据红', async () => {
  const src = read(EXEC).replace(/\r\n/g, '\n')
  const good = '照片未移入回收站，索引已清除；文件仍在原位置，可稍后重试'
  const bad = '照片未移入回收站，索引也未更新；文件仍在原位置，可稍后重试'
  // @pin student-backend/routes/undo/undo.executors.js#photo_trash
  assert.ok(src.includes(good), 'merged 文案锚点变了，同步改变异')
  const { executors } = loadExecutors({ trashFails: true, insertFails: true }, src.replace(good, bad))
  await assert.rejects(() => executors.photo_trash.redo({ photo: PHOTO }), (err) => {
    assert.match(err.message, /索引也未更新/, '变异体重现修复前的错误说法 —— 判据必须抓到')
    return true
  })
})

test('补偿本身成功时不标 leftover（普通失败照旧）', async () => {
  const { executors } = loadExecutors({ insertFails: true })
  await assert.rejects(() => executors.photo_trash.undo({ photo: PHOTO }), (err) => {
    assert.equal(err.leftover, undefined, '补偿成功就不该让用户以为文件丢了')
    return true
  })
})

test('V11-P-02 自愈：回收站没文件但原位有文件 → 直接补索引，不再死循环', async () => {
  const { executors, calls } = loadExecutors({ restoreMissing: true, originalExists: true })
  await executors.photo_trash.undo({ photo: PHOTO }) // 不抛 = 这一步自愈成功
  // @pin student-backend/routes/undo/undo.executors.js#photo_trash
  assert.equal(calls.reconcile, 1, '索引缺失必须走幂等补写')
  assert.equal(calls.trash, 0, '文件已在原位，不能再往回收站搬')
})

test('V11-P-02 边界：文件既不在回收站也不在原位 → 仍报无法恢复', async () => {
  const { executors, calls } = loadExecutors({ restoreMissing: true, originalExists: false })
  await assert.rejects(() => executors.photo_trash.undo({ photo: PHOTO }), /照片文件不在回收站，无法恢复/)
  assert.equal(calls.reconcile, 0, '文件真的没了不能凭空补索引')
})

// 真跑 express：/table 入口（相册实际走的那条）必须把 leftover 透传成 400 body。
test('V11-P-02 路由：/table/:key/undo 也透传 leftover（真跑，不做源码比对）', async () => {
  const orig = Module._load
  const leftoverError = () => { const e = new Error('照片已恢复，但索引写入失败'); e.leftover = true; return e }
  const fakeRecords = new Proxy({
    flip: async () => { throw leftoverError() },
    getRecord: () => ({ id: 1, dir: 1, label: '照片', type: 'photo_trash', payload: {} }),
    staleReason: () => '',
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })
  const fakeStore = new Proxy({ idsByKey: () => [{ id: 1 }] }, { get: (t, p) => (p in t ? t[p] : () => undefined) })
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]undo[\\/]undo\.js$/.test(parent.filename || '')) {
      if (req === './undo.records') return fakeRecords
      if (req === '../../services/undoStore') return fakeStore
    }
    return orig.call(this, req, parent, isMain)
  }
  let router
  try { router = require(abs('student-backend/routes/undo/undo.js')) } finally { Module._load = orig }

  await fx.mount('/api/undo', router)
  // @pin student-backend/routes/undo/undo.js#runFlipAction
  const r = await fx.call('POST', '/table/album/undo')
  assert.equal(r.status, 400)
  assert.equal(r.json.leftover, true, '相册走的 /table 入口不能再把 leftover 吞掉')
  assert.match(r.json.error, /索引写入失败/)
})
