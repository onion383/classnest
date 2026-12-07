// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// AI 页增量拉取：KeepAlive 切走再切回时 onMounted 不重跑，浮窗期间发的消息
// 看不到。后端 GET messages 加 after_id（id > 游标），前端 onActivated 增量
// 追加（不整体替换，保住上翻历史与滚动位置）。
// 真库测后端分页方向 + 前端接线断言 + 变异反证。
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'ai-incremental-fetch' })
test.after(() => fx.close())

function seedMessages() {
  const c = fx.reset()
  c.prepare("INSERT INTO ai_conversations (id, title) VALUES (1, '增量测试')").run()
  const ins = c.prepare("INSERT INTO ai_messages (conversation_id, role, content) VALUES (1, 'user', ?)")
  for (const t of ['第1条', '第2条', '第3条', '第4条', '第5条']) ins.run(t)
  return c
}

test('真库：after_id 取更新的消息，升序返回，hasMore 探边界', () => {
  const c = seedMessages()
  const store = require('../../../student-backend/services/aiConversationStore')
  const ids = c.prepare('SELECT id FROM ai_messages ORDER BY id').all().map((r) => r.id)

  // after_id = 第2条 → 应拿到第3/4/5条（升序），limit=2 时只拿第3/4，hasMore=true
  const page = store.listMessagesPage(1, { afterId: ids[1], limit: 2 })
  assert.equal(page.length, 3, '多取 1 条探边界（limit+1）')
  assert.ok(page[0].id > ids[1], 'after 方向：全部 id 大于游标')
  // @pin student-backend/services/aiConversationStore.js#listMessagesPage
  assert.ok(page[0].content === '第3条' && page[1].content === '第4条', '升序取最早的两条')
  assert.equal(page[2].id, ids[4], '探测条是这批最新的一条')

  // before 方向不能被 after 污染：after_id 无效时走原逻辑
  const before = store.listMessagesPage(1, { beforeId: ids[3], limit: 2 })
  assert.ok(before.every((r) => r.id < ids[3]), 'before 方向仍然取更早的')
})

test('真库：before 和 after 同时传时 after 优先（互斥语义）', () => {
  const c = seedMessages()
  const ids = c.prepare('SELECT id FROM ai_messages ORDER BY id').all().map((r) => r.id)
  const store = require('../../../student-backend/services/aiConversationStore')
  const rows = store.listMessagesPage(1, { beforeId: ids[4], afterId: ids[1], limit: 10 })
  assert.ok(rows.every((r) => r.id > ids[1]), '同时传时走 after 方向，不能有 id 小于游标的')
})

test('接线：前端 onActivated 增量拉取，busy 守卫与 id 去重都在', () => {
  const conv = fs.readFileSync(abs('student-frontend/src/composables/ai/aiConversations.js'), 'utf8')
  assert.match(conv, /after_id=\$\{cursor\}/, '必须带 after_id 游标查询')
  assert.match(conv, /if \(!cid \|\| ctx\.busy\.value\) return 0/, 'busy 时不拉，避免流式期间拉回重复气泡')
  assert.match(conv, /new Set\(ctx\.messages\.value\.map\(\(m\) => m\._id\)\)/, '按后端 id 去重')
  assert.match(conv, /ctx\.messages\.value\.push\(\.\.\.fresh\)/, '只追加，不整体替换（保住上翻历史）')

  const vue = fs.readFileSync(abs('student-frontend/src/views/AiAssistant.vue'), 'utf8')
  assert.match(vue, /onActivated\(\(\) => \{\s*if \(!props\.floating\) ctx\.pullNewMessages\(\)/,
    'AI 页 KeepAlive 激活时拉新；悬浮窗不参与')
})

test('变异反证：前端去掉 busy 守卫后判据必须红', () => {
  const conv = fs.readFileSync(abs('student-frontend/src/composables/ai/aiConversations.js'), 'utf8')
  const broken = conv.replace('if (!cid || ctx.busy.value) return 0', 'if (!cid) return 0')
  // @pin student-frontend/src/composables/ai/aiConversations.js#*
  assert.ok(broken !== conv, '变异没匹配到 busy 守卫')
  assert.throws(() => {
    assert.match(broken, /if \(!cid \|\| ctx\.busy\.value\) return 0/, 'busy 守卫丢失')
  }, undefined, '去掉 busy 守卫后判据仍绿 = 假绿')
})

test('变异反证：后端 after 方向改成 before 后判据必须红', () => {
  const src = fs.readFileSync(abs('student-backend/services/aiConversationStore.js'), 'utf8')
    .replace(/\r\n/g, '\n')
  const broken = src.replace('const forward = hasAfter', 'const forward = false')
  // @pin student-backend/services/aiConversationStore.js#*
  assert.ok(broken !== src, '变异没匹配到 forward 判定')
  assert.throws(() => {
    assert.match(broken, /const forward = hasAfter\b/, 'after 方向判定丢失')
  }, undefined, '去掉 after 方向后判据仍绿 = 假绿')
})
