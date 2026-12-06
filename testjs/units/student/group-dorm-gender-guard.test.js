// =========================================================================
// group-dorm-gender-guard.test.js —— 内置宿舍写回的性别一致性
//
// 内置宿舍的组自带 gender（0=男 1=女），但智能分组写回是一个通用接口：
// 前端 bug 或绕过界面直接 POST 都可能把男生写进女生宿舍。这里钉住：
//   ① 宿舍维度性别不符 → 400，且一条成员都不落库；
//   ② 性别相符照常写回；普通维度不校验（允许混性别组）；
//   ③ 学生表没有「性别」自定义列时不误伤老库（前端提示兜住）；
//   ④ 变异反证：摘掉一致性守卫后，同一调用不再报错。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'group-dorm-gender' })
const SERVICE = 'student-backend/services/groupDim.js'
const ANCHOR = 'if (actual !== expected) {'

let dormDimId, plainDimId
const studentIds = () => Object.fromEntries(
  fx.conn.prepare('SELECT id, 姓名 FROM students ORDER BY id').all().map(r => [r.姓名, r.id])
)
const membersOf = () => fx.conn.prepare('SELECT member_name FROM group_members ORDER BY sort_order').all().map(r => r.member_name)
const apply = (dimId, groups, ids) => fx.call('POST', `/dimensions/${dimId}/apply-grouping`, { groups, studentIds: ids })

function seed(c, withGender = true) {
  if (withGender) c.exec('ALTER TABLE students ADD COLUMN 性别 TEXT')
  for (const [n, g] of [['男甲', '男'], ['男乙', '男'], ['女甲', '女'], ['女乙', '女']]) {
    if (withGender) c.prepare('INSERT INTO students (姓名, 性别) VALUES (?,?)').run(n, g)
    else c.prepare('INSERT INTO students (姓名) VALUES (?)').run(n)
  }
  const d = c.prepare('INSERT INTO group_dimensions (name, is_default, members_per_group, group_count) VALUES (?,?,?,?)')
    .run('宿舍组', 1, 2, 0)
  dormDimId = Number(d.lastInsertRowid)
  c.prepare('INSERT INTO groups (dimension_id, name, gender, sort_order) VALUES (?,?,?,?)').run(dormDimId, '男生宿舍1', 0, 1)
  c.prepare('INSERT INTO groups (dimension_id, name, gender, sort_order) VALUES (?,?,?,?)').run(dormDimId, '女生宿舍1', 1, 2)
  const p = c.prepare('INSERT INTO group_dimensions (name, members_per_group, group_count) VALUES (?,?,?)').run('学习小组', 2, 1)
  plainDimId = Number(p.lastInsertRowid)
  c.prepare('INSERT INTO groups (dimension_id, name, sort_order) VALUES (?,?,?)').run(plainDimId, '第一组', 1)
}

test.before(async () => { await fx.mount('/api/group-manage', 'student-backend/routes/groupManage.js') })
test.after(() => fx.close())

test('宿舍维度：男生写进女生宿舍 400，且一条成员都不落库', async () => {
  fx.reset({ seed: (c) => seed(c) })
  const ids = studentIds()
  const r = await apply(dormDimId, [['女甲'], ['男甲']], { '0:0': ids['女甲'], '1:0': ids['男甲'] })
  assert.equal(r.status, 400, JSON.stringify(r.json))
  assert.match(r.json.error, /是男生宿舍/)
  assert.deepEqual(membersOf(), [], '校验失败不能留下半截写回')
})

test('宿舍维度：性别相符照常写回', async () => {
  fx.reset({ seed: (c) => seed(c) })
  const ids = studentIds()
  const r = await apply(dormDimId, [['男甲'], ['女甲']], { '0:0': ids['男甲'], '1:0': ids['女甲'] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(membersOf(), ['男甲', '女甲'])
})

test('普通维度：混性别组照常写回，不套宿舍规则', async () => {
  fx.reset({ seed: (c) => seed(c) })
  const ids = studentIds()
  const r = await apply(plainDimId, [['男甲', '女甲']], { '0:0': ids['男甲'], '0:1': ids['女甲'] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(membersOf(), ['男甲', '女甲'])
})

test('学生表没有性别列时不误伤：由前端「未指定性别」提示兜住', async () => {
  fx.reset({ seed: (c) => seed(c, false) })
  const ids = studentIds()
  const r = await apply(dormDimId, [['女甲'], ['男甲']], { '0:0': ids['女甲'], '1:0': ids['男甲'] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(membersOf(), ['女甲', '男甲'])
})

test('[变异反证] 摘掉性别一致性守卫：同一判据必须红', () => {
  fx.reset({ seed: (c) => seed(c) })
  const { dormGenderMismatch } = loadMutated(SERVICE, (src) => {
    assert.ok(src.includes(ANCHOR), '变异锚点不在源码里')
    return src.replace(ANCHOR, 'if (false) {')
  })
  const ids = studentIds()
  const err = dormGenderMismatch(dormDimId, [['女甲'], ['男甲']], { '0:0': ids['女甲'], '1:0': ids['男甲'] })
  assert.equal(err, null, '去掉守卫后混性别写回没报错 —— 判据没抓到')
})
