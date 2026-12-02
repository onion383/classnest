// =========================================================================
// receipt-attach-rollback.test.js —— 收据关联写库失败要回滚弹窗列表（v7 §5-9 / #28）
//
// 原缺陷：FeeManagement.onReceiptChange 在 PUT 失败时只弹错误提示，弹窗里的
// localItems 还留着刚上传/刚删的那一项 → 用户看到「已附上」，库里没有这条关联，
// 刷新后凭空消失（文件在磁盘上，但没人引用它）。
// 修法：失败分支把列表还原成库里的值（只有成功分支才更新 row['收据']），
// 收据弹窗按路径签名监听 props.receipts，签名变了才把本地副本拉回父级那份。
//
// 判据（v11 · H-01 改造）：父级那段逻辑抽成 utils/receiptAttach.js（依赖全注入），
// 这里**真跑**它：PUT 抛错 → 列表还原 + 还原在提示之前；成功 → 才写 row 与清磁盘。
// 原来是对 .vue 源码做 indexOf 切片 + 正则，写坏但写法不变时照绿。
// 弹窗那半边（路径签名 watcher）仍是源码旁证：.vue 不能在 Node 里挂载。
// =========================================================================
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const PARENT = 'student-frontend/src/views/FeeManagement.vue'
const CHILD = 'student-frontend/src/components/dialogs/ReceiptDialog.vue'
const MOD = pathToFileURL(path.join(abs('student-frontend'), 'src/utils/receiptAttach.js')).href

const childSrc = read(CHILD)
const loadAttach = () => import(MOD)

test('真跑：PUT 失败 → 列表还原成库里的值，且还原在提示之前', async () => {
  const { createReceiptAttach } = await loadAttach()
  const order = []
  const dialog = { row: { id: 7, 收据: '["/uploads/a.jpg"]' }, items: [] }
  const commit = createReceiptAttach({
    put: async () => {
      order.push('put')
      const err = new Error('boom')
      err.response = { data: { error: '收据保存失败：磁盘已满' } }
      throw err
    },
    trash: async () => { order.push('trash') },
    normalize: (raw) => {
      order.push('normalize')
      return JSON.parse(raw || '[]')
    },
    notifyError: (msg) => { order.push('notify:' + msg) },
  })

  // 用户刚在弹窗里加了一张，PUT 失败
  await commit(dialog, { items: ['/uploads/a.jpg', '/uploads/b.jpg'], removed: [] })

  assert.deepEqual(dialog.items, ['/uploads/a.jpg'],
    '失败后弹窗列表必须回到库里那份（否则用户以为已附上，刷新就没了）')
  assert.deepEqual(order, ['put', 'normalize', 'notify:收据保存失败：磁盘已满'],
    '顺序必须是「写库 → 还原 → 提示」，提示之后就没机会改列表了')
  assert.equal(dialog.row['收据'], '["/uploads/a.jpg"]', '库里的值不能被失败分支改动')
})

test('真跑：PUT 成功 → 才更新 row 并清理已移除的文件', async () => {
  const { createReceiptAttach } = await loadAttach()
  const calls = { put: [], trash: [] }
  const dialog = { row: { id: 7, 收据: '["/uploads/a.jpg"]' }, items: [] }
  const commit = createReceiptAttach({
    put: async (p, body) => { calls.put.push([p, body]) },
    trash: async (paths) => { calls.trash.push(paths) },
    normalize: (raw) => JSON.parse(raw || '[]'),
    notifyError: () => { throw new Error('不该提示失败') },
  })

  await commit(dialog, { items: ['/uploads/b.jpg'], removed: ['/uploads/a.jpg'] })

  assert.deepEqual(calls.put, [['/fee-records/7', { 收据: '["/uploads/b.jpg"]' }]],
    '必须把新的收据列表 PUT 到这条记录上')
  assert.equal(dialog.row['收据'], '["/uploads/b.jpg"]', '成功分支才更新 row')
  assert.deepEqual(calls.trash, [['/uploads/a.jpg']], '写库成功后要把移除的文件丢回收站')
})

test('真跑：removed 为空时不调回收站', async () => {
  const { createReceiptAttach } = await loadAttach()
  let trashCalls = 0
  const dialog = { row: { id: 7, 收据: '[]' }, items: [] }
  const commit = createReceiptAttach({
    put: async () => {},
    trash: async () => { trashCalls++ },
    normalize: () => [],
    notifyError: () => {},
  })
  await commit(dialog, { items: ['/uploads/x.jpg'], removed: [] })
  assert.equal(trashCalls, 0, '没有移除文件就不该发回收站请求')
})

test('真跑：PUT 失败时绝不清理磁盘（否则文件没了、记录还在）', async () => {
  const { createReceiptAttach } = await loadAttach()
  const calls = { trash: [] }
  const dialog = { row: { id: 7, 收据: '[]' }, items: [] }
  const commit = createReceiptAttach({
    put: async () => { throw new Error('500') },
    trash: async (paths) => { calls.trash.push(paths) },
    normalize: () => [],
    notifyError: () => {},
  })

  await commit(dialog, { items: [], removed: ['/uploads/a.jpg'] })
  assert.deepEqual(calls.trash, [], '写库没成功就不许动磁盘文件')
})

test('真跑：没有 row（新增行）时不发 PUT，交给整行保存', async () => {
  const { createReceiptAttach } = await loadAttach()
  let putCalls = 0
  const dialog = { row: null, items: [] }
  const commit = createReceiptAttach({
    put: async () => { putCalls++ },
    trash: async () => {},
    normalize: () => [],
    notifyError: () => {},
  })
  await commit(dialog, { items: ['/uploads/x.jpg'], removed: [] })
  assert.equal(putCalls, 0, '新增行还没 id，只能先记在 newRow 上')
  assert.deepEqual(dialog.items, ['/uploads/x.jpg'], '弹窗本地列表照常同步')
})

// ---------------- 接线旁证：父组件真的用这个工厂 ----------------

test('父组件：onReceiptChange 走 createReceiptAttach，且保留新增行分支', () => {
  const parentSrc = read(PARENT)
  // @pin student-frontend/src/views/FeeManagement.vue#onReceiptChange
  assert.match(parentSrc, /const commitReceiptChange = createReceiptAttach\(\{/,
    '父组件必须复用抽出来的提交/回滚逻辑')
  // @pin student-frontend/src/views/FeeManagement.vue#onReceiptChange
  assert.match(parentSrc, /put: \(path, body\) => axios\.put\(`\$\{API_BASE\}\$\{path\}`, body\)/,
    'PUT 地址仍由父组件拼（工厂只收 path）')
  // @pin student-frontend/src/views/FeeManagement.vue#onReceiptChange
  assert.match(parentSrc, /if \(d\.isNew && newRow\.value\) \{[\s\S]{0,80}newRow\.value\['收据'\] = json/,
    '新增行仍先记在 newRow 上，等整行保存')
})

// ---------------- 弹窗半边（源码旁证：.vue 不能在 Node 里挂载）----------------

test('弹窗：按路径签名监听 props.receipts，签名变了才同步', () => {
  // @pin student-frontend/src/components/dialogs/ReceiptDialog.vue#receiptPathSig
  assert.match(childSrc, /const receiptPathSig = \(list\) =>/, '缺少签名函数')
  const watchAt = childSrc.indexOf('watch(() => receiptPathSig(props.receipts)')
  assert.ok(watchAt > 0, '没有监听 props.receipts 的 watcher（父级回滚接不住）')
  const body = childSrc.slice(watchAt, watchAt + 500)
  assert.match(body, /if \(!props\.visible \|\| sig === prev\) return/, '必须先比较签名，避免自己 emit 的内容绕回来重置')
  assert.match(body, /localItems\.value = \(props\.receipts \|\| \[\]\)\.map/, '签名变化后要把本地副本拉回父级那份')
})

test('弹窗：打开时的初始化 watcher 仍在（不能因为加了回滚把首开初始化弄丢）', () => {
  assert.match(childSrc, /watch\(\(\) => props\.visible, \(v\) => \{[\s\S]{0,200}localItems\.value = \(props\.receipts \|\| \[\]\)\.map/,
    'visible watcher 的初始化被改坏了')
})
