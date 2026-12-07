// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-inject-correction.test.js —— 「AI 想错时直接把话送进当前流」的注入机制
//
// 场景：AI 正按错误方向推理/调工具，用户点排队消息旁的 ↑，这句话要在
// **本轮工具调用结束后、下一轮模型请求前**并入 history，而不是等整轮结束再发。
// 判据两条腿：① 后端 takeInjections 从真实源码抽函数真跑（取走即清 + 隐私同口径）；
// ② 源码判据确认注入点确实在 tool result 之后、下一轮请求之前，前端确实点了就送。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const BACKEND = 'student-backend/routes/ai/ai.conversations.js'
const FRONTEND = 'student-frontend/src/composables/ai/aiChat.js'
const TAKE_SRC = extractFunctionDecl(read(BACKEND).replace(/\r\n/g, '\n'), 'takeInjections')

function build(src = TAKE_SRC) {
  const pendingInjections = new Map()
  const ctx = {
    pendingInjections,
    // 桩：库内真名 → 发给模型的是代号，与真实 privacy.substitute 同形
    privacy: {
      substitute: (msgs) => msgs.map((m) => ({ ...m, content: String(m.content).replace(/张三/g, 'S-a3f1c9') })),
    },
  }
  vm.createContext(ctx)
  vm.runInContext(`${src}\nglobalThis.__take = takeInjections;`, ctx)
  return { take: ctx.__take, pendingInjections }
}

test('[行为] 纠正消息按会话取出一次、走隐私替换，别的会话不受影响', () => {
  const { take, pendingInjections } = build()
  pendingInjections.set('class1:7', [
    { id: 'i1', text: '别按学号排，按姓名' },
    { id: 'i2', text: '张三是错的' },
  ])
  pendingInjections.set('class1:8', [{ id: 'i3', text: '另一个会话的纠正' }])

  const got = take('class1:7', 'class1')
  assert.deepEqual(got.map((m) => m.role), ['user', 'user'])
  assert.deepEqual(got.map((m) => m.content), ['别按学号排，按姓名', 'S-a3f1c9是错的'], '发给模型要走代号')
  // 跨 realm 的数组原型不同，deepEqual 会假红，按长度比
  assert.equal(take('class1:7', 'class1').length, 0, '取走即清，同一条不会在后续轮次重复注入')
  assert.equal(take('class1:8', 'class1').length, 1, '按会话隔离，不串到别的会话')
})

test('[变异反证] 不取走 / 不过隐私替换，注入判据必须红', () => {
  const noClear = TAKE_SRC.replace('return items.splice(0).map(', 'return items.slice(0).map(')
  const noPrivacy = TAKE_SRC.replace(
    "privacy.substitute([{ role: 'user', content: item.text }], slug)[0].content", 'item.text')
  assert.notEqual(noClear, TAKE_SRC, '变异未匹配：取走即清的写法变了')
  assert.notEqual(noPrivacy, TAKE_SRC, '变异未匹配：隐私替换的写法变了')

  const a = build(noClear)
  a.pendingInjections.set('k', [{ id: 'i', text: '纠正' }])
  a.take('k', '')
  assert.equal(a.take('k', '').length, 1, '不取走会重复注入 —— 判据必须抓到')

  const b = build(noPrivacy)
  b.pendingInjections.set('k', [{ id: 'i', text: '张三是错的' }])
  assert.equal(b.take('k', '')[0].content, '张三是错的', '不过隐私替换，真名直达模型 —— 判据必须抓到')
})

test('[接线] 后端注入点在 tool result 之后、下一轮模型请求之前', () => {
  const src = read(BACKEND).replace(/\r\n/g, '\n')
  assert.match(src, /router\.post\('\/chat\/inject'/, '必须提供送纠正进当前流的接口')
  const loopFrom = src.indexOf('for (let r = 0; r < 12; r++)')
  assert.ok(loopFrom > 0, '工具轮次循环必须存在')
  const loop = src.slice(loopFrom, src.indexOf('// 纯文本轮', loopFrom))
  const toolResult = loop.indexOf("history.push({ role: 'tool'")
  const injection = loop.indexOf('takeInjections(injectKey, slug)')
  assert.ok(toolResult > 0 && injection > toolResult, '注入必须在 tool result 之后、下一轮请求之前')
  assert.match(loop, /for \(const m of takeInjections\(injectKey, slug\)\) \{[\s\S]*?history\.push\(\{ role: m\.role, content: m\.content \}\)/,
    '注入的消息必须并入下一轮 history')
  assert.match(loop, /send\(\{ type: 'injected', id: m\.id \}\)/,
    '必须下发 injected 事件，前端才知道这条已被本轮消费、不必兜底再起一轮')
})

test('[接线] 前端点 ↑ 立即送流，带附件时不走纯文本注入', () => {
  const chat = read(FRONTEND).replace(/\r\n/g, '\n')
  assert.match(chat, /ctx\.injectQueued\(q\)\.catch/, '插队必须立刻触发注入，不等整轮结束')
  assert.match(chat, /if \(\(q\.files \|\| \[\]\)\.length \|\| !ctx\.conversationId\.value\) return/,
    '带附件 / 无会话不能走纯文本注入')
  assert.match(chat, /axios\.post\('\/api\/ai\/chat\/inject'/, '注入要走专门的接口')
  assert.match(chat, /msgs\.splice\(at \+ 1, 0, \{ role: 'user', content: q\.text/,
    '用户消息接在上一段 AI 之后，分段顺序与库内一致')
})
