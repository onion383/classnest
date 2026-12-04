// V11.2-05 —— 快照还原的并发守卫必须回 400 业务文案，不是 500 通用文案
//
// 原缺陷：apply-batch 路由内 11 处业务校验已改 clientError，唯独快照还原的
// 「扫描子进程未确认停止」守卫仍抛普通 Error → sendError 当 500 处理，
// lockResult.reason 只进日志，用户看到「服务器内部错误」。
// 判据：抽出守卫分支真跑，断言抛出的是 status=400 且含 reason；变异反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const SRC = read('student-backend/routes/ai/ai.dataRoutes.js')
const { clientError } = require('../../../student-backend/utils/sendError')

// 从源码里抽出守卫那段（lockResult 判定）真跑，注入真的 clientError
function runGuard(source, reason) {
  const m = source.match(/if \(lockResult && lockResult\.ok === false\) \{\s*([\s\S]*?)\n\s*\}/)
  assert.ok(m, '找不到并发守卫分支')
  const body = m[1]
  const fn = new Function('lockResult', 'clientError', body)
  return () => fn({ ok: false, reason }, clientError)
}

test('V11.2-05 真跑：并发守卫抛 400 且 reason 随响应回前端', () => {
  // @pin student-backend/routes/ai/ai.dataRoutes.js#lockResult
  const guard = runGuard(SRC, 'worker-timeout')
  assert.throws(guard, (e) => e.status === 400 && /worker-timeout/.test(e.message)
    && /扫描子进程未确认停止/.test(e.message))
})

test('V11.2-05 变异反证：改回普通 Error → 状态不是 400（被 500 吞没）', () => {
  const broken = SRC.replace(
    'throw clientError(`扫描子进程未确认停止，还原已中止（${lockResult.reason || \'无回执\'}）`);',
    'throw new Error(`扫描子进程未确认停止，还原已中止（${lockResult.reason || \'无回执\'}）`);'
  )
  assert.notEqual(broken, SRC, '变异锚点没命中')
  const guard = runGuard(broken, 'worker-timeout')
  assert.throws(guard, (e) => e.status !== 400 && /worker-timeout/.test(e.message),
    '变异后错误不带 status=400 → sendError 会当 500 处理（判据真跑抓到）')
})
