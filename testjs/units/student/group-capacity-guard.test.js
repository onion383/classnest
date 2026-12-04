// =========================================================================
// group-capacity-guard.test.js —— 分组容量：提醒与写回校验各管各的
//
// 「每组人数」是分组规格，不是可超员的建议值：
//   · 写回校验只管单组不超上限（超了 400，没有确认凭证放行那条路）；
//   · 班里有学生没被分到组不是保存错误 —— 智能分组按上限截断，只写合规的组；
//   · 缺人靠 GET /capacity 的常驻提醒告诉老师去加组 / 调高上限。
// 这两件事不能混：曾经用「确认后放行」把超员组写进去，等于给自己设的规则开后门。
//
// 变异反证：①摘掉单组上限守卫；②容量算法不乘组数 —— 判据必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'group-capacity-guard' })
const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')
const post = (p, b) => fx.call('POST', p, b)

test.before(async () => { await fx.mount('/api/group-manage', 'student-backend/routes/groupManage.js') })
test.after(() => fx.close())

let shortDimId
// 3 名学生 / 1 个组 / 每组上限 2 → 容量 2，缺 1 人
function seedShort(c) {
  for (const n of ['甲', '乙', '丙']) c.prepare('INSERT INTO students (姓名) VALUES (?)').run(n)
  const dim = c.prepare(
    'INSERT INTO group_dimensions (name, leader_title, members_per_group, group_count) VALUES (?,?,?,?)'
  ).run('学习小组', '组长', 2, 1)
  shortDimId = Number(dim.lastInsertRowid)
  c.prepare('INSERT INTO groups (dimension_id, name, sort_order) VALUES (?,?,?)').run(shortDimId, '第一组', 1)
}
const membersOf = () => fx.conn.prepare('SELECT member_name FROM group_members ORDER BY sort_order').all().map((r) => r.member_name)
const apply = (body, dimId = shortDimId) => post(`/dimensions/${dimId}/apply-grouping`, body)

test('GET /capacity：全维度与单维度两种形状，缺人数与设置同口径', async () => {
  fx.reset({ seed: seedShort })
  const one = await fx.call('GET', `/capacity?dimId=${shortDimId}`)
  assert.equal(one.status, 200)
  assert.deepEqual(one.json, { id: shortDimId, name: '学习小组', groups: 1, perGroup: 2, students: 3, capacity: 2, shortage: 1 })

  const all = await fx.call('GET', '/capacity')
  assert.equal(all.status, 200, JSON.stringify(all.json))
  assert.deepEqual(all.json.dimensions.find((d) => d.id === shortDimId), one.json)

  const missing = await fx.call('GET', '/capacity?dimId=99999')
  assert.equal(missing.status, 404, '/capacity 不能被 /:dimId 抢先匹配')
})

test('容量不足不是保存错误：每组不超上限就正常写回', async () => {
  fx.reset({ seed: seedShort })
  // 智能分组按每组 2 人截断，只写 2 人，第 3 人落选（由提醒告诉老师）
  const r = await apply({ groups: [['甲', '乙']] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(membersOf(), ['甲', '乙'], '只写合规的两人')
  const cap = await fx.call('GET', `/capacity?dimId=${shortDimId}`)
  assert.equal(cap.json.shortage, 1, '落选的人仍算容量缺口，提醒不会消失')
})

test('每组超上限一律 400，带 _capacityAck 也不放行', async () => {
  fx.reset({ seed: seedShort })
  for (const body of [
    { groups: [['甲', '乙', '丙']] },
    { groups: [['甲', '乙', '丙']], _capacityAck: true },
    { groups: [['甲', '乙', '丙']], _capacityAck: { groups: 1, perGroup: 2, students: 3 } },
  ]) {
    const r = await apply(body)
    assert.equal(r.status, 400, `${JSON.stringify(body._capacityAck)} 不该让超员组写进去`)
    assert.match(r.json.error, /超过上限 2 人/)
    assert.deepEqual(membersOf(), [], '失败不许写进任何成员')
  }
})

test('容量够时单组上限照旧严格', async () => {
  fx.reset({ seed: (c) => {
    seedShort(c)
    c.prepare('INSERT INTO groups (dimension_id, name, sort_order) VALUES (?,?,?)').run(shortDimId, '第二组', 2)
  } })
  const cap = await fx.call('GET', `/capacity?dimId=${shortDimId}`)
  assert.equal(cap.json.shortage, 0, '2 组 × 2 人 = 4，够 3 人')
  const r = await apply({ groups: [['甲', '乙', '丙']] })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /超过上限 2 人/)
})

test('[变异反证] 摘掉单组上限守卫：同一判据必须红', () => {
  const src = read('student-backend/routes/groupManage.js')
  const anchor = 'if (count > perGroupLimit) {'
  const broken = src.replace(anchor, 'if (false) {')
  assert.notEqual(broken, src, '变异锚点未命中：上限守卫写法变了，需同步更新变异串')
  assert.throws(() => assert.match(broken, /if \(count > perGroupLimit\)/), /perGroupLimit/)
})

test('[变异反证] 容量算法改成不乘组数：真 HTTP 判据必须红', () => {
  const src = read('student-backend/services/groupDim.js')
  const anchor = 'const capacity = groups * perGroup;'
  const broken = src.replace(anchor, 'const capacity = perGroup;')
  assert.notEqual(broken, src, '变异锚点未命中：容量算法写法变了，需同步更新变异串')
  assert.throws(() => assert.match(broken, /groups \* perGroup/), /groups/)
})
