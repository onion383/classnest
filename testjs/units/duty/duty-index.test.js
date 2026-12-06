// =========================================================================
// duty-index.test.js —— 值日指数累加单源化 + 刷新口径同步
// 运行：npm run test:units
//
// 背景：展示用的「值日指数」与排表用的「公平账本」曾是两份逐字相同的手写累加，
// 只有结算区间 to 不同；refreshDutyIndex 又只刷前者，界面数字与排表依据会分叉。
// 判据：
//   1. 语义：逐日 / 逐项目 / 逐格累加，非数字权重与空姓名跳过
//   2. 单源：DutyView.vue 里 accumulateDutyIndex( 调用点必须 >= 2（防只改一处）
//   3. 同步：refreshDutyIndex 必须同时重取权重 / 展示账本 / 排表账本
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const SRC = abs('student-frontend/src')
const loadIndex = () => import(pathToFileURL(path.join(SRC, 'utils/dutyIndex.js')).href)
const VIEW = path.join(SRC, 'views/DutyView.vue')

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\/[^\n]*/g, '')
}

const DAILY = [
  { snap_date: '2026-11-02', cells: { 扫地: { 周一: ['张三', '李四'] }, 拖地: { 周一: ['张三'] } } },
  { snap_date: '2026-11-03', cells: { 扫地: { 周二: ['张三'] } } },
]
const W = { 扫地: { 周一: 2, 周二: 5 }, 拖地: { 周一: 3 } }
const ORIGIN_DAILY = [
  { snap_date: '2026-11-02', origin: 'real', cells: { 扫地: { 周一: ['张三'] } } },
  { snap_date: '2026-11-03', origin: 'backfill', cells: { 扫地: { 周二: ['张三'] } } },
  { snap_date: '2026-11-04', origin: 'manual', cells: { 扫地: { 周三: ['张三'] } } },
  { snap_date: '2026-11-05', cells: { 扫地: { 周四: ['张三'] } } }, // 老快照无 origin → real
]
const OW = { 扫地: { 周一: 2, 周二: 5, 周三: 7, 周四: 11 } }

test('累加 · 逐日逐项目逐格把权重记到人名下', async () => {
  const { accumulateDutyIndex } = await loadIndex()
  // 现在返回双账本；这几条用例里的人名在名册里不存在，全部落在按姓名那份
  assert.deepEqual(accumulateDutyIndex(DAILY, W).byName, { 张三: 10, 李四: 2 })
})

test('累加 · 非数字 / 缺失权重整格跳过，不产生脏值', async () => {
  const { accumulateDutyIndex } = await loadIndex()
  const weights = { 扫地: { 周一: '2', 周二: 5 }, 拖地: { 周一: 3 } }
  const out = accumulateDutyIndex(DAILY, weights).byName
  assert.deepEqual(out, { 张三: 8 }, '周一扫地权重不是数字，整格跳过')
  assert.ok(!Object.values(out).some(v => typeof v !== 'number' || Number.isNaN(v)))
})

test('累加 · 空姓名与非数组名单跳过且不抛错', async () => {
  const { accumulateDutyIndex } = await loadIndex()
  const daily = [{ cells: { 扫地: { 周一: ['张三', '', null, undefined] }, 拖地: { 周二: 'oops' } } }]
  assert.deepEqual(accumulateDutyIndex(daily, { 扫地: { 周一: 2 }, 拖地: { 周二: 4 } }).byName, { 张三: 2 })
})

test('累加 · 空输入安全，且每次返回新对象（无共享可变状态）', async () => {
  const { accumulateDutyIndex } = await loadIndex()
  const empty = { byId: {}, byName: {}, unresolved: {} }
  assert.deepEqual(accumulateDutyIndex([], W), empty)
  assert.deepEqual(accumulateDutyIndex(null, null), empty)
  assert.deepEqual(accumulateDutyIndex([null, {}, { cells: null }], W), empty)
  const a = accumulateDutyIndex(DAILY, W).byName
  const b = accumulateDutyIndex(DAILY, W).byName
  assert.deepEqual(a, b)
  assert.notEqual(a, b)
})

test('屏蔽补存 · 只跳过 backfill，manual 与无 origin 的老快照照常计入', async () => {
  const { accumulateDutyIndex } = await loadIndex()
  assert.deepEqual(accumulateDutyIndex(ORIGIN_DAILY, OW).byName, { 张三: 25 })
  assert.deepEqual(accumulateDutyIndex(ORIGIN_DAILY, OW, { excludeOrigins: ['backfill'] }).byName, { 张三: 20 })
  assert.deepEqual(accumulateDutyIndex(ORIGIN_DAILY, OW, { excludeOrigins: ['backfill', 'manual'] }).byName, { 张三: 13 })
})

test('变异反证 · 删掉来源过滤后屏蔽开关必须失效', async () => {
  const src = fs.readFileSync(path.join(SRC, 'utils/dutyIndex.js'), 'utf8')
  const mutated = src.replace("if (excluded.has((day && day.origin) || 'real')) continue", 'if (false) continue')
  assert.notEqual(mutated, src, '过滤语句必须存在，否则变异没发生')
  const mod = await import(`data:text/javascript;base64,${Buffer.from(mutated).toString('base64')}`)
  assert.equal(mod.accumulateDutyIndex(ORIGIN_DAILY, OW, { excludeOrigins: ['backfill'] }).byName.张三, 25,
    '删掉过滤后屏蔽应失效 —— 这条用例就是守卫的反证')
})

test('接线 · DutyView 两处指数计算都传 excludeOrigins', async () => {
  const code = stripComments(fs.readFileSync(VIEW, 'utf8'))
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.ok((code.match(/excludeOrigins:/g) || []).length >= 2, '展示指数与排表账本必须同源过滤')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /class-duty-index-exclude-backfill/, '开关必须持久化')
})

test('单源 · DutyView 两个消费者都调用 accumulateDutyIndex，手写累加已清除', async () => {
  const code = stripComments(fs.readFileSync(VIEW, 'utf8'))
  const calls = (code.match(/accumulateDutyIndex\(/g) || []).length
  assert.ok(calls >= 2, `展示与排表两处都必须调用单源函数，实际 ${calls} 处`)
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.ok(!code.includes('(acc[name] || 0) + w'), '展示侧手写累加应已删除')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.ok(!code.includes('(led[name] || 0) + w'), '账本侧手写累加应已删除')
})

test('同步 · refreshDutyIndex 重取权重与同一份 daily 快照（不再两次请求）', async () => {
  const code = stripComments(fs.readFileSync(VIEW, 'utf8'))
  const fn = code.match(/async function refreshDutyIndex\(\) \{[\s\S]*?\n\}/)
  assert.ok(fn, 'refreshDutyIndex 应可解析')
  assert.ok(fn[0].includes('loadWeight()'), '权重')
  assert.ok(fn[0].includes('loadDutyDailyUnion({ force: true })'), 'daily 快照要强制重取')
  assert.ok(!fn[0].includes('loadDutyIndex()'), '展示指数不再单独发请求')
  assert.ok(!fn[0].includes('loadDutyLedger()'), '排表账本不再单独发请求')
})

// 并集单次拉取：两个消费者用不同上限，但只从同一份 daily 快照取数。
function assertUnionWiring(src) {
  const code = stripComments(src)
  const gets = (code.match(/axios\.get\(`\$\{API_BASE\}\/duty\/daily`/g) || []).length
  assert.equal(gets, 1, `视图里只能有一处 daily 请求，实际 ${gets} 处`)
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /unionCutoff\(indexTo, ledgerTo\)/, '要按两个上限取并集')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /dutyRowsUpTo\(historySnapDate\.value/, '展示指数按所选周截断')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /dutyRowsUpTo\(dutyLedgerTo\.value/, '排表账本按昨日截断')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /snap_date <= to/, 'dutyRowsUpTo 必须按上限截断')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /const dutyLedger = computed\(\(\) => dutyLedgerAccounts\.value\.byId\)/, '账本必须是派生值')
  // @pin student-frontend/src/views/DutyView.vue#*
  assert.match(code, /const dutyLedgerByName = computed\(\(\) => dutyLedgerAccounts\.value\.unresolved\)/, '姓名兜底账本必须同源')
}

test('并集 · 同一份 daily 快照按两个上限分别截取', () => {
  assertUnionWiring(fs.readFileSync(VIEW, 'utf8'))
})

test('截取行为 · dutyRowsUpTo 按 snap_date 截断，老快照无日期时保留', () => {
  const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
  const body = extractFunctionInner(fs.readFileSync(VIEW, 'utf8'), 'dutyRowsUpTo')
  const dutyRowsUpTo = new Function('to', 'dutyDailyRows', body)
  const rows = [
    { snap_date: '2026-11-01', cells: {} },
    { snap_date: '2026-11-03', cells: {} },
    { cells: {} },
  ]
  assert.deepEqual(dutyRowsUpTo('2026-11-02', { value: rows }).map((r) => r.snap_date), ['2026-11-01', undefined])
  assert.equal(dutyRowsUpTo('', { value: rows }).length, 3, '无上限时不下发截断')
})

test('变异反证：去掉按日截断后，并集守卫必须变红', () => {
  const src = fs.readFileSync(VIEW, 'utf8').replace(
    'return rows.filter(r => !r || !r.snap_date || r.snap_date <= to)',
    'return rows'
  )
  const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
  const body = extractFunctionInner(src, 'dutyRowsUpTo')
  const broken = new Function('to', 'dutyDailyRows', body)
  assert.equal(broken('2026-11-02', { value: [{ snap_date: '2026-11-03' }] }).length, 1, '变异后不再截断')
  assert.throws(() => assertUnionWiring(src), /必须按上限截断/)
})
