// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// AI 悬浮窗同步「进行中的任务」：助手消息只在流收尾落库，悬浮窗从后端 REST
// 拉到的只有用户消息。主页面把活跃 messages 发布到模块级镜像，悬浮窗挂载时接管。
// 本文件真跑镜像模块的发布/读取/会话隔离/过期，并钉住两处接线。
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const SRC = abs('student-frontend/src')
const MODULE = path.join(SRC, 'composables/ai/aiLiveMirror.js')

test('真跑：发布后同会话能读到镜像，且是同一份消息引用', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.clearAiLive()
  const messages = [{ role: 'user', content: '帮我排座位' }, { role: 'assistant', content: '正在排…', loading: true }]
  m.publishAiLive(42, messages)
  const got = m.readAiLive(42)
  assert.equal(got, messages, '必须返回同一份引用 —— 流式 delta 改对象属性时悬浮窗才能实时看到')
  m.clearAiLive()
})

test('真跑：异会话读不到镜像，不能把别的会话消息串进来', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.clearAiLive()
  m.publishAiLive(42, [{ role: 'user', content: 'A 会话' }])
  assert.equal(m.readAiLive(43), null, '会话 id 不匹配必须返回 null')
  assert.equal(m.readAiLive(null), null, '没有会话 id 时不读镜像')
  m.clearAiLive()
})

test('真跑：retire 后镜像过期清空', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.clearAiLive()
  m.publishAiLive(7, [{ role: 'user', content: 'X' }])
  m.retireAiLive(10)
  assert.ok(m.readAiLive(7), '过期前仍可读')
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(m.readAiLive(7), null, '过期后必须清空，避免悬浮窗接管旧快照')
})

test('接线：主页面发布/回收，悬浮窗只读接管', () => {
  const s = fs.readFileSync(path.join(SRC, 'views/AiAssistant.vue'), 'utf8')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(s, /if \(!props\.floating\)[\s\S]{0,300}publishAiLive/, '主页面必须发布镜像')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(s, /else[\s\S]{0,300}readAiLive/, '悬浮窗必须读镜像')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(s, /retireAiLive\(\)/, '流结束必须回收镜像')
  // 悬浮窗只读：不能在 floating 分支里发布
  const floatingBranch = s.slice(s.indexOf('} else {', s.indexOf('if (!props.floating)')))
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.doesNotMatch(floatingBranch.slice(0, 500), /publishAiLive/, '悬浮窗只读，不能发布（否则两个实例互相覆盖）')
})

test('变异反证：会话隔离判断去掉后守卫必须红', async () => {
  const src = fs.readFileSync(MODULE, 'utf8').replace(/\r\n/g, '\n')
  const broken = src.replace(
    'if (!cur || !conversationId || cur.conversationId !== conversationId) return null',
    'if (!cur) return null',
  )
  // @pin student-frontend/src/composables/ai/aiLiveMirror.js#readAiLive
  assert.ok(broken !== src, '变异没匹配到会话隔离判断')
  // 真跑变异版：异会话也会返回消息 → 判据必须抓到
  const tmp = path.join(path.dirname(MODULE), '__broken_live_mirror.test.mjs')
  fs.writeFileSync(tmp, broken)
  try {
    const m = await import(pathToFileURL(tmp).href + `?t=${Date.now()}`)
    m.clearAiLive()
    m.publishAiLive(42, [{ role: 'user', content: 'A' }])
    // @pin student-frontend/src/composables/ai/aiLiveMirror.js#readAiLive
    assert.notEqual(m.readAiLive(43), null, '去掉隔离后异会话也读到 —— 证明判据有区分力')
  } finally {
    fs.unlinkSync(tmp)
  }
})

// =========================================================================
// 浮窗里点「回退/删除/权限」确认后浮窗整个消失：
// ① onDocMouseDown 把 Teleport 到 body 的确认框点击当成「浮窗外」→ 收起浮窗；
// ② 确认框 z-index 10006 < 浮窗 20001，按钮被压在后面点不到。
// 修法：外部点击判断加认 role="dialog"；浮窗内确认框抬到 20100。
// =========================================================================
test('接线：DialogShell 弹窗点击不算浮窗外点击', () => {
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8')
  const fn = app.slice(app.indexOf('function onDocMouseDown'), app.indexOf('function openAssistant'))
  // @pin student-frontend/src/App.vue#onDocMouseDown
  assert.match(fn, /closest\('\[role="dialog"\]'\)/, '必须把 DialogShell 弹窗算作浮窗内部，否则点确定会收起浮窗')
  // @pin student-frontend/src/App.vue#onDocMouseDown
  assert.match(fn, /data-ai-float-keep/, '原有保留标记不能丢（截屏遮罩等）')
})

test('接线：AI 页四个确认框在浮窗内抬层级到浮窗之上', () => {
  const vue = fs.readFileSync(abs('student-frontend/src/views/AiAssistant.vue'), 'utf8')
  const confirms = vue.match(/<ConfirmDialog[\s\S]*?\/>/g) || []
  // 删除 / 回退 / 回退结果 / 完全权限；第四个是并行会话新增，旧断言还停在 3。
  assert.equal(confirms.length, 4, 'AI 页应有四个确认框（删除/回退/回退结果/权限）')
  for (const c of confirms) {
    // @pin student-frontend/src/views/AiAssistant.vue#*
    assert.match(c, /:z-index="floating \? 20100 : undefined"/,
      '每个确认框都要在浮窗内抬层级（20100 > 浮窗 20001），否则按钮被压住点不到')
  }
})

test('变异反证：去掉 role=dialog 判断后守卫必须红', () => {
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8')
  const broken = app.replace("t.closest('[role=\"dialog\"]')", 'false')
  // @pin student-frontend/src/App.vue#onDocMouseDown
  assert.ok(broken !== app, '变异没匹配到 role=dialog 判断')
  const fn = broken.slice(broken.indexOf('function onDocMouseDown'), broken.indexOf('function openAssistant'))
  assert.throws(() => {
    assert.match(fn, /closest\('\[role="dialog"\]'\)/, 'role=dialog 判断丢失')
  }, undefined, '去掉 dialog 判断后判据仍绿 = 假绿')
})
