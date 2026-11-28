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
  assert.match(body, /recordRowsBatchInsert\(undoKey, res\.data\?\.created, res\.data\?\.undoId\)/, '登记要用捕获的 undoKey + 后端 undoId')
  assert.ok(rec > req, '登记在异步之后')
})

test('resolveKey 本身仍是动态的（快捷键按当前 tab 走，不能改它）', () => {
  // @pin student-frontend/src/views/ActivitiesView.vue#resolveKey
  assert.match(src, /const resolveKey = \(\) => \(activeTab\.value === 'countdown' \? 'countdowns' : 'activities'\)/)
})

test('变异反证：改回动态 resolveKey 后判据失败', () => {
  const mutated = body.replace('recordRowsBatchInsert(undoKey, res.data?.created, res.data?.undoId)', 'recordRowsBatchInsert(resolveKey(), res.data?.created, res.data?.undoId)')
  assert.ok(mutated !== body, '变异没匹配到登记调用')
  assert.doesNotMatch(mutated, /recordRowsBatchInsert\(undoKey,/, '变异后判据应失败')
})
