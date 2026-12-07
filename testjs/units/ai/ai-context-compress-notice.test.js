// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// 行为归属：本文件 [行为] 用例抽 compressNote/compressTip 真跑；[接线] 用例扫源码，
// 每条接线都配一条变异反证（把守护语句改坏后必须判红）。
// =========================================================================
// ai-context-compress-notice.test.js —— 上下文压缩从「静默」变成「可见」
//
// 原缺陷：compressConversation 压缩完直接 return true，调用方只当布尔用；
//   压缩在 afterRound 里 setImmediate 后台跑，界面上一个字都没有。
//   用户只会在某轮突然发现「它不记得前面说过什么」，无从判断是 bug 还是省上下文。
//
// 修法：后端把压缩结果 {count, upto} 带回 done 事件（仅触发后台压缩时报 pending），
//   前端随过程块落库并在回复末尾显示一行「较早 N 条已压缩」。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const MESSAGES = 'student-frontend/src/composables/ai/aiMessages.js'
const MEMORY = 'student-backend/routes/ai/ai.memory.js'
const CONV = 'student-backend/routes/ai/ai.conversations.js'
const CHAT = 'student-frontend/src/composables/ai/aiChat.js'
const VIEW = 'student-frontend/src/components/ai/AiChatMessages.vue'

// 纯函数：从 aiMessages.js 抽出 compressNote / compressTip 真跑（ESM 源码用 inner 拼接）
function loadNoteFns(src = read(MESSAGES)) {
  const build = (name) => new Function(
    `return function ${name}(c) {\n${extractFunctionInner(src, name)}\n};`
  )()
  return { note: build('compressNote'), tip: build('compressTip') }
}

test('[行为] 已压缩给出条数，仅触发后台压缩给出通用文案', () => {
  const { note } = loadNoteFns()
  assert.equal(note({ count: 4, upto: 12 }), '较早 4 条已压缩')
  assert.equal(note({ pending: true }), '已触发压缩')
  // 后端没带字段时不能凭空冒出一行提示
  assert.equal(note(null), '')
  assert.equal(note(undefined), '')
  assert.equal(note({}), '已触发压缩')
})

test('[行为] 提示文案说明「原文还在」，不暗示内容被删除', () => {
  const { tip } = loadNoteFns()
  const done = tip({ count: 4 })
  assert.match(done, /4 条/)
  assert.match(done, /摘要/)
  assert.match(done, /原文仍完整保存/)
  assert.match(tip({ pending: true }), /后台/)
})

// ---- 接线守卫：源码层面确认「后端带回 → 前端落库 → 界面渲染」三段落都没断 ----

const GUARDS = [
  {
    name: '后端压缩返回条数（不再是布尔 true）',
    file: MEMORY, src: () => read(MEMORY),
    ok: (s) => /return \{ count: chunk\.length, upto: cutoff\.id \}/.test(s) && !/updateSummary\([^)]*\);\s*return true;/.test(s),
    mutate: (s) => s.replace('return { count: chunk.length, upto: cutoff.id };', 'return true;'),
  },
  {
    name: '同步压缩把结果记进 compressInfo',
    file: CONV, src: () => read(CONV),
    ok: (s) => /let compressInfo = null/.test(s) && /compressInfo = cr/.test(s),
    mutate: (s) => s.replace('compressInfo = cr;', ''),
  },
  {
    name: 'done 事件带上 compressed（真压缩 / 待压缩）',
    file: CONV, src: () => read(CONV),
    ok: (s) => /compressed: compressInfo \|\| \(maxPromptTokens > compressAt \? \{ pending: true \} : null\)/.test(s),
    mutate: (s) => s.replace(
      'compressed: compressInfo || (maxPromptTokens > compressAt ? { pending: true } : null),',
      ''
    ),
  },
  {
    name: '前端把 done.compressed 写回消息',
    file: CHAT, src: () => read(CHAT),
    ok: (s) => /if \(evt\.compressed\) last\.compressed = evt\.compressed/.test(s),
    mutate: (s) => s.replace('if (evt.compressed) last.compressed = evt.compressed', ''),
  },
  {
    name: '过程块带上 compressed 才能刷新后恢复',
    file: MESSAGES, src: () => read(MESSAGES),
    ok: (s) => /if \(m\.compressed\) proc\.compressed = m\.compressed/.test(s)
      && /if \(m\.process\.compressed\) parsed\.compressed = m\.process\.compressed/.test(s),
    mutate: (s) => s.replace('if (m.compressed) proc.compressed = m.compressed', ''),
  },
  {
    name: '消息末尾渲染说明行',
    file: VIEW, src: () => read(VIEW),
    ok: (s) => /compressNote\(m\.compressed\)/.test(s) && /:title="compressTip\(m\.compressed\)"/.test(s),
    mutate: (s) => s.replace('{{ compressNote(m.compressed) }}', ''),
  },
]

for (const g of GUARDS) {
  test(`[接线] ${g.name}`, () => {
    const src = g.src()
    assert.ok(g.ok(src), `${g.file} 缺少${g.name}的接线`)
    // 变异反证：把守护改坏后同一判据必须判红，避免「永远为真」的假绿
    const broken = g.mutate(src)
    assert.notEqual(broken, src, '变异体未生效（replace 没命中）')
    assert.ok(!g.ok(broken), `变异体仍被判绿：${g.name} 的判据没有实际约束力`)
  })
}
