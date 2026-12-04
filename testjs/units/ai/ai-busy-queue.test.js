// 行为归属：本文件的 [行为] 用例（抽 sendNextQueued / aiExec 原文函数体，注入假 ctx、axios、通知真跑：附件随队、出队恢复、失败回队首、部分成功保留 undoIds，附两条变异反证）。
// =========================================================================
// ai-busy-queue.test.js —— 忙碌队列丢附件 + 部分失败无法撤回（3-4 / #17）
//
// 原缺陷①：send 入队只存 text，排队期间的附件/图片在 sendNextQueued 时丢失。
// 原缺陷②：aiExec 逐项写入把 undo ID 存局部变量，只在全部成功后赋给 proposal；
//   中途失败走 catch（executed=false + undoIds 未赋值）→ 已落盘的行无法撤回。
// 修法①：入队存 files，出队恢复 attachedFiles；② undoIds 直接绑 proposal，
//   catch 里按 undoIds 长度标 partial + executed=true 保留撤回入口。
//
// 判据：抽产品函数真跑（假 ctx / 假 axios / 假通知注入），四条产品侧变异反证。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const CHAT = 'student-frontend/src/composables/ai/aiChat.js'
const EXEC = 'student-frontend/src/composables/ai/aiExec.js'

function loadChatFns(src = read(CHAT)) {
  const calls = { sent: [], errors: [] }
  const ctx = {
    input: { value: '排队的问题' },
    attachedFiles: { value: [{ name: 'a.png' }] },
    busy: { value: true },
    conversationId: { value: 7 },
    queuedMessages: { value: [] },
    send: async () => { calls.sent.push({ text: ctx.input.value, files: ctx.attachedFiles.value }) },
    sendNextQueued: async () => {},
  }
  const deps = { ctx, reportError: (e, c) => calls.errors.push(c) }
  const wrap = (name, args) => new Function(...Object.keys(deps),
    `return async function ${name}(${args.join(',')}) {\n${extractFunctionInner(src, name)}\n};`)(...Object.values(deps))
  return { ctx, calls, send: wrap('send', ['auto', 'autoText', 'target', 'feedbackText']), next: wrap('sendNextQueued', []) }
}

test('[行为] 排队时附件一起入队，输入框和附件槽清空', async () => {
  const { ctx, send } = loadChatFns()
  await send(false)
  assert.equal(ctx.queuedMessages.value.length, 1, '忙碌时必须排进队列')
  assert.deepEqual(ctx.queuedMessages.value[0].files, [{ name: 'a.png' }], '附件必须随消息存下来')
  assert.equal(ctx.queuedMessages.value[0].text, '排队的问题')
  assert.equal(ctx.input.value, '')
  assert.deepEqual(ctx.attachedFiles.value, [])
})

test('[行为] 出队时恢复附件再发，队列清空', async () => {
  const { ctx, calls, send, next } = loadChatFns()
  await send(false)
  ctx.busy.value = false
  await next()
  assert.equal(calls.sent.length, 1, '必须发出排队的那一条')
  assert.deepEqual(calls.sent[0].files, [{ name: 'a.png' }], '发出去时附件还在，不能只剩文字')
  assert.equal(ctx.queuedMessages.value.length, 0)
  assert.deepEqual(calls.errors, [])
})

test('[行为] 发送失败把消息放回队首（附件还在）', async () => {
  const { ctx, calls, send } = loadChatFns()
  await send(false)
  ctx.busy.value = false
  const q = ctx.queuedMessages.value[0]
  ctx.send = async () => { throw new Error('network down') }
  // 重新包装 sendNextQueued，让它读到上面这个会抛错的 ctx.send
  const deps = { ctx, reportError: (e, c) => calls.errors.push(c) }
  const next = new Function(...Object.keys(deps),
    `return async function sendNextQueued() {\n${extractFunctionInner(read(CHAT), 'sendNextQueued')}\n};`)(...Object.values(deps))
  await next()
  assert.deepEqual(ctx.queuedMessages.value[0], q, '发送失败必须放回队首')
  assert.equal(calls.errors.length, 1)
})

function loadExec(src = read(EXEC)) {
  const calls = { pushes: [], posts: [], notes: [], feedbacks: [], changed: [] }
  const ctx = {
    _pushUndo: async (...args) => { calls.pushes.push(args); return args[0] === 'row_insert' ? 'u1' : null },
    _rowName: (r) => r.姓名 || '行',
    cleanPayload: (r) => r,
    _sendFeedback: async (...args) => calls.feedbacks.push(args),
  }
  const deps = {
    useNotification: () => ({
      success: (m) => calls.notes.push(['success', m]),
      error: (m) => calls.notes.push(['error', m]),
    }),
    axios: {
      post: async (url, body) => {
        calls.posts.push({ url, body })
        if (calls.posts.length === 2) throw new Error('第二批写入失败')
        return { data: { id: 1, undoId: 'u1' } }
      },
    },
    ctx,
    EXEC: { score_records: { url: '/api/scores', undoKey: 'scores' } },
    DOC_UNDO_KEY: {},
    // aiExec 写完后会广播数据失效；这里只记录，不依赖真实 window（node 单测无 DOM）
    domainsForProposal: () => ['scores'],
    dispatchDataChanged: (domains) => calls.changed.push(domains),
  }
  const run = new Function(...Object.keys(deps),
    `return async function executeProposal(m) {\n${extractFunctionInner(src, 'executeProposal')}\n};`)(...Object.values(deps))
  return { run, calls }
}
const proposalOf = () => ({
  proposal: {
    table: 'score_records', operation: 'add', batch: true, label: '新增成绩',
    data: { rows: [{ 姓名: '张三', 分值: 1 }, { 姓名: '李四', 分值: 2 }] },
  },
})

test('[行为] 批量写入部分失败：已成功项的撤销 ID 留在提案上，仍可撤回', async () => {
  const { run, calls } = loadExec()
  const m = proposalOf()
  await run(m)
  assert.equal(calls.posts.length, 2, '第一行成功、第二行失败')
  assert.deepEqual(m.proposal.undoIds, ['u1'], '已成功项的撤销 ID 必须留在提案上')
  assert.equal(m.proposal.executing, false)
  assert.equal(m.proposal.executed, true, '部分成功也要保留「已执行」标记，撤回入口才在')
  assert.equal(m.proposal.partial, true)
  assert.equal(m.proposal.dismissed, false)
  assert.deepEqual(calls.changed, [['scores']], '部分成功也要通知页面重拉已落盘的那部分')
  assert.equal(calls.feedbacks.length, 1, '失败原因要回给 AI 继续处理')
})

test('[变异反证] 附件入队/出队恢复摘掉后，行为判据必须红', async () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noEnqueue = norm.replace('files: files.slice(),', '/* 丢附件 */')
  const noRestore = norm.replace('ctx.attachedFiles.value = q.files || []', '/* 不恢复附件 */')
  assert.notEqual(noEnqueue, norm, '变异未匹配：入队附件写法变了')
  assert.notEqual(noRestore, norm, '变异未匹配：出队恢复写法变了')

  const a = loadChatFns(noEnqueue)
  await a.send(false)
  a.ctx.busy.value = false
  await a.next()
  assert.equal(a.calls.sent[0].files.length, 0, '入队丢附件后发出去必然没附件 —— 判据必须抓到')

  const b = loadChatFns(noRestore)
  await b.send(false)
  b.ctx.busy.value = false
  await b.next()
  assert.equal(b.calls.sent[0].files.length, 0, '出队不恢复附件后发出去必然没附件 —— 判据必须抓到')
})

test('[变异反证] undoIds 不绑提案 / 部分成功标记摘掉后，行为判据必须红', async () => {
  const norm = read(EXEC).replace(/\r\n/g, '\n')
  const localOnly = norm.replace(
    'const undoIds = (m.proposal.undoIds = Array.isArray(m.proposal.undoIds) ? m.proposal.undoIds : [])',
    'const undoIds = []')
  const noExecuted = norm.replace('m.proposal.executed = partial', 'm.proposal.executed = false')
  const noPartial = norm.replace(
    'const partial = Array.isArray(m.proposal.undoIds) && m.proposal.undoIds.length > 0',
    'const partial = false')
  for (const [label, src] of [['undoIds 局部变量', localOnly], ['executed 不保留', noExecuted], ['partial 恒 false', noPartial]]) {
    assert.notEqual(src, norm, `变异未匹配：${label} 的源码写法变了`)
  }

  const a = loadExec(localOnly)
  const ma = proposalOf()
  await a.run(ma)
  assert.equal(ma.proposal.undoIds, undefined, 'undoIds 只存局部变量 → 提案上没有撤销 ID')

  const b = loadExec(noExecuted)
  const mb = proposalOf()
  await b.run(mb)
  assert.equal(mb.proposal.executed, false, '部分成功不保留执行标记 → 撤回入口消失')

  const c = loadExec(noPartial)
  const mc = proposalOf()
  await c.run(mc)
  assert.equal(mc.proposal.partial, false, 'partial 恒 false → 部分失败被当成全失败')
})

// ===== 多附件：一次带 2 张图 + 1 个文本附件 =====
// 老实现是单槽（attachedFile），图片只取 [file.dataUrl] 一张；改成数组后必须全收，
// 否则连拍两张截屏只有一张进模型，另一张静默消失。
const THREE = [
  { id: 'a', name: '1.png', isImage: true, dataUrl: 'data:image/png;base64,AAA' },
  { id: 'b', name: '2.png', isImage: true, dataUrl: 'data:image/png;base64,BBB' },
  { id: 'c', name: '计划.md', isImage: false, textContent: '# 计划' },
]
function runSendWithFiles(files, mutate) {
  let src = read(CHAT).replace(/\r\n/g, '\n')
  if (mutate) {
    const out = mutate(src)
    assert.notEqual(out, src, '变异未匹配：send 的附件写法变了')
    src = out
  }
  const ctx = {
    input: { value: '看看这几个' },
    attachedFiles: { value: files.map((f) => ({ ...f })) },
    busy: { value: false },
    conversationId: { value: 3 },
    queuedMessages: { value: [] },
    messages: { value: [] },
    ensureConversation: async () => 3,
    persistMessage: async (role, content, images, proc, attachments) => {
      ctx.persisted = { role, content, images, attachments }
      return 9
    },
    _streamReply: async () => {},
  }
  const deps = { ctx, reportError: () => {} }
  const send = new Function(...Object.keys(deps),
    `return async function send(auto, autoText, target, feedbackText) {\n${extractFunctionInner(src, 'send')}\n};`)(...Object.values(deps))
  return { ctx, run: () => send(false) }
}

test('[行为] 一次带多个附件：图片全进 images、文本全进 attachments', async () => {
  const { ctx, run } = runSendWithFiles(THREE)
  await run()
  assert.deepEqual(ctx.persisted.images, ['data:image/png;base64,AAA', 'data:image/png;base64,BBB'], '两张图都要进多模态列表')
  assert.deepEqual(ctx.persisted.attachments, [{ name: '计划.md', text: '# 计划' }], '文本附件要落库')
  assert.match(ctx.persisted.content, /文件「计划\.md」/, '正文要标明带了哪些文件')
  assert.equal(ctx.messages.value[0].images.length, 2, '气泡里也要有两张图，不能只留一张')
  assert.deepEqual(ctx.attachedFiles.value, [], '发完必须清空附件槽')
})

test('[变异反证] 只取第一张图 / 只取第一个文本附件，多附件判据必须红', async () => {
  const oneImage = await (async () => {
    const { ctx, run } = runSendWithFiles(THREE, (s) =>
      s.replace('const images = imageFiles.map((f) => f.dataUrl)',
        'const images = imageFiles.slice(0, 1).map((f) => f.dataUrl)'))
    await run()
    return ctx.persisted.images
  })()
  assert.equal(oneImage.length, 1, '只取第一张 → 第二张图会静默丢失，判据必须抓到')

  const oneDoc = await (async () => {
    const { ctx, run } = runSendWithFiles(THREE, (s) =>
      s.replace('attachments = docFiles.map((f) => ({ name: f.name, text: f.textContent }))',
        'attachments = docFiles.slice(0, 1).map((f) => ({ name: f.name, text: f.textContent }))'))
    await run()
    return ctx.persisted.attachments
  })()
  assert.equal(oneDoc.length, 1, '只取第一个文本附件 → 后面的会静默丢失，判据必须抓到')
})
