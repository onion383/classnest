// =========================================================================
// dashboard-today.test.js —— 首页 7 个「今日派生」下沉后的口径锁
//
// 原来 DashboardView 拿到全量 leaves/activities/schedule/duty/countdowns，
// 在浏览器里跑 7 个 computed 逐条筛出今日卡片。现在后端 /api/dashboard
// 顺手算好 today 视图下发，整包不再传。
// 本文件用「改造前前端算法」的独立快照逐项对拍，锁住：
//   ① 请假跨天首尾都算、未开始/已过期不算（与 utils/leaveState.js 同口径）；
//   ② 今日课程按周三列、值日按中文星期名优先、最近倒计时天数、今日活动前缀；
//   ③ 响应不再下发 schedule/duty/countdowns/leaves/activities 整包；
//   ④ 变异反证：把请假结束日判断摘掉后，已过期记录会混进今日请假。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

// dashboardAgg 顶层 require('../db')，必须先建夹具设好主密钥/DATA_DIR 再 require。
const fx = createBackendDb({ label: 'dashboard-today' })
test.after(() => fx.close())

const TODAY = '2026-09-02' // 周三

// ---------- 独立对照：改造前 DashboardView 的 7 个 computed ----------
const day10 = (v) => String(v == null ? '' : v).slice(0, 10)
function oldWeekIndex(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day10(dayStr))
  if (!m) return -1
  const wd = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()
  return wd === 0 || wd === 6 ? -1 : wd - 1
}
function oldOnLeave(l, day) {
  if (!l || l.状态 !== '请假中') return false
  const start = day10(l.开始时间)
  if (!start || start > day) return false
  const end = day10(l.结束时间)
  if (end && end < day) return false
  return true
}
function oldToday({ students, schedule, duty, countdowns, leaves, activities }) {
  const wi = oldWeekIndex(TODAY)
  const onLeave = (leaves || []).filter((l) => oldOnLeave(l, TODAY))
  const cells = Array.isArray(schedule.cells) ? schedule.cells : []
  const periods = Array.isArray(schedule.settings && schedule.settings.periods) ? schedule.settings.periods : []
  const todayCourses = []
  const todayCourseList = []
  for (let i = 0; i < cells.length; i++) {
    const cell = Array.isArray(cells[i]) && wi >= 0 ? cells[i][wi] : null
    const course = cell && cell.course ? cell.course : ''
    if (!course) continue
    todayCourses.push(course)
    const p = periods[i] || {}
    const time = `${p.start || '00:00'}${p.end ? `~${p.end}` : ''}`
    todayCourseList.push({ no: i + 1, course, time })
  }
  const items = Array.isArray(duty.settings && duty.settings.items) ? duty.settings.items : []
  const days = Array.isArray(duty.settings && duty.settings.days) ? duty.settings.days : ['周一', '周二', '周三', '周四', '周五']
  const dayName = days[wi]
  const dc = duty.cells || {}
  const todayDuties = []
  for (const item of items) {
    const task = typeof item === 'string' ? item : ((item && (item.名称 || item.name)) || item)
    let people = []
    if (dc[task]) {
      const byDay = dc[task]
      const cell = dayName ? byDay[dayName] : null
      people = cell !== undefined && cell !== null ? cell : (byDay[wi] || [])
    }
    if (!((typeof task === 'string' && task) || (Array.isArray(people) && people.length))) continue
    todayDuties.push({ task, people })
  }
  const y = Number(TODAY.slice(0, 4)), mo = Number(TODAY.slice(5, 7)), d = Number(TODAY.slice(8, 10))
  const todayDate = new Date(y, mo - 1, d)
  todayDate.setHours(0, 0, 0, 0)
  let nearestCountdown = null, nearestDays = Infinity
  for (const c of countdowns || []) {
    if (!c || !c.截止日) continue
    const deadline = new Date(c.截止日)
    if (isNaN(deadline.getTime())) continue
    deadline.setHours(0, 0, 0, 0)
    const diff = Math.ceil((deadline - todayDate) / (1000 * 60 * 60 * 24))
    if (diff >= 0 && diff < nearestDays) {
      nearestDays = diff
      nearestCountdown = { ...c, days: c.包含这一天 ? diff + 1 : diff }
    }
  }
  const todayActivities = (activities || [])
    .filter((a) => day10(a.开始时间 || a.created_at) === TODAY)
    .map((a) => ({ 主题: a.主题, 开始时间: a.开始时间, created_at: a.created_at }))
  const total = (students || []).length
  return {
    attendance: { total, onLeave: onLeave.length, present: Math.max(0, total - onLeave.length) },
    currentLeaveList: onLeave.map((l) => ({ id: l.id, 姓名: l.姓名, 开始时间: l.开始时间 })),
    todayCourses,
    todayCourseCount: todayCourses.filter(Boolean).length,
    todayCourseList,
    todayDuties,
    nearestCountdown,
    todayActivities,
  }
}

const INPUT = {
  today: TODAY,
  students: [{ id: 1, 姓名: '甲' }, { id: 2, 姓名: '乙' }, { id: 3, 姓名: '丙' }],
  leaves: [
    { id: 1, 姓名: '甲', 状态: '请假中', 开始时间: '2026-09-01 08:00', 结束时间: '2026-09-03 08:00' },
    { id: 2, 姓名: '乙', 状态: '请假中', 开始时间: '2026-09-05 08:00', 结束时间: null },
    { id: 3, 姓名: '丙', 状态: '请假中', 开始时间: '2026-08-30 08:00', 结束时间: '2026-09-01 08:00' },
    { id: 4, 姓名: '甲', 状态: '已返校', 开始时间: '2026-09-02 08:00', 结束时间: null },
  ],
  schedule: {
    cells: [
      [{ course: '语文' }, { course: '数学' }, { course: '英语' }, null, null],
      [null, null, { course: '物理' }, null, null],
      [null, null, null, null, null],
    ],
    settings: { periods: [{ start: '08:00', end: '08:45' }, { start: '09:00', end: '09:45' }] },
  },
  duty: {
    cells: { 扫地: { 周三: [1] }, 擦黑板: { 2: [2] } },
    settings: { days: ['周一', '周二', '周三', '周四', '周五'], items: ['扫地', { 名称: '擦黑板' }] },
  },
  countdowns: [
    { id: 1, 名称: '月考', 截止日: '2026-09-05', 包含这一天: true },
    { id: 2, 名称: '测验', 截止日: '2026-09-03', 包含这一天: false },
    { id: 3, 名称: '过期', 截止日: '2026-08-01', 包含这一天: false },
  ],
  activities: [
    { 主题: '今日活动', 开始时间: '2026-09-02 10:00', created_at: '2026-09-01 20:00' },
    { 主题: '昨日活动', 开始时间: '2026-09-01 10:00', created_at: '2026-09-01 09:00' },
  ],
}

test('buildToday 的 8 个字段逐项等于旧前端 computed', () => {
  const { buildToday } = require('../../../student-backend/services/dashboardAgg')
  const got = buildToday(INPUT)
  const want = oldToday(INPUT)
  for (const key of Object.keys(want)) assert.deepEqual(got[key], want[key], `${key} 口径必须与旧前端一致`)
  assert.deepEqual(got.attendance, { total: 3, onLeave: 1, present: 2 })
  assert.equal(got.todayCourseList.length, 2, '周三两节课')
  assert.equal(got.nearestCountdown.名称, '测验')
  assert.equal(got.todayActivities.length, 1)
})

test('变异反证：摘掉请假结束日判断后，已过期记录会混进今日请假', () => {
  const mut = loadMutated('student-backend/services/dashboardAgg.js', (s) => s.replace(
    '  return !(end && end < day)', '  return true'
  ))
  const broken = mut.buildToday(INPUT)
  const good = require('../../../student-backend/services/dashboardAgg').buildToday(INPUT)
  assert.equal(broken.attendance.onLeave, 2, '变异后过期假被算进来')
  assert.equal(good.attendance.onLeave, 1, '正常实现只算覆盖今天的假')
})

test('接口集成：响应带 today，且不再下发整包 schedule/duty/leaves/activities/countdowns', async () => {
  const conn = fx.conn
  conn.prepare('INSERT INTO students (id, 姓名) VALUES (1, ?), (2, ?)').run('甲', '乙')
  const insLeave = conn.prepare(
    `INSERT INTO leave_records (id, position, student_id, 姓名, 类型, 开始时间, 结束时间, 状态)
     VALUES (?,?,?,?,?,?,?,?)`
  )
  insLeave.run(1, 1, 1, '甲', '病假', `${TODAY} 08:00`, `${TODAY} 17:00`, '请假中')
  await fx.mount('/api/dashboard', 'student-backend/routes/dashboard.js')
  const res = await fx.call('GET', '/api/dashboard')
  assert.equal(res.status, 200)
  const body = res.json
  assert.ok(body.today, '必须带 today 视图')
  assert.equal(body.today.attendance.total, 2)
  for (const k of ['schedule', 'duty', 'leaves', 'activities', 'countdowns']) {
    assert.equal(body[k], undefined, `${k} 不该再整包下发`)
  }
})
