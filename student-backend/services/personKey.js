// =========================================================================
// personKey.js —— 服务端「这条记录属于谁」的统一标识
//
// 与 student-frontend/src/utils/dutyPersonKey.js 的 personKeyOfRecord 同口径：
//   id:<学生id>   有 student_id 就只认 id —— 名册里两个同名学生各算各的
//   name:<姓名>   历史/导入行缺 id 时才退回姓名
//
// 加分统计、请假统计都走这里。改口径必须同时改前端那一份，并跑
// testjs/units/student/score-stats.test.js 的对拍用例（旧前端算法独立快照）。
// =========================================================================

function personKeyOfRecord(r) {
  if (!r) return ''
  const raw = r.student_id
  const asId = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
  if (Number.isFinite(asId) && asId > 0) return `id:${asId}`
  const name = String(r.姓名 == null ? '' : r.姓名).trim()
  return name ? `name:${name}` : 'name:'
}

module.exports = { personKeyOfRecord }
