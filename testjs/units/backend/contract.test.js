// 已发布契约的冻结守卫（student-backend/schema/tableRegistry.js 的 CONTRACT）
//
// 为什么单独一支：
//   0.1.0 发布之后，用户磁盘上就有数据了。删一张表、把 `加分时间` 改个名字、
//   换掉一个 MCP 工具名 —— 老库的数据读不出来 / 外部 AI 客户端写好的调用脚本
//   静默失效。在此之前没有任何机制拦这件事，全靠人记得。
//
// 判据是「**只允许加，不允许减**」：
//   清单里的每一项都必须在当前结构里还在（删/改名 → 红）；
//   当前结构里多出来的项不红（加表、加列、加工具是正常演进）。
//   所以断言方向永远是 `contract ⊆ current`，不是相等 —— 写成相等的话，
//   每次正常加一张表都要改测试，人就会习惯性去改测试，闸门就废了。
//
// 真源分三路，都不在本文件里手抄：
//   · tables / views / 中文列 → migrations/snapshot.js 的 EXPECTED
//     （那边由 `npm run check:schema` 对真实建库结果双向核对）
//   · MCP 工具名 → routes/ai/mcp/mcp.server.js 里实际的 registerTool 调用
//   · 备份包版本 → services/backupArchive.js 的 BUNDLE_VERSION

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')

const { CONTRACT } = require(abs('student-backend/schema/tableRegistry.js'))
const { EXPECTED } = require(abs('student-backend/migrations/snapshot.js'))
const { BUNDLE_VERSION } = require(abs('student-backend/services/backupArchive.js'))
const { JSON_VERSION } = require(abs('student-backend/utils/json.js'))

const MCP_SERVER = abs('student-backend/routes/ai/mcp/mcp.server.js')

// 去注释，避免「注释里提到某个工具名 / 表名」被当成违规命中
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length))
}

// 从注册调用里取工具名：这是「实际对外暴露什么」的唯一真源
function registeredToolNames() {
  const src = stripComments(fs.readFileSync(MCP_SERVER, 'utf8'))
  const names = []
  const re = /registerTool\(\s*'([A-Za-z0-9_]+)'/g
  let m
  while ((m = re.exec(src)) !== null) names.push(m[1])
  return names
}

function currentChineseColumns() {
  const out = []
  for (const [table, cols] of Object.entries(EXPECTED.tables)) {
    for (const col of Object.keys(cols)) {
      if (/[^\x00-\x7F]/.test(col)) out.push(`${table}.${col}`)
    }
  }
  return out
}

test('契约带版本与冻结日期（每次发版必须更新，否则清单会被当成最新）', () => {
  assert.match(CONTRACT.version, /^\d+\.\d+\.\d+$/, 'CONTRACT.version 应为语义化版本号')
  assert.match(CONTRACT.frozenAt, /^\d{4}-\d{2}-\d{2}$/, 'CONTRACT.frozenAt 应为 YYYY-MM-DD')
})

test('契约清单本身没有重复项（重复会掩盖真正的缺失）', () => {
  for (const key of ['tables', 'views', 'chineseColumns', 'mcpTools']) {
    const list = CONTRACT[key]
    assert.ok(Array.isArray(list) && list.length > 0, `CONTRACT.${key} 不应为空`)
    assert.equal(new Set(list).size, list.length, `CONTRACT.${key} 有重复项`)
  }
})

test('32 张物理表一张都不许少（删表 = 老库数据读不出来）', () => {
  const current = new Set(Object.keys(EXPECTED.tables))
  const missing = CONTRACT.tables.filter(t => !current.has(t))
  assert.deepEqual(missing, [], `以下表在契约里冻结过，但当前结构里已不存在：${missing.join('、')}`)
  // 顺带确认冻结时确实是 32 张：清单被人整体删空也能看出来
  assert.ok(CONTRACT.tables.length >= 32, `契约冻结的表少于 32 张（现在 ${CONTRACT.tables.length}）`)
})

test('15 个视图一个都不许少（AI / 撤销都按视图名读写）', () => {
  const current = new Set(Object.keys(EXPECTED.views))
  const missing = CONTRACT.views.filter(v => !current.has(v))
  assert.deepEqual(missing, [], `以下视图在契约里冻结过，但当前结构里已不存在：${missing.join('、')}`)
  assert.ok(CONTRACT.views.length >= 15, `契约冻结的视图少于 15 个（现在 ${CONTRACT.views.length}）`)
})

test('39 个中文列名一个都不许改（改列名 = 老库读不出数据）', () => {
  const current = new Set(currentChineseColumns())
  const missing = CONTRACT.chineseColumns.filter(c => !current.has(c))
  assert.deepEqual(missing, [], `以下中文列在契约里冻结过，但当前结构里已不存在：${missing.join('、')}`)
  // 每一项都必须是「表.列」且表在契约里，防止写成裸列名（裸列名永远匹配不上，等于没冻结）
  for (const item of CONTRACT.chineseColumns) {
    const [table, col] = item.split('.')
    assert.ok(table && col, `契约项 "${item}" 不是「表.列」形式`)
    assert.ok(CONTRACT.tables.includes(table), `契约项 "${item}" 的表不在 CONTRACT.tables 里`)
  }
})

test('7 个 MCP 工具名一个都不许少（改名 = 外部客户端的脚本静默失效）', () => {
  const registered = registeredToolNames()
  assert.ok(registered.length > 0, '没能从 mcp.server.js 里解析出任何 registerTool 调用（解析规则失效了？）')
  assert.equal(new Set(registered).size, registered.length, 'mcp.server.js 里注册了同名工具两次')
  const missing = CONTRACT.mcpTools.filter(t => !registered.includes(t))
  assert.deepEqual(missing, [], `以下工具名在契约里冻结过，但当前没有注册：${missing.join('、')}`)
  assert.ok(CONTRACT.mcpTools.length >= 7, `契约冻结的工具少于 7 个（现在 ${CONTRACT.mcpTools.length}）`)
})

test('备份包格式版本与实现一致（改版本号 = 用户手里的旧包直接读不了）', () => {
  assert.equal(CONTRACT.backup.bundle, BUNDLE_VERSION,
    'CONTRACT.backup.bundle 与 backupArchive.js 的 BUNDLE_VERSION 不一致')
  // manifest 不带版本号：字段布局由 verifyManifest 逐项兜住，行为断言在 backup-archive.test.js
})

// ==================== JSON 列结构版本登记（0.2.0 清单） ====================
//
// `packJson` 用 `JSON_VERSION[col] || 1` 打版本标记。新加一个 JSON 列忘了登记，版本静默
// 兜底成 1 —— 不报错、不崩溃、界面正常，等形状真变了才发现「读不出这是哪一代」。
// 这类缺口人工 review 看不出，只能机器对账。
//
// 真源两路，都不取自 JSON_VERSION 自身（否则清单少一项，测试同步少一项）：
//   1) ai_settings 的所有 *_json 列 —— 这组配置由 `packJson(next, col)` 用调用方给的
//      列名动态写入，静态扫描看不到，只能按列名后缀兜；
//   2) 源码里 `packJson(x, '字面量')` 的第二参数（含 undo_payload / proposal_payload
//      这类别名键）。
//
// 明确不在范围内的：`ai_messages.process_json` / `attachments_json`、
// `import_batches.created_json` 是**匿名 JSON**（读侧裸 JSON.parse、写侧裸 JSON.stringify，
// 从不打 __v），形状兼容由各自读代码兜；塞进 JSON_VERSION 不会改变任何行为，只会让
// 「登记了 = 安全」变成错觉。slotStore 的 doc 列走动态密钥，新增 object 形态列仍需人工登记。

test('ai_settings 的每个 *_json 列都登记了结构版本', () => {
  const jsonCols = Object.keys(EXPECTED.tables.ai_settings || {}).filter(c => c.endsWith('_json'))
  assert.ok(jsonCols.length >= 5, `ai_settings 只解析出 ${jsonCols.length} 个 *_json 列，快照口径可能变了`)
  const missing = jsonCols.filter(c => !Object.prototype.hasOwnProperty.call(JSON_VERSION, c))
  assert.deepEqual(missing, [],
    `这些 JSON 列没进 JSON_VERSION，版本会静默兜底成 1，形状变更时无法分辨新旧：${missing.join('、')}`)
})

test('源码里 packJson 的字面量版本键都登记了（别名键也要登记）', () => {
  const root = abs('student-backend')
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) }
      else if (e.name.endsWith('.js') && e.name !== 'app.bundle.js') files.push(p)
    }
  }
  walk(root)
  const used = new Set()
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8')
    // 只看同一行内的调用：现有调用都是一行写完，动态密钥（第二参数是变量）自然不会命中。
    for (const m of src.matchAll(/packJson\([^\n;]*,\s*'([^']+)'\s*\)/g)) used.add(m[1])
  }
  // 解析失效时不要静默通过：现有字面量键至少 6 个（class_info / payload / undo_payload / …）
  assert.ok(used.size >= 6, `只扫描到 ${used.size} 个字面量版本键，规则可能失效了`)
  const missing = [...used].filter(k => !Object.prototype.hasOwnProperty.call(JSON_VERSION, k))
  assert.deepEqual(missing, [], `packJson 用了未登记的版本键：${missing.join('、')}`)
})
