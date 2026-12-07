// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// 关窗不停任务 + 人工请求自动弹窗 + 关窗=拒绝 + 待处理锁住
// 真跑模块级信号（发布/去重/清空/reject 序号）+ 三处接线断言 + 变异反证。
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const MODULE = path.join(abs('student-frontend/src'), 'composables/ai/aiHumanRequest.js')

test('真跑：发布后可读，token 含会话/类型/消息，owner 记录来源', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.resetAiHumanRequest()
  m.publishAiHumanRequest({ conversationId: 42, kind: 'ask', msgId: 7, owner: 'floating' })
  const req = m.readAiHumanRequest()
  assert.equal(req.conversationId, 42)
  assert.equal(req.kind, 'ask')
  assert.equal(req.owner, 'floating')
  assert.equal(req.token, '42:ask:7')
  m.resetAiHumanRequest()
})

test('真跑：同一请求重复发布不覆盖（watch 多触发不重复弹窗）', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.resetAiHumanRequest()
  m.publishAiHumanRequest({ conversationId: 1, kind: 'proposal', msgId: 3, owner: 'page' })
  const before = m.readAiHumanRequest()
  m.publishAiHumanRequest({ conversationId: 1, kind: 'proposal', msgId: 3, owner: 'page' })
  assert.equal(m.readAiHumanRequest(), before, '同请求必须保持同一引用，不重复发布')
  m.resetAiHumanRequest()
})

test('真跑：新请求替换旧请求，清空只清匹配的 token', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.resetAiHumanRequest()
  m.publishAiHumanRequest({ conversationId: 1, kind: 'ask', msgId: 3, owner: 'page' })
  const oldToken = m.readAiHumanRequest().token
  m.publishAiHumanRequest({ conversationId: 1, kind: 'proposal', msgId: 4, owner: 'page' })
  m.clearAiHumanRequest(oldToken)   // 旧 token 不能清掉新请求
  assert.ok(m.readAiHumanRequest(), '旧 token 清空不应影响新请求')
  m.clearAiHumanRequest(m.readAiHumanRequest().token)
  assert.equal(m.readAiHumanRequest(), null, '匹配 token 必须清掉')
  m.resetAiHumanRequest()
})

test('真跑：reject 序号递增，无请求时不发', async () => {
  const m = await import(pathToFileURL(MODULE).href)
  m.resetAiHumanRequest()
  assert.equal(m.requestAiHumanReject(), false, '没有请求时不能发拒绝')
  assert.equal(m.readAiHumanReject(), 0)
  m.publishAiHumanRequest({ conversationId: 9, kind: 'ask', msgId: 2, owner: 'floating' })
  assert.equal(m.requestAiHumanReject(), true)
  assert.equal(m.readAiHumanReject(), 1)
  m.requestAiHumanReject()
  assert.equal(m.readAiHumanReject(), 2, '每次拒绝序号递增，watch 才会触发')
  m.resetAiHumanRequest()
})

test('接线：浮窗首次挂载后常驻（不再因关窗卸载触发 abort）', () => {
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /v-if="aiEverOpened"\s*\n\s*v-show="assistantOpen"/,
    '浮窗必须常驻挂载 + v-show 显隐，否则关窗会卸载 AI 实例并 abort 任务')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /aiEverOpened\.value = true/, '首次打开必须置常驻标记')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /if \(!assistantOpen\.value\) openAssistant\(\)/, '人工请求要自动打开浮窗')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /warning\('请先处理AI的请求'\)/, '要有文案提示')
})

test('接线：待处理时点外部锁住，主动关窗发拒绝', () => {
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8')
  const onDoc = app.slice(app.indexOf('function onDocMouseDown'), app.indexOf('function openAssistant'))
  // @pin student-frontend/src/App.vue#onDocMouseDown
  assert.match(onDoc, /if \(readAiHumanRequest\(\)\)[\s\S]{0,120}return/,
    '待人工处理时点外部必须锁住，不能当成关窗')
  // @pin student-frontend/src/App.vue#closeAssistantByUser
  assert.match(app, /function closeAssistantByUser[\s\S]{0,200}requestAiHumanReject\(\)/,
    '用户主动关窗必须发拒绝信号')
  // × 按钮和图标点击都要走统一关窗函数
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /@click\.stop="closeAssistantByUser\(\)"/, '× 按钮要走拒绝关窗')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /if \(assistantOpen\.value\) closeAssistantByUser\(\)/, '图标点击要走拒绝关窗')
})

test('接线：AI 实例发布请求/按 owner 响应拒绝/处理完清信号', () => {
  const vue = fs.readFileSync(abs('student-frontend/src/views/AiAssistant.vue'), 'utf8')
  const seg = vue.slice(vue.indexOf('watch([pendingAsk, pendingProposal]'), vue.indexOf('watch(conversationId, () => { queuedMessages'))
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(seg, /publishAiHumanRequest\(\{[\s\S]{0,200}\bowner\b\s*\}\)/, '发布必须带 owner，区分两个实例')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(seg, /clearAiHumanRequest\(req\.token\)/, '请求处理完必须清信号')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(seg, /req\.owner !== \(props\.floating \? 'floating' : 'page'\)/, '只让发布请求的实例响应拒绝')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(seg, /if \(busy\.value\) return false/, 'busy 时延迟拒绝，避免被守卫挡掉')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(seg, /if \(kind === 'ask'\) dismissAsk\(\)/, 'ask 拒绝走 dismissAsk')
  // @pin student-frontend/src/views/AiAssistant.vue#*
  assert.match(seg, /else dismissProposal\(\)/, 'proposal 拒绝走 dismissProposal')
})

test('变异反证：浮窗改回 v-if 后守卫必须红', () => {
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8')
  const broken = app.replace('v-if="aiEverOpened"\n          v-show="assistantOpen"', 'v-if="assistantOpen"')
  // @pin student-frontend/src/App.vue#*
  assert.ok(broken !== app, '变异没匹配到浮窗常驻声明')
  assert.throws(() => {
    assert.match(broken, /v-if="aiEverOpened"\s*\n\s*v-show="assistantOpen"/, '浮窗常驻声明丢失')
  }, undefined, '改回 v-if 后判据仍绿 = 假绿')
})
