// =========================================================================
// ai-rollback-busy.test.js —— 回退会话期间忙碌锁（3-3 / #40）
//
// 原缺陷：rollbackFrom 是 async（多个 await），但入口只检查 busy 没置 busy=true，
// 回退期间用户能再发消息/再点回退 → 并发操作同一批 undoIds，重复撤回/乱序。
// 修法：入口置 busy=true，finally 统一释放（异常路径也释放）。
//
// 判据：抽产品函数真跑，在 await 里面观察 busy；入口置位 / finally 释放各做变异反证。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const SRC = abs('student-frontend/src/composables/ai/aiChat.js')

function loadRollback(src = fs.readFileSync(SRC, 'utf8'), batchResult = { data: { ok: true, flipped: [{ id: 'u1' }], skipped: [] } }) {
  const calls = { undo: [], busyDuringUndo: [], notes: [], errors: [], loads: 0 }
  const busy = { value: false }
  const list = [
    { role: 'user', content: '原来的问题', _id: 1 },
    {
      role: 'assistant', content: '回答', _id: 2,
      proposal: { kind: 'row_write', executed: true, undoIds: ['u1'] },
    },
  ]
  const ctx = {
    busy,
    messages: { value: list },
    input: { value: '' },
    conversationId: { value: 'c1' },
    rollbackSnapshot: { value: null },
    rollbackUndone: { value: false },
    rollbackResult: { value: null },
    composer: { value: null },
    isRollbackable: () => true,
    _isAutoMessage: () => false,
    _buildProc: () => ({}),
    _setFrontSetting: () => {},
    scrollBottom: () => {},
    loadConversationList: async () => { calls.loads += 1 },
  }
  const deps = {
    ctx,
    useNotification: () => ({ success: (m) => calls.notes.push(m), error: () => {} }),
    useThemeStore: () => ({}),
    batchFlip: async (ids, mode) => {
      calls.undo.push(...ids)
      calls.busyDuringUndo.push(busy.value) // 在 await 里观察锁有没有占住
      return batchResult
    },
    collectRollbackResult: () => {},
    axios: { post: async () => ({}) },
    nextTick: (fn) => fn(),
    reportError: (e, c) => calls.errors.push(c),
  }
  const run = new Function(...Object.keys(deps),
    `return async function rollbackFrom(i) {\n${extractFunctionInner(src, 'rollbackFrom')}\n};`)(...Object.values(deps))
  return { run, calls, busy, list }
}

test('[行为] 回退期间占住 busy，撤回完再释放', async () => {
  const g = loadRollback()
  await g.run(1)
  assert.deepEqual(g.calls.undo, ['u1'], '已执行的提案要真的撤回')
  assert.deepEqual(g.calls.busyDuringUndo, [true], 'await 撤回时 busy 必须是 true，否则用户能并发再点')
  assert.equal(g.busy.value, false, '回退结束后必须释放')
  assert.equal(g.calls.notes.length, 1, '要给用户成功提示')
  assert.equal(g.calls.loads, 1, '回退后照常刷新会话列表')
})

test('[行为] 撤回失败走异常路径也不留死 busy', async () => {
  const g = loadRollback(fs.readFileSync(SRC, 'utf8'), { data: { ok: false, error: '撤销服务不可用' } })
  await g.run(1)
  assert.equal(g.calls.errors.length, 1, '失败要上报')
  assert.equal(g.busy.value, false, 'catch 之后 finally 仍要释放，不能把界面永久锁死')
})

test('[变异反证] 去掉入口置位 / 去掉 finally 释放，行为判据必须红', async () => {
  const norm = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n')
  const noSet = norm.replace('ctx.busy.value = true', 'void 0')
  const noRelease = norm.replace('      } finally {\n        ctx.busy.value = false\n      }', '      } finally { /* 不释放 */ }')
  assert.notEqual(noSet, norm, '变异未匹配：入口置位写法变了')
  assert.notEqual(noRelease, norm, '变异未匹配：finally 释放写法变了')

  const a = loadRollback(noSet)
  await a.run(1)
  assert.deepEqual(a.calls.busyDuringUndo, [false], '入口不置位 → 并发窗口回来了，判据必须抓到')

  const b = loadRollback(noRelease)
  await b.run(1)
  assert.equal(b.busy.value, true, 'finally 不释放 → 界面永久锁死，判据必须抓到')
})
