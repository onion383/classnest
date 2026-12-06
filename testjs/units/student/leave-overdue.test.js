// =========================================================================
// leave-overdue.test.js —— 标题铃铛待销假名单的服务端口径锁
//
// 原来 useOverdueLeaveBadge 每次启动 / 回焦 / 轮询都拉整表 /api/leaves 到前端
// 再 filter；现在 GET /api/leaves/overdue 只回 {count, rows}。
// 本文件锁三件事：
//   ① 后端筛选口径 = 前端 isOverdueLeave（请假中 + 有结束时间 + 已到点）；
//   ② 只下发通知中心要用的列，不再整表下发；
//   ③ 前端接线确实改读新接口，且保留 inputRows 现成数据路径。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const ROOT = path.resolve(__dirname, '../../..')
const fx = createBackendDb({ label: 'leave-overdue' })

fx.conn.transaction(() => {
  const stu = fx.conn.prepare('INSERT OR IGNORE INTO students (id, 姓名) VALUES (?, ?)')
  for (const [id, name] of [[11, '甲'], [12, '乙'], [13, '丙'], [14, '丁'], [15, '戊']]) stu.run(id, name)
  const ins = fx.conn.prepare(
    `INSERT INTO leave_records
      (id, position, student_id, 姓名, 类型, 开始时间, 结束时间, 状态, 返校时间, 备注)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  )
  // 只有 id=1 命中；其余四个分别卡在「未到点 / 无结束时间 / 已返校 / 边界后一分钟」
  ins.run(1, 1, 11, '甲', '病假', '2020-01-01 07:00', '2020-01-01 08:00', '请假中', null, '逾期')
  ins.run(2, 2, 12, '乙', '事假', '2099-01-01 07:00', '2099-01-01 08:00', '请假中', null, '未来')
  ins.run(3, 3, 13, '丙', '病假', '2020-01-01 07:00', null, '请假中', null, '无结束')
  ins.run(4, 4, 14, '丁', '事假', '2020-01-01 07:00', '2020-01-01 08:00', '已返校', '2020-01-01 09:00', '已销')
  ins.run(5, 5, 15, '戊', '其他', '2099-09-10 07:00', '2099-09-10 10:01', '请假中', null, '边界后')
})()

let base
test.before(async () => { base = await fx.mount('/api/leaves', 'student-backend/routes/leaves.js') })
test.after(() => fx.close())

test('接口只回逾期名单与数量，口径与前端 isOverdueLeave 一致', async () => {
  const res = await fetch(`${base}/overdue`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.count, 1)
  assert.equal(body.rows.length, 1)
  assert.equal(body.rows[0].id, 1)
  assert.equal(body.rows[0].姓名, '甲')
  assert.equal(body.rows[0].状态, '请假中')
  assert.equal(body.备注, undefined, '不该把整行（含备注）下发')
})

test('分钟边界：结束时间恰好等于当前时刻算逾期，晚一分钟不算', () => {
  const { selectOverdue } = require('../../../student-backend/services/leaveOverdue')
  const at = '2099-09-10 10:01'
  const hit = selectOverdue(at)
  assert.ok(hit.some((r) => r.id === 5), '恰好到点应命中')
  const early = selectOverdue('2099-09-10 10:00')
  assert.ok(!early.some((r) => r.id === 5), '未到点不命中')
  assert.ok(early.some((r) => r.id === 1), '已过期的仍命中')
})

test('变异反证：把「已到点」写成「未到点」后，判据必须变红', () => {
  const mut = loadMutated('student-backend/services/leaveOverdue.js', (s) => s.replace(
    '结束时间 <= ?', '结束时间 >= ?'
  ))
  const ids = mut.selectOverdue('2099-09-10 10:01').map((r) => r.id)
  assert.ok(ids.includes(5), '变异后恰好到点不应命中')
  assert.ok(!ids.includes(1), '变异后已过期的反而被排除')
  const good = require('../../../student-backend/services/leaveOverdue').selectOverdue('2099-09-10 10:01').map((r) => r.id)
  assert.ok(good.includes(5) && good.includes(1), '正常实现必须命中两者')
})

test('接线：前端改读 /api/leaves/overdue，并保留 inputRows 现成数据路径', () => {
  const src = fs.readFileSync(path.join(ROOT, 'student-frontend/src/composables/useOverdueLeaveBadge.js'), 'utf8')
  assert.match(src, /axios\.get\('\/api\/leaves\/overdue'\)/, '全局刷新不能再拉整表')
  assert.doesNotMatch(src, /axios\.get\('\/api\/leaves'\)/, '旧的整表请求应已消失')
  assert.match(src, /if \(inputRows !== undefined\)/, '请假页传现成数据的路径要保留')
  assert.match(src, /isOverdueLeave\(r, now\)/, '现成数据路径仍走前端同口径筛选')
})
