// =========================================================================
// leaveOverdue.js —— 标题铃铛「有几位同学需要销假」的服务端出口
//
// 原来 useOverdueLeaveBadge 每次启动 / 登录 / 换班 / 回焦 / 10 分钟轮询
// 都拉一次**整表** /api/leaves 到浏览器再 filter。这里只下发命中的名单和数量。
//
// 口径必须与前端 isOverdueLeave() 完全一致（见 utils/dateTime.js 的分钟精度）：
//   状态 = '请假中' 且 结束时间非空 且 结束时间 <= 当前时间
// 注意这不是 utils/leaveState.js 的 leavesOn（「今天在不在校」）——
// 后者会把已过期未销假的记录排除掉，铃铛数字和通知名单就对不上了。
// =========================================================================
const { db } = require('../db')
const { now } = require('../utils/sql')

// 只取通知中心会用的字段；full leave 行仍由 /api/leaves 提供。
function selectOverdue(at = now()) {
  return db.prepare(
    `SELECT id, student_id, 姓名, 类型, 开始时间, 结束时间, 状态, 返校时间
     FROM leave_records
     WHERE 状态 = '请假中' AND 结束时间 IS NOT NULL AND 结束时间 <= ?
     ORDER BY position, id`
  ).all(at)
}

function overdue() {
  const rows = selectOverdue()
  return { count: rows.length, rows }
}

module.exports = { selectOverdue, overdue }
