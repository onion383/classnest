// =========================================================================
// V11 · D 类「错误出口与静默捕获」统一判据
//
// 病根：一批写路径没有本地 catch，另一批 catch 把 err.message 当业务文案
// 直回 400 —— 原生异常（SQLITE_ / ENOENT / 路径 / 堆栈）就漏给用户。
// 修法不是逐处改字符串，而是收口到三个单源：
//   sendError            5xx 通用文案 + 原始现场只进日志（4xx 保留文案）
//   clientError          业务校验失败，显式 status=400
//   userError            4xx 出口专用：业务文案原样、原生细节换兜底
//
// 判据：真跑 express 路由并在依赖里注入原生异常，断言响应体没有细节；
// 真跑业务校验断言 400 原文案还在。变异反证把守卫摘掉，同一批断言必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')

const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { read } = require('#testjs/paths')

const fx = createBackendDb({ label: 'route-error-boundary' })
const dbm = require('../../../student-backend/dbManager/dbManager')
const activityStore = require('../../../student-backend/services/activityStore')
const slotStore = require('../../../student-backend/services/slotStore')

const { sendError, clientError, userError } = require('../../../student-backend/utils/sendError')

let skillsRouter
test.before(async () => {
  const express = backendRequire('express')
  const gate = (req, _res, next) => { req.user = { dbSlug: '@err-test' }; next() }
  const wrap = (rel) => {
    const r = express.Router()
    r.use(gate)
    r.use(require(rel))
    return r
  }
  skillsRouter = wrap('../../../student-backend/routes/ai/ai.skills.js') // 变异反证要直接取 handler
  await fx.mount('/api/ai', skillsRouter)
  await fx.mount('/api/activities', wrap('../../../student-backend/routes/activities.js'))
  await fx.mount('/api/seats', wrap('../../../student-backend/routes/seats.js'))
})
test.after(() => fx.close())

function findHandler(router, method, routePath) {
  const layer = router.stack.find((l) => l.route && l.route.path === routePath && l.route.methods[method])
  assert.ok(layer, `找不到 ${method.toUpperCase()} ${routePath}`)
  return layer.route.stack[0].handle
}
function mockRes() {
  const calls = []
  return {
    calls,
    status(code) { calls.push(['status', code]); return this },
    json(body) { calls.push(['json', body]); return this },
  }
}

test('工具真跑：原生异常 500 通用文案，clientError 保留 400 文案', () => {
  const calls = []
  const res = { status(c) { calls.push(['status', c]); return this }, json(b) { calls.push(['json', b]); return this } }
  const orig = console.error
  console.error = () => {}
  try { sendError(res, new Error('SQLITE_CANTOPEN at C:\\data\\index.db')) } finally { console.error = orig }
  assert.deepEqual(calls, [['status', 500], ['json', { error: '服务器内部错误，请查看日志后重试' }]])

  const calls2 = []
  const res2 = { status(c) { calls2.push(['status', c]); return this }, json(b) { calls2.push(['json', b]); return this } }
  console.error = () => {}
  try { sendError(res2, clientError('技能名不合法')) } finally { console.error = orig }
  assert.deepEqual(calls2, [['status', 400], ['json', { error: '技能名不合法' }]])
})

test('工具真跑：userError 只脱敏原生细节，业务文案原样', () => {
  assert.equal(userError(new Error('技能名不合法'), '兜底'), '技能名不合法')
  assert.equal(userError(new Error('ENOENT: no such file C:\\data\\index.db'), '备份包无法读取'), '备份包无法读取')
  assert.equal(userError(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'), '恢复失败'), '恢复失败')
  assert.equal(userError(null, '兜底文案'), '兜底文案')
})

test('D-08 真跑路由：技能 DELETE 的原生异常不进响应体（原来是裸抛）', async () => {
  const orig = dbm.deleteSkill
  dbm.deleteSkill = () => { throw new Error('ENOENT: no such file /secret/ai-skills/db.db') }
  try {
    const r = await fx.call('DELETE', '/api/ai/skills/x')
    assert.equal(r.status, 500, '原生异常应是 500，不能装成业务 400')
    // @pin student-backend/utils/sendError.js#sendError
    assert.doesNotMatch(r.text, /ENOENT|\/secret/, '原生细节不能进响应体')
  } finally { dbm.deleteSkill = orig }
})

test('D-08 真跑路由：技能名非法仍是 400 原文案（分流没把业务错误吞掉）', async () => {
  const r = await fx.call('POST', '/api/ai/skills', { name: '../evil', content: 'x' })
  assert.equal(r.status, 400)
  assert.equal(r.json.error, '技能名不合法')
})

test('D-06 真跑路由：活动 DELETE 的原生异常不进响应体（原来没有 catch）', async () => {
  const orig = activityStore.removeById
  activityStore.removeById = () => { throw new Error('SQLITE_CANTOPEN: cannot open C:\\secret\\data.db') }
  try {
    const r = await fx.call('DELETE', '/api/activities/1')
    assert.equal(r.status, 500)
    // @pin student-backend/utils/sendError.js#sendError
    assert.doesNotMatch(r.text, /SQLITE_CANTOPEN|secret/, '原生细节不能进响应体')
  } finally { activityStore.removeById = orig }
})

test('D-07 真跑路由：座位权重 PUT 的原生异常不进响应体（原来没有 catch）', async () => {
  const orig = slotStore.setDoc
  slotStore.setDoc = () => { throw new Error('SQLITE_BUSY: locked at C:\\secret\\index.db') }
  try {
    // 夹具库里已有 6×13 的 types 矩阵，改尺寸必须同时提交 types，否则形状校验先拦住，
    // 到不了 setDoc —— 用同尺寸提交才能真走到 catch。
    const weights = Array.from({ length: 6 }, () => Array(13).fill(null))
    const types = Array.from({ length: 6 }, () => Array(13).fill(0))
    const r = await fx.call('PUT', '/api/seats/weight', { rows: 6, cols: 13, weights, types })
    assert.equal(r.status, 500)
    // @pin student-backend/utils/sendError.js#sendError
    assert.doesNotMatch(r.text, /SQLITE_BUSY|secret/, '原生细节不能进响应体')
  } finally { slotStore.setDoc = orig }
})

test('接线：D 类落点不再有 400 直出 err.message/e.message', () => {
  for (const rel of [
    'student-backend/routes/activities.js',
    'student-backend/routes/seats.js',
    'student-backend/routes/ai/ai.skills.js',
    'student-backend/routes/ai/ai.config.js',
    'student-backend/routes/ai/ai.dataRoutes.js',
    'student-backend/routes/cadres.js',
    'student-backend/routes/groupManage.js',
    'student-backend/routes/leaves.js',
    'student-backend/routes/scores.js',
    'student-backend/routes/countdowns.js',
    'student-backend/routes/dynamicTable.js',
    'student-backend/routes/account.js',
    'student-backend/routes/auth.js',
    'student-backend/routes/duty.js',
    'student-backend/routes/schedule.js',
    'student-backend/routes/undo/undo.js',
    'student-backend/routes/widgetSettings.js',
  ]) {
    // @pin student-backend/utils/sendError.js#sendError
    assert.doesNotMatch(read(rel), /res\.status\(400\)\.json\(\{ error: (?:err|e)\.message/,
      `${rel} 还在把原生 err.message 当业务文案直回`)
  }
})

test('[变异反证] userError 摘掉脱敏判断：原生细节回给用户 → 判据红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/utils/sendError.js'
  const anchor = 'msg && !INTERNAL_DETAIL_RE.test(msg)'
  assert.ok(read(REL).includes(anchor), '脱敏锚点变了，同步改变异')
  const mut = loadMutated(REL, (s) => s.replace(anchor, 'msg'))
  assert.match(mut.userError(new Error('ENOENT /secret/db.db'), '兜底'), /ENOENT|\/secret/,
    '变异体把原生细节回给用户 —— 正是修复前的 bug')
})

test('[变异反证] ai.skills DELETE 改回裸 err.message：真跑 handler 响应体带细节 → 红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/routes/ai/ai.skills.js'
  const anchor = /  \} catch \(err\) \{ sendError\(res, err, req\); \}\r?\n\}\);\r?\n\r?\nmodule\.exports = router;/
  assert.match(read(REL), anchor, 'DELETE 出口锚点变了，同步改变异')
  const mut = loadMutated(REL, (s) => s.replace(anchor,
    '  } catch (err) { res.status(400).json({ error: err.message }); }\n});\n\nmodule.exports = router;'))
  const h = findHandler(mut, 'delete', '/skills/:name')
  const orig = dbm.deleteSkill
  const res = mockRes()
  dbm.deleteSkill = () => { throw new Error('SQLITE_CANTOPEN /secret/db.db') }
  try { h({ params: { name: 'x' }, user: { dbSlug: '@err-test' } }, res) } finally { dbm.deleteSkill = orig }
  assert.match(JSON.stringify(res.calls), /SQLITE_CANTOPEN|\/secret/,
    '变异体把原生细节回给用户 —— 正是修复前的 bug')
})
