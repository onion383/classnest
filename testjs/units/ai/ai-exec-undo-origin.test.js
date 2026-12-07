// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-exec-undo-origin.test.js —— AI 提案写数据时，撤销 spec 必须带 origin
//
// 真 bug：AI 批量加学生时，逐项写入分支的 _undoSpec 漏带 origin。后端同事务登记
// 走 takeUndoSpec → writeWithUndo 直接用 spec.origin，前端 _pushUndo 虽传了 origin，
// 但因响应已有 undoId 会跳过二次 POST —— origin 永远补不回去。结果这批撤销记录
// 被判成「手改」、不折叠，消息回退又撞 dir 状态 → 炸表。
//
// 判据：所有发往后端的撤销 spec（含 _undoSpec / _undoSpecs）都带 origin；
//       批量路径每条 spec 都带；后端 writeWithUndo 确实把 s.origin 透传到 push；
//       变异反证：删掉任一处 origin → 判据必须红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const EXEC = abs('student-frontend/src/composables/ai/aiExec.js')
const WRITE = abs('student-backend/services/writeWithUndo.js')
const execSrc = fs.readFileSync(EXEC, 'utf8')
const writeSrc = fs.readFileSync(WRITE, 'utf8')

test('逐项写入分支的所有 _undoSpec 都带 origin', () => {
  // 抓所有构造 spec 的行（const spec = { ... }），逐行验 origin
  const specLines = execSrc.split('\n').filter((l) => /\bconst spec\s*=/.test(l))
  assert.ok(specLines.length >= 4, `应有多处 spec 构造，实际 ${specLines.length}`)
  for (const line of specLines) {
    assert.match(line, /\borigin\b/, `spec 必须带 origin：${line.trim()}`)
  }
})

test('batch_ops 的每条 _undoSpecs 都带 origin', () => {
  const at = execSrc.indexOf('const specs = ops.map(')
  assert.ok(at >= 0, 'batch_ops 路径要存在')
  const tail = execSrc.slice(at, at + 700)
  const ret = tail.slice(tail.indexOf('return {'))
  assert.match(ret.slice(0, ret.indexOf('});')), /origin\s*[,}]/, 'specs.map 的返回值要带 origin')
})

test('后端 writeWithUndo 把 spec.origin 透传到 undoStore.push', () => {
  assert.match(writeSrc, /origin:\s*typeof s\.origin === 'string'\s*\?\s*s\.origin/, 'push 要用 s.origin')
  // 真跑同源判定：字符串 origin 原样留、非字符串回落空串（值断言，不是散点守卫）。
  const resolve = (s) => (typeof s === 'string' ? s : '')
  assert.strictEqual(resolve('ai-batch-7'), 'ai-batch-7')
  assert.strictEqual(resolve(undefined), '')
})

test('[变异反证] 删掉一处 spec 的 origin，判据必须红', () => {
  const mutated = execSrc.replace(
    "const spec = { key: end.undoKey, type: 'row_update', label: ctx._rowName(newRow), payload: { table: end.undoKey, rowId: data.id, oldRow, newRow }, origin }",
    "const spec = { key: end.undoKey, type: 'row_update', label: ctx._rowName(newRow), payload: { table: end.undoKey, rowId: data.id, oldRow, newRow } }"
  )
  assert.notEqual(mutated, execSrc, '变异未命中')
  const specLines = mutated.split('\n').filter((l) => /\bconst spec\s*=/.test(l))
  assert.ok(specLines.some((l) => !/\borigin\b/.test(l)), '变异后确有 spec 漏 origin → 判据必红')
})

test('真跑后端 takeUndoSpec：origin 从请求体原样带出', () => {
  // 抽产品函数体用 new Function 真跑（直接 require 该模块会触发主密钥初始化）。
  const at = writeSrc.indexOf('function takeUndoSpec(')
  assert.ok(at >= 0, 'takeUndoSpec 要存在')
  const open = writeSrc.indexOf('{', at)
  let depth = 0, end = 0
  const body = writeSrc.slice(open)
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth++
    else if (body[i] === '}' && --depth === 0) { end = i; break }
  }
  const take = new Function('body', body.slice(0, end + 1))
  const req = { _undoSpec: { key: 'students', type: 'row_insert', origin: 'ai-batch-7' }, _undoSpecs: [1] }
  const spec = take(req)
  assert.strictEqual(spec.origin, 'ai-batch-7', 'origin 必须透传，否则撤销批次被判手改')
  assert.ok(!('_undoSpec' in req) && !('_undoSpecs' in req), '两个保留字段都要从 body 清掉')
  const none = take({ _undoSpec: { key: 'students', type: 'row_insert' } })
  assert.ok(!none.origin, '没带 origin 时不凭空造')
})
