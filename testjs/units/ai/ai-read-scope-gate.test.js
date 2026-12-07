// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-read-scope-gate.test.js —— AI 读权限闸门覆盖派生读工具（1-6 / #38）
//
// 原缺陷：读闸门只在 query.js 内部与 describe_table 各自做；delete_impact /
// show_record / propose_* 等工具读库并把真实姓名/id 存在性回给模型时完全没闸门
// —— 老师设了「完全禁止」仍被读走。
// 修法：dispatchTool 顶部统一 readableBlockedError，读类/派生读工具派发前一律
// 查 closed_tables；impact.js 入口自带一份（防御深度）。
// =========================================================================
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-read-gate-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'read-gate-test-key'
process.env.DATA_DIR = DATA_DIR
process.on('exit', () => { try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* ignore */ } })

const { makeReadScope } = require(abs('student-backend/services/aiReadScope'))

// ————————————————————————— ① 行为层（读闸门纯函数） —————————————————————————

test('读闸门：closed 的表不可读，其余表可读', () => {
  const rs = makeReadScope({ readClosed: () => ['students'] })
  assert.equal(rs.isTableReadable('students'), false)
  assert.equal(rs.isTableReadable('score_records'), true, '未被关闭的表仍可读')
  assert.match(rs.closedError('students').error, /关闭/)
})

// ————————————————————————— ② 接线层：统一分发闸门 —————————————————————————

function dispatchSrc() {
  return read('student-backend/routes/ai/ai.tools/tools.js')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
}

test('dispatchTool 在派发前调用统一读闸门', () => {
  const src = dispatchSrc()
  const d = src.slice(src.indexOf('async function dispatchTool'))
  const gateCall = d.indexOf('readableBlockedError(name, args)')
  const switchAt = d.indexOf('switch (name)')
  assert.ok(gateCall > 0 && switchAt > 0 && gateCall < switchAt,
    '读闸门必须在 switch 派发之前')
})

test('读闸门映射覆盖过去漏掉的派生读工具与提案类工具', () => {
  const src = dispatchSrc()
  const map = src.slice(src.indexOf('const READ_TOOL_TABLE_REFS'), src.indexOf('function readableBlockedError'))
  for (const tool of ['delete_impact', 'show_record']) {
    assert.match(map, new RegExp(`\\b${tool}\\s*:`), `${tool} 未在读闸门映射中`)
  }
  // 提案类复用写映射（完全禁止的表既不能读也不能写）
  assert.match(map, /\.\.\.WRITE_TOOL_TABLE_REFS/, '提案类工具未纳入读闸门')
  // query/describe_table 自带闸门，不能被统一闸门重复挡（返回契约不同）
  assert.doesNotMatch(map, /\bquery\s*:/, 'query 自带闸门，重复挡会改坏返回契约')
  assert.doesNotMatch(map, /\bdescribe_table\s*:/, 'describe_table 自带闸门')
})

test('delete_impact 执行器入口自带读闸门（防御深度）', () => {
  const src = read('student-backend/routes/ai/ai.tools/tools.executors/executors.impact.js')
  assert.match(src, /readScope/, 'impact 执行器未接 readScope')
  const fn = src.slice(src.indexOf('function runDeleteImpact'))
  assert.match(fn, /isTableReadable/, 'runDeleteImpact 入口没检查表可读性')
})

test('proposal 执行器接了 readScope（提案生成前的派生读受约束）', () => {
  const src = read('student-backend/routes/ai/ai.tools/tools.executors/executors.proposal.js')
  assert.match(src, /readScope/, 'proposal 执行器未接 readScope')
})

// ————————————————————————— ③ 变异反证 —————————————————————————

test('变异反证：抹掉分发闸门后，接线判据必须失败', () => {
  const src = dispatchSrc()
  const mutated = src.replace('const readErr = readableBlockedError(name, args);', 'const readErr = /*MUTATED*/ null;')
  assert.ok(mutated !== src, '变异没匹配到分发闸门调用')
  const d = mutated.slice(mutated.indexOf('async function dispatchTool'))
  assert.ok(!/readableBlockedError\(name, args\)[\s\S]*?if \(readErr\)/.test(d.slice(0, d.indexOf('switch (name)'))),
    '分发闸门抹掉后判据仍判 PASS —— 假绿')
})

test('V9-I-17 真回放：关掉的引用表/座位/值日不再被 delete_impact 派生读', () => {
  const Module = require('node:module')
  const realLoad = Module._load
  const IMPACT = 'student-backend/routes/ai/ai.tools/tools.executors/executors.impact.js'
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')

  // stub 依赖：students 有一行，所有引用表都假装有 1 条真实姓名样本。
  // 闸门是否生效，就看被关的那几张表会不会出现在 refs 里。
  const aiStoreStub = {
    findRow: (table, id) => (table === 'students' ? { id, 姓名: '张三' } : null),
    countReferences: () => 1,
    sampleReferences: () => [{ id: 9, 姓名: '样本姓名' }],
    readSeatDoc: () => ({ seats: [[1]] }),
    readDutyDoc: () => ({ cells: { monday: ['张三'] } }),
  }
  function withStubs(closed, fn) {
    Module._load = function (request, parent, isMain) {
      if (/(^|\/)aiStore(\.js)?$/.test(request)) return aiStoreStub
      if (/(^|\/)aiReadScope(\.js)?$/.test(request)) {
        return { readScope: makeReadScope({ readClosed: () => closed }) }
      }
      return realLoad.call(this, request, parent, isMain)
    }
    try { return fn() } finally { Module._load = realLoad }
  }

  const closed = ['score_records', 'seat_layout', 'duty_layout']
  // 正常版：删掉的 3 张表不出现，其余 3 张引用表照常返回
  const normal = withStubs(closed, () => loadMutated(IMPACT,
    (s) => s.replace('function impactOfRow', '/* normal */\nfunction impactOfRow')))
  const normalTables = normal.runDeleteImpact({ table: 'students', id: 1 }).items[0].refs.map((r) => r.table)
  for (const t of closed) assert.ok(!normalTables.includes(t), `被关的 ${t} 不该被派生读`)
  for (const t of ['group_members', 'cadre_members', 'leave_records']) {
    assert.ok(normalTables.includes(t), `未关的 ${t} 应照常返回`)
  }

  // 变异版：抹掉全部 3 处闸门 → 被关的表必须重新出现，否则反证是假绿
  const mutated = withStubs(closed, () => loadMutated(IMPACT, (s) => s
    .replace('if (!readScope.isTableReadable(r.table)) continue;', '')
    .replace("if (readScope.isTableReadable('seat_layout')) {", '{')
    .replace("if (name && readScope.isTableReadable('duty_layout')) {", 'if (name) {')))
  const mutatedTables = mutated.runDeleteImpact({ table: 'students', id: 1 }).items[0].refs.map((r) => r.table)
  for (const t of closed) assert.ok(mutatedTables.includes(t), `变异后 ${t} 应重新出现，否则守卫是假绿`)
})

test('真回放反证：真编译变异后的 tools.js，读闸门必须真的失效', async () => {
  // V10-U02-01/03：上面那条只是源码串副本上跑正则（静态旁证）。这里用
  // loadMutated 真编译变异模块、stub aiConfigStore 的 closed_tables，真调 runTool，
  // 断言「闸门被抹掉后 students 表真的可读」——判据必须红才算反证成立。
  const Module = require('node:module')
  const realLoad = Module._load
  function withClosed(fn) {
    Module._load = function (request, parent, isMain) {
      if (/(^|\/)aiConfigStore(\.js)?$/.test(request)) {
        return {
          readPrivacy: () => ({ closed_tables: ['students'], readonly_tables: [] }),
          readMcpPrivacy: () => ({ closed_tables: [], readonly_tables: [] }),
          LOG_DEFAULTS: { keep: 200, sources: ['ai', 'mcp'] },
        }
      }
      return realLoad.call(this, request, parent, isMain)
    }
    try { return fn() } finally { Module._load = realLoad }
  }

  const TOOLS = 'student-backend/routes/ai/ai.tools/tools.js'
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  // 变异版：闸门调用被抹掉（loadMutated 要求 transform 真改到源码，否则直接抛）
  const blocked = withClosed(() => loadMutated(TOOLS, (s) => s.replace(
    'const readErr = readableBlockedError(name, args);',
    'const readErr = /*MUTATED*/ null;'
  )))
  // 变异后闸门被抹掉：派发会继续往下走。真调 runTool 看是否不再返回闸门错误。
  const out = await blocked.runTool('delete_impact', { table: 'students' }, { slug: 'x' })
  assert.ok(out && out.result, 'runTool 应返回结果')
  assert.ok(!/设置中关闭/.test(String(out.result.error || '')),
    '闸门被抹掉后仍返回「设置中关闭」→ 真回放没生效，变异反证是假绿')
})
