// =========================================================================
// leaveStats.js —— 请假统计条 + 时间轴的服务端派生
//
// 原来记录页为算这两份视图单独拉一次全量 /api/leaves 到浏览器，再在前端逐条展开。
// 这里把同一份口径放在服务端：一次请求下发 { stats, timeline }，
// 记录表继续走游标分页，两件事彻底解耦。
//
// 逐行对应 student-frontend/src/utils/leaveSummary.js 的 buildLeaveStats / buildLeaveTimeline，
// 身份 key 走 services/personKey.js（与前端 dutyPersonKey.js 同口径）。
// 改动前先看 testjs/units/student/leave-stats.test.js 的逐项对拍用例。
// =========================================================================
const { db } = require('../db')
const { personKeyOfRecord } = require('./personKey')

const zhCollator = new Intl.Collator('zh')

// 按身份汇总请假次数；同名不同人补 #id 后缀，避免统计表出现两行一样的名字。
function buildStats(rows) {
  const map = new Map()
  for (const l of rows || []) {
    if (!l) continue
    const key = personKeyOfRecord(l)
    let row = map.get(key)
    if (!row) {
      row = {
        key,
        姓名: String(l.姓名 || '').trim() || '未知',
        病假: 0,
        事假: 0,
        其他: 0,
        合计: 0,
      }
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

// 每条记录展开 0~3 个时间轴节点（申请 / 离开 / 返校），顺序与库表 position 一致。
function buildTimeline(rows) {
  const arr = []
  for (const l of rows || []) {
    if (!l) continue
    const cat = l.类型 || '请假'
    const name = l.姓名 || ''
    if (l.created_at) {
      arr.push({
        key: `${l.id}-apply`, type: 'apply', time: l.created_at,
        text: `${name} 申请请假（${cat}）`, category: cat,
      })
    }
    if (l.开始时间) {
      arr.push({
        key: `${l.id}-leave`, type: 'leave', time: l.开始时间,
        text: `${name} 请假（${cat}）离开校园`, category: cat,
      })
    }
    if (l.状态 === '已返校' && l.返校时间) {
      arr.push({
        key: `${l.id}-return`, type: 'return', time: l.返校时间,
        text: `${name} 返校`, category: cat,
      })
    }
  }
  return arr
}

function stats() {
  const rows = db.prepare('SELECT * FROM leave_records ORDER BY position, id').all()
  return { stats: buildStats(rows), timeline: buildTimeline(rows) }
}

module.exports = { stats, buildStats, buildTimeline }
