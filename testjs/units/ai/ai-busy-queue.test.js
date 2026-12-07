// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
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

function loadChatFns(src = read(CHAT), withInject = true) {
  const calls = { sent: [], errors: [], sticks: [], injects: [], persisted: [] }
  const ctx = {
    input: { value: '排队的问题' },
    attachedFiles: { value: [{ name: 'a.png' }] },
    busy: { value: true },
    conversationId: { value: 7 },
    queuedMessages: { value: [] },
    pendingCorrections: { value: [] },
    messages: { value: [{ role: 'assistant', _live: true, content: 'AI 正准备调用工具' }] },
    persistMessage: async (role, content) => { calls.persisted.push([role, content]); return 99 },
    _buildProc: () => ({}),
    updateMessage: async (id, content) => { calls.updated = (calls.updated || []).concat([[id, content]]) },
    send: async () => { calls.sent.push({ text: ctx.input.value, files: ctx.attachedFiles.value }) },
    sendNextQueued: async () => {},
    _streamReply: async () => { calls.streams = (calls.streams || 0) + 1 },
    // 用户主动发送会贴底一次；桩里记下来供判据核对（auto 轮不该调）
    stickBottom: () => calls.sticks.push('stick'),
  }
  const deps = {
    ctx,
    reportError: (e, c) => calls.errors.push(c),
    axios: { post: async (url, body) => { calls.injects.push({ url, body }); return { data: { success: true, id: 'ij1' } } } },
  }
  const wrap = (name, args) => new Function(...Object.keys(deps),
    `return async function ${name}(${args.join(',')}) {\n${extractFunctionInner(src, name)}\n};`)(...Object.values(deps))
  // promote 走 ctx.injectQueued（真实应用里由 Object.assign(ctx, useAiChat(ctx)) 挂上）
  ctx.injectQueued = withInject ? wrap('injectQueued', ['q']) : async () => {}
  return {
    ctx, calls,
    send: wrap('send', ['auto', 'autoText', 'target', 'feedbackText']),
    next: wrap('sendNextQueued', []),
    promote: wrap('promoteQueued', ['id']),
    inject: ctx.injectQueued,
    followUp: wrap('sendFollowUp', []),
  }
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

test('[行为] ↑ 插队：选中那条提到队首，下一轮先发它，其余顺序不变', async () => {
  // 这条只验证队列顺序，关掉自动注入（注入会立刻把消息移出队列）
  const { ctx, calls, send, next, promote } = loadChatFns(read(CHAT), false)
  for (const text of ['第一条', '第二条', '第三条']) {
    ctx.input.value = text
    await send(false)
  }
  assert.deepEqual(ctx.queuedMessages.value.map((q) => q.text), ['第一条', '第二条', '第三条'])
  const second = ctx.queuedMessages.value[1]

  await promote(second.id)
  assert.deepEqual(ctx.queuedMessages.value.map((q) => q.text), ['第二条', '第一条', '第三条'], '被点的必须到队首')
  assert.ok(ctx.queuedMessages.value[0] === second, '搬的是原对象，附件不能丢')

  // 已经在队首时点一下不该把队列搞乱
  await promote(second.id)
  assert.deepEqual(ctx.queuedMessages.value.map((q) => q.text), ['第二条', '第一条', '第三条'])

  // 当前回复结束 → sendNextQueued 取 [0]，先发插队那条
  ctx.busy.value = false
  await next()
  assert.equal(calls.sent.length, 1)
  assert.equal(calls.sent[0].text, '第二条', '下一轮必须先发插队的消息')
  assert.deepEqual(ctx.queuedMessages.value.map((q) => q.text), ['第一条', '第三条'], '没被点的两条顺序不变')
})

test('[行为] ↑ 插队纠正：纯文本直接送进当前流，落库并插在当前助手消息之前', async () => {
  const { ctx, calls, send, promote } = loadChatFns()
  ctx.attachedFiles.value = [] // 纯文本场景
  ctx.input.value = '别按学号排，按姓名'
  await send(false)
  const q = ctx.queuedMessages.value[0]

  await promote(q.id)
  // promote 不 await injectQueued，等它内部的两次 await 跑完
  await new Promise((r) => setImmediate(r))

  assert.equal(calls.injects.length, 1, '纠正必须送到正在跑的流')
  assert.equal(calls.injects[0].url, '/api/ai/chat/inject')
  assert.deepEqual(calls.injects[0].body, { conversationId: 7, text: '别按学号排，按姓名' })
  assert.deepEqual(calls.persisted, [
    ['assistant', 'AI 正准备调用工具'],
    ['user', '别按学号排，按姓名'],
  ], '先把上一段 AI 落库，再落用户纠正')
  assert.deepEqual(ctx.messages.value.map((m) => m.role), ['assistant', 'user'], '用户消息接在上一段之后 —— 分段顺序')
  assert.equal(ctx.messages.value[1]._id, 99)
  assert.equal(ctx.queuedMessages.value.length, 0, '已插进上下文，不再等整轮结束发')
})

test('[行为] 带附件的排队消息只置顶，不走纯文本 inject（附件会丢）', async () => {
  const { ctx, calls, send, promote } = loadChatFns()
  ctx.input.value = '看这张图'
  ctx.attachedFiles.value = [{ id: 'f1', name: 'a.png', isImage: true, dataUrl: 'data:x' }]
  await send(false)
  const q = ctx.queuedMessages.value[0]
  await promote(q.id)
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(calls.injects, [], '带附件不能走纯文本 inject')
  assert.equal(ctx.queuedMessages.value.length, 1, '仍留在队列等原路径发送')
  assert.equal(ctx.queuedMessages.value[0].files.length, 1, '附件还在')
})

test('[行为] 兜底 sendFollowUp：只补助手占位并起一轮，不重复落库', async () => {
  const { ctx, calls, followUp } = loadChatFns()
  ctx.busy.value = false
  await followUp()
  assert.equal(ctx.messages.value.length, 2, '只补一个助手占位')
  assert.equal(ctx.messages.value[1].role, 'assistant')
  assert.equal(calls.persisted.length, 0, '用户消息已落库，兜底不能再写一次')
  assert.equal(calls.streams, 1, '必须真的起一轮，让 AI 对纠正做出回应')
})

test('[接线] injected 确认消费、流末未确认才兜底起一轮', () => {
  const chat = read(CHAT).replace(/\r\n/g, '\n')
  assert.match(chat, /evt\.type === 'injected'[\s\S]{0,200}pendingCorrections\.value\.filter/,
    'injected 事件要把已消费的纠正划掉，避免重复起一轮')
  assert.match(chat, /const pending = ctx\.pendingCorrections\.value\.slice\(\)[\s\S]{0,500}ctx\.sendFollowUp\(\)/,
    '流末还有未确认的纠正，必须兜底')
})

test('[接线] 插入点封口分段：上一段结束，后续 delta 写进新气泡', () => {
  const chat = read(CHAT).replace(/\r\n/g, '\n')
  const blockOf = (src) => {
    const from = src.indexOf("} else if (evt.type === 'injected') {")
    assert.ok(from > 0, 'injected 事件分支必须存在')
    return src.slice(from, src.indexOf("} else if (evt.type === 'err') {", from))
  }
  const block = blockOf(chat)
  assert.match(block, /prev\._live = false/, '上一段要封口，不能再被写入')
  // @pin student-frontend/src/composables/ai/aiChat.js#*
  assert.match(block, /ctx\.updateMessage\(prev\._id, prev\.content/, '上一段内容补齐到插入点')
  assert.match(block, /ctx\.messages\.value\.push\(last\)/, '后续输出必须进新气泡 = 新回合')
  assert.match(block, /cont = last/, '续写目标也要切到新气泡')
  assert.match(chat, /const at = msgs\.findLastIndex\(\(m\) => m && m\.role === 'assistant' && m\._live\)[\s\S]{0,300}msgs\.splice\(at \+ 1, 0/,
    '用户消息接在上一段之后，界面与库内顺序一致')
})

test('[变异反证] 摘掉分段封口 / 不新建气泡，判据必须红', () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noSeal = norm.replace('prev._live = false', '/* 不封口 */')
  const noNewBubble = norm.replace('ctx.messages.value.push(last)', '/* 不新建气泡 */')
  assert.notEqual(noSeal, norm, '变异未匹配：封口写法变了')
  assert.notEqual(noNewBubble, norm, '变异未匹配：新气泡写法变了')
  const blockOf = (src) => {
    const from = src.indexOf("} else if (evt.type === 'injected') {")
    return src.slice(from, src.indexOf("} else if (evt.type === 'err') {", from))
  }
  assert.doesNotMatch(blockOf(noSeal), /prev\._live = false/, '不封口后判据仍绿 = 假绿')
  assert.doesNotMatch(blockOf(noNewBubble), /ctx\.messages\.value\.push\(last\)/, '不新建气泡后判据仍绿 = 假绿')
})

test('[变异反证] 去掉 injected 确认 / 去掉流末兜底，判据必须红', () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noAck = norm.replace(
    'ctx.pendingCorrections.value = ctx.pendingCorrections.value.filter((c) => c.id !== evt.id)', '/* 不划掉 */')
  const noFallback = norm.replace(
    "ctx.sendFollowUp().catch((e) => console.error('[aiChat] 插队纠正续跑失败', e))", '/* 不兜底 */')
  assert.notEqual(noAck, norm, '变异未匹配：injected 确认写法变了')
  assert.notEqual(noFallback, norm, '变异未匹配：流末兜底写法变了')
  assert.doesNotMatch(noAck, /evt\.type === 'injected'[\s\S]{0,200}pendingCorrections\.value\.filter/,
    '去掉确认后判据仍绿 = 假绿')
  assert.doesNotMatch(noFallback, /const pending = ctx\.pendingCorrections\.value\.slice\(\)[\s\S]{0,500}ctx\.sendFollowUp\(\)/,
    '去掉兜底后判据仍绿 = 假绿')
})

test('[变异反证] 不送流 / 不落库 / 不插上下文，插队纠正判据必须红', async () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noSend = norm.replace(
    "      const { data } = await axios.post('/api/ai/chat/inject', { conversationId: convId, text: q.text })",
    '      const data = null')
  const noPersist = norm.replace("      const uid = await ctx.persistMessage('user', q.text)", '      const uid = 0')
  const noInsert = norm.replace("      msgs.splice(at + 1, 0, { role: 'user', content: q.text, _id: uid, _injected: true })", '')
  for (const [label, s] of [['不送流', noSend], ['不落库', noPersist], ['不插上下文', noInsert]]) {
    assert.notEqual(s, norm, `变异未匹配：${label}`)
  }

  const a = loadChatFns(noSend)
  a.ctx.attachedFiles.value = []
  await a.send(false)
  await a.promote(a.ctx.queuedMessages.value[0].id)
  await new Promise((r) => setImmediate(r))
  assert.equal(a.calls.injects.length, 0, '摘掉送流后纠正到不了 AI —— 判据必须抓到')

  const b = loadChatFns(noInsert)
  b.ctx.attachedFiles.value = []
  await b.send(false)
  await b.promote(b.ctx.queuedMessages.value[0].id)
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(b.ctx.messages.value.map((m) => m.role), ['assistant'],
    '摘掉插入后上下文没这条纠正 —— 判据必须抓到')
})

test('[变异反证 + 接线] 插队挪动逻辑或组件接线摘掉后，判据必须红', async () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noMove = norm.replace('      if (i > 0) { list.splice(i, 1); list.unshift(q) }', '      /* 不挪动 */')
  assert.notEqual(noMove, norm, '变异未匹配：插队挪动写法变了')
  const a = loadChatFns(noMove, false)
  for (const text of ['第一条', '第二条']) {
    a.ctx.input.value = text
    await a.send(false)
  }
  await a.promote(a.ctx.queuedMessages.value[1].id)
  assert.deepEqual(a.ctx.queuedMessages.value.map((q) => q.text), ['第一条', '第二条'],
    '摘掉挪动后队列顺序没变 —— 判据必须抓到')

  const composer = read('student-frontend/src/components/ai/AiComposer/AiComposer.vue')
  const blockFrom = composer.indexOf('v-for="q in queued"')
  const up = composer.indexOf('name="arrowUp"', blockFrom)
  const x = composer.indexOf('title="从队列移除"', up)
  assert.ok(blockFrom > 0 && up > blockFrom && x > up, '向上箭头必须在叉叉左边')
  assert.match(composer.slice(blockFrom, x), /@click="\$emit\('promote-queued', q\.id\)"/, '箭头要点在对应那条消息上')
  assert.match(composer, /'remove-queued', 'promote-queued', 'remove-attachment'/, '组件要声明新事件')
  const assistant = read('student-frontend/src/views/AiAssistant.vue')
  assert.match(assistant, /@promote-queued="promoteQueued"/, '页面要把事件接到逻辑方法')
  assert.match(assistant, /removeQueued, promoteQueued, send, interrupt/, '页面要解构出插队方法')

  const noWire = assistant.replace('@promote-queued="promoteQueued"', '')
  assert.notEqual(noWire, assistant, '变异未匹配：接线写法变了')
  assert.throws(() => assert.match(noWire, /@promote-queued="promoteQueued"/),
    undefined, '摘掉接线后判据仍绿 = 假绿')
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
    stickBottom: () => { ctx.sticks = (ctx.sticks || 0) + 1 },
  }
  const deps = { ctx, reportError: () => {} }
  const send = new Function(...Object.keys(deps),
    `return async function send(auto, autoText, target, feedbackText) {\n${extractFunctionInner(src, 'send')}\n};`)(...Object.values(deps))
  return { ctx, run: (auto = false) => send(auto) }
}

test('[行为] 一次带多个附件：图片全进 images、文本全进 attachments', async () => {
  const { ctx, run } = runSendWithFiles(THREE)
  await run()
  assert.deepEqual(ctx.persisted.images, ['data:image/png;base64,AAA', 'data:image/png;base64,BBB'], '两张图都要进多模态列表')
  assert.deepEqual(ctx.persisted.attachments, [{ name: '计划.md', text: '# 计划' }], '文本附件要落库')
  // @pin student-frontend/src/composables/ai/aiChat.js#*
  assert.match(ctx.persisted.content, /文件「计划\.md」/, '正文要标明带了哪些文件')
  assert.equal(ctx.messages.value[0].images.length, 2, '气泡里也要有两张图，不能只留一张')
  assert.deepEqual(ctx.attachedFiles.value, [], '发完必须清空附件槽')
})

test('[行为] 用户主动发送触发一次贴底，自动反馈轮不贴底', async () => {
  const user = runSendWithFiles(THREE)
  await user.run(false)
  assert.equal(user.ctx.sticks, 1, '用户手发必须贴底一次')

  const auto = runSendWithFiles(THREE)
  await auto.run(true)
  assert.equal(auto.ctx.sticks || 0, 0, '自动反馈轮不许抢滚动')

  // 排队分支：消息进队列、没真正发出去时不贴底
  const queued = loadChatFns()
  await queued.send(false)
  assert.deepEqual(queued.calls.sticks, [], '忙碌入队时不贴底')
})

test('[变异反证] 摘掉发送贴底后判据必须红', async () => {
  const { ctx, run } = runSendWithFiles(THREE, (s) => s.replace('        ctx.stickBottom()\n', ''))
  await run(false)
  assert.equal(ctx.sticks || 0, 0, '变异后手发不贴底 —— 判据必须抓到')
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
