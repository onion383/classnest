// =========================================================================
// studentDeleteMessage.js —— 删除学生的确认文案（单源）
//
// 临时学生弹窗与学生管理表格的级联删除确认共用这一份，避免两处各写一套
// 「会删什么 / 怎么撤销」的说法。列表行尾的摘要（relText）是另一种用途，
// 只报数字，不在这里合并。
// =========================================================================

/**
 * 删除确认文案：有引用时逐行列影响 + 说明两个撤销途径；无引用时一句话。
 * @param {string} name 学生姓名
 * @param {{leave?:number, score?:number, seat?:number, duty?:number, group?:number, cadre?:number}} rel 引用计数
 * @returns {string} 可直接放进 ConfirmDialog 的 message（组件已开 whitespace-pre-line）
 */
export function studentDeleteMessage(name, rel) {
  const who = `「${String(name == null ? '' : name).trim() || '该学生'}」`
  const r = rel || {}
  const lines = []
  if (r.leave) lines.push(`${r.leave} 条请假记录`)
  if (r.score) lines.push(`${r.score} 条加减分记录`)
  if (r.seat) lines.push(`${r.seat} 个座位`)
  if (r.duty) lines.push(`${r.duty} 个值日岗位`)
  if (r.group) lines.push(`${r.group} 处小组成员`)
  if (r.cadre) lines.push(`${r.cadre} 个班干部职务`)
  if (!lines.length) return `确定删除${who}吗？`
  return [
    `删除${who}，会删除以下和该学生有关系的记录，可在提示条里或设置页的更改审查撤销`,
    ...lines.map((s) => `- ${s}`),
  ].join('\n')
}
