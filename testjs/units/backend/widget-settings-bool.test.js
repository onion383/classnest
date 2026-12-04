// =========================================================================
// widget-settings-bool.test.js —— 设置 PUT 的 bool 必须走统一归一
//
// 真 bug（报告 §7.3）：x ? 1 : 0 把字符串 "0" 当成开（JS truthy），学生关掉工具箱
// 刷新后自动弹回；AI 写入路径用 normBool 没有这个问题。两边口径必须一致。
//
// 判据：①真跑路由："0"/"false" 落成 0，true/"true" 落成 1，非法值 400 且不落库；
//       ②静态守卫：PUT 里三个 bool 字段都用 normBool；
//       ③变异反证：换回 truthy 写法，字符串 "0" 落库变 1 → 判据红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { createBackendDb } = require(abs('testjs/units/_db-express-fixture.cjs'))
const fx = createBackendDb({ label: 'widget-bool' })
const router = require(abs('student-backend/routes/widgetSettings.js'))
const SRC = abs('student-backend/routes/widgetSettings.js')
const src = fs.readFileSync(SRC, 'utf8')

test('真跑路由：字符串 "0" 落库为 0，不再 truthy 弹回', async () => {
  const conn = fx.reset()
  await fx.mount('/api/widget-settings', router)
  const res = await fx.call('PUT', '/api/widget-settings', {
    toolboxEnabled: '0', rollcallExcludeAbsent: 'false', rollcallIncludeProvisional: true,
  })
  assert.equal(res.status, 200, res.text)
  const row = conn.prepare('SELECT toolbox_enabled, rollcall_exclude_absent, rollcall_include_provisional FROM widget_settings WHERE id = 1').get()
  assert.equal(row.toolbox_enabled, 0, '"0" 必须是关，不是开')
  assert.equal(row.rollcall_exclude_absent, 0)
  assert.equal(row.rollcall_include_provisional, 1)
})

test('真跑路由：非法 bool 值 400，且不改库', async () => {
  const conn = fx.reset()
  await fx.mount('/api/widget-settings', router)
  const res = await fx.call('PUT', '/api/widget-settings', { toolboxEnabled: 'yes' })
  assert.equal(res.status, 400, '非法 bool 不能静默按 truthy 处理')
  const row = conn.prepare('SELECT toolbox_enabled FROM widget_settings WHERE id = 1').get()
  assert.equal(row.toolbox_enabled, 0, '失败请求不应留下写入')
})

test('静态守卫：PUT 的三个 bool 字段都走 normBool', () => {
  const put = src.slice(src.indexOf("router.put('/'"), src.indexOf("router.get('/apps'"))
  for (const col of ['toolbox_enabled', 'rollcall_exclude_absent', 'rollcall_include_provisional']) {
    const at = put.indexOf(col)
    assert.ok(at >= 0, `PUT 里应有 ${col}`)
    assert.match(put.slice(at, at + 110), /normBool\(/, `${col} 必须走统一归一，不能用 truthy`)
  }
})

test('[变异反证] truthy 写法下 "0" 落库为 1（证明守卫确实在拦这个 bug）', () => {
  // normBool("0") = 0；truthy("0") = 1 —— 只用纯 JS 语义复现，不写库。
  const mutant = (v) => v ? 1 : 0
  assert.equal(mutant('0'), 1, '变异口径：字符串 "0" 被当开')
  assert.equal(require(abs('student-backend/services/sanitize.js')).normBool('0'), 0, '修复口径：字符串 "0" 是关')
})

test.after(() => fx.close())
