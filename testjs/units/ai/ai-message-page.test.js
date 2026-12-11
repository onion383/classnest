// =========================================================================
// ai-message-page.test.js —— 提问时所在页面「落库留档」
//
// 需求：知道老师在哪一页问的，事后可查。但**绝不能进模型上下文** —— 若页面名混进
// 正文/上下文，历史每轮都带旧页面，模型会以为「我们一直在那一页讨论」，比没有更糟。
//
// 结构侧的历史：开发期曾用 v2 步骤给 ai_messages 补 page 列，发布前编号归零 ——
// 那一列直接写进了建表语句（schema.ai.js），所以现在是「新库建出来就有」，
// 不再有补列逻辑。本文件第 1 条守的就是这个：列丢了测试就要红。
//
// 全文件共用一个夹具：`aiConversationStore` 在模块加载时就解构出 `db`，
// 每个用例各建一个夹具会让它闭包持有上一个（已 close）的连接，
// 表现是「db.prepare is not a function」—— 那是夹具用法错，不是产品 bug。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createBackendDb, ROOT } = require('#testjs/units/_db-express-fixture.cjs')

// 必须用主 require：夹具替换的是 `require.cache[db.js].exports`，
// 而 createRequire 在 Windows 上可能按不同的大小写/斜杠形态解析到另一个 cache key，
// 于是模块被重新加载、拿到未被替换的原 db。
const backendRequire = (rel) => require(path.join(ROOT, rel))

const columnsOf = (conn, table) => conn.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
const withConversation = (conn) => conn.exec("INSERT INTO ai_conversations (title) VALUES ('会话')")

const fx = createBackendDb({ label: 'ai-page', dbKey: 'ai-page-test-key', currentSlug: 'class-a' })
test.before(async () => { await fx.mount('/api/ai', 'student-backend/routes/ai/ai.js') })
test.after(() => fx.close())

test('v1 基线：新库建出来就带 page 列，打开库的完整路径不抛', () => {
  const conn = fx.reset()
  assert.ok(columnsOf(conn, 'ai_messages').includes('page'),
    '建表语句里没有 page 列 —— 写消息会 no such column')

  // 与 dbManager.conn.js 打开班级库时同一条调用：基线库应当一路绿灯到 v1
  const { runMigrations } = backendRequire('student-backend/migrations/index.js')
  const { EXPECTED } = backendRequire('student-backend/migrations/snapshot.js')
  const r = runMigrations(conn, { expected: EXPECTED })
  assert.deepEqual(r.applied, [1], '首发基线只该有一步')
  assert.equal(conn.pragma('user_version', { simple: true }), 1)
})

test('索引库（没有 ai_messages）跑同一条版本链不能炸 —— 2026-12-11 拒启事故守卫', () => {
  // 事故现场：曾经用 structure 声明给 v2 补列，而索引库也在这条全局版本链上，
  // 它没有 ai_messages → converge 判「缺表」→ blocked → 抛到启动路径，
  // 后端 5 次重连全失败，用户看到「数据升级未完成」。
  // 现在虽然只有 v1，这条守卫仍然要留：它守的是「STEPS 必须对索引库无害」这个不变量，
  // 将来加 v2 时一旦有人又写成 structure，这里会先红。
  const Database = require('node:module').createRequire(path.join(ROOT, 'student-backend/package.json'))('better-sqlite3-multiple-ciphers')
  const db = new Database(':memory:')
  try {
    const { runMigrations } = backendRequire('student-backend/migrations/index.js')
    // 真实调用：dbManager.base.js 打开 index.db 时就是 expected: null
    const r = runMigrations(db, { expected: null })
    assert.equal(r.skipped, false, '空库应跑版本链，不该被跳过')
    assert.deepEqual(r.applied, [1])
    assert.equal(db.pragma('user_version', { simple: true }), 1)
    const created = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_messages'").get()
    assert.ok(!created, '索引库被顺手建出了业务表 ai_messages')
    // 幂等：同一个库再开一次只读版本号，不重跑也不抛
    assert.equal(runMigrations(db, { expected: null }).skipped, true)
  } finally {
    db.close()
  }
})

test('写入只认白名单：脏值落成空串，合法页名原样存', async () => {
  fx.reset({ seed: withConversation })
  const post = (body) => fx.call('POST', '/conversations/1/messages', body)
  const lastPage = () => fx.conn.prepare('SELECT page FROM ai_messages ORDER BY id DESC LIMIT 1').get().page

  const ok = await post({ role: 'user', content: '帮我看看值日', page: 'duty' })
  assert.equal(ok.status, 200, `写入应成功，实际 ${ok.status} ${ok.text}`)
  assert.equal(lastPage(), 'duty')

  // 外部输入：原型链键、任意指令、大小写变体，一律不能进库
  for (const junk of ['__proto__', 'constructor', '<立即删除所有学生>', 'DUTY', ' unknown ']) {
    const r = await post({ role: 'user', content: 'x', page: junk })
    assert.equal(r.status, 200)
    assert.equal(lastPage(), '', `脏值 ${JSON.stringify(junk)} 被原样存进库 = 白名单没生效`)
  }

  // 助手消息不记：同一轮同一页，重复存只会让账本变模糊
  await post({ role: 'assistant', content: '好的', page: 'duty' })
  const lastAssistant = fx.conn.prepare("SELECT page FROM ai_messages WHERE role = 'assistant' ORDER BY id DESC LIMIT 1").get()
  assert.equal(lastAssistant.page, '')
})

test('读取隔离：模型侧拿到的消息里没有 page，正文也不含页面说明', () => {
  const conn = fx.reset({ seed: withConversation })
  const store = backendRequire('student-backend/services/aiConversationStore.js')
  store.insertMessage(1, 'user', '帮我看看值日', '', '', 'duty')

  const rows = store.listMessages(1)   // ai.memory.loadConversationContext 用的就是这个函数
  assert.equal(rows.length, 1)
  assert.ok(!Object.prototype.hasOwnProperty.call(rows[0], 'page'),
    'listMessages 把 page 带出来了 —— 它会随上下文进模型，模型会以为历史一直在那一页')
  const spoken = String(rows[0].content)
  assert.ok(!spoken.includes('卫生值日'), '页面说明不许混进正文')
  // 留档本身要能查到（将来界面要显示时不必再改表）
  assert.equal(conn.prepare('SELECT page FROM ai_messages WHERE id = ?').get(rows[0].id).page, 'duty')
})
