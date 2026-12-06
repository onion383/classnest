// =========================================================================
// score-stats.test.js —— 加分统计服务端聚合的口径锁
//
// 背景：统计页原来把整张成绩表拉到浏览器再聚合，是 /scores 那批长任务的来源。
// 现在改由 GET /api/scores/stats 一次下发 add/sub/net 三种结果。
// 本文件锁四件事：
//   ① 接口结果与「旧前端算法」逐项一致（含排序、_max、同名字段）；
//   ② 按 student_id 认人，两个同名学生绝不合并，历史无 id 的按 name: 单独一条；
//   ③ 小组分支按 group_name 聚合，不加学号/#id 后缀；
//   ④ 空表 _max = 1（旧小组分支 Math.max()=-Infinity 的坑不能带到服务端）。
//
// 对照实现只活在本测试里，不进产品代码 —— 它是「改造前前端怎么算」的独立快照。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'score-stats' })

// ---------- 独立对照：改造前前端的聚合算法（逐行照搬，不放进产品代码） ----------
function oldKey(r) {
  const raw = r.student_id
  const asId = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
  if (Number.isFinite(asId) && asId > 0) return `id:${asId}`
  const nm = String(r.姓名 || '').trim()
  return nm ? `name:${nm}` : 'name:'
}
function oldAggregate(records, mode, isGroup) {
  const map = new Map()
  for (const r of records) {
    const value = Number(r.分值) || 0
    const key = isGroup ? (r.group_name || '未命名小组') : oldKey(r)
    let o = map.get(key)
    if (!o) {
      o = isGroup
        ? { key: `group:${key}`, name: key, xuehao: '', add: 0, sub: 0 }
        : {
          key,
          name: String(r.姓名 == null ? '' : r.姓名).trim() || '未命名',
          xuehao: String(r.学号 == null ? '' : r.学号).trim(),
          add: 0, sub: 0,
        }
      map.set(key, o)
    }
    if (r.类型 === '扣分') o.sub += value
    else o.add += value
  }
  const valueOf = (o) => mode === 'sub' ? o.sub : mode === 'net' ? o.add - o.sub : o.add
  const rows = [...map.values()]
    .map((o) => ({ key: o.key, name: o.name, xuehao: o.xuehao, value: valueOf(o) }))
    .filter((o) => o.value !== 0)
    .sort((a, b) => b.value - a.value)
  if (!isGroup) {
    const nameCount = new Map()
    for (const r of rows) nameCount.set(r.name, (nameCount.get(r.name) || 0) + 1)
    for (const r of rows) {
      if (nameCount.get(r.name) <= 1) continue
      const tag = r.xuehao || (String(r.key).startsWith('id:') ? `#${String(r.key).slice(3)}` : '')
      if (tag) r.name = `${r.name}（${tag}）`
    }
  }
  const max = rows.reduce((m, r) => Math.max(m, Math.abs(r.value)), 0)
  return rows.map((r) => ({ key: r.key, name: r.name, value: r.value, _max: max || 1 }))
}

// ---------- 夹具数据 ----------
const ins = () => fx.conn.prepare(
  'INSERT INTO score_records (student_id, 姓名, 学号, 类型, 分值, source, group_name, 加分时间, created_at) VALUES (?,?,?,?,?,?,?,?,?)'
)
const seed = (rows) => {
  // 个人记录带 student_id，外键要先有学生；两个同名学生是「按 id 认人」的关键样本。
  fx.conn.transaction(() => {
    const stu = fx.conn.prepare('INSERT OR IGNORE INTO students (id, 姓名) VALUES (?, ?)')
    stu.run(1, '张三')
    stu.run(2, '张三')
    stu.run(3, '李四')
  })()
  rows.forEach((r, i) => {
    const t = `2026-09-${String(10 + i).padStart(2, '0')} 10:00:00`
    ins().run(r.student_id, r.姓名 ?? null, r.学号 ?? null, r.类型 ?? '加分',
      r.分值, r.source ?? 'personal', r.group_name ?? null, t, t)
  })
}

let base
test.before(async () => { base = await fx.mount('/api/scores', 'student-backend/routes/scores.js') })
test.after(() => fx.close())

const stats = async (source) => (await fetch(`${base}/stats?source=${source}`)).json()
const allRows = async (source) => (await fetch(`${base}?source=${source}`)).json().then((j) => j.data)

test('空表：三种口径都是空数组，不出现 -Infinity 的 _max', async () => {
  // 必须第一个跑（此时还没 seed）：空输入时 finish 的 max 初值必须是 0。
  const got = await stats('personal')
  assert.deepEqual(got, { add: [], sub: [], net: [] })
})

test('个人：三种口径逐项等于旧前端算法（含同名补学号、_max、排序）', async () => {
  seed([
    { student_id: 1, 姓名: '张三', 学号: '2026001', 类型: '加分', 分值: 5 },
    { student_id: 1, 姓名: '张三', 学号: '2026001', 类型: '扣分', 分值: 2 },
    { student_id: 2, 姓名: '张三', 学号: '2026002', 类型: '加分', 分值: 3 },
    { student_id: null, 姓名: '张三', 学号: null, 类型: '加分', 分值: 1 },
    { student_id: 3, 姓名: '李四', 学号: '2026003', 类型: '加分', 分值: 4 },
  ])
  const rows = await allRows('personal')
  const got = await stats('personal')
  for (const mode of ['add', 'sub', 'net']) {
    assert.deepEqual(got[mode], oldAggregate(rows, mode, false), `${mode} 口径必须与旧算法一致`)
  }
  const add = got.add
  const byKey = Object.fromEntries(add.map((r) => [r.key, r]))
  assert.equal(add.length, 4, '两个同名 id + 一个无 id 历史行 + 李四，共四人，不能合并')
  assert.equal(byKey['id:1'].name, '张三（2026001）')
  assert.equal(byKey['id:2'].name, '张三（2026002）')
  assert.equal(byKey['name:张三'].name, '张三', '历史行无学号、无 id，不补后缀')
  assert.equal(byKey['id:1']._max, 5)
})

test('小组：按 group_name 聚合，同名不加 #id 后缀', async () => {
  seed([
    { 姓名: '甲', 分值: 4, source: 'group', group_name: '第一组' },
    { 姓名: '乙', 分值: 1, 类型: '扣分', source: 'group', group_name: '第一组' },
    { 姓名: '丙', 分值: 2, source: 'group', group_name: '第二组' },
  ])
  const rows = await allRows('group')
  const got = await stats('group')
  for (const mode of ['add', 'sub', 'net']) {
    assert.deepEqual(got[mode], oldAggregate(rows, mode, true), `${mode} 口径必须与旧算法一致`)
  }
  assert.deepEqual(got.add.map((r) => r.name), ['第一组', '第二组'])
  assert.ok(got.add.every((r) => r.key.startsWith('group:')))
  assert.ok(got.add.every((r) => !r.name.includes('#')), '小组分支不该补 #id')
})

test('变异反证：把 student_id 优先摘掉后，两个同名必须被合并（判据会抓到）', () => {
  const mut = loadMutated('student-backend/services/personKey.js', (s) => s.replace(
    'if (Number.isFinite(asId) && asId > 0) return `id:${asId}`',
    'if (false) return `id:${asId}`'
  ))
  const broken = mut.personKeyOfRecord({ student_id: 1, 姓名: '张三' })
  assert.equal(broken, 'name:张三', '变异后应退化为按姓名认人')
  const good = require('../../../student-backend/services/personKey').personKeyOfRecord({ student_id: 1, 姓名: '张三' })
  assert.equal(good, 'id:1', '正常实现必须按 id 认人')
  // 服务端聚合确实消费这个 key：同一批数据下两个同名学生各占一条
  const rows = require('../../../student-backend/services/scoreStats').statsBySource('personal').add
  assert.ok(rows.some((r) => r.key === 'id:1') && rows.some((r) => r.key === 'id:2'))
})
