// =========================================================================
// etag-check.test.js —— ETag 再验证探针判据（V11-J-03）
//
// 判据本体是纯函数，直接喂假数据真跑；探针源码只做接线旁证。
// 变异反证针对旧写法 `times[1] >= 0`：喂旧写法会放过的坏样本，新判据必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { evaluate } = require('../../tools/etag-check.cjs')

function sample() {
  return {
    a: { times: [120, 0] },
    b: { times: [80] },
    hitsAfterA: [{ ifNoneMatch: '', matched: false }],
    hits: [{ ifNoneMatch: '"abc-1"', matched: true }],
    fatal: null,
  }
}

test('全绿样本必须 7/7', () => {
  const r = evaluate(sample())
  assert.equal(r.total, 7)
  assert.equal(r.pass, 7)
  assert.equal(r.allPass, true)
})

test('变异反证 M1：times[1] 是字符串，旧 >=0 恒真写法放过，新判据必红', () => {
  const s = sample()
  s.a.times = [120, '0']
  // 旧写法的判据确实会放过这个坏样本（不是构造一个本来就红的用例）
  assert.equal(!!(s.a && s.a.times[0] > 0 && s.a.times[1] >= 0), true)
  const r = evaluate(s)
  assert.equal(r.allPass, false)
  assert.equal(r.checks[1].ok, false)
})

test('变异反证 M2：多填一次加载耗时也必须红', () => {
  const s = sample()
  s.a.times = [120, 0, 30]
  const r = evaluate(s)
  assert.equal(r.allPass, false)
  assert.equal(r.checks[1].ok, false)
})

test('变异反证 M3：主流程抛异常必须在读数之上单独计失败', () => {
  const s = sample()
  s.fatal = new Error('页面加载失败')
  const r = evaluate(s)
  assert.equal(r.allPass, false)
  assert.equal(r.checks[0].ok, false)
})

test('变异反证 M4：ETag 未命中 304 必须红', () => {
  const s = sample()
  s.hits[0].matched = false
  const r = evaluate(s)
  assert.equal(r.allPass, false)
  assert.equal(r.checks[5].ok, false)
})
