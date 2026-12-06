// =========================================================================
// scoreStats.js —— 加分统计的全量聚合（服务端出口）
//
// 原来统计页把整张成绩表拉到前端，再在浏览器里按人/小组聚合、排序、补同名后缀。
// 一学期上千条记录时，这几轮全量计算加上 Vue 的响应式代理会堵住主线程（INP 长任务）。
// 这里把同一份口径放到服务端：SQL 只取聚合需要的列，JS 做分组与展示后处理，
// 一次返回三种统计方式（add/sub/net），前端切统计方式零请求、零计算。
//
// 口径对应 student-frontend/src/utils/scoreAggregate.js 的 aggregatePersonal /
// ScoreManagement.vue 的小组分支；personKey 与 utils/dutyPersonKey.js 同口径
// （student_id 优先、姓名兜底）。改动前先看 testjs/units/student/score-stats.test.js
// 的「与旧前端算法逐项一致」用例，别只改一边。
// =========================================================================
const { db } = require('../db')
const { personKeyOfRecord } = require('./personKey')

function rowsOf(source) {
  const where = source === 'group'
    ? " WHERE source = 'group'"
    : source === 'personal'
      ? " WHERE (source IS NULL OR source <> 'group')"
      : ''
  // 与 scoreStore.list 同源同过滤同排序 —— 同分时靠这个 ORDER BY 决定谁先出现，
  // 前端旧算法用的是稳定 sort，输入顺序不一致会导致「同分两人先后」对不上。
  return db.prepare(
    `SELECT student_id, 姓名, 学号, 类型, 分值, group_name FROM score_records${where} ORDER BY 加分时间 DESC, id DESC`
  ).all()
}

function bump(o, type, value) {
  if (type === '扣分') o.sub += value
  else o.add += value
}

// 分组：个人按「身份」key，小组按 group_name。两条分支共用后续 mode 计算。
function groupRows(rows, source) {
  const map = new Map()
  for (const r of rows || []) {
    if (!r) continue
    const value = Number(r.分值) || 0
    if (source === 'group') {
      const name = r.group_name || '未命名小组'
      let o = map.get(name)
      if (!o) { o = { key: `group:${name}`, name, xuehao: '', add: 0, sub: 0 }; map.set(name, o) }
      bump(o, r.类型, value)
      continue
    }
    const key = personKeyOfRecord(r)
    let o = map.get(key)
    if (!o) {
      o = {
        key,
        name: String(r.姓名 == null ? '' : r.姓名).trim() || '未命名',
        xuehao: String(r.学号 == null ? '' : r.学号).trim(),
        add: 0,
        sub: 0,
      }
      map.set(key, o)
    }
    bump(o, r.类型, value)
  }
  return [...map.values()]
}

function finish(entries, mode, withIdSuffix) {
  const valueOf = (o) => mode === 'sub' ? o.sub : mode === 'net' ? o.add - o.sub : o.add
  const rows = entries
    .map((o) => ({ key: o.key, name: o.name, xuehao: o.xuehao, value: valueOf(o) }))
    .filter((o) => o.value !== 0)
    .sort((a, b) => b.value - a.value)

  // 个人模式同名两人：补学号/#id，否则两行长得一模一样
  if (withIdSuffix) {
    const nameCount = new Map()
    for (const r of rows) nameCount.set(r.name, (nameCount.get(r.name) || 0) + 1)
    for (const r of rows) {
      if (nameCount.get(r.name) <= 1) continue
      const tag = r.xuehao || (String(r.key).startsWith('id:') ? `#${String(r.key).slice(3)}` : '')
      if (tag) r.name = `${r.name}（${tag}）`
    }
  }

  // 去掉 xuehao：界面只消费 key/name/value/_max，不暴露额外字段
  const max = rows.reduce((m, r) => Math.max(m, Math.abs(r.value)), 0)
  return rows.map((r) => ({
    key: r.key,
    name: r.name,
    value: r.value,
    _max: Number.isFinite(max) && max > 0 ? max : 1,
  }))
}

// 一次返回三种统计方式；source='group' 走小组分支（无同名补后缀）。
function statsBySource(source) {
  const entries = groupRows(rowsOf(source), source === 'group' ? 'group' : 'personal')
  const withIdSuffix = source !== 'group'
  return {
    add: finish(entries, 'add', withIdSuffix),
    sub: finish(entries, 'sub', withIdSuffix),
    net: finish(entries, 'net', withIdSuffix),
  }
}

module.exports = { statsBySource, personKeyOfRecord }
