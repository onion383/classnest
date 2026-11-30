// A-002：照片撤销的两次写（文件 + 索引）跨 async，补偿失败不能只打日志。
// 这里真跑执行器，验证补偿失败时抛出的错误带 leftover 标记，路由据此给 400 + 标记。
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'undo-photo-leftover' })
test.after(() => fx.close())

const EXEC = 'student-backend/routes/undo/undo.executors.js'
const PHOTO = { id: 7, file_path: 'pictures/7.jpg', file_name: '7.jpg' }

function loadExecutors(overrides = {}) {
  const calls = { restore: 0, trash: 0, insert: 0, delete: 0 }
  const albumOps = {
    restoreToOriginal: async () => { calls.restore += 1; return overrides.restoreMissing ? false : true },
    moveToTrash: async () => {
      calls.trash += 1
      if (overrides.trashFails) throw new Error('磁盘被占用')
    },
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
    m._compile(read(EXEC), full)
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
    return true
  })
  assert.equal(calls.delete, 1)
  assert.equal(calls.insert, 1, '确实尝试过把索引插回去')
})

test('补偿本身成功时不标 leftover（普通失败照旧）', async () => {
  const { executors } = loadExecutors({ insertFails: true })
  await assert.rejects(() => executors.photo_trash.undo({ photo: PHOTO }), (err) => {
    assert.equal(err.leftover, undefined, '补偿成功就不该让用户以为文件丢了')
    return true
  })
})

test('路由把 leftover 透传到 400 响应', () => {
  const src = read('student-backend/routes/undo/undo.js')
  // @pin student-backend/routes/undo/undo.js#flipSingle
  assert.match(src, /res\.status\(400\)\.json\(\{\s*error:\s*err\.message,\s*leftover:\s*!!err\.leftover\s*\}\)/
    , '单条撤销/重做没把 leftover 回给前端')
})
