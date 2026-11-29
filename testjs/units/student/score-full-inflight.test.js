// V10-U02-01：本文件的源码串副本变异是**静态旁证**，不是真模块回放；真回放范式见 ai-read-scope-gate.test.js（loadMutated + 依赖 stub + 真调函数）。
// // 行为归属：三处触发同一 mode 是否真合并为一次请求，由 testjs/probe/ 的性能探针覆盖；本文件钉在途表的接线与变异反证。
// =========================================================================
// score-full-inflight.test.js —— 加分统计全量拉取的「在途单飞」
//
// 原缺陷：loadFullOf 没有在途去重，fullLoaded 只在响应回来后才置 true。
// 跨页定位(_applyRowFocus) / 切加分对象(watch scoreMode) / 切统计页签(watch activeTab)
// 三处可能在同一轮里对同一 mode 各发一次整表请求。
//
// 判据（源码文本事实 + 变异反证）：
//   ① 有按 mode 的在途表 fullInFlight，且 loadFullOf 入口先查 fullLoaded、再查在途表；
//   ② finally 里清在途槽（失败可重试）；resetPaging 里也清（新数据周期不复用旧 Promise）；
//   ③ 变异反证：抹掉在途表的判断 → 判据 ① 必须失败。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const SRC = 'student-frontend/src/views/ScoreManagement.vue'
const src = () => fs.readFileSync(abs(SRC), 'utf8')

const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
function bodyOf(source, marker) {
  const m = /^(?:async\s+)?function\s+(\w+)\s*\(/.exec(marker)
  if (!m) throw new Error('起点不是函数声明：' + marker)
  return extractFunctionDecl(source, m[1])
}

test('有按 mode 的在途单飞表', () => {
  assert.match(src(), /const fullInFlight\s*=\s*\{\s*personal:\s*null,\s*group:\s*null\s*\}/)
})

test('loadFullOf 先查 fullLoaded、再查在途表，命中直接复用', () => {
  const body = bodyOf(src(), 'function loadFullOf(mode)')
  assert.match(body, /if\s*\(\s*fullLoaded\[mode\]\s*\)\s*return/)
  assert.match(body, /if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/)
  assert.match(body, /fullInFlight\[mode\]\s*=\s*task/)
})

test('失败/结束清在途槽，resetPaging 也清', () => {
  const body = bodyOf(src(), 'function loadFullOf(mode)')
  assert.match(body, /finally\s*\{[\s\S]*?fullInFlight\[mode\]\s*=\s*null/)
  const reset = bodyOf(src(), 'function resetPaging()')
  assert.match(reset, /fullInFlight\[k\]\s*=\s*null/)
})

test('变异反证：抹掉在途表判断 → 单飞判据必须失败', () => {
  const body = bodyOf(src(), 'function loadFullOf(mode)')
  const broken = body.replace(/if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/, '')
  assert.notEqual(broken, body, '变异没生效')
  assert.throws(() => assert.match(broken, /if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/))
})

// ---- B-004：把 loadFullOf 从静态正则升级为真跑行为回放 ----
function runLoadFullOf({ mode = 'personal', failFirst = false, declOverride = null } = {}) {
  const source = fs.readFileSync(abs(SRC), 'utf8').replace(/\r\n/g, '\n')
  const decl = declOverride || bodyOf(source, 'function loadFullOf(mode)')
  const calls = []
  const notices = []
  const fullLoaded = { personal: false, group: false }
  const fullInFlight = { personal: null, group: null }
  const scores = { value: [] }
  const groupScores = { value: [] }
  const pageState = { personal: {}, group: {} }
  let rowsServed = 0
  const axios = { get: (url, cfg) => {
    calls.push([url, cfg])
    rowsServed++
    // 第一次失败：验证失败后单飞槽清空、可重试
    if (failFirst && rowsServed === 1) return Promise.reject(new Error('boom'))
    return Promise.resolve({ data: { data: [{ id: rowsServed }] } })
  } }
  const factory = new Function('axios', 'API', 'fullLoaded', 'fullInFlight', 'scores', 'groupScores',
    'pageState', 'buildScoreRows', 'useNotification', 'console',
    `${decl}\nreturn loadFullOf;`)
  const load = factory(axios, '/api', fullLoaded, fullInFlight, scores, groupScores,
    pageState, () => {}, () => ({ error: (m) => notices.push(m) }), { error: () => {} })
  return { load, calls, notices, fullLoaded, fullInFlight, scores, groupScores, pageState }
}

test('B-004 行为回放：同一 mode 并发三次只发一次请求，结果共享', async () => {
  const r = runLoadFullOf()
  const [a, b, c] = [r.load('personal'), r.load('personal'), r.load('personal')]
  assert.equal(r.calls.length, 1, '三次并发只能发一次请求')
  assert.equal(a, b, '并发调用必须共享同一个 Promise')
  assert.equal(b, c)
  const results = await Promise.all([a, b, c])
  assert.deepEqual(results, [true, true, true])
  assert.equal(r.fullLoaded.personal, true)
  assert.equal(r.fullInFlight.personal, null, '结束后单飞槽清空')
})

test('B-004 行为回放：不同 mode 各发一次；失败后清槽可重试', async () => {
  const r = runLoadFullOf()
  await Promise.all([r.load('personal'), r.load('group')])
  assert.equal(r.calls.length, 2, '不同 mode 不互相阻塞')
  assert.deepEqual(r.pageState.group, { offset: 1, hasMore: false })

  const f = runLoadFullOf({ failFirst: true })
  assert.equal(await f.load('personal'), false, '失败返回 false')
  assert.equal(f.fullInFlight.personal, null, '失败也要清单飞槽')
  assert.deepEqual(f.notices, ['加载失败'])
  assert.equal(await f.load('personal'), true, '失败后能重试成功')
  assert.equal(f.calls.length, 2)
})

test('B-004 变异反证：抹掉在途判断 → 三次并发发出三次请求', async () => {
  const src = fs.readFileSync(abs(SRC), 'utf8').replace(/\r\n/g, '\n')
  const broken = bodyOf(src, 'function loadFullOf(mode)')
    .replace(/if\s*\(\s*fullInFlight\[mode\]\s*\)\s*return\s+fullInFlight\[mode\]/, '')
  const r = runLoadFullOf({ declOverride: broken })
  await Promise.all([r.load('personal'), r.load('personal'), r.load('personal')])
  assert.equal(r.calls.length, 3, '删掉单飞判断后必须真发出三次请求（证明判据真跑）')
})
