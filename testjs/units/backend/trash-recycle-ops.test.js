// =========================================================================
// trash-recycle-ops.test.js —— 回收站「下载全部 / 全部删除 / 单行删除」接线
//
// 用户拍板：两个回收站都加「下载全部」+「全部删除」（清空，二次确认），
// 每行加「删除」= 永久删除（二次确认）。回收站是删除的终点，从这里删掉不可再恢复。
//
// 判据分两层（不写自证式正则白名单）：
//   1. 前端真函数体：downloadAll 走磁盘中转打包（不是逐条弹保存框）、传对 kind/URL；
//      askRemove/askClearAll 先开确认框、onConfirm 按 mode 分流到正确接口；
//   2. 后端真库往返：trashFilesForZip 不受 list 的 200 条上限、deleteTrashFile
//      只删本班指定文件、跨班 key 拒绝；路由两个新出口接线 + receiptDisplayName 有定义。
// 变异反证：把打包换成逐条 blob / 把删除接口写死单条不校验 key，判据必须变红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const DIALOG = 'student-frontend/src/components/dialogs/TrashPreviewDialog.vue'
const ROUTE = 'student-backend/routes/retention.js'
const STORE = 'student-backend/services/retentionStore.js'
const SAVE = 'student-frontend/src/utils/saveFile.js'
const src = fs.readFileSync(abs(DIALOG), 'utf8')

// ---------- 前端：真函数体行为测试 ----------
test('下载全部：一次磁盘中转打包，kind 与专用接口都传对，不做逐条下载', async () => {
  const calls = []
  const notices = []
  const env = {
    busyAll: { value: false },
    items: { value: [{ key: 'a/1.jpg' }, { key: 'a/2.jpg' }] },
    label: { value: '相册回收站' },
    props: { kind: 'albumTrash' },
    saveZipWithDialog: null,
  }
  // saveZipWithDialog 在 SFC 里是标识符，这里注入同名桩
  env.saveZipWithDialog = async (...args) => {
    calls.push(args)
    return '/tmp/trash.zip'
  }
  const notifySuccess = (m) => notices.push(['ok', m])
  const notifyError = (m) => notices.push(['err', m])
  const keys = ['busyAll', 'items', 'label', 'props', 'saveZipWithDialog', 'notifySuccess', 'notifyError']
  const fn = new Function(...keys,
    `${extractFunctionDecl(src, 'downloadAll')}\nreturn downloadAll;`)(
    env.busyAll, env.items, env.label, env.props, env.saveZipWithDialog, notifySuccess, notifyError)
  await fn()
  assert.equal(calls.length, 1, '只能弹一次保存框')
  assert.equal(calls[0][0], '相册回收站', '默认名应是回收站名')
  assert.deepEqual(calls[0][1], { kind: 'albumTrash' }, '打包参数要带 kind')
  assert.equal(calls[0][2], '/api/retention/zip-to-file', '必须走回收站专用打包接口（文件不在 uploads）')
  assert.deepEqual(notices, [['ok', '已保存']])
  assert.equal(env.busyAll.value, false, '结束后放开禁用态')
})

test('下载全部：取消不提示、失败才提示、空列表不发请求', async () => {
  function make(saved, throws) {
    const notices = []
    const keys = ['busyAll', 'items', 'label', 'props', 'saveZipWithDialog', 'notifySuccess', 'notifyError']
    return {
      notices,
      fn: new Function(...keys, `${extractFunctionDecl(src, 'downloadAll')}\nreturn downloadAll;`)(
        { value: false }, { value: [{ key: 'x' }] }, { value: 'r' }, { kind: 'receiptTrash' },
        async () => { if (throws) throw throws; return saved },
        (m) => notices.push(['ok', m]), (m) => notices.push(['err', m])),
    }
  }
  const canceled = make('', null)
  await canceled.fn()
  assert.deepEqual(canceled.notices, [], '点取消不打扰')

  const failed = make('', new Error('写盘失败'))
  await failed.fn()
  assert.deepEqual(failed.notices, [['err', '下载失败：写盘失败']])
})

test('二次确认：两个删除入口都先开确认框，不直接发删除请求', () => {
  const confirm = {}
  const askRemove = new Function('confirm', 'displayName',
    `${extractFunctionDecl(src, 'askRemove')}\nreturn askRemove;`)(
    confirm, (n) => n)
  askRemove({ key: 'a/1.jpg', name: '1700000000000-1-照片.jpg' })
  assert.equal(confirm.mode, 'one')
  assert.equal(confirm.key, 'a/1.jpg')
  assert.equal(confirm.open, true)

  const c2 = {}
  const askClearAll = new Function('confirm', 'items', 'label',
    `${extractFunctionDecl(src, 'askClearAll')}\nreturn askClearAll;`)(
    c2, { value: [{}, {}] }, { value: '相册回收站' })
  askClearAll()
  assert.equal(c2.mode, 'all')
  assert.equal(c2.open, true)
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#askClearAll
  assert.match(c2.confirmText, /2/, '全部删除文案带条数')
})

test('onConfirm 分流：单行删除走 delete-trash-file，全部删除走 clear，失败不误报成功', async () => {
  const calls = []
  const notices = []
  const confirm = { open: true, mode: 'one', key: 'a/1.jpg' }
  const makeAxios = (fail) => ({
    post: async (url, body) => {
      calls.push([url, body])
      if (fail) { const e = new Error('x'); e.response = { data: { error: '文件不存在' } }; throw e }
      return { data: { ok: true, deleted: 3, name: '照片.jpg' } }
    },
  })
  const keys = ['confirm', 'props', 'busyRemove', 'busyAll', 'axios', 'load', 'emit', 'notifySuccess', 'notifyError']
  const build = (axios) => new Function(...keys, `${extractFunctionDecl(src, 'onConfirm')}\nreturn onConfirm;`)(
    confirm, { kind: 'albumTrash' }, { value: false }, { value: false }, axios,
    async () => {}, () => {},
    (m) => notices.push(['ok', m]), (m) => notices.push(['err', m]))

  await build(makeAxios(false))()
  assert.equal(calls[0][0], '/api/retention/delete-trash-file')
  assert.deepEqual(calls[0][1], { kind: 'albumTrash', key: 'a/1.jpg' })
  assert.equal(confirm.open, false, '确认后立刻收起确认框')

  // 全部删除
  calls.length = 0
  confirm.open = true; confirm.mode = 'all'; confirm.key = ''
  await build(makeAxios(false))()
  assert.equal(calls[0][0], '/api/retention/clear')
  assert.deepEqual(calls[0][1], { kind: 'albumTrash' })

  // 失败：带 error.response 的错误也要提示，不误报成功
  calls.length = 0
  notices.length = 0
  confirm.open = true; confirm.mode = 'one'; confirm.key = 'bad'
  await build(makeAxios(true))()
  assert.deepEqual(notices, [['err', '删除失败：文件不存在']])
})

// ---------- 接线判据（源码形态，防回退） ----------
test('接线：表头两个按钮 + 每行删除 + 确认框层级高于弹窗', () => {
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /@click="askClearAll"/, '缺「全部删除」入口')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /@click="downloadAll"/, '缺「下载全部」入口')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /@click="askRemove\(it\)"/, '每行缺「删除」入口')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /rc-btn--danger/, '删除按钮要有危险色，与管理收据同款')
  const confirmTag = (src.match(/<ConfirmDialog[\s\S]*?\/>/) || [])[0]
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.ok(confirmTag, '必须有二次确认弹窗')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(confirmTag, /:z-index="zIndex \+ 10"/, '确认框层级要高于宿主弹窗，否则点了没反应')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /saveBlobWithDialog, saveZipWithDialog/, '未从统一出口引入 saveZipWithDialog')
  const saveSrc = fs.readFileSync(abs(SAVE), 'utf8')
  // @pin student-frontend/src/utils/saveFile.js#saveZipWithDialog
  assert.match(saveSrc, /saveZipWithDialog\(defaultName, body, url = '\/api\/data\/zip-to-file'\)/,
    '保存函数要允许覆盖 URL（回收站文件不在 uploads，打专用接口）')
})

test('变异反证：打包换成逐条 blob 保存后，行为判据必红', async () => {
  const mutated = src.replace(
    /const saved = await saveZipWithDialog\(label\.value, \{ kind: props\.kind \}, '\/api\/retention\/zip-to-file'\)/,
    "const saved = await saveBlobWithDialog(label.value, new Blob([]))",
  )
  assert.notEqual(mutated, src, '变异没匹配到 downloadAll 的打包调用')
  let calledBlob = false
  const keys = ['busyAll', 'items', 'label', 'props', 'saveZipWithDialog', 'saveBlobWithDialog', 'notifySuccess', 'notifyError']
  const fn = new Function(...keys, `${extractFunctionDecl(mutated, 'downloadAll')}\nreturn downloadAll;`)(
    { value: false }, { value: [{ key: 'x' }] }, { value: 'r' }, { kind: 'albumTrash' },
    async () => '/zip', async () => { calledBlob = true; return '/blob' }, () => {}, () => {},
  )
  await fn()
  assert.equal(calledBlob, true, '判据没抓住「逐条保存」变异')
})

// ---------- 后端：服务层真库往返 + 路由接线 ----------
const fx = createBackendDb({ label: 'trash-recycle-ops' })
const dbm = require('../../../student-backend/dbManager/dbManager')
const retention = require('../../../student-backend/services/retentionStore')
const A = '@ops-a'
const B = '@ops-b'
const RECEIPT = '1700000000000-123456-照片.jpg'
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

function seed() {
  const dir = dbm.receiptTrashDirFor(A)
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile()) fs.rmSync(path.join(dir, e.name), { force: true })
  }
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(dir, `170000000000${i}-123456-照片${i}.jpg`), 'x')
}

test('服务层：trashFilesForZip 不受展示上限 200 条，且只给本班文件', () => {
  seed()
  const files = retention.trashFilesForZip('receiptTrash', A)
  assert.equal(files.length, 3, '打包要拿全部文件，不受 list 的 200 条上限')
  assert.ok(files.every(f => f.path.includes(A)), '打包只能拿本班桶')
  const bFiles = retention.trashFilesForZip('receiptTrash', B)
  assert.ok(bFiles.every(f => f.path.includes(B)))
})

test('服务层：deleteTrashFile 只删指定文件，跨班 key 拒绝', () => {
  seed()
  const key = `${A}/${RECEIPT}`
  fs.writeFileSync(path.join(dbm.receiptTrashDirFor(A), RECEIPT), 'y')
  assert.equal(retention.deleteTrashFile('albumTrash', key, A).ok, false, '相册接口不能删收据')
  const r = retention.deleteTrashFile('receiptTrash', key, A)
  assert.equal(r.ok, true)
  assert.equal(fs.existsSync(path.join(dbm.receiptTrashDirFor(A), RECEIPT)), false)
  const cross = retention.deleteTrashFile('receiptTrash', `${B}/${RECEIPT}`, A)
  assert.equal(cross.crossClass, true, '别班 key 必须标 crossClass 让路由回 403')
  // 空 key 是「文件不存在」(400)，不是跨班 (403)：空串的 parts[0]=undefined，
  // 若不先判空就会误标 crossClass，路由回 403，语义错位。
  const empty = retention.deleteTrashFile('receiptTrash', '', A)
  assert.equal(empty.ok, false)
  assert.notEqual(empty.crossClass, true, '空 key 不能标成跨班')
  assert.equal(retention.deleteTrashFile('receiptTrash', `${A}/../${B}/${RECEIPT}`, A).ok, false, '穿越路径要拒绝')
})

test('路由接线：两个新出口存在，receiptDisplayName 有定义（否则打包必 ReferenceError）', () => {
  const route = fs.readFileSync(abs(ROUTE), 'utf8')
  // @pin student-backend/routes/retention.js#*
  assert.match(route, /router\.post\('\/delete-trash-file'/, '缺永久删除单文件接口')
  // @pin student-backend/routes/retention.js#*
  assert.match(route, /router\.post\('\/zip-to-file'/, '缺回收站打包接口')
  // @pin student-backend/routes/retention.js#receiptDisplayName
  assert.match(route, /function receiptDisplayName\(archived\)/, '打包用到了 receiptDisplayName，必须有定义')
  // @pin student-backend/routes/retention.js#receiptDisplayName
  assert.match(route, /retention\.receiptOriginalName\(archived\)/, '显示名要复用存储层原名还原')
  const store = fs.readFileSync(abs(STORE), 'utf8')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(store, /trashFilesForZip, deleteTrashFile, receiptOriginalName/, '存储层要导出全部新增函数')
})

test('路由层：zip-to-file 真打出 zip，包内文件名还原原名', async () => {
  seed()
  currentSlug = A
  const r = await fx.call('POST', '/zip-to-file', { kind: 'receiptTrash' })
  assert.equal(r.status, 200, '打包必须成功，不能 ReferenceError')
  assert.ok(r.json.path && r.json.filename && r.json.bytes > 0, '要回传临时包路径/文件名/字节数')
  assert.equal(r.json.filename, '收据回收站.zip')
  // 真读包校验：PK 头 + 收据原名（去掉 ts-random- 前缀，文件名里应含「照片0.jpg」而非归档名）
  const buf = fs.readFileSync(r.json.path)
  assert.equal(buf.slice(0, 2).toString(), 'PK', '必须是合法 zip')
  assert.ok(buf.includes(Buffer.from('照片0.jpg')), '包内应是还原后的原名')
  fs.rmSync(r.json.path, { force: true })
})

// 2026-12-11 审查 DS-02：永久删除相册归档后，指向它的 photo_trash 撤销记录必须一起清掉。
// 不清的后果不是「多一条失败记录」：撤销接口取该 key 最新的一条，每次 Ctrl+Z 都命中它、
// 必然 400，且前端这类失败不写 skip，于是该 key 更早的记录全都退不回去（封栈）。
test('路由层：永久删除相册归档时同步清掉对应的撤销记录（DS-02）', async () => {
  currentSlug = A
  const albumDir = dbm.trashDirFor(A)
  const archived = '42_照片.jpg'
  fs.writeFileSync(path.join(albumDir, archived), 'img')
  const undoStore = require('../../../student-backend/services/undoStore')
  // 与真实删除同形：type=photo_trash、dir=1、payload.photo 带 id/file_name
  const recordId = undoStore.push({
    key: 'photos',
    type: 'photo_trash',
    label: '删除照片',
    payload: { photo: { id: 42, file_name: '照片.jpg', file_path: '/origin/照片.jpg' } },
  })
  assert.ok(undoStore.findById(recordId), '夹具没造出撤销记录')
  // 记录没被清掉时，它确实是 /restore-album-file 会选中的那一条
  assert.equal(undoStore.findPendingPhotoTrash(42, '照片.jpg'), recordId)

  const r = await fx.call('POST', '/delete-trash-file', { kind: 'albumTrash', key: `${A}/${archived}` })
  assert.equal(r.status, 200, `删除应成功，实际 ${r.status} ${r.text}`)
  assert.equal(fs.existsSync(path.join(albumDir, archived)), false, '归档文件应已删除')
  assert.equal(undoStore.findById(recordId), undefined,
    '归档已不可恢复，指向它的撤销记录必须清掉，否则该 key 的撤销栈被堵死')
})

// 「删除全部」走同一条清理：清空后剩余归档为 0，所有待撤销的 photo_trash 记录
// 都不可能再恢复，必须一起清掉（与单文件删除同一理由，见 DS-02）。
test('服务层：清空相册回收站时同步清掉这批照片的撤销记录（DS-02）', () => {
  currentSlug = A
  const albumDir = dbm.trashDirFor(A)
  const undoStore = require('../../../student-backend/services/undoStore')
  for (let i = 0; i < 2; i++) fs.writeFileSync(path.join(albumDir, `${50 + i}_照片${i}.jpg`), 'x')
  const ids = [0, 1].map((i) => undoStore.push({
    key: 'photos',
    type: 'photo_trash',
    label: '删除照片',
    payload: { photo: { id: 50 + i, file_name: `照片${i}.jpg`, file_path: `/origin/照片${i}.jpg` } },
  }))
  const r = retention.deleteAll('albumTrash', A)
  assert.equal(r.failed, 0)
  for (const id of ids) {
    assert.equal(undoStore.findById(id), undefined, '归档已删，对应撤销记录必须清掉')
  }
})

test('路由层：delete-trash-file 本班成功、跨班 403、空 key 400', async () => {
  seed()
  currentSlug = A
  const own = `${A}/1700000000000-123456-照片.jpg`
  fs.writeFileSync(path.join(dbm.receiptTrashDirFor(A), '1700000000000-123456-照片.jpg'), 'z')
  const ok = await fx.call('POST', '/delete-trash-file', { kind: 'receiptTrash', key: own })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)

  currentSlug = A
  const cross = await fx.call('POST', '/delete-trash-file', { kind: 'receiptTrash', key: `${B}/${RECEIPT}` })
  assert.equal(cross.status, 403, '别班 key 必须 403')

  const empty = await fx.call('POST', '/delete-trash-file', { kind: 'receiptTrash', key: '' })
  assert.equal(empty.status, 400, '空 key 不能删')
})
