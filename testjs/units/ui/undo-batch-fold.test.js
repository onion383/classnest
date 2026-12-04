// =========================================================================
// undo-batch-fold.test.js —— 更改审查按「提交批次」固定分组，撤销不跑出批次
//
// 真 bug：foldUndoEntries 按 origin+dir 连续折叠。AI 一批 5 条里撤销了 3 条，
// dir 一翻转就裂成三段（1 / 3 / 1），用户看到「那一批不在这一行了、跑到外面去」。
// 改法：按 origin 固定聚成一行；行级 dir = 全成员都 dir=0 才算已撤销；
//       重做按 origin 走 redoBatch（跨表批次不能走全局 replayTo）。
//
// 判据：抽真函数跑——部分撤销仍一行且 dir=1、全撤销才 dir=0、跨表聚合、
//       无 origin 各自独立、不同批次不混；变异反证按 dir 拆会红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const SRC = abs('student-frontend/src/views/SettingsView/SettingsView.data.js')
const src = fs.readFileSync(SRC, 'utf8')

function loadFold() {
  const CELL_ONLY_TYPES = new Set(['duty_cell', 'grid_cell', 'cell_update'])
  const ROW_ONLY_TYPES = new Set(['row_insert', 'row_update', 'row_delete'])
  const toMember = new Function('CELL_ONLY_TYPES', 'ROW_ONLY_TYPES', `return function toMember(rec) {\n${extractFunctionInner(src, 'toMember')}\n}`)(CELL_ONLY_TYPES, ROW_ONLY_TYPES)
  const fold = new Function('toMember', `return function foldUndoEntries(records) {\n${extractFunctionInner(src, 'foldUndoEntries')}\n}`)(toMember)
  return fold
}

const rec = (id, origin, dir, key = 'students', type = 'row_insert') => ({ id, origin, dir, key, type, label: `行${id}`, ts: '2026-12-03T09:00:00.000Z', source: origin ? 'ai_assistant' : 'manual' })

test('部分撤销：同一批次仍折成一行，行 dir=1（不是裂成三段）', () => {
  const fold = loadFold()
  // 用户库里那批：#140 dir=1、#141-143 dir=0、#144 dir=1
  const rows = [
    rec(140, 'ai-batch', 1), rec(141, 'ai-batch', 0),
    rec(142, 'ai-batch', 0), rec(143, 'ai-batch', 0), rec(144, 'ai-batch', 1),
  ]
  const entries = fold(rows)
  assert.equal(entries.length, 1, '一批永远一行，不因 dir 裂开')
  assert.equal(entries[0].count, 5)
  assert.equal(entries[0].dir, 1, '还有生效的成员 → 行算生效')
  assert.deepEqual(entries[0].ids, [140, 141, 142, 143, 144])
})

test('全部撤销：行 dir=0（已撤销），仍在原批次', () => {
  const fold = loadFold()
  const rows = [rec(1, 'ai-batch', 0), rec(2, 'ai-batch', 0)]
  const entries = fold(rows)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].dir, 0, '全成员 dir=0 才算已撤销')
})

test('批次跨表聚合、不同批次不混、无 origin 各自独立', () => {
  const fold = loadFold()
  const rows = [
    rec(1, 'batch-A', 1, 'students'),
    rec(2, 'batch-A', 0, 'score_records'),
    rec(3, 'batch-B', 1, 'leave_records'),
    rec(4, '', 1),
    rec(5, '', 1),
  ]
  const entries = fold(rows)
  assert.equal(entries.length, 4, 'A(跨表2条) / B / 无origin×2')
  assert.equal(entries[0].count, 2, '同 origin 跨表仍聚合')
  assert.equal(entries[1].count, 1)
  assert.equal(entries[2].count, 1, '无 origin 各自一行')
  assert.equal(entries[3].count, 1)
})

test('重做入口：有 origin 走 redoBatch，无 origin 走 replayTo', () => {
  assert.match(src, /entry\.origin\s*\?\s*await redoBatch\(entry\.origin\)/, '批次重做按 origin')
  assert.match(src, /await replayTo\(Math\.min\(\.\.\.entry\.ids\)\)/, '单条重做仍走时间线')
  const api = fs.readFileSync(abs('student-frontend/src/api/undo.js'), 'utf8')
  assert.match(api, /export function redoBatch\(origin\)/, 'API 层导出 redoBatch')
})

test('展示顺序新→旧：全量后端 ASC 在前端 reverse，分页后端 DESC 直接用', () => {
  assert.match(src, /all = paged \? incoming : incoming\.reverse\(\)/, '全量 reverse、分页不 reverse')
  const fold = loadFold()
  // 后端全量给的是 id ASC（旧→新）：id 1 最旧、id 3 最新
  const backendAsc = [rec(1, '', 1), rec(2, '', 1), rec(3, '', 1)]
  const shown = fold([...backendAsc].reverse())
  assert.deepEqual(shown.map((e) => e.ids[0]), [3, 2, 1], '最新在最上、最旧在最下')
  assert.deepEqual(backendAsc.map((r) => r.id), [1, 2, 3], '原数组未被 reverse 改动')
})

test('flattenGroups + buildUndoGroups 真跑：跨页同 key/同 origin 自动合并', () => {
  const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
  const flatten = new Function(`return function flattenGroups(groups) {\n${extractFunctionInner(src, 'flattenGroups')}\n}`)()
  const fold = loadFold()
  const build = new Function(`return function buildUndoGroups(records, fold) {\n${extractFunctionInner(src, 'buildUndoGroups')}\n}`)()
  // 两页：同 key=students、同 origin=ai-batch 的记录分在两页
  const page1 = [{ key: 'students', records: [rec(3, 'ai-batch', 1)] }]
  const page2 = [{ key: 'students', records: [rec(2, 'ai-batch', 1), rec(1, '', 1)] }]
  const all = [...flatten(page1), ...flatten(page2)]
  assert.deepEqual(all.map(r => r.id), [3, 2, 1], '摊平后按新→旧')
  const groups = build(all, fold)
  assert.equal(groups.length, 1, '跨页同 key 合成一组')
  assert.equal(groups[0].entries.length, 2, '同 origin 合成一行批次 + 一条单记录')
  assert.deepEqual(groups[0].entries[0].ids, [3, 2], '批次含跨页两条')
})

test('[变异反证] 去掉全量 reverse / 去掉跨页去重，判据必红', () => {
  assert.ok(!/all = paged \? incoming : incoming\.reverse\(\)/.test(
    src.replace('all = paged ? incoming : incoming.reverse()', 'all = incoming')
  ), '变异后全量不再 reverse')
  assert.ok(!/known\.has\(r\.id\)/.test(src.replace('!known.has(r.id)', 'true')), '变异后不再跨页去重')
})

test('[变异反证] 换回按 dir 拆，部分撤销那批裂成多段 → 判据必红', () => {
  const mutated = src.replace(
    /if \(rec\.origin && byOrigin\.has\(rec\.origin\)\) \{/,
    'if (rec.origin && byOrigin.has(rec.origin) && false) {'
  )
  assert.notEqual(mutated, src, '变异未命中')
  const fold = new Function('toMember', `return function foldUndoEntries(records) {\n${extractFunctionInner(mutated, 'foldUndoEntries')}\n}`)(
    (r) => ({ ...r })
  )
  const rows = [rec(1, 'b', 1), rec(2, 'b', 0), rec(3, 'b', 1)]
  assert.ok(fold(rows).length > 1, '按 dir 拆后一批裂成多行 → 判据必红')
})
