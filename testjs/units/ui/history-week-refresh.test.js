// =========================================================================
// history-week-refresh.test.js —— 周记录删除后的跨页刷新闭环（V12-45 / V12-46）
//
// 根因：周记录删除走普通 axios，既没 emit 给直接宿主，也没进 dataChanged 广播。
//   · 值日弹窗：defineEmits 只有 close，confirmDelete 成功后不通知任何人
//   · 课表弹窗：defineEmits 声明了 changed，但 doDelete 从不 emit
//   · 两个数据页 onDataChanged 只拉当前表，历史周列表不重拉
// 设置页打开弹窗时宿主没有周下拉，只有广播能刷新 KeepAlive 后台页 —— 所以
// 修法必须 emit（直接宿主）+ dispatchDataChanged（后台页）+ onDataChanged 重拉三处齐。
//
// 判据把三个弹窗的 confirmDelete/doDelete 真实函数体抽出来编译执行，注入假的
// axios/notify/emit/dispatchDataChanged，断言成功路径两个信号都发、失败都不发。
// 每条配变异反证；接线部分核对三页 onDataChanged 确实调了 fetchHistoryWeeks。
// =========================================================================
const fs = require('node:fs')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

const DUTY_DLG = 'student-frontend/src/components/dialogs/DutyRecordSettingsDialog.vue'
const SCH_DLG = 'student-frontend/src/components/dialogs/ScheduleRecordDialog.vue'
const SEAT_DLG = 'student-frontend/src/components/dialogs/SeatRecordSettingsDialog.vue'

/**
 * 跑一个删除函数体。deps 里注入所有自由变量；declOverride 用于变异反证。
 * 返回 emit / broadcast / notices / calls，断言信号而不重写逻辑。
 */
function runDelete({ file, fnName, ok = true, notifyObj = false }, declOverride = null) {
  const src = read(file)
  const decl = declOverride || extractFunctionDecl(src, fnName)
  const emits = []
  const broadcasts = []
  const notices = []
  const calls = []
  const deleting = { value: false }
  const deletingWeek = { value: '' }
  const confirmVisible = { value: false }
  const confirmOpen = { value: false }
  const pendingDeleteWeek = { value: '2026-01-05' }
  const pending = { value: '2026-01-05' }
  const week = { value: '2026-01-05' }
  const axios = {
    delete: (url) => { calls.push(url); return ok ? Promise.resolve({}) : Promise.reject(new Error('boom')) },
  }
  const notify = { success: (m) => notices.push(['ok', m]), error: (m) => notices.push(['err', m]) }
  // 不同弹窗用不同名字：值日/座位是 pendingDeleteWeek + useNotification().success，
  // 课表是 pending + notify.success。全注入，函数体只用得到自己的那份。
  const deps = {
    axios, deleting, deletingWeek, confirmVisible, confirmOpen, pendingDeleteWeek, pending, week,
    emit: (...a) => emits.push(a),
    dispatchDataChanged: (d) => broadcasts.push(d),
    loadWeeks: async () => {},
    load: async () => {},
    useNotification: () => notify,
    notify,
    props: { mode: 'daily' },
  }
  const factory = new Function(...Object.keys(deps), `${decl}\nreturn ${fnName};`)
  return factory(...Object.values(deps))().then(() => ({ emits, broadcasts, notices, calls, deleting }))
}

// ---- value 路径：值日 / 座位弹窗（pendingDeleteWeek + useNotification()）----
// 值日按 V12-45 建议带周；座位是既有正确样板，emit('changed') 不带参，各自按契约断言。
for (const [label, file, fnName, domain, expectedEmit] of [
  ['值日', DUTY_DLG, 'confirmDelete', 'duty', [['changed', '2026-01-05']]],
  ['座位', SEAT_DLG, 'confirmDelete', 'seats', [['changed']]],
]) {
  test(`V12-45 ${label}弹窗删周成功：emit changed + 广播 ${domain}`, async () => {
    const r = await runDelete({ file, fnName })
    assert.deepEqual(r.emits, expectedEmit, `${label}删周必须 emit changed`)
    assert.deepEqual(r.broadcasts, [domain], `${label}删周必须广播 ${domain}`)
    assert.equal(r.deleting.value, false, '闸门必须释放')
  })

  test(`V12-45 ${label}删周失败：不 emit、不广播`, async () => {
    const r = await runDelete({ file, fnName, ok: false })
    assert.deepEqual(r.emits, [], '删除失败不能通知宿主已变更')
    assert.deepEqual(r.broadcasts, [], '删除失败不能广播')
    assert.equal(r.deleting.value, false, '失败后闸门也要释放')
  })
}

// ---- 课表弹窗：pending + notify.success ----
test('V12-46 课表弹窗删周成功：emit changed + 广播 schedule', async () => {
  const r = await runDelete({ file: SCH_DLG, fnName: 'doDelete' })
  assert.deepEqual(r.emits, [['changed', '2026-01-05']], '课表删周必须 emit changed 带周')
  assert.deepEqual(r.broadcasts, ['schedule'], '课表删周必须广播 schedule')
})

test('V12-46 课表删周失败：不 emit、不广播', async () => {
  const r = await runDelete({ file: SCH_DLG, fnName: 'doDelete', ok: false })
  assert.deepEqual(r.emits, [], '删除失败不能通知宿主')
  assert.deepEqual(r.broadcasts, [], '删除失败不能广播')
})

// ---- 变异反证：摘掉信号后守卫必须红 ----
test('变异反证：值日弹窗摘掉广播 → 成功路径不再广播', async () => {
  const src = read(DUTY_DLG)
  const mutated = extractFunctionDecl(src, 'confirmDelete')
    .replace(/\s*dispatchDataChanged\('duty'\)/, '')
  assert.notEqual(mutated, extractFunctionDecl(src, 'confirmDelete'), '变异锚点没命中')
  const r = await runDelete({ file: DUTY_DLG, fnName: 'confirmDelete' }, mutated)
  assert.deepEqual(r.broadcasts, [], '摘掉广播后仍广播 = 判据是假绿')
})

test('变异反证：课表弹窗摘掉 emit → 成功路径不再 emit', async () => {
  const src = read(SCH_DLG)
  const mutated = extractFunctionDecl(src, 'doDelete')
    .replace(/\s*emit\('changed', week\)/, '')
  assert.notEqual(mutated, extractFunctionDecl(src, 'doDelete'), '变异锚点没命中')
  const r = await runDelete({ file: SCH_DLG, fnName: 'doDelete' }, mutated)
  assert.deepEqual(r.emits, [], '摘掉 emit 后仍 emit = 判据是假绿')
})

// ---- 接线守卫：三个数据页 onDataChanged 必须重拉历史周列表 ----
const HOST_PAGES = [
  ['值日页', 'student-frontend/src/views/DutyView.vue', 'fetchHistoryWeeks()'],
  ['课表页', 'student-frontend/src/views/ScheduleView/ScheduleView.vue', 'ctx.fetchHistoryWeeks()'],
  ['座位页', 'student-frontend/src/views/SeatView.vue', 'fetchHistoryWeeks()'],
]

function onDataChangedOf(src) {
  const m = /onDataChanged:\s*\([^)]*\)\s*=>[^\n]*/.exec(src)
  assert.ok(m, '找不到 onDataChanged 接线')
  return m[0]
}

test('三个数据页 onDataChanged 都重拉历史周列表（广播路径闭环）', () => {
  for (const [label, file, call] of HOST_PAGES) {
    const line = onDataChangedOf(read(file))
    // @pin student-frontend/src/views/DutyView.vue#onDataChanged
    assert.ok(line.includes(call), `${label} onDataChanged 没重拉历史周列表：${line}`)
  }
})

test('变异反证：值日页 onDataChanged 去掉历史重拉，接线守卫必红', () => {
  const src = read(HOST_PAGES[0][1])
  const broken = src.replace('Promise.all([loadActive(), loadMaster(), fetchHistoryWeeks()])',
    'Promise.all([loadActive(), loadMaster()])')
  assert.notEqual(broken, src, '变异锚点没命中')
  assert.throws(() => {
    const line = onDataChangedOf(broken)
    assert.ok(line.includes('fetchHistoryWeeks()'), `值日页 onDataChanged 没重拉历史：${line}`)
  })
})

// ---- 直接宿主 emit 路径：DutyView 弹窗必须接 changed ----
test('值日页周记录弹窗接 @changed（emit 路径闭环）', () => {
  const src = read(HOST_PAGES[0][1])
  const m = /<DutyRecordSettingsDialog[\s\S]*?\/>/.exec(src)
  assert.ok(m, '找不到 DutyRecordSettingsDialog 挂载')
  // @pin student-frontend/src/views/DutyView.vue#DutyRecordSettingsDialog
  assert.ok(/@changed="fetchHistoryWeeks"/.test(m[0]), '值日弹窗没接 @changed，emit 信号无人消费')
})
