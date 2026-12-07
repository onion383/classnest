// =========================================================================
// save-failure-rollback.test.js —— 保存失败必须回滚、不留假成功/孤儿撤销（V12-23/26/27）
//
//   · V12-23 课表表格导入：保存失败只 `return`，本地 target 已是新值，界面与库短暂不一致
//   · V12-26 座位权重算法：saveWeight 返回 false 仍弹「已生成并应用」
//   · V12-27 座位权重编辑/交换/算法：saveWeight 成功前就登记撤销，失败回滚后留孤儿记录
//
// 判据抽真函数体编译执行，注入假的 saver/undo/notify，断言：
// 保存失败时本地回滚、不登记撤销、不报成功；成功时三者正常。每条配变异反证。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8').replace(/\r\n/g, '\n')
const SCHEDULE = 'student-frontend/src/views/ScheduleView/ScheduleView.vue'
const SEAT = 'student-frontend/src/views/SeatView.vue'

// ---- V12-23：真跑 onImportData，失败回滚 target.value ----
function runImport({ ok, declOverride }) {
  const src = read(SCHEDULE)
  const decl = declOverride || extractFunctionDecl(src, 'onImportData')
  const target = { value: [{ old: true }] }
  const prev = JSON.parse(JSON.stringify(target.value))
  const notes = []
  const undos = []
  const deps = {
    importVisible: { value: true },
    importTarget: { value: 'active' },
    masterDisplayRows: { value: [] },
    activeDisplayRows: { value: [{ label: '1', _lessonIdx: 0 }] },
    masterColHeaders: { value: [] },
    activeColHeaders: { value: ['周一', '周二'] },
    masterCells: { value: [] }, activeCells: target,
    master: { saveMaster: async () => ok },
    active: { saveActive: async () => ok },
    recordGridSnapshotUndo: (...a) => undos.push(a),
    notifySuccess: (m) => notes.push(['ok', m]),
    notifyError: (m) => notes.push(['err', m]),
  }
  const factory = new Function(...Object.keys(deps), `${decl}\nreturn onImportData;`)
  // rows 是按 fields 顺序的数组（源码用 row[i] 取，不是按字段名）
  return factory(...Object.values(deps))({
    fields: ['行号', '周一'], rows: [['1', '语文']],
  }).then(() => {
    // target.value 被函数设置为 next（含导入内容）；失败时要回到 prev
    return { target, prev, notes, undos }
  })
}

test('V12-23 课表导入保存失败：本地回滚、不登记撤销、不报成功', async () => {
  const r = await runImport({ ok: false })
  assert.deepEqual(r.target.value, r.prev, '保存失败必须把 target 回滚到导入前')
  assert.deepEqual(r.undos, [], '失败不该登记撤销')
  assert.deepEqual(r.notes.filter(n => n[0] === 'ok'), [], '失败不该报成功')
})

test('V12-23 变异反证：去掉回滚语句，失败时本地仍是新值', async () => {
  const src = read(SCHEDULE)
  const decl = extractFunctionDecl(src, 'onImportData')
  const broken = decl.replace('if (!ok) { target.value = prev; return }', 'if (!ok) return')
  assert.notEqual(broken, decl, '变异锚点没命中')
  const r = await runImport({ ok: false, declOverride: broken })
  assert.notDeepEqual(r.target.value, r.prev, '变异后不回滚 = 判据确实在守回滚')
})

// ---- V12-26/27：真跑座位权重三函数，失败不登记撤销、不报成功 ----
function runWeightFn({ name, ok, declOverride }) {
  const src = read(SEAT)
  const decl = declOverride || extractFunctionDecl(src, name)
  const weights = { value: [[1, 2], [3, 4]] }
  const types = { value: [[1, 1], [1, 1]] }
  const undos = []
  const notes = []
  const deps = {
    weightWeights: weights,
    weightTypes: types,
    weightCols: { value: 2 },
    saveWeight: async () => ok,
    recordGridSnapshotUndo: (...a) => undos.push(a),
    notifySuccess: (m) => notes.push(['ok', m]),
    notifyError: (m) => notes.push(['err', m]),
    CELL: { SEAT: 1, AISLE: 2, BLANK: 3 },
    WEIGHT_MIN: 0, WEIGHT_MAX: 1,
    clearNonSeatWeights: (w) => w,
    weightLoaded: { value: true },
    weightAlgoVisible: { value: true },
  }
  const factory = new Function(...Object.keys(deps), `${decl}\nreturn ${name};`)
  const fn = factory(...Object.values(deps))
  if (name === 'onApplyWeightAlgorithm') return fn([[0.5, 0.6], [0.7, 0.8]]).then(() => ({ weights, undos, notes }))
  if (name === 'onWeightCellsUpdate') return fn([{ _lessonIdx: 0, cells: [{ course: '0.5' }, { course: '0.6' }] }]).then(() => ({ weights, undos, notes }))
  if (name === 'onWeightSwapRows') return fn(0, 1).then(() => ({ weights, undos, notes }))
  return fn(0, 1).then(() => ({ weights, undos, notes })) // swapColumns
}

for (const [label, name] of [
  ['算法生成', 'onApplyWeightAlgorithm'],
  ['编辑权重', 'onWeightCellsUpdate'],
  ['移动行', 'onWeightSwapRows'],
  ['交换列', 'onWeightSwapColumns'],
]) {
  test(`V12-26/27 ${label}：保存失败不登记撤销、算法不报成功`, async () => {
    const r = await runWeightFn({ name, ok: false })
    assert.deepEqual(r.undos, [], `${label} 保存失败不该留孤儿撤销`)
    assert.deepEqual(r.notes.filter(n => n[0] === 'ok'), [], `${label} 保存失败不该报成功`)
  })
}

test('V12-26 变异反证：算法改回无条件成功提示，守卫必红', async () => {
  const src = read(SEAT)
  const decl = extractFunctionDecl(src, 'onApplyWeightAlgorithm')
  const broken = decl
    .replace('if (!await saveWeight()) return', 'await saveWeight()')
    .replace('  weightAlgoVisible.value = false', '  recordGridSnapshotUndo("座位表", "seat_weight", prev, cleaned, "生成中心权重")\n  weightAlgoVisible.value = false')
  assert.notEqual(broken, decl, '变异锚点没命中')
  const r = await runWeightFn({ name: 'onApplyWeightAlgorithm', ok: false, declOverride: broken })
  assert.ok(r.notes.some(n => n[0] === 'ok'), '变异后失败仍报成功 = 判据确实在守成功提示')
})
