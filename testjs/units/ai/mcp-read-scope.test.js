// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// mcp-read-scope.test.js —— U7：按表「完全禁止 AI 读取」在 MCP 三处读入口强制执行
//
// 为什么要专门测：mcpTools 的 read_table / read_doc / search 此前只查原始白名单
// READ_TABLES，没接 readScope.isTableReadable；结果 list_tables 里看不到的表，
// 外部 AI 猜到表名仍可读（能力边界被绕过）。这里用真实 MCP 客户端走三条工具链，
// 做变异反证：同一张表「关→拒、开→通」，证明拒绝确实是闸门造成的，不是假绿。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createBackendDb, ROOT, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const BACKEND = abs('student-backend')
const SLUG = 'mcp-read-scope'

test('方向B U7：按表读闸门作用于 MCP 的 read_table / read_doc / search', async (t) => {
  const { Client, StreamableHTTPClientTransport } = backendRequire('@modelcontextprotocol/client')

  const fx = createBackendDb({ label: 'mcp-read-scope' })
  fx.reset({ seed: (c) => {
    c.exec(`INSERT INTO students (学号, 姓名) VALUES ('2026001', '张三')`)
    // schedule 是视图，schema 初始化时已 INSERT OR IGNORE 预置 kind='current' 行
    // （见 schema.schedule.js），read_doc('schedule') 直接读它。早先那句
    // `try { INSERT INTO schedule ... } catch (_) {}` 永远失败（视图不可写），
    // 是空 catch 掩盖的死代码，已删除（V9-U02-02）。
    c.prepare('UPDATE ai_settings SET mcp_enabled = 1 WHERE id = 1').run()
    // 关掉隐私混淆，专测按表闸门；closed_tables 先空（后面用 setPrivacy 变异）
    c.prepare("UPDATE ai_settings SET mcp_privacy_json = ? WHERE id = 1").run(JSON.stringify({
      enabled: false, closed_tables: [], readonly_tables: [],
    }))
  } })

  const dbManager = backendRequire(path.join(BACKEND, 'dbManager/dbManager.js'))
  const origWithDb = dbManager.withDb
  dbManager.withDb = (_slug, fn) => fn()
  const tokenStore = backendRequire(path.join(BACKEND, 'services/mcpTokenStore.js'))
  const origVerify = tokenStore.verify
  tokenStore.verify = (tok) => tok === 'scope-token'
    ? { ok: true, slug: SLUG, id: 'scope', label: 'scope' }
    : { ok: false }
  const aiConfigStore = backendRequire(path.join(BACKEND, 'services/aiConfigStore.js'))

  let client
  t.after(async () => {
    if (client) await client.close()
    tokenStore.verify = origVerify
    dbManager.withDb = origWithDb
    fx.close()
  })

  await t.test('挂载 /mcp 并连接', async () => {
    const srv = backendRequire(path.join(BACKEND, 'routes/ai/mcp/mcp.server.js'))
    srv._resetForTest()
    const base = await fx.mount('/mcp', srv.router)
    client = new Client({ name: 'read-scope-test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(base), {
      requestInit: { headers: { Authorization: 'Bearer scope-token' } },
    }))
  })

  function closed(tables) {
    aiConfigStore.setMcpPrivacy({ closed_tables: tables })
  }
  async function call(name, args) {
    const r = await client.callTool({ name, arguments: args })
    return JSON.parse(r.content[0].text)
  }

  await t.test('read_table：关 students 被拒（错误含「设置」），开→通', async () => {
    closed(['students'])
    const denied = await call('read_table', { table: 'students' })
    assert.equal(denied.ok, false, '被关的表读不到')
    assert.match(denied.error, /设置/, '错误要指明去设置里重新开启，不能让模型以为查无数据')

    closed([])
    const allowed = await call('read_table', { table: 'students' })
    assert.equal(allowed.ok, true, '变异反证：开回后同一张表能读到')
    assert.ok(allowed.rows.some((r) => r['学号'] === '2026001'), '读到真实数据，拒绝确实是闸门造成的')
  })

  await t.test('read_doc：关 schedule 被拒，开→通', async () => {
    closed(['schedule'])
    const denied = await call('read_doc', { table: 'schedule' })
    assert.equal(denied.ok, false, '被关的整块表读不到')
    assert.match(denied.error, /设置/)

    closed([])
    const allowed = await call('read_doc', { table: 'schedule' })
    assert.equal(allowed.ok, true, '变异反证：开回后能读到 doc')
    // 只断言 ok 的话，底表 current 行缺失（readDoc 会返回 ok:false('该表暂无数据')）也能
    // 被误当成「读过」。这里必须看到真实 doc 形状：schedule 是 schedule_slots 上的
    // 只读视图，current 行由 schema 播种（V9-U02-02 删掉的那句 INSERT 本来就写视图，
    // 永远失败 — 播种改由 schema.schedule.js 的 INSERT OR IGNORE 负责）。
    assert.ok(allowed.doc && typeof allowed.doc === 'object', '必须真读到 schedule 视图内容，不能是空')
    assert.equal(allowed.doc.id, 1, '视图返回的是 schedule_slots 里 kind=current 那一行')
    assert.ok('cells' in allowed.doc && 'settings' in allowed.doc, '视图行必须带 cells / settings 两列')
    const cells = typeof allowed.doc.cells === 'string' ? JSON.parse(allowed.doc.cells) : allowed.doc.cells
    assert.ok(Array.isArray(cells), 'cells 必须能解析成数组（底表行确实存在且格式正常）')
  })

  await t.test('search：关 students 后结果无 students 组，开→有', async () => {
    closed(['students'])
    const denied = await call('search', { q: '张三' })
    assert.equal(denied.ok, true, '搜索本身不报错')
    assert.ok(!(denied.groups || []).some((g) => g.table === 'students'), '被关表的分组不出现在搜索结果里')

    closed([])
    const allowed = await call('search', { q: '张三' })
    assert.ok((allowed.groups || []).some((g) => g.table === 'students'), '变异反证：开回后 students 组回来')
  })

  await t.test('派生组不被误伤：readGateError 只对 READ_TABLES 的表生效', () => {
    const code = path.join(BACKEND, 'services/mcpTools.js')
    const src = require('node:fs').readFileSync(code, 'utf8')
    const fn = src.slice(src.indexOf('function readGateError('), src.indexOf('// 列出可读的表'))
    assert.match(fn, /hasOwnProperty\.call\(READ_TABLES/, '闸门先判该表在白名单里')
    assert.match(fn, /mcpReadScope\.isTableReadable/, '再走 MCP 自己那份权限判定')
  })
})
