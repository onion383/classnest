// =========================================================================
// leave-paging.test.js —— 请假记录页游标分页 + 统计/时间轴整表快照
//
// 根因：请假页 loadAll 一直全量拉 /leaves，记录表格只渲染前 10 条。
// 后端早有 limit/offset（多取一条判 hasMore），前端没用；而今日页 / 铃铛 /
// 逾期要的是「请假中 + 今日返校」这类散布全表的记录，不能靠记录页第一页顺带。
//
// 改法（与加分管理同构）：
//   · leaves = 记录页游标分页累积（首屏 50，scroll-end 追加）
//   · todayLeaves = scope=today 单独拉的小集合（今日页 / 铃铛 / 逾期）
//   · allLeaves = 统计条 / 时间轴的整表快照，切记录页时补全，不撑大分页表格
//
// 判据：真跑纯函数（游标状态机 + 统计/时间轴派生）+ 变异反证；
// 接线守卫并进 ui/frontend-static-wiring.test.js，不单开纯读文件。
// =========================================================================
const test = require('node:test')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const PAGING_PATH = abs('student-frontend/src/utils/tablePaging.js')
const SUMMARY_PATH = abs('student-frontend/src/utils/leaveSummary.js')
const pagingUrl = pathToFileURL(PAGING_PATH).href
const summaryUrl = pathToFileURL(SUMMARY_PATH).href

async function loadMutated(filePath, mutate) {
  let src = fs.readFileSync(filePath, 'utf8')
  const broken = mutate(src)
  assert.notEqual(broken, src, '变异没生效：锚点没匹配上')
  // data: URL 下相对 import 无法解析——把 ./xxx.js 换成同目录绝对 file URL
  src = broken.replace(/from\s+['"]\.\/([^'"]+)['"]/g,
    (_, name) => `from '${pathToFileURL(abs('student-frontend/src/utils/' + name)).href}'`)
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))
}

// ---------- 游标状态机 ----------

test('首屏 replace：offset = 已加载行数，hasMore 取后端值', async () => {
  const { nextHasMoreState } = await import(pagingUrl)
  assert.deepEqual(nextHasMoreState({ mode: 'replace', loaded: 50, hasMore: true }),
    { offset: 50, hasMore: true, fullLoaded: false })
  assert.deepEqual(nextHasMoreState({ mode: 'replace', loaded: 12, hasMore: false }),
    { offset: 12, hasMore: false, fullLoaded: false })
})

test('追加 append：offset 用累计行数，不是本页条数', async () => {
  const { nextHasMoreState } = await import(pagingUrl)
  // 已加载 50，第二页 50 条且还有下一页 → offset 必须 100（不是 50）
  assert.deepEqual(nextHasMoreState({ mode: 'append', loaded: 100, hasMore: true }),
    { offset: 100, hasMore: true, fullLoaded: false })
})

test('全量 full：hasMore 恒 false、fullLoaded 置位', async () => {
  const { nextHasMoreState } = await import(pagingUrl)
  assert.deepEqual(nextHasMoreState({ mode: 'full', loaded: 1234, hasMore: true }),
    { offset: 1234, hasMore: false, fullLoaded: true })
})

test('shouldLoadMore：loading 中 / 无更多都不发请求', async () => {
  const { shouldLoadMore } = await import(pagingUrl)
  assert.equal(shouldLoadMore({ loading: false, hasMore: true }), true)
  assert.equal(shouldLoadMore({ loading: true, hasMore: true }), false, '在途单飞')
  assert.equal(shouldLoadMore({ loading: false, hasMore: false }), false, '没有下一页')
  assert.equal(shouldLoadMore(null), false)
})

test('变异反证：把 append 的 offset 改成「本页条数」后判据必须红', async () => {
  const broken = await loadMutated(PAGING_PATH, (s) => s.replace(
    'return { offset: loaded, hasMore: !!hasMore, fullLoaded: false }',
    'return { offset: 50, hasMore: !!hasMore, fullLoaded: false }'))
  const got = broken.nextHasMoreState({ mode: 'append', loaded: 100, hasMore: true })
  assert.equal(got.offset, 50)
  assert.notEqual(got.offset, 100, '变异后必须不再等于累计行数，否则判据是假绿')
})

// ---------- 统计 / 时间轴派生（整表快照） ----------

const sample = [
  { id: 1, 姓名: '张三', student_id: 11, 类型: '病假', 状态: '请假中', created_at: '2026-12-01 08:00', 开始时间: '2026-12-01 09:00' },
  { id: 2, 姓名: '张三', student_id: 11, 类型: '事假', 状态: '已返校', created_at: '2026-12-02 08:00', 开始时间: '2026-12-02 09:00', 返校时间: '2026-12-02 15:00' },
  { id: 3, 姓名: '李四', student_id: 12, 类型: '其他', 状态: '请假中', created_at: '2026-12-03 08:00' },
]

test('统计条：按身份汇总，同名同人合并，次数正确', async () => {
  const { buildLeaveStats } = await import(summaryUrl)
  const rows = buildLeaveStats(sample)
  assert.equal(rows.length, 2, '张三两条 + 李四一条 = 2 人')
  const zhang = rows.find(r => r.姓名 === '张三')
  assert.equal(zhang.合计, 2)
  assert.equal(zhang.病假, 1)
  assert.equal(zhang.事假, 1)
  assert.equal(rows.find(r => r.姓名 === '李四').合计, 1)
})

test('统计条：同名不同人（student_id 不同）不合并，补 #id 后缀', async () => {
  const { buildLeaveStats } = await import(summaryUrl)
  const rows = buildLeaveStats([
    { id: 1, 姓名: '王五', student_id: 21, 类型: '病假' },
    { id: 2, 姓名: '王五', student_id: 22, 类型: '事假' },
  ])
  assert.equal(rows.length, 2, '同名不同 id 必须两条')
  assert.ok(rows.every(r => /（#\d+）$/.test(r.姓名)), '两行都要带 #id 才能区分')
})

test('时间轴：一条记录最多三类节点，缺字段不生成', async () => {
  const { buildLeaveTimeline } = await import(summaryUrl)
  const nodes = buildLeaveTimeline(sample)
  assert.equal(nodes.length, 6, '张三 id1 两节点 + id2 三节点 + 李四 id3 一节点 = 6')
  assert.ok(nodes.some(n => n.key === '2-return'), '返校节点要生成')
  assert.ok(!nodes.some(n => n.key === '3-return'), '无返校时间不生成返校节点')
})

test('变异反证：统计条改成按姓名合并后，同名不同人的判据必须红', async () => {
  const broken = await loadMutated(SUMMARY_PATH, (s) => s.replace(
    'const key = personKeyOfRecord(l)', "const key = String(l.姓名 || '')"))
  const rows = broken.buildLeaveStats([
    { id: 1, 姓名: '王五', student_id: 21, 类型: '病假' },
    { id: 2, 姓名: '王五', student_id: 22, 类型: '事假' },
  ])
  assert.equal(rows.length, 1, '变异后同名被错误合并，判据必须红')
})

// ---------- 接线：组件确实按这套口径接了 ----------

test('接线：请假页首屏走分页、今日页走 scope=today、记录表接 scroll-end', () => {
  // @pin student-frontend/src/views/LeaveManagement.vue#*
  const main = fs.readFileSync(abs('student-frontend/src/views/LeaveManagement.vue'), 'utf8')
  // @pin student-frontend/src/views/LeaveRecordsTab.vue#*
  const tab = fs.readFileSync(abs('student-frontend/src/views/LeaveRecordsTab.vue'), 'utf8')

  // 首屏记录页必须带 limit/offset，不再是裸 /leaves 全量
  assert.match(main, /axios\.get\(`\$\{API\}\/leaves`, \{ params: \{ limit: RECORDS_PAGE_SIZE, offset: 0 \}/,
    '首屏必须只拉一页，不能全量')
  // 今日页 / 铃铛的数据必须来自 scope=today 的独立集合
  assert.match(main, /scope: 'today'/, '今日 scoped 必须单独拉')
  assert.match(main, /activeLeaves = computed\(\(\) => todayLeaves\.value/, '今日页不能读分页数组')
  // 统计条/时间轴走服务端聚合，不读分页的 leaves（原来为它们单独拉全量是长任务来源）
  assert.match(main, /axios\.get\(`\$\{API\}\/leaves\/stats`\)/, '统计条要走 /api/leaves/stats')
  assert.match(main, /leaveStatRows\.value = data\.stats/, '统计行要由服务端结果填充')
  assert.match(main, /timelineNodes\.value = data\.timeline/, '时间轴要由服务端结果填充')
  assert.doesNotMatch(main, /allLeaves/, '不该再为统计拉整表快照')
  // 记录表必须接滚动钩子才能续页
  assert.match(tab, /@scroll-end="ctx\.loadMoreRecords\(\)"/, '表格没接 scroll-end，滚到底不会加载')
})

test('变异反证：把首屏分页参数去掉后，接线判据必须红', () => {
  // @pin student-frontend/src/views/LeaveManagement.vue#*
  const src = fs.readFileSync(abs('student-frontend/src/views/LeaveManagement.vue'), 'utf8')
  const mutated = src.replace(
    /axios\.get\(`\$\{API\}\/leaves`, \{ params: \{ limit: RECORDS_PAGE_SIZE, offset: 0 \} \}\)/,
    'axios.get(`${API}/leaves`)')
  assert.notEqual(mutated, src, '变异没生效')
  assert.doesNotMatch(mutated, /axios\.get\(`\$\{API\}\/leaves`, \{ params: \{ limit: RECORDS_PAGE_SIZE, offset: 0 \}/,
    '去掉分页参数后判据必须红')
})
