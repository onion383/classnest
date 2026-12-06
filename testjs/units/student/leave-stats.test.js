// =========================================================================
// leave-stats.test.js —— 请假统计/时间轴服务端派生的口径锁
//
// 原来记录页为了画统计条和时间轴，单独拉一次全量 /api/leaves 到浏览器再逐条展开。
// 现在 GET /api/leaves/stats 一次下发 { stats, timeline }。
// 本文件锁三件事：
//   ① stats 与「旧前端 buildLeaveStats」逐项一致（id 优先、同名补 #id、排序）；
//   ② timeline 与「旧前端 buildLeaveTimeline」逐项一致（申请/离开/返校三类节点）；
//   ③ 变异反证：摘掉 student_id 优先后，两个同名学生必须被合并（判据要抓到）。
//
// 对照实现只活在本测试里，是改造前前端算法的独立快照。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'leave-stats' })

const oldKey = (l) => {
  const raw = l.student_id
  const asId = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
  if (Number.isFinite(asId) && asId > 0) return `id:${asId}`
  const nm = String(l.姓名 || '').trim()
  return nm ? `name:${nm}` : 'name:'
}
const zh = new Intl.Collator('zh')
function oldStats(rows) {
  const map = new Map()
  for (const l of rows) {
    const key = oldKey(l)
    let r = map.get(key)
    if (!r) {
      r = { key, 姓名: String(l.姓名 || '').trim() || '未知', 病假: 0, 事假: 0, 其他: 0, 合计: 0 }
      map.set(key, r)
    }
    if (l.类型 === '病假') r.病假++
    else if (l.类型 === '事假') r.事假++
    else r.其他++
    r.合计++
  }
  const out = [...map.values()]
  const nameCount = new Map()
  for (const r of out) nameCount.set(r.姓名, (nameCount.get(r.姓名) || 0) + 1)
  for (const r of out) {
    if (nameCount.get(r.姓名) <= 1) continue
    if (String(r.key).startsWith('id:')) r.姓名 = `${r.姓名}（#${String(r.key).slice(3)}）`
  }
  return out.sort((a, b) => b.合计 - a.合计 || zh.compare(a.姓名, b.姓名))
}
function oldTimeline(rows) {
  const arr = []
  for (const l of rows) {
    const cat = l.类型 || '请假'
    const name = l.姓名 || ''
    if (l.created_at) arr.push({ key: `${l.id}-apply`, type: 'apply', time: l.created_at, text: `${name} 申请请假（${cat}）`, category: cat })
    if (l.开始时间) arr.push({ key: `${l.id}-leave`, type: 'leave', time: l.开始时间, text: `${name} 请假（${cat}）离开校园`, category: cat })
    if (l.状态 === '已返校' && l.返校时间) arr.push({ key: `${l.id}-return`, type: 'return', time: l.返校时间, text: `${name} 返校`, category: cat })
  }
  return arr
}

const seed = () => {
  fx.conn.transaction(() => {
    const stu = fx.conn.prepare('INSERT OR IGNORE INTO students (id, 姓名) VALUES (?, ?)')
    stu.run(1, '张三'); stu.run(2, '张三'); stu.run(3, '李四')
    const ins = fx.conn.prepare(
      `INSERT INTO leave_records (id, position, student_id, 姓名, 类型, 开始时间, 结束时间, 状态, 返校时间, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    )
    ins.run(1, 1, 1, '张三', '病假', '2026-09-01 08:00', '2026-09-03 08:00', '请假中', null, '2026-08-31 20:00')
    ins.run(2, 2, 2, '张三', '事假', '2026-09-05 08:00', null, '请假中', null, '2026-09-04 20:00')
    ins.run(3, 3, null, '张三', '其他', '2026-09-06 08:00', null, '已返校', '2026-09-06 17:00', '2026-09-05 20:00')
    ins.run(4, 4, 3, '李四', '病假', '2026-09-07 08:00', '2026-09-07 17:00', '已返校', '2026-09-07 17:00', '2026-09-06 20:00')
  })()
}
seed()

let base
test.before(async () => { base = await fx.mount('/api/leaves', 'student-backend/routes/leaves.js') })
test.after(() => fx.close())

const got = async () => (await fetch(`${base}/stats`)).json()
const rows = async () => (await fetch(base)).json().then((j) => j.data)

test('stats：逐项等于旧前端 buildLeaveStats（按 id 认人、同名补 #id、排序）', async () => {
  const [res, all] = await Promise.all([got(), rows()])
  assert.deepEqual(res.stats, oldStats(all))
  const byKey = Object.fromEntries(res.stats.map((r) => [r.key, r]))
  assert.ok(byKey['id:1'] && byKey['id:2'], '两个同名学生必须各占一条')
  assert.equal(byKey['id:1'].姓名, '张三（#1）')
  assert.equal(byKey['id:2'].姓名, '张三（#2）')
  assert.equal(byKey['name:张三'].姓名, '张三', '历史无 id 行不补 #id')
})

test('timeline：逐项等于旧前端 buildLeaveTimeline（申请/离开/返校三类）', async () => {
  const [res, all] = await Promise.all([got(), rows()])
  assert.deepEqual(res.timeline, oldTimeline(all))
  assert.equal(res.timeline.length, 10, '4 条记录 = 4 申请 + 4 离开 + 2 返校')
  assert.ok(res.timeline.every((n) => n.key && n.time && n.text))
})

test('变异反证：摘掉 student_id 优先后两个同名必须合并（判据会抓到）', () => {
  const mut = loadMutated('student-backend/services/personKey.js', (s) => s.replace(
    'if (Number.isFinite(asId) && asId > 0) return `id:${asId}`',
    'if (false) return `id:${asId}`'
  ))
  const broken = mut.personKeyOfRecord({ student_id: 1, 姓名: '张三' })
  assert.equal(broken, 'name:张三', '变异后应退化为按姓名')
  const good = require('../../../student-backend/services/personKey').personKeyOfRecord({ student_id: 1, 姓名: '张三' })
  assert.equal(good, 'id:1', '正常实现必须按 id')
})
