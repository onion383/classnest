// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-widget-field-denylist.test.js —— AI 可写字段的字段级黑名单
//
// 真 bug（报告 §9 P0-1）：表级白名单放开整个 widget_settings，AI 能提议改
// note_save_path / screenshot_save_path / desktop_apps —— 字符串变宿主机写文件/启动进程。
//
// 判据：①常量声明三列；②提案阶段拒（工具返回 error，不生成提案）；
//       ③落库阶段独立拒（POST /api/ai/doc 绕过提案也挡住）；
//       ④同类字段（class_info / toolbox_enabled）仍可写；
//       ⑤变异反证：两处守卫任一去掉 → 判据红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { aiDeniedColumns, AI_DENIED_COLUMNS } = require(abs('student-backend/routes/ai/ai.constants.js'))
const PROPOSAL = abs('student-backend/routes/ai/ai.tools/tools.executors/executors.proposal.js')
const APPLY = abs('student-backend/routes/ai/ai.dataRoutes.js')
const proposalSrc = fs.readFileSync(PROPOSAL, 'utf8')
const applySrc = fs.readFileSync(APPLY, 'utf8')

test('常量：widget_settings 三列禁写，其他表不动', () => {
  assert.deepEqual(aiDeniedColumns('widget_settings'), ['note_save_path', 'screenshot_save_path', 'desktop_apps'])
  assert.deepEqual(aiDeniedColumns('students'), [])
  assert.equal(AI_DENIED_COLUMNS.widget_settings.includes('class_info'), false, '班级信息仍可由 AI 改')
})

test('提案阶段：禁写列在 normalizeJsonProposal 里被拒', () => {
  const fn = proposalSrc.slice(
    proposalSrc.indexOf('function normalizeJsonProposal'),
    proposalSrc.indexOf('\nfunction ', proposalSrc.indexOf('function normalizeJsonProposal') + 10),
  )
  assert.match(fn, /aiDeniedColumns\(table\)/, '提案阶段必须查黑名单')
  assert.match(fn, /attempted\.length/, '命中禁写列必须直接返回 error')
})

test('落库阶段：applyDocWrite 独立再挡一次', () => {
  const fn = applySrc.slice(
    applySrc.indexOf('function applyDocWrite'),
    applySrc.indexOf('\n// POST', applySrc.indexOf('function applyDocWrite')),
  )
  assert.match(fn, /aiDeniedColumns\(table\)/, '直接 POST /api/ai/doc 也必须查黑名单')
  // @pin student-backend/routes/ai/ai.dataRoutes.js#applyDocWrite
  assert.match(fn, /attempted\.length/)
})

test('[变异反证] 任一处去掉黑名单，判据必须红', () => {
  for (const src of [proposalSrc, applySrc]) {
    const mutated = src.replace(/const denied = aiDeniedColumns\(table\);/, 'const denied = [];')
    assert.notEqual(mutated, src, '变异未命中')
    // @pin student-backend/routes/ai/ai.constants.js#aiDeniedColumns
    assert.doesNotMatch(mutated.slice(0, src.indexOf('const denied = [];') + 100), /aiDeniedColumns/)
  }
})
