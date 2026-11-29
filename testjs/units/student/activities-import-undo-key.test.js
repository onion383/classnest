// V10-U02-01：本文件的源码串副本变异是**静态旁证**，不是真模块回放；真回放范式见 ai-read-scope-gate.test.js（loadMutated + 依赖 stub + 真调函数）。
// // 行为归属：导入期间切标签的撤销栈归属需真导入 + UI 操作，由 GUI 联调覆盖；本文件钉 undoKey 在异步前捕获的顺序。
// =========================================================================
// activities-import-undo-key.test.js —— 切标签撤销记错历史栈（3-9 / #49）
//
// 原缺陷：onImportData 导入 await 期间用户切标签，recordRowsBatchInsert 用动态
// resolveKey()（读 activeTab）→ 活动导入的撤销记进 countdowns 栈。
// 修法：异步前捕获稳定 undoKey，登记用它。
//
// 判据：源码接线 + 变异反证。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const src = fs.readFileSync(abs('student-frontend/src/views/ActivitiesView.vue'), 'utf8')
const body = src.slice(src.indexOf('async function onImportData'), src.indexOf('function goAlbum'))

test('onImportData 异步前捕获稳定 undoKey，登记用捕获值', () => {
  const cap = body.indexOf('const undoKey = resolveKey()')
  const req = body.indexOf('await axios.post')
  const rec = body.indexOf('recordRowsBatchInsert(')
  assert.ok(cap >= 0, '未捕获稳定 undoKey')
  assert.ok(cap < req, 'undoKey 必须在异步请求之前捕获')
  // V10-K03-01：登记加第三参 undoId（后端同事务登记时跳过第二次 POST），
  // 但第一参仍必须是异步前捕获的 undoKey，不能退回动态 resolveKey。
  // @pin student-frontend/src/views/ActivitiesView.vue#onImportData
  assert.match(body, /recordRowsBatchInsert\(undoKey, res\.data\?\.created, res\.data\?\.undoId\)/, '登记要用捕获的 undoKey + 后端 undoId')
  assert.ok(rec > req, '登记在异步之后')
})

test('resolveKey 本身仍是动态的（快捷键按当前 tab 走，不能改它）', () => {
  // @pin student-frontend/src/views/ActivitiesView.vue#resolveKey
  assert.match(src, /const resolveKey = \(\) => \(activeTab\.value === 'countdown' \? 'countdowns' : 'activities'\)/)
})

// V9-F06-02：导入 await 期间切标签，旧回包不得写状态/提示/登记撤销。
// 守卫语义真跑全库唯一的 latestOnly.js，不靠源码正则猜它有没有生效。
const LATEST = 'student-frontend/src/utils/latestOnly.js'
function latestGuard(createLatest) {
  const g = createLatest()
  const old = g.begin()
  const fresh = g.begin()
  assert.equal(g.isCurrent(old), false, '旧请求必须立即失效')
  assert.equal(g.isCurrent(fresh), true, '最新请求才允许写状态')
  g.invalidate()
  assert.equal(g.isCurrent(fresh), false, 'invalidate 后所有在途都要失效')
}

test('V9-F06-02 latestOnly 守卫真跑：旧请求立刻失效', async () => {
  // @pin student-frontend/src/utils/latestOnly.js#createLatest
  const { createLatest } = await import(pathToFileURL(abs(LATEST)).href)
  latestGuard(createLatest)
})

test('V9-F06-02 导入回包在写状态/登记撤销前做代次守卫', () => {
  // @pin student-frontend/src/views/ActivitiesView.vue#onImportData
  const tokenAt = body.indexOf('loadAllGuard.begin()')
  const reqAt = body.indexOf('await axios.post')
  const guardAt = body.indexOf('if (!loadAllGuard.isCurrent(guardToken)) return false')
  const successAt = body.indexOf('useNotification().success')
  const recordAt = body.indexOf('recordRowsBatchInsert(')
  assert.ok(tokenAt >= 0 && tokenAt < reqAt, '取号必须在异步请求前')
  assert.ok(guardAt > reqAt && guardAt < successAt && guardAt < recordAt,
    'await 之后、提示/登记之前必须判代次')
  const catchAt = body.indexOf('} catch (err) {')
  // @pin student-frontend/src/views/ActivitiesView.vue#onImportData
  assert.ok(catchAt > 0 && body.slice(catchAt).includes('loadAllGuard.isCurrent(guardToken)'),
    '旧请求的失败也不能弹错提示')
})

test('V9-F06-02 变异反证：latestOnly 改 begin 不递增 → 判据红', async () => {
  // @pin student-frontend/src/utils/latestOnly.js#createLatest
  const source = fs.readFileSync(abs(LATEST), 'utf8')
  const brokenSource = source.replace('seq += 1', 'seq += 0')
  assert.notEqual(brokenSource, source, '变异没匹配到 begin 的递增')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'latest-mutant-'))
  const target = path.join(dir, 'latestOnly.mjs')
  try {
    fs.writeFileSync(target, brokenSource)
    const broken = await import(pathToFileURL(target).href)
    assert.throws(() => latestGuard(broken.createLatest), /旧请求必须立即失效/,
      '守卫不递增还判绿 = 代次判据是假绿')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('变异反证：改回动态 resolveKey 后判据失败', () => {
  // @pin student-frontend/src/views/ActivitiesView.vue#onImportData
  const mutated = body.replace('recordRowsBatchInsert(undoKey, res.data?.created, res.data?.undoId)', 'recordRowsBatchInsert(resolveKey(), res.data?.created, res.data?.undoId)')
  assert.ok(mutated !== body, '变异没匹配到登记调用')
  assert.doesNotMatch(mutated, /recordRowsBatchInsert\(undoKey,/, '变异后判据应失败')
})
