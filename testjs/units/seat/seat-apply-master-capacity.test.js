// =========================================================================
// seat-apply-master-capacity.test.js —— 从模板导入到实行表也要过容量守卫
//
// 事故（2026-12-04）：模板表存的时候不绑本班人数（合理，它是布局样板），但
// POST /api/seats/apply-master 直接 setDoc 绕过 validateRow，等于给容量守卫留了
// 一个旁路：模板 20 座一键套到 45 人班，界面只有「已应用模板」，而同样改几何走
// 「设置」会被拦下确认。导入后铃铛虽然会出现常驻待办，那是导入之后的事。
//
// 修法：① GET /capacity 支持 ?target=master 现算模板容量；②导入确认弹窗缺座时
// 把提示并进同一张确认框，确认后带 _capacityAck；③后端落库前过覆盖专用容量
// 守卫（整表替换，旧表容量不参与判断）+ 完整 validateRow，凭证只豁免容量。
//
// 变异反证：摘掉覆盖守卫 / 摘掉凭证 / 容量接口不认 target / 前端不带凭证 /
// 前端去掉提示文案，判据都必须红；真 HTTP 另验 400 与 200 的实际行为。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'seat-apply-master-capacity' })
const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

test.before(async () => { await fx.mount('/api/seats', 'student-backend/routes/seats.js') })
test.after(() => fx.close())

const students = (c, n = 2) => {
  const ins = c.prepare('INSERT INTO students (姓名) VALUES (?)')
  for (let i = 0; i < n; i++) ins.run(`学生${i + 1}`)
}
// 2 名学生；当前 3 座、模板 1 座 → 导入必然缺 1 个座位
const seedShortage = (c) => {
  students(c)
  c.prepare("UPDATE seat_slots SET rows = 1, cols = 3, seats = ?, types = ? WHERE kind = 'current'")
    .run('[[null,null,null]]', '[[0,0,0]]')
  c.prepare("UPDATE seat_slots SET rows = 1, cols = 1, seats = ?, types = ? WHERE kind = 'template'")
    .run('[[null]]', '[[0]]')
}

// ---------- 真 HTTP：容量接口与导入守卫 ----------
test('GET /capacity 不带 target 看实行表，?target=master 现算模板', async () => {
  fx.reset({ seed: seedShortage })
  const active = await fx.call('GET', '/capacity')
  assert.deepEqual(active.json, { usable: 3, students: 2, shortage: 0 })
  const master = await fx.call('GET', '/capacity?target=master')
  assert.deepEqual(master.json, { usable: 1, students: 2, shortage: 1 },
    '导入确认弹窗要拿模板自己的容量，不能拿实行表的')
})

test('无凭证导入被 400 拦下，实行表一点没动', async () => {
  fx.reset({ seed: seedShortage })
  const r = await fx.call('POST', '/apply-master', {})
  assert.equal(r.status, 400, r.text.slice(0, 160))
  assert.match(r.json.error, /还差 1 个座位/)
  const after = await fx.call('GET', '/capacity')
  assert.deepEqual(after.json, { usable: 3, students: 2, shortage: 0 },
    '校验失败必须整单回滚，不能把模板先写进去')
})

test('凭证对不上仍 400；对得上才放行并真的把模板落库', async () => {
  fx.reset({ seed: seedShortage })
  const stale = await fx.call('POST', '/apply-master', { _capacityAck: { usable: 3, students: 2 } })
  assert.equal(stale.status, 400, '拿实行表的数字蒙混不能放行')

  const ok = await fx.call('POST', '/apply-master', { _capacityAck: { usable: 1, students: 2 } })
  assert.equal(ok.status, 200, ok.text.slice(0, 160))
  const got = await fx.call('GET', '/')
  assert.equal(got.json.rows, 1)
  assert.equal(got.json.cols, 1)
  assert.deepEqual(got.json.types, [[0]], 'types 必须跟着模板一起搬')
  assert.deepEqual((await fx.call('GET', '/capacity')).json, { usable: 1, students: 2, shortage: 1 })
})

test('模板够坐时无凭证也放行，确认机制不误拦', async () => {
  fx.reset({ seed: (c) => {
    students(c)
    c.prepare("UPDATE seat_slots SET rows = 1, cols = 1, seats = ?, types = ? WHERE kind = 'current'")
      .run('[[null]]', '[[0]]')
    c.prepare("UPDATE seat_slots SET rows = 1, cols = 3, seats = ?, types = ? WHERE kind = 'template'")
      .run('[[null,null,null]]', '[[0,0,0]]')
  } })
  const r = await fx.call('POST', '/apply-master', {})
  assert.equal(r.status, 200, r.text.slice(0, 160))
  assert.deepEqual((await fx.call('GET', '/capacity')).json, { usable: 3, students: 2, shortage: 0 })
})

test('整表覆盖不看旧表：模板比当前多 1 座但仍坐不下，照样要确认', async () => {
  fx.reset({ seed: (c) => {
    students(c, 3)
    c.prepare("UPDATE seat_slots SET rows = 1, cols = 1, seats = ?, types = ? WHERE kind = 'current'")
      .run('[[null]]', '[[0]]')
    c.prepare("UPDATE seat_slots SET rows = 1, cols = 2, seats = ?, types = ? WHERE kind = 'template'")
      .run('[[null,null]]', '[[0,0]]')
  } })
  // 旧的 assertSeatCapacity 判「usable(2) >= prevUsable(1)」会直接放行；覆盖专用守卫
  // 只看模板自己够不够坐（2 < 3），必须拦。
  const r = await fx.call('POST', '/apply-master', {})
  assert.equal(r.status, 400, r.text.slice(0, 160))
  assert.match(r.json.error, /还差 1 个座位/)
  const ok = await fx.call('POST', '/apply-master', { _capacityAck: { usable: 2, students: 3 } })
  assert.equal(ok.status, 200, ok.text.slice(0, 160))
})

test('凭证只豁免容量：脏模板（走廊格里坐着人）仍被行级校验拦下', async () => {
  fx.reset({ seed: (c) => {
    students(c)
    c.prepare("UPDATE seat_slots SET rows = 1, cols = 3, seats = ?, types = ? WHERE kind = 'current'")
      .run('[[null,null,null]]', '[[0,0,0]]')
    // 第 1 列整列走廊，但格子里还留着学生 1 号
    c.prepare("UPDATE seat_slots SET rows = 1, cols = 2, seats = ?, types = ? WHERE kind = 'template'")
      .run('[[1,null]]', '[[1,0]]')
  } })
  const r = await fx.call('POST', '/apply-master', { _capacityAck: { usable: 1, students: 2 } })
  assert.equal(r.status, 400, r.text.slice(0, 160))
  assert.match(r.json.error, /走廊/)
  assert.deepEqual((await fx.call('GET', '/capacity')).json, { usable: 3, students: 2, shortage: 0 },
    '校验失败整单回滚，实行表保持原状')
})

// ---------- 源码判据（含变异反证） ----------
const checkBackend = (src) => {
  // @pin student-backend/routes/seats.js#readLayoutDoc
  assert.match(src, /req\.query\.target === 'master' \? 'seat_template' : 'seat_layout'/,
    '容量接口必须能现算模板')
  // @pin student-backend/routes/seats.js#assertSeatCapacityForOverride
  assert.match(src, /assertSeatCapacityForOverride\(patch\.types, _capacityAck\)/,
    '导入必须过覆盖专用容量守卫')
  // @pin student-backend/routes/seats.js#validateRow
  assert.match(src, /validateRow\('seat_layout', patch, null, \{ seatCapacityAck: _capacityAck \}\)/,
    '导入必须过完整行级校验，且把确认凭证带进去')
}
const checkRule = (src) => {
  const body = src.slice(src.indexOf('function assertSeatCapacityForOverride'),
    src.indexOf('// —— 格子类型决定'))
  // @pin student-backend/services/businessRules.js#assertSeatCapacityForOverride
  assert.match(body, /seatCapacityAckMatches\(ack, types\)/, '覆盖守卫也要认确认凭证')
  // @pin student-backend/services/businessRules.js#seatCapacityOf
  assert.match(body, /seatCapacityOf\(types\)/, '必须与 assertSeatCapacity 同源现算')
  // @pin student-backend/services/businessRules.js#ValidationError
  assert.match(body, /throw new ValidationError/, '缺座且没凭证必须抛 400')
  // @pin student-backend/services/businessRules.js#assertSeatCapacity
  assert.doesNotMatch(body, /prevUsable|assertSeatCapacity\(types\)/,
    '整表覆盖不能退回「比旧表差才拦」的旧守卫')
}
const checkFrontend = (src) => {
  // @pin student-frontend/src/views/SeatView.vue#openImport
  assert.match(src, /\/seats\/capacity\?target=master/, '确认框要预取模板容量')
  // @pin student-frontend/src/views/SeatView.vue#importConfirmMessage
  // 只钉触发条件与缺口数字接线，中文措辞不进断言；限定在 importConfirmMessage 函数体内
  const msgBody = src.slice(src.indexOf('const importConfirmMessage'), src.indexOf('async function openImport'))
  assert.match(msgBody, /cap && cap\.shortage > 0/, '缺座才显示容量文案——触发条件在')
  assert.match(msgBody, /\$\{cap\.shortage\}/, '确认文案绑定了缺口人数')
  // @pin student-frontend/src/views/SeatView.vue#doApplyMasterToActive
  assert.match(src, /_capacityAck: ack/, '确认后必须带凭证')
  // @pin student-frontend/src/views/SeatView.vue#confirmImport
  assert.match(src, /doApplyMasterToActive\(importCapacity\.value\)/, '凭证要来自预取的模板容量')
}

test('后端 / 前端 / 规则三处接线齐全', () => {
  checkBackend(read('student-backend/routes/seats.js'))
  checkRule(read('student-backend/services/businessRules.js'))
  checkFrontend(read('student-frontend/src/views/SeatView.vue'))
})

test('[变异反证] 摘掉覆盖守卫 / 凭证 / target 分流，判据必须红', () => {
  const backend = read('student-backend/routes/seats.js')
  const noGuard = backend.replace('      assertSeatCapacityForOverride(patch.types, _capacityAck);\n', '')
  assert.notEqual(noGuard, backend, '变异未命中')
  assert.throws(() => checkBackend(noGuard))

  const noAck = backend.replace("validateRow('seat_layout', patch, null, { seatCapacityAck: _capacityAck })",
    "validateRow('seat_layout', patch, null)")
  assert.notEqual(noAck, backend, '变异未命中')
  assert.throws(() => checkBackend(noAck))

  const noTarget = backend.replace("const table = req.query.target === 'master' ? 'seat_template' : 'seat_layout';",
    "const table = 'seat_layout';")
  assert.notEqual(noTarget, backend, '变异未命中')
  assert.throws(() => checkBackend(noTarget))
})

test('[变异反证] 覆盖守卫退回「认旧表 / 不认凭证」，判据必须红', () => {
  const rules = read('student-backend/services/businessRules.js')
  const noAck = rules.replace('  if (seatCapacityAckMatches(ack, types)) return;\n', '  if (true) return;\n')
  assert.notEqual(noAck, rules, '变异未命中')
  assert.throws(() => checkRule(noAck))

  const withPrev = rules.replace(
    '  const { usable, students, shortage } = seatCapacityOf(types);\n  if (!shortage) return;\n  throw new ValidationError(`可用座位只有 ${usable} 个，学生有 ${students} 人：还差 ${shortage} 个座位，请减少空位或多加行列`);',
    '  return assertSeatCapacity(types);')
  assert.notEqual(withPrev, rules, '变异未命中')
  assert.throws(() => checkRule(withPrev))
})

test('[变异反证] 前端不带凭证 / 去掉缺座文案，判据必须红', () => {
  const view = read('student-frontend/src/views/SeatView.vue')
  const noAck = view.replace('ack ? { _capacityAck: ack } : {}', '{}')
  assert.notEqual(noAck, view, '变异未命中')
  assert.throws(() => checkFrontend(noAck))

  const noText = view.replace('if (cap && cap.shortage > 0)\n    return `学生人数超过座位数量', 'if (false)\n    return `学生人数超过座位数量')
  assert.notEqual(noText, view, '变异锚点未命中：缺座文案触发条件写法变了，需同步更新变异串')
  assert.throws(() => checkFrontend(noText))
})
