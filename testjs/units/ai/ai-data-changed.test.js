// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-data-changed.test.js —— AI 写入后页面必须自动重拉
//
// 真 bug：AI 提案经 aiExec 落库，只记撤销 + 发反馈，没有「数据已变」信号；
// 业务页被 KeepAlive 缓存，不重新 onMounted，用户只能手动点刷新（写课表尤其明显）。
//
// 修法：aiExec 成功 / 部分失败时广播 classnest:data-changed（带数据域），
// useUndoShortcut 在页面挂载时订阅并按域调 onDataChanged；KeepAlive 取消激活不摘监听，
// 后台页也会更新，切回去不再是旧数据。
//
// 变异反证：摘掉 aiExec 广播、摘掉页面订阅、摘掉某页 onDataChanged 都必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')

const {
  DATA_CHANGED_EVENT, ALL_DOMAINS,
  domainsForProposal, shouldRefresh, dispatchDataChanged,
} = require(abs('student-frontend/src/utils/dataChanged.js'))

const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

test('AI 表 key → 页面数据域：只列有业务页的表', () => {
  assert.deepEqual(domainsForProposal({ kind: 'json', table: 'schedule' }), ['schedule'])
  assert.deepEqual(domainsForProposal({ kind: 'json', table: 'seat_layout' }), ['seats'])
  assert.deepEqual(domainsForProposal({ kind: 'json', table: 'duty_settings' }), ['duty'])
  assert.deepEqual(domainsForProposal({ operation: 'add', table: 'students' }), ['students'])
  assert.deepEqual(domainsForProposal({ kind: 'front', key: 'theme' }), [], '前端设置立即生效，不用刷数据')
  assert.deepEqual(domainsForProposal({ kind: 'skill', operation: 'add' }), [], '技能文件不在业务页数据里')
})

test('批量提案按 op 的表去重；整库还原广播全量', () => {
  assert.deepEqual(
    domainsForProposal({ kind: 'batch_ops', ops: [
      { table: 'seat_layout' }, { table: 'duty_layout' }, { table: 'seat_weight' },
    ] }),
    ['seats', 'duty'],
  )
  assert.deepEqual(domainsForProposal({ kind: 'snapshot_restore' }), [ALL_DOMAINS])
  assert.deepEqual(domainsForProposal({ kind: 'batch_ops', ops: [{ table: 'widget_settings' }] }), [])
})

test("页面按域过滤：'*' 命中所有页，无关域不动", () => {
  assert.equal(shouldRefresh(['schedule'], ['schedule']), true)
  assert.equal(shouldRefresh(['schedule'], ['seats']), false)
  assert.equal(shouldRefresh([ALL_DOMAINS], ['seats']), true, '整库还原必须让所有页重拉')
  assert.equal(shouldRefresh(['schedule'], []), false, '没声明域的页面不订阅')
  assert.equal(shouldRefresh([], ['schedule']), false)
})

test('dispatchDataChanged 用 CustomEvent.detail 传域，空域不发', () => {
  const old = global.window
  try {
    const win = new EventTarget()
    const seen = []
    win.addEventListener(DATA_CHANGED_EVENT, (e) => seen.push(e.detail.domains))
    global.window = win
    assert.deepEqual(dispatchDataChanged(['schedule']), { domains: ['schedule'] })
    assert.deepEqual(seen, [['schedule']])
    assert.equal(dispatchDataChanged([]), null)
    assert.equal(seen.length, 1, '空域不能发事件')
  } finally {
    global.window = old
  }
})

const checkAiExecWired = (src) => {
  assert.match(src, /import \{ domainsForProposal, dispatchDataChanged \} from '\.\.\/\.\.\/utils\/dataChanged\.js'/)
  const calls = src.match(/dispatchDataChanged\(domainsForProposal\(m\.proposal\)\)/g) || []
  assert.equal(calls.length, 2, '成功与部分失败两条路径都要广播')
}

test('aiExec：成功与部分失败都广播，位置在发反馈之前', () => {
  const src = read('student-frontend/src/composables/ai/aiExec.js')
  checkAiExecWired(src)
  const sendAt = src.indexOf('await ctx._sendFeedback(\n        `已执行：')
  assert.ok(sendAt > 0)
  const before = src.slice(0, sendAt)
  assert.match(before, /dispatchDataChanged\(domainsForProposal\(m\.proposal\)\)/, '反馈发完再广播会让页面慢一拍')
})

const checkUndoWired = (src) => {
  assert.match(src, /import \{ DATA_CHANGED_EVENT, shouldRefresh \} from '\.\.\/utils\/dataChanged\.js'/)
  assert.match(src, /d\.listen\(window, DATA_CHANGED_EVENT, onDataChangedEvent\)/, '页面挂载时必须订阅失效事件')
  assert.match(src, /shouldRefresh\(e && e\.detail && e\.detail\.domains, domains\)/, '必须按域过滤')
  assert.match(src, /p\.catch\(\(\) => \{/, '异步刷新失败不能变成未捕获拒绝')
}

test('useUndoShortcut：挂载订阅、KeepAlive 取消激活不摘、按域刷新', () => {
  const src = read('student-frontend/src/composables/useUndo.js')
  checkUndoWired(src)
  const mountAt = src.indexOf('onMounted(() => {')
  assert.ok(mountAt > 0, '找不到挂载块')
  const mountBlock = src.slice(mountAt, src.indexOf('\n  })', mountAt))
  assert.match(mountBlock, /d\.listen\(window, DATA_CHANGED_EVENT, onDataChangedEvent\)/, '监听必须在挂载时登记')
  const clearAt = src.indexOf('const clearActive = () => {')
  const clearBlock = src.slice(clearAt, src.indexOf('\n  }', clearAt))
  assert.doesNotMatch(clearBlock, /DATA_CHANGED_EVENT/, '别把监听绑进取消激活，否则后台页收不到')
})

const PAGES = [
  ['student-frontend/src/views/ScheduleView/ScheduleView.vue', "useUndoShortcut('课程表', {", ['schedule']],
  ['student-frontend/src/views/DutyView.vue', "useUndoShortcut('值日表', {", ['duty']],
  ['student-frontend/src/views/ClassroomView.vue', "useUndoShortcut(() => (activeTab.value === 'cadres' ? '班干部' : 'students'), {", ['students', 'cadres']],
  ['student-frontend/src/views/SeatView.vue', "useUndoShortcut('座位表', {", ['seats']],
  ['student-frontend/src/views/ScoreManagement.vue', "useUndoShortcut('score_records', {", ['scores']],
  ['student-frontend/src/views/LeaveManagement.vue', "useUndoShortcut('leave_records', {", ['leaves']],
  ['student-frontend/src/views/GroupManageView.vue', "useUndoShortcut('group_manage', {", ['groups']],
  ['student-frontend/src/views/ActivitiesView.vue', 'useUndoShortcut(resolveKey, {', ['activities']],
  ['student-frontend/src/views/FeeManagement.vue', "useUndoShortcut('fee_records', {", ['fee']],
]

const checkPageWired = (src, marker, domains) => {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `找不到 ${marker}`)
  const end = src.indexOf('\n})', at)
  assert.ok(end > at, `${marker} 块未闭合`)
  const block = src.slice(at, end)
  assert.match(block, /onDataChanged:/, `${marker} 缺自动刷新回调`)
  const declared = block.match(/domains: \[([^\]]*)\]/)?.[1] || ''
  for (const d of domains) {
    assert.ok(declared.includes(`'${d}'`), `${marker} 未声明域 ${d}`)
  }
}

test('九个数据页都声明域并给出 onDataChanged 回调', () => {
  for (const [file, marker, domains] of PAGES) checkPageWired(read(file), marker, domains)
})

test('[变异反证] 摘掉 aiExec 广播，守卫必须红', () => {
  const src = read('student-frontend/src/composables/ai/aiExec.js')
  const broken = src.replace(/^\s*\/\/ 落盘后通知页面重拉[\s\S]*?dispatchDataChanged\(domainsForProposal\(m\.proposal\)\)\n/m, '\n')
    .replace('        dispatchDataChanged(domainsForProposal(m.proposal))\n', '')
  assert.notEqual(broken, src, '变异未命中')
  assert.throws(() => checkAiExecWired(broken), /2/)
})

test('[变异反证] 摘掉页面订阅，守卫必须红', () => {
  const src = read('student-frontend/src/composables/useUndo.js')
  const broken = src.replace('d.listen(window, DATA_CHANGED_EVENT, onDataChangedEvent)', '')
  assert.notEqual(broken, src, '变异未命中')
  assert.throws(() => checkUndoWired(broken), /订阅失效事件/)
})

test('[变异反证] 摘掉课表页 onDataChanged，守卫必须红', () => {
  const [file, marker, domains] = PAGES[0]
  const src = read(file)
  // 只删 onDataChanged 这一行，不钉具体调用列表（删周刷新会往里加 fetchHistoryWeeks）
  const broken = src.replace(/^\s*onDataChanged:[^\n]*\n/m, '')
  assert.notEqual(broken, src, '变异未命中')
  assert.throws(() => checkPageWired(broken, marker, domains), /缺自动刷新回调/)
})
