// =========================================================================
// undo-file-pending.test.js —— V9-I-30：文件补偿失败必须有持久待办
//
// 原先补偿失败只留一句 400 文案（err.leftover），进程一重启就再没人知道，
// 磁盘与索引的不一致会永久躺着。这里守的新不变量：
//   1. 执行器抛出的 leftover 带「还差哪一步才收敛」，flip 把它落进 undo_file_pending
//   2. 同一条记录的同一种补偿只排一条（用户反复点撤销不该堆成 N 条）
//   3. 扫描/重试成功后出队，且真的把索引补回去（真 sqlite + 真文件系统，不 stub 索引层）
//   4. 收敛不了要计数：到 3 次标 dead，不再自动重试，但仍计入待处理条数
//   5. 未知 op 不许静默跳过（新增收敛动作忘了注册时要留痕）
//   6. dead 之后可以由用户显式重试（rearm），重新回到 pending
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { abs, read } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'undo-file-pending' })
test.after(() => fx.close())

const undoStore = require('../../../student-backend/services/undoStore')
const filePending = require('../../../student-backend/services/undoFilePendingStore')
const recovery = require('../../../student-backend/routes/undo/undo.recovery')

// 真的文件：originalFileExists 走 fs.existsSync(file_path)，
// 用一个真存在的临时文件，才能不 stub 任何东西地验证「文件在原位就补索引」。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'undo-pending-'))
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (_) { /* 清理失败留给系统 */ } })

let photoSeq = 0
function makePhoto(extra = {}) {
  const id = 900 + (photoSeq += 1)
  const filePath = path.join(TMP, `${id}.jpg`)
  fs.writeFileSync(filePath, 'fake-jpeg')
  return { id, album_id: 1, file_path: filePath, file_name: `${id}.jpg`, file_size: 9, ...extra }
}

test.beforeEach(() => {
  fx.reset({ seed: (c) => {
    c.prepare("INSERT INTO albums (id, name, folder_path, kind) VALUES (1, '一班', '/pics/1', 'folder')").run()
  } })
})

const rowsOf = (table) => fx.conn.prepare(`SELECT * FROM ${table}`).all()

// ---------------------------------------------------------------------------
// 1. 入队去重
// ---------------------------------------------------------------------------
test('同一记录的同一种补偿重复入队只留一条（不堆成 N 条重复失败）', () => {
  const photo = makePhoto()
  const task = { recordId: 7, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } }
  filePending.enqueue(task)
  filePending.enqueue(task)
  filePending.enqueue({ ...task, payload: { photo: { ...photo, file_name: 'renamed.jpg' } } })

  const open = filePending.listOpen()
  assert.equal(open.length, 1, `应只有一条待办，实际 ${open.length}`)
  assert.equal(filePending.countOpen(), 1)
  // 后入队的 payload 覆盖先前的：要收敛的是最新那次的状态
  assert.equal(open[0].payload.photo.file_name, 'renamed.jpg')
  assert.equal(open[0].attempts, 0, '重复入队不该重置已有的重试计数')
})

// ---------------------------------------------------------------------------
// 2. 扫描收敛成功：真的把索引补回去并出队
// ---------------------------------------------------------------------------
test('扫描：文件在原位 → 补回照片索引并出队（真 sqlite）', async () => {
  const photo = makePhoto()
  filePending.enqueue({ recordId: 1, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } })
  assert.equal(rowsOf('album_photos').length, 0)

  const r = await recovery.sweepPendingFileCompensation()
  assert.deepEqual([r.done, r.failed], [1, 0])
  assert.equal(filePending.countOpen(), 0, '收敛成功必须出队，否则每次启动都白扫一遍')

  const row = fx.conn.prepare('SELECT * FROM album_photos WHERE id = ?').get(photo.id)
  assert.ok(row, '索引必须真的插回去（界面才看得到这张照片）')
  assert.equal(row.file_path, photo.file_path)
  assert.equal(row.album_id, 1)
})

test('扫描幂等：索引已在时再扫一次不重复插入、也不报错', async () => {
  const photo = makePhoto()
  // 先手工插一次索引（模拟「上次其实成功了，只是待办没来得及删」）
  undoStore.insertPhotoIndex(photo)
  filePending.enqueue({ recordId: 2, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } })

  const r = await recovery.sweepPendingFileCompensation()
  assert.deepEqual([r.done, r.failed], [1, 0], '已收敛就该算成功，不能让 UNIQUE 冲突卡住队列')
  assert.equal(rowsOf('album_photos').length, 1)
})

// ---------------------------------------------------------------------------
// 3. 收敛不了：计数、到顶标 dead、仍计入待处理
// ---------------------------------------------------------------------------
test('文件不在原位：不许凭空补索引，计数后留在队列，3 次到顶标 dead', async () => {
  const photo = makePhoto()
  fs.rmSync(photo.file_path)   // 文件被手动删掉 / 回收站被清空
  filePending.enqueue({ recordId: 3, type: 'photo_trash', mode: 'redo', op: 'restore_index', payload: { photo } })

  for (let i = 1; i <= filePending.MAX_ATTEMPTS; i++) {
    const r = await recovery.sweepPendingFileCompensation()
    assert.equal(r.failed, 1, `第 ${i} 次应失败`)
    assert.equal(r.done, 0)
  }
  assert.equal(rowsOf('album_photos').length, 0, '文件真的没了不能造一条指向虚空的索引')

  const [task] = filePending.listOpen()
  assert.equal(task.state, 'dead', '重试到顶必须标 dead，否则每次启动都撞同一面墙')
  assert.equal(task.attempts, filePending.MAX_ATTEMPTS)
  assert.match(task.last_error, /不在原位置/)
  assert.equal(filePending.listRetryable().length, 0, 'dead 的不再自动重试')
  assert.equal(filePending.countOpen(), 1, '但必须仍然计入待处理（界面要能看到）')
})

test('dead 之后可以用 rearm 显式重试：回到 pending、计数清零', async () => {
  const photo = makePhoto()
  fs.rmSync(photo.file_path)
  filePending.enqueue({ recordId: 4, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } })
  for (let i = 0; i < filePending.MAX_ATTEMPTS; i++) await recovery.sweepPendingFileCompensation()
  assert.equal(filePending.listOpen()[0].state, 'dead')

  // 用户修好了磁盘（文件重新出现在原位）→ 点重试
  fs.writeFileSync(photo.file_path, 'fake-jpeg')
  assert.equal(filePending.rearmAll(), 1, 'dead 的条目要被放回 pending')
  const t = filePending.listRetryable()[0]
  assert.equal(t.attempts, 0, '用户换了条件再试，不该继承撞满的计数')

  const r = await recovery.sweepPendingFileCompensation()
  assert.equal(r.done, 1)
  assert.equal(filePending.countOpen(), 0)
  assert.ok(fx.conn.prepare('SELECT 1 FROM album_photos WHERE id = ?').get(photo.id), '索引补回去了')
})

// ---------------------------------------------------------------------------
// 4. 未知 op：留痕而不是静默丢弃
// ---------------------------------------------------------------------------
test('未知补偿动作不算成功：标 dead 并说明原因（新增 op 忘了注册要留痕）', async () => {
  filePending.enqueue({ recordId: 5, type: 'photo_trash', mode: 'undo', op: 'ghost_op', payload: {} })
  for (let i = 0; i < filePending.MAX_ATTEMPTS; i++) await recovery.sweepPendingFileCompensation()

  const [task] = filePending.listOpen()
  assert.equal(task.state, 'dead')
  assert.match(task.last_error, /未知的文件补偿动作/)
})

// ---------------------------------------------------------------------------
// 5. flip 接线：执行器抛出 leftover 时要真的入队（真 undo_history + 真 flip）
// ---------------------------------------------------------------------------
function loadRecordsWithFailingPhotoStore() {
  const calls = { insert: 0, trash: 0 }
  // 只让**执行器**看到「写索引必失败」的那份 store；undo.records 自己仍用真 store，
  // 这样断言的是「flip 把执行器的 leftover 落成待办」，而不是一个假 flip。
  const failingStore = new Proxy({
    insertPhotoIndex: () => { calls.insert += 1; throw new Error('索引写入失败') },
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })
  const albumOps = {
    restoreToOriginal: async () => true,
    moveToTrash: async () => { calls.trash += 1; throw new Error('磁盘被占用') },
    originalFileExists: () => true,
    deleteThumb: async () => {},
  }
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    const pf = (parent && parent.filename) || ''
    if (req === '../../albumOps') return albumOps
    if (req === '../../services/undoStore' && /undo\.executors\.js$/.test(pf)) return failingStore
    return orig.call(this, req, parent, isMain)
  }
  const file = abs('student-backend/routes/undo/undo.records.js')
  for (const k of Object.keys(require.cache)) {
    if (/undo\.(executors|records)\.js$/.test(k)) delete require.cache[k]
  }
  const m = new Module(file, null)
  m.filename = file
  m.paths = Module._nodeModulePaths(file.replace(/[^\\/]+$/, ''))
  try { m._compile(read('student-backend/routes/undo/undo.records.js'), file) } finally { Module._load = orig }
  for (const k of Object.keys(require.cache)) {
    if (/undo\.(executors|records)\.js$/.test(k)) delete require.cache[k]
  }
  return { records: m.exports, calls }
}

test('flip：补偿失败时把「还差哪一步」落成待办，同时保留 leftover 文案', async () => {
  const { records, calls } = loadRecordsWithFailingPhotoStore()
  const photo = makePhoto()
  const id = undoStore.push({
    key: 'album', type: 'photo_trash', label: '删除照片',
    payload: { photo }, origin: '', source: 'manual',
  })

  await assert.rejects(() => records.flip(Number(id), 1, 0, 'undo'), (err) => {
    assert.equal(err.leftover, true, '原来的 400 文案不能少')
    assert.ok(err.compensation, '执行器必须说明还差哪一步')
    return true
  })
  assert.equal(calls.insert, 1)
  assert.equal(calls.trash, 1, '确实试过补偿')

  const [task] = filePending.listOpen()
  assert.ok(task, '补偿失败必须落成待办，否则进程重启后再无人知晓')
  assert.equal(task.record_id, Number(id), '要能回到原记录')
  assert.equal(task.type, 'photo_trash')
  assert.equal(task.mode, 'undo')
  assert.equal(task.op, 'restore_index')
  assert.equal(task.payload.photo.id, photo.id, '待办要自带收敛动作需要的参数')
  assert.equal(undoStore.findById(Number(id)).dir, 1, '执行失败后 dir 要回到可撤销，记录仍可重试')
})

// ---------------------------------------------------------------------------
// 6. 路由：GET 带待处理条数；POST /pending/retry 真跑收敛
// ---------------------------------------------------------------------------
test('路由：打开面板先自动收敛，收不掉的条数进 pendingFile；修好后重试清零', async () => {
  const router = require('../../../student-backend/routes/undo/undo')
  await fx.mount('/api/undo', router)

  // 文件暂时不在原位（磁盘被拔了 / 回收站被清空）→ 自动收敛不了
  const photo = makePhoto()
  fs.rmSync(photo.file_path)
  filePending.enqueue({ recordId: 9, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } })

  const list = await fx.call('GET', '/')
  assert.equal(list.status, 200)
  assert.equal(list.json.pendingFile, 1, '收不掉的要如实计数，面板才提示得了')
  assert.equal(rowsOf('album_photos').length, 0)

  // 用户把文件放回去 → 点重试
  fs.writeFileSync(photo.file_path, 'fake-jpeg')
  const retry = await fx.call('POST', '/pending/retry')
  assert.equal(retry.status, 200, JSON.stringify(retry.json))
  assert.equal(retry.json.fixed, 1)
  assert.equal(retry.json.pendingFile, 0)
  assert.ok(fx.conn.prepare('SELECT 1 FROM album_photos WHERE id = ?').get(photo.id), '真的补回索引')
})

test('路由：打开面板时能自动收敛的不必等用户点重试', async () => {
  const photo = makePhoto()
  filePending.enqueue({ recordId: 11, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } })
  const list = await fx.call('GET', '/')
  assert.equal(list.json.pendingFile, 0, '文件在原位就该当场补好，不该打扰用户')
  assert.ok(fx.conn.prepare('SELECT 1 FROM album_photos WHERE id = ?').get(photo.id))
})

test('路由：仍收敛不了时给 400 并带待处理条数与原因', async () => {
  const photo = makePhoto()
  fs.rmSync(photo.file_path)
  filePending.enqueue({ recordId: 10, type: 'photo_trash', mode: 'undo', op: 'restore_index', payload: { photo } })

  const retry = await fx.call('POST', '/pending/retry')
  assert.equal(retry.status, 400, JSON.stringify(retry.json))
  assert.equal(retry.json.pendingFile, 1)
  assert.match(retry.json.error, /仍有 1 条文件补偿未完成/)
  assert.match(retry.json.error, /不在原位置/, '要把做不了的原因带给用户')
})
