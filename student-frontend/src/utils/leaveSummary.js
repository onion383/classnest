// 请假记录的两种「整表派生视图」：按身份统计 / 时间轴节点。
//
// 抽成纯函数的原因：记录页表格走游标分页（首屏一页，leaves 只是前几页），
// 但统计条与时间轴要的是全表 —— 这两处用独立的全量快照算，不能读分页数组，
// 否则统计条会随滚动一条条变大、时间轴漏掉没加载的记录。
// 纯函数可在 Node 下真跑，配变异反证；Vue 组件只负责取数 + 传参。

import { zhCollator } from './collator.js'
import { personKeyOfRecord } from './dutyPersonKey.js'

/**
 * 按身份汇总请假次数（student_id 优先，姓名只作显示）。
 * 同名不同人补 #id 后缀，避免统计表里两行一模一样。
 * @param {Array} rows 全量请假记录
 * @returns {Array<{key,姓名,病假,事假,其他,合计}>} 按合计降序、姓名升序
 */
export function buildLeaveStats(rows) {
  const map = new Map()
  for (const l of rows || []) {
    const key = personKeyOfRecord(l)
    let row = map.get(key)
    if (!row) {
      row = { key, 姓名: String(l.姓名 || '').trim() || '未知', 病假: 0, 事假: 0, 其他: 0, 合计: 0 }
      map.set(key, row)
    }
    if (l.类型 === '病假') row.病假++
    else if (l.类型 === '事假') row.事假++
    else row.其他++
    row.合计++
  }
  const out = [...map.values()]
  const nameCount = new Map()
  for (const r of out) nameCount.set(r.姓名, (nameCount.get(r.姓名) || 0) + 1)
  for (const r of out) {
    if (nameCount.get(r.姓名) <= 1) continue
    if (String(r.key).startsWith('id:')) r.姓名 = `${r.姓名}（#${String(r.key).slice(3)}）`
  }
  return out.sort((a, b) => b.合计 - a.合计 || zhCollator.compare(a.姓名, b.姓名))
}

/**
 * 全量请假记录 → 时间轴节点（申请 / 离开 / 返校三类事件）。
 * @param {Array} rows 全量请假记录
 * @returns {Array<{key,type,time,text,category}>}
 */
export function buildLeaveTimeline(rows) {
  const arr = []
  for (const l of rows || []) {
    const cat = l.类型 || '请假'
    const name = l.姓名 || ''
    if (l.created_at) arr.push({ key: `${l.id}-apply`, type: 'apply', time: l.created_at, text: `${name} 申请请假（${cat}）`, category: cat })
    if (l.开始时间) arr.push({ key: `${l.id}-leave`, type: 'leave', time: l.开始时间, text: `${name} 请假（${cat}）离开校园`, category: cat })
    if (l.状态 === '已返校' && l.返校时间) arr.push({ key: `${l.id}-return`, type: 'return', time: l.返校时间, text: `${name} 返校`, category: cat })
  }
  return arr
}
