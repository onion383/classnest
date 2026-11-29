// =========================================================================
// duty-mode-snapshot.test.js —— 值日切模式不写旧数据到新模式（3-7 / #50）
//
// 原缺陷：createSerialSaver 的 saveFn 在防抖后延迟读全局 dutyMode/cells，切模式期间
// reloadAll 改了全局 → 旧编辑以新模式落库。修法：request(payload) 传提交时快照，
// saveFn 用快照；DutyView 三个 saver 的 persist 传 {cells/weights, mode} 快照。
//
// 判据分三层：
//   ① 行为（真跑 serialSaver）：request 后改外部状态，saveFn 收到的是快照；
//   ② 接线（DutyView 是 SFC，跑不了）：三个 saver 必须传快照；
//   ③ 变异反证：把 serialSaver 改成「丢弃快照」后，①那条判据必须自己失败
//      —— 用 loadBundledEsm 真编译变异模块再跑同一段行为，不停在源码串对比。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')

const SERIAL = 'student-frontend/src/utils/serialSaver.js'
const VIEW = 'student-frontend/src/views/DutyView.vue'

// 一次「提交后立刻切模式」的完整场景。真实模块与变异模块共用它 ——
// 判据只有一份，才能说明「变异后判据真的会失败」，而不是另写一条更弱的断言。
async function snapshotAfterSwitch(mkSaver) {
  let saved
  const saver = mkSaver((snap) => { saved = snap }, { quietMs: 5 })
  let globalMode = 'daily'
  let globalCells = { a: 1 }
  const p = saver.request({ cells: globalCells, mode: globalMode })
  // 防抖期间模拟切模式 + reloadAll 改了全局
  globalMode = 'big'
  globalCells = { b: 2 }
  await p
  return saved
}

const EXPECTED = { cells: { a: 1 }, mode: 'daily' }

test('行为：request 传快照后，防抖期间改外部状态，saveFn 仍收到固定快照', async () => {
  const { createSerialSaver } = await loadBundledEsm(SERIAL)
  assert.deepEqual(await snapshotAfterSwitch(createSerialSaver), EXPECTED,
    '必须用提交时快照，不能读被切模式改过的全局')
})

test('行为：不传 payload 时保持旧行为（saveFn 自己读最新，兼容 useSeatGrid）', async () => {
  const { createSerialSaver } = await loadBundledEsm(SERIAL)
  let seen
  let globalVal = 1
  const saver = createSerialSaver(() => { seen = globalVal }, { quietMs: 5 })
  const p = saver.request()
  globalVal = 2
  await p
  assert.equal(seen, 2, '无快照时 saveFn 仍读到最新值（向后兼容）')
})

// ---- 接线：DutyView 三个 saver ----
// 抽成函数，正向与变异反证共用同一份判据（旧版反证只断言「替换后的串里没有原模式」，
// 那是同义反复：替换成功当然匹配不到，与产品行为无关）。
const SNAPSHOT_CALLS = [
  ['activeSaver', /activeSaver\.request\(\{ cells: activeCells\.value, mode: dutyMode\.value \}\)/],
  ['masterSaver', /masterSaver\.request\(\{ cells: masterCells\.value, mode: dutyMode\.value \}\)/],
  ['weightSaver', /weightSaver\.request\(\{ weights: dutyWeights\.value, mode: dutyMode\.value \}\)/],
]

function wiringProblems(src) {
  const bad = []
  if (!/createSerialSaver\(\(snap\) => axios\.put\(`\$\{API_BASE\}\/duty`/.test(src)) bad.push('activeSaver 未用 snap')
  for (const [name, re] of SNAPSHOT_CALLS) if (!re.test(src)) bad.push(`${name} 未传快照`)
  return bad
}

test('接线：DutyView 三个 saver 用 snap，persist 传快照', () => {
  assert.deepEqual(wiringProblems(read(VIEW)), [])
})

test('变异反证：serialSaver 丢弃快照后，行为判据必须失败', async () => {
  const mutated = await loadBundledEsm(SERIAL, (s) => s.replace(
    'if (hasPayload) await saveFn(latestPayload)\n          else await saveFn()',
    'await saveFn()',
  ))
  const saved = await snapshotAfterSwitch(mutated.createSerialSaver)
  assert.notDeepEqual(saved, EXPECTED,
    '变异模块仍交出提交时快照 → 说明行为判据没有区分力（saveFn 这时应拿到切模式后的全局，不是快照）')
})

test('变异反证：DutyView 去掉快照传参后，同一接线判据必须报错', () => {
  const src = read(VIEW)
  const mutated = src.replace(SNAPSHOT_CALLS[0][1], 'activeSaver.request()')
  assert.notEqual(mutated, src, '变异没匹配到 activeSaver 的快照传参')
  assert.ok(wiringProblems(mutated).length > 0, '同一判据对变异源码必须报错，否则接线判据是假绿')
})
