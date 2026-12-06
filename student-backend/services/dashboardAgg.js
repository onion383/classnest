// ==================== 首屏聚合的 SQL 出口 ====================
// routes/dashboard.js 只保留编排与降级；这里负责「只取首页要用的列/聚合」，
// 避免 students / fee_records 整表读进内存（K03-09）。
const { db } = require('../db')

// 首页值日卡片只需要 id → 姓名；电话/备注等列一律不下发、不读入。
function studentsLite() {
  return db.prepare('SELECT id, 姓名 FROM students').all()
}

// 座位/值日概览用：除展示姓名外还要用学号区分同名学生（值日指数列表），
// 但其余列（电话/备注/缴费…）一律不下发。
function studentsBrief() {
  return db.prepare('SELECT id, 姓名, 学号 FROM students').all()
}

// 余额 / 本月收入 / 本月支出 / 总条数，口径与改造前 JS 累加逐行对齐：
//   支出记负、其余记正；月份按 收支时间 前 7 位比较（与前端 YYYY-MM 同口径）。
function feeSummary(monthPrefix) {
  return db.prepare(`
    SELECT
      COUNT(*) AS count,
      COALESCE(SUM(CASE WHEN TRIM(收支类型) = '支出' THEN -ABS(COALESCE(收支金额, 0)) ELSE ABS(COALESCE(收支金额, 0)) END), 0) AS balance,
      COALESCE(SUM(CASE WHEN SUBSTR(COALESCE(收支时间, ''), 1, 7) = ? AND TRIM(收支类型) <> '支出'
                        THEN ABS(COALESCE(收支金额, 0)) ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN SUBSTR(COALESCE(收支时间, ''), 1, 7) = ? AND TRIM(收支类型) = '支出'
                        THEN ABS(COALESCE(收支金额, 0)) ELSE 0 END), 0) AS expense
    FROM fee_records
  `).get(monthPrefix, monthPrefix)
}

// =========================================================================
// 首页「今日派生」视图：后端读到的 schedule/duty/leaves/activities/countdowns
// 本来就够全，顺手算好今日卡片，不必把它们整包下发到浏览器再逐条筛。
// 口径逐行对应 DashboardView 的 7 个 computed 与 utils/leaveState.js 的 leavesOn；
// testjs/units/seat/dashboard-today.test.js 用独立基准逐项对拍。
// =========================================================================
const day10 = (v) => String(v == null ? '' : v).slice(0, 10)

// 周一=0…周五=4，周末=-1（与 DashboardView.getWeekDayIndex 一致）
function weekIndexOf(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day10(dayStr))
  if (!m) return -1
  const wd = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()
  return wd === 0 || wd === 6 ? -1 : wd - 1
}

// 「今天在请假中」：状态=请假中 且 开始<=今天<=结束（结束空看作还假）
// 与前端 utils/leaveState.js isOnLeaveOn 同口径；有开始时间缺失一律不计。
function onLeaveOn(l, day) {
  if (!l || l.状态 !== '请假中') return false
  const start = day10(l.开始时间)
  if (!start || start > day) return false
  const end = day10(l.结束时间)
  return !(end && end < day)
}

function buildToday({ today, students = [], schedule = {}, duty = {}, countdowns = [], leaves = [], activities = [] } = {}) {
  const day = day10(today)
  const weekIndex = weekIndexOf(day)
  const onLeave = (leaves || []).filter((l) => onLeaveOn(l, day))

  // 今日课程列表：行下标对应 periods[i]，列取今天那一列
  const cells = Array.isArray(schedule.cells) ? schedule.cells : []
  const periods = Array.isArray(schedule.settings && schedule.settings.periods) ? schedule.settings.periods : []
  const todayCourses = []
  const todayCourseList = []
  for (let i = 0; i < cells.length; i++) {
    const cell = Array.isArray(cells[i]) && weekIndex >= 0 ? cells[i][weekIndex] : null
    const course = cell && cell.course ? cell.course : ''
    if (!course) continue
    todayCourses.push(course)
    const p = periods[i] || {}
    const time = `${p.start || '00:00'}${p.end ? `~${p.end}` : ''}`
    todayCourseList.push({ no: i + 1, course, time })
  }

  // 今日值日：cells[task] 用中文星期名（settings.days），缺名字时回退数字列索引
  const dutyItems = Array.isArray(duty.settings && duty.settings.items) ? duty.settings.items : []
  const days = Array.isArray(duty.settings && duty.settings.days) ? duty.settings.days : ['周一', '周二', '周三', '周四', '周五']
  const dayName = days[weekIndex]
  const dutyCells = duty.cells || {}
  const todayDuties = []
  for (const item of dutyItems) {
    const task = typeof item === 'string' ? item : ((item && (item.名称 || item.name)) || item)
    let people = []
    if (dutyCells[task]) {
      const byDay = dutyCells[task]
      const dayCell = dayName ? byDay[dayName] : null
      people = dayCell !== undefined && dayCell !== null ? dayCell : (byDay[weekIndex] || [])
    }
    if (!((typeof task === 'string' && task) || (Array.isArray(people) && people.length))) continue
    todayDuties.push({ task, people })
  }

  // 最近倒计时：只算今天及以后，取天数差最小的一条的
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(day)
  const todayDate = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : new Date()
  todayDate.setHours(0, 0, 0, 0)
  let nearestCountdown = null
  let nearestDays = Infinity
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
    .filter((a) => day10(a.开始时间 || a.created_at) === day)
    .map((a) => ({ 主题: a.主题, 开始时间: a.开始时间, created_at: a.created_at }))

  const total = Array.isArray(students) ? students.length : 0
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

module.exports = { studentsLite, studentsBrief, feeSummary, buildToday }
