// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// // 行为归属：切班后旧流不得执行提案需真 AI 流 + 切班，由 GUI 联调覆盖；本文件钉三层守卫的接线。
// =========================================================================
// ai-stream-class-scope.test.js —— 切班后旧 AI 流不得在新班执行提案（3-2 / #39）
//
// 原缺陷：切班 bumpClassScope + 销毁 AiAssistant，但在途 AI 流没 abort；finally 里
// 全权限自动执行提案用换发的新 token 把旧班的提案写进新班。onUnmounted 也没 abort。
// 修法：① _streamReply 开头捕获 classScopeKey；② finally 提案执行与队列发送前校验
// 代次未变；③ onUnmounted abort 在途流（interrupted → 提案条件不满足）。
//
// 判据：源码接线三层 + 变异反证（抹掉任一层判据必须失败）。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')

const CHAT = 'student-frontend/src/composables/ai/aiChat.js'
const VIEW = 'student-frontend/src/views/AiAssistant.vue'

test('aiChat 引入 classScopeKey 并在 _streamReply 开头捕获发起代次', () => {
  const src = read(CHAT)
  assert.match(src, /import \{ classScopeKey \} from ['"]\.\.\/\.\.\/utils\/classScope\.js['"]/, '未引入 classScopeKey')
  // 捕获必须在 _streamReply 开头（busy=true 之后、发请求之前）
  const body = src.slice(src.indexOf('async _streamReply('), src.indexOf('async _streamReply(') + 600)
  assert.match(body, /const myScope = classScopeKey\.value/, '未在流开始时捕获代次')
})

// finally 收尾段真跑：从 scopeStillCurrent 到 sendNextQueued 是产品代码原文切片，
// 注入假 ctx / classScopeKey 直接执行，看切班后旧流会不会把旧提案写进新班。
// 静态源码判据只数作用域变量出现次数；把比较改成 `= true` 照样绿。
const GATE_START = 'const scopeStillCurrent' // 起点用短锚点：变异把比较改成 true 后仍找得到
const GATE_END = "ctx.sendNextQueued().catch((e) => console.error('[aiChat] 发送排队消息失败', e))"
function loadFinallyGate(src = read(CHAT), scopeNow = 'A', opts = {}) {
  const start = src.indexOf(GATE_START)
  const end = src.indexOf(GATE_END, start)
  assert.ok(start >= 0 && end > start, '找不到 finally 收尾段锚点：源码写法变了，需同步更新')
  // 切片止于 sendNextQueued 调用行；现在它包在「插队纠正兜底」的 if/else 里，
  // 要补内层 else 与外层 if 两个收尾括号才是一段合法 JS
  const code = src.slice(start, end + GATE_END.length) + '\n  }\n}'
  const calls = { proposals: [], lists: 0, nexts: 0, errors: [], updates: [], notes: [] }
  const ctx = {
    permissionMode: { value: 'full' },
    executeProposal: async (m) => { calls.proposals.push(m) },
    busy: { value: true },
    loadConversationList: async () => { calls.lists += 1 },
    streamDepth: { value: 1 },
    sendNextQueued: async () => { calls.nexts += 1 },
    // 插队纠正兜底分支：本文件钉代次校验，pending 为空即走原来的队列路径
    pendingCorrections: { value: [] },
    sendFollowUp: async () => { calls.nexts += 1 },
    // 闸门命中时会先把 needConfirm 落库；这里只要一个能记账的空实现
    updateMessage: async (id) => { calls.updates.push(id) },
    _buildProc: () => ({}),
  }
  const last = { _id: 5, proposal: { kind: 'data', executed: false, dismissed: false }, interrupted: false }
  const quiet = { error: (...a) => calls.errors.push(a) }
  // 量级闸门用桩：本文件钉的是代次校验，闸门自身的判据在 ai-bulk-gate.test.js。
  // gated=true 模拟「改动过大」—— 用来验证真切片里确实会停下并落库。
  const needsManualConfirm = () => !!opts.gated
  const proposalScale = () => ({ rows: 30, deletes: 30, kind: 'delete' })
  const bulkConfirmNote = () => '本次将删除 30 条记录，已暂停等你确认'
  const useNotification = () => ({ warning: (msg) => calls.notes.push(msg) })
  const run = new Function(
    'ctx', 'classScopeKey', 'myScope', 'last', 'AI_PERMISSION_FULL', 'console',
    'needsManualConfirm', 'proposalScale', 'bulkConfirmNote', 'useNotification',
    `return async function finallyGate() {\n${code}\n};`)(
    ctx, { value: scopeNow }, 'A', last, 'full', quiet,
    needsManualConfirm, proposalScale, bulkConfirmNote, useNotification)
  return { run, calls, last }
}

test('[行为] 同班：流收尾照常执行提案，并发送队列下一条', async () => {
  const g = loadFinallyGate(read(CHAT), 'A')
  await g.run()
  assert.equal(g.calls.proposals.length, 1, '同班的全权限提案要自动执行')
  assert.equal(g.calls.lists, 1, '会话列表照常刷新')
  assert.equal(g.calls.nexts, 1, 'streamDepth 归零后要发下一条排队消息')
})

test('[行为] 切班后旧流不执行旧提案，也不发排队消息', async () => {
  const g = loadFinallyGate(read(CHAT), 'B')
  await g.run()
  assert.deepEqual(g.calls.proposals, [], '旧班的提案绝不能写进新班')
  assert.equal(g.calls.nexts, 0, '切班后旧流不能继续消费排队消息')
  assert.equal(g.calls.lists, 1, '会话列表刷新与班级无关，照常')
})

test('[行为] 量级闸门命中：不执行提案，把待确认状态落库后交给用户', async () => {
  const g = loadFinallyGate(read(CHAT), 'A', { gated: true })
  await g.run()
  assert.deepEqual(g.calls.proposals, [], '超过阈值的提案在完全权限下也不能自动执行')
  assert.equal(g.last.proposal.needConfirm, true, '要标记成待确认，确认卡才认它')
  assert.equal(g.calls.updates.length, 1, 'needConfirm 必须落库，否则刷新后提案会凭空消失')
  assert.equal(g.calls.notes.length, 1, '要告诉用户为什么停下来')
})

test('onUnmounted abort 在途流（第二道防线）', () => {
  const src = read(VIEW)
  const unmount = src.slice(src.indexOf('onUnmounted(() =>'), src.indexOf('onUnmounted(() =>') + 700)
  assert.match(unmount, /abortCtrl\.value\.abort\(\)/, '卸载时未 abort 在途流')
})

test('[变异反证] 抹掉代次校验后，切班行为判据必须红', async () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noScope = norm.replace('const scopeStillCurrent = classScopeKey.value === myScope', 'const scopeStillCurrent = true')
  const noQueueGate = norm.replace('if (scopeStillCurrent && ctx.streamDepth.value === 0', 'if (ctx.streamDepth.value === 0')
  assert.notEqual(noScope, norm, '变异未匹配：提案代次校验写法变了')
  assert.notEqual(noQueueGate, norm, '变异未匹配：队列代次校验写法变了')

  const a = loadFinallyGate(noScope, 'B')
  await a.run()
  assert.equal(a.calls.proposals.length, 1, '切班后仍执行旧提案 —— 判据必须抓到')

  const b = loadFinallyGate(noQueueGate, 'B')
  await b.run()
  assert.equal(b.calls.nexts, 1, '切班后旧流仍发排队消息 —— 判据必须抓到')
})
