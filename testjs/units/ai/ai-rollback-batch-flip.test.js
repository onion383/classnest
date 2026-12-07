// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-rollback-batch-flip.test.js —— 消息「回退」三处路径统一走批量撤销接口
//
// 回退、撤销回退、重做回退原先逐条 undoById/redoById：AI 批量工具一次写一堆、
// 其中一条已被手动撤销时，逐条 await 撞「该条已无可撤销」400 当场中断 → 半撤。
// 改法：三处统一 batchFlip(ids, mode)，后端跳过已撤/失效、其余同一 SAVEPOINT。
//
// 判据：三处都调 batchFlip（不是 undoById/redoById）、mode 正确；
//       snap.undoIds 只记实际翻转成功的 id；有跳过项时弹提示；
//       变异反证：把任一处换回逐条 undoById → 判据必须红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const AI_CHAT = abs('student-frontend/src/composables/ai/aiChat.js')
const API_UNDO = abs('student-frontend/src/api/undo.js')
const VIEW = abs('student-frontend/src/views/AiAssistant.vue')

const chat = fs.readFileSync(AI_CHAT, 'utf8')
const api = fs.readFileSync(API_UNDO, 'utf8')
const view = fs.readFileSync(VIEW, 'utf8')

function fnBody(name) {
  const at = chat.indexOf(`async ${name}(`)
  assert.ok(at >= 0, `${name} 要存在`)
  const open = chat.indexOf('{', at)
  let depth = 0
  for (let i = open; i < chat.length; i++) {
    if (chat[i] === '{') depth++
    else if (chat[i] === '}') { depth--; if (depth === 0) return chat.slice(open, i + 1) }
  }
  throw new Error(`${name} 未闭合`)
}

test('回退三处都走 batchFlip，mode 分别为 undo / redo / undo', () => {
  const rb = fnBody('rollbackFrom')
  const ul = fnBody('undoRollback')
  const rl = fnBody('redoRollback')
  assert.match(rb, /batchFlip\(allUndoIds,\s*'undo'\)/, '回退 → 批量 undo')
  assert.match(ul, /batchFlip\(snap\.undoIds,\s*'redo'\)/, '撤销回退 → 批量 redo')
  assert.match(rl, /batchFlip\(snap\.undoIds,\s*'undo'\)/, '重做回退 → 批量 undo')
  // 三处都不该再逐条调用旧接口
  for (const [name, body] of [['rollbackFrom', rb], ['undoRollback', ul], ['redoRollback', rl]]) {
    assert.ok(!body.includes('undoById(') && !body.includes('redoById('), `${name} 不该再逐条调用`)
  }
})

test('snap.undoIds 只记实际翻转成功的 id（跳过的不能进后悔药）', () => {
  const rb = fnBody('rollbackFrom')
  assert.match(rb, /snap\.undoIds\s*=\s*\(data\.flipped\s*\|\|\s*\[\]\)\.map/, '回退只记 flipped')
  assert.match(fnBody('undoRollback'), /snap\.undoIds\s*=\s*\(data\.flipped/, '撤销回退只记 flipped')
  assert.match(fnBody('redoRollback'), /snap\.undoIds\s*=\s*\(data\.flipped/, '重做回退只记 flipped')
})

test('有跳过项时弹窗告知；无跳过不打扰', () => {
  assert.match(chat, /function collectRollbackResult\(ctx, action, flipped, skipped\)/, '整理跳过结果的 helper 要存在')
  assert.match(chat, /if \(!list\.length\) return/, '无跳过项直接返回（不弹窗）')
  assert.match(chat, /ctx\.rollbackResult\.value\s*=\s*\{/, '有跳过项写入弹窗状态')
  assert.match(view, /rollbackResult/, '视图消费弹窗状态')
  assert.match(view, /rollbackResultMessage/, '弹窗正文 computed 接线')
})

test('API 层提供 batchFlip 到 /api/undo/batch-flip', () => {
  assert.match(api, /export function batchFlip\(ids, mode = 'undo'\)/, '导出 batchFlip')
  assert.match(api, /axios\.post\('\/api\/undo\/batch-flip', \{ ids, mode \}\)/, 'POST 到批量端点')
})

test('collectRollbackResult 真跑：无跳过不弹、有跳过写入对话框状态', () => {
  const body = chat.slice(chat.indexOf('{', chat.indexOf('function collectRollbackResult(')) + 1)
  let depth = 1, end = 0
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth++
    else if (body[i] === '}' && --depth === 0) { end = i; break }
  }
  const run = new Function('ctx', 'action', 'flipped', 'skipped', body.slice(0, end))
  const ctx = { rollbackResult: { value: null } }
  run(ctx, 'undo', ['a', 'b'], [])
  assert.strictEqual(ctx.rollbackResult.value, null, '无跳过项不该弹窗')
  run(ctx, 'undo', ['a'], ['string-skip', { label: '', reason: '' }])
  assert.strictEqual(ctx.rollbackResult.value.action, 'undo')
  assert.strictEqual(ctx.rollbackResult.value.undone, 1)
  assert.deepStrictEqual(ctx.rollbackResult.value.skipped, [
    { label: 'string-skip', reason: '这类改动无法自动还原' },
    { label: '（未命名改动）', reason: '无法还原' },
  ])
})

test('[变异反证] 把回退换回逐条 undoById，判据必须红', () => {
  const mutated = chat.replace("await batchFlip(allUndoIds, 'undo')", "await Promise.all(allUndoIds.map((id) => undoById(id)))")
  assert.notEqual(mutated, chat, '变异未命中')
  const at = mutated.indexOf('async rollbackFrom(')
  const open = mutated.indexOf('{', at)
  let depth = 0
  let body = ''
  for (let i = open; i < mutated.length; i++) {
    if (mutated[i] === '{') depth++
    else if (mutated[i] === '}') { depth--; if (depth === 0) { body = mutated.slice(open, i + 1); break } }
  }
  assert.ok(body.includes('undoById('), '变异后确实回到逐条')
  assert.ok(!/batchFlip\(allUndoIds/.test(body), '变异后不再批量 → 「回退走批量」断言必红')
})
