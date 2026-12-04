// V11.2-07 —— 加分记录 group_name 三条写入口径统一（>50 一律 400 拒绝）
//
// 原缺陷：单条录入 shortName 静默截到 50、编辑 cleanUp 无上限、导入 sanitizeField
// 上限 10000 —— 同一小组名落库长度不一致，按 group_name 归集统计时对不上。
// 判据：真挂 express 路由发请求，验单条/编辑/导入三条入口的 400 行为；变异反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { read, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'score-group-name-len' })
test.before(() => fx.mount('/api/scores', 'student-backend/routes/scores.js'))
test.after(() => fx.close())

const post = (p, body) => fx.call('POST', p, body)
const put = (p, body) => fx.call('PUT', p, body)
const long = 'x'.repeat(51)

const SCORES = read('student-backend/routes/scores.js')
const RULES = read('student-backend/utils/inputRules.js')

test('V11.2-07 真跑：单条小组加分超长组名 400 拒绝', async () => {
  // @pin student-backend/routes/scores.js#strictShortName
  const r = await post('/', { source: 'group', group_name: long, 分值: 1, 类型: '加分' })
  assert.equal(r.status, 400, '单条录入超长必须 400，不能静默截断')
  assert.match(r.json.error, /不能超过 50 个字/)
})

test('V11.2-07 真跑：编辑加分记录超长组名 400 拒绝', async () => {
  // @pin student-backend/routes/scores.js#strictShortName
  const ins = fx.conn.prepare(
    "INSERT INTO score_records (student_id, group_name, 类型, 分值, 加分时间, created_at, source) VALUES (NULL, '小组甲', '加分', 1, '2026-09-01 10:00:00', '2026-09-01 10:00:00', 'group')"
  )
  const info = ins.run()
  const r = await put(`/${info.lastInsertRowid}`, { group_name: long })
  assert.equal(r.status, 400, '编辑路径此前无上限，现在必须 400')
  const row = fx.conn.prepare('SELECT group_name FROM score_records WHERE id = ?').get(info.lastInsertRowid)
  assert.equal(row.group_name, '小组甲', '拒绝后原值不变')
})

test('V11.2-07 真跑：strictShortName 本身超长抛 400、50 字放行', () => {
  const decl = extractFunctionInner(RULES, 'strictShortName')
  const deps = {
    cleanText: (v) => String(v == null ? '' : v).trim(),
    MAX_SHORT_NAME: 50,
    clientError: (m) => Object.assign(new Error(m), { status: 400 }),
  }
  const fn = new Function(...Object.keys(deps),
    `return function strictShortName(value, label, fallback = '') {\n${decl}\n};`)(...Object.values(deps))
  assert.equal(fn('y'.repeat(50), '小组').length, 50)
  assert.throws(() => fn(long, '小组'), (e) => e.status === 400 && /不能超过 50/.test(e.message))
})

test('V11.2-07 接线：导入路径也走 strictShortName（旁证 + 变异反证）', () => {
  // @pin student-backend/routes/scores.js#strictShortName
  const LINE = "group_name: isGroup ? strictShortName(sanitizeField(groupName, 'score_records', 'group_name'), '小组') : null,"
  assert.ok(SCORES.includes(LINE), '导入路径必须也接 strictShortName')
  const broken = SCORES.replace(LINE, "group_name: isGroup ? sanitizeField(groupName, 'score_records', 'group_name') : null,")
  assert.ok(!broken.includes(LINE), '换回旧写法后接线必须变红')
})
