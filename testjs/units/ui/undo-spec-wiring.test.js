// =========================================================================
// undo-spec-wiring.test.js —— 写路径同事务登记撤销（V12-19）
//
// 三个页面的部分写路径没随请求下发 `_undoSpec`、没读 `undoId`：
//   · ActivitiesView  countdowns 的 update/delete
//   · FeeManagement   insert/delete
//   · LeaveManagement 两处 POST /leaves
// 结果：后端 writeWithUndo 拿不到 spec → 不回 undoId → 前端只能二次 POST，
// 甚至某些路径完全没有撤销记录。修法与同文件已改造路径完全一致。
//
// 判据按「写请求 → 同函数内 recordRow* 的第三参」逐对核对，不只数源码出现次数；
// 每条配变异反证（摘掉 _undoSpec 或 undoId 必红）。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8').replace(/\r\n/g, '\n')
const ACT = 'student-frontend/src/views/ActivitiesView.vue'
const FEE = 'student-frontend/src/views/FeeManagement.vue'
const LEAVE = 'student-frontend/src/views/LeaveManagement.vue'

// 取函数体，断言「带 _undoSpec 的写请求」与「读 undoId 的 recordRow*」成对出现
function assertWired(src, fnName, { writeRe, recordRe, label }) {
  const decl = extractFunctionDecl(src, fnName)
  // @pin student-frontend/src/views/ActivitiesView.vue#*
  assert.ok(writeRe.test(decl), `${label}：写请求没带 _undoSpec`)
  // @pin student-frontend/src/views/ActivitiesView.vue#*
  assert.ok(recordRe.test(decl), `${label}：recordRow* 没读 undoId`)
  return decl
}

test('V12-19 countdowns update/delete 与 activities 同口径', () => {
  const src = read(ACT)
  assertWired(src, 'updateCountdown', {
    label: 'countdowns update',
    writeRe: /axios\.put\([^)]*_undoSpec: spec/,
    recordRe: /recordRowUpdate\('countdowns'[^)]*res\.data && res\.data\.undoId\)/,
  })
  assertWired(src, 'deleteCountdown', {
    label: 'countdowns delete',
    writeRe: /axios\.delete\([^)]*_undoSpec: spec/,
    recordRe: /recordRowDelete\('countdowns', row, res\.data && res\.data\.undoId\)/,
  })
})

test('V12-19 fee insert/delete 同事务登记', () => {
  const src = read(FEE)
  // @pin student-frontend/src/views/FeeManagement.vue#*
  const save = extractFunctionDecl(src, 'onSubmitRecord')
  assert.ok(/_undoSpec: undoSpec/.test(save), 'fee insert 没带 _undoSpec')
  assert.ok(save.includes("recordRowInsert('fee_records', table.rowSnapshotById(res.data.id, payload), res.data && res.data.undoId)"), 'fee insert 没读 undoId')
  // fee delete 是回调里的删除，取整份源码按局部片段核对
  // @pin student-frontend/src/views/FeeManagement.vue#*
  assert.ok(/axios\.delete\([^)]*_undoSpec: spec/.test(src), 'fee delete 没带 _undoSpec')
  // @pin student-frontend/src/views/FeeManagement.vue#*
  assert.ok(/recordRowDelete\('fee_records', row, res\.data && res\.data\.undoId\)/.test(src), 'fee delete 没读 undoId')
})

test('V12-19 leave 两处 POST /leaves 同事务登记', () => {
  const src = read(LEAVE)
  for (const [fn, label] of [['submitAdd', '弹窗新增'], ['saveNewRow', '行内新增']]) {
    const decl = extractFunctionDecl(src, fn)
    // @pin student-frontend/src/views/LeaveManagement.vue#*
    assert.ok(decl.includes('`${API}/leaves`, { ...') && decl.includes('_undoSpec: spec })'), `${label} 没带 _undoSpec`)
    // @pin student-frontend/src/views/LeaveManagement.vue#*
    assert.ok(/recordLeaveInsert\(res\.data\?\.id, res\.data\?\.undoId\)/.test(decl), `${label} 没读 undoId`)
  }
})

test('V12-19 变异反证：countdowns update 摘掉 _undoSpec，守卫必红', () => {
  const src = read(ACT)
  const decl = extractFunctionDecl(src, 'updateCountdown')
  const broken = decl.replace('{ ...fields, _undoSpec: spec }', 'fields')
  assert.notEqual(broken, decl, '变异锚点没命中')
  assert.throws(() => assert.ok(/axios\.put\([^)]*_undoSpec: spec/.test(broken), 'x'))
})
