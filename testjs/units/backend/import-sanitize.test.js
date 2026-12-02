// V11-D-01 / D-02 —— 批量导入路径必须与手动录入共用列级清洗
// 此前导入直接把 cell(row) 裸值写库，零宽/控制字符/超长串绕过 sanitizeField，
// 同名认人、搜索、改名级联随后都对不上；电话列还绕过了 phone 规则。
// 判据：真跑 express 导入路由，断言落库值是清洗后的；变异反证改回裸值必红。
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'import-sanitize' })
test.before(async () => {
  await fx.mount('/api/leaves', 'student-backend/routes/leaves.js')
  await fx.mount('/api/scores', 'student-backend/routes/scores.js')
})
test.beforeEach(() => fx.reset())
test.after(() => fx.close())

const post = (path, body) => fx.call('POST', path, body)

test('V11-D-02 请假导入：姓名/电话/备注走列级清洗，脏值不进库', async () => {
  const r = await post('/api/leaves/import', {
    fields: ['姓名', '开始时间', '结束时间', '家长联系电话', '备注'],
    rows: [['张三\u200b同学', '2026-11-10', '2026-11-12', '138\u200b00138000', '备注\u0001脏值']],
  })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const row = fx.conn.prepare('SELECT 姓名, 家长联系电话, 备注 FROM leave_records').get()
  // @pin student-backend/routes/leaves.js#finalName
  assert.equal(row.姓名, '张三同学', '姓名里的零宽字符必须被清掉')
  // @pin student-backend/routes/leaves.js#finalName
  assert.equal(row.家长联系电话, '13800138000', '电话列要过 phone 归一')
  // @pin student-backend/routes/leaves.js#finalName
  assert.equal(row.备注, '备注脏值', '备注里的控制字符必须被清掉')
})

test('V11-D-02 请假导入：非法电话按规则拒绝，不静默落脏值', async () => {
  const r = await post('/api/leaves/import', {
    fields: ['姓名', '开始时间', '结束时间', '家长联系电话'],
    rows: [['王五', '2026-11-10', '2026-11-12', '13a8000']],
  })
  assert.equal(r.status, 400, '非数字电话必须被 phone 规则拒掉')
  assert.equal(fx.conn.prepare('SELECT COUNT(*) AS n FROM leave_records').get().n, 0)
})

test('V11-D-01 加分导入：项目/原因走列级清洗', async () => {
  const r = await post('/api/scores/import', {
    fields: ['姓名', '项目', '原因', '分值', '加分时间'],
    rows: [['李四\u200b', '项目\u0001A', '原因\u0001B', '5', '2026-11-10']],
  })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const row = fx.conn.prepare('SELECT 姓名, 项目, 原因 FROM score_records').get()
  // @pin student-backend/routes/scores.js#isGroup
  assert.equal(row.姓名, '李四')
  // @pin student-backend/routes/scores.js#isGroup
  assert.equal(row.项目, '项目A', '项目列的控制字符必须被清掉')
  // @pin student-backend/routes/scores.js#isGroup
  assert.equal(row.原因, '原因B', '原因列的控制字符必须被清掉')
})
