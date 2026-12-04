// =========================================================================
// seat-capacity-confirm.test.js —— 座位不足从硬拦截改成「确认后放行 + 持续提醒」
//
// 事故（2026-12-04）：设置座位表时 PUT /api/seats 400，日志是
//   「可用座位只有 7 个，学生有 55 人：还差 48 个座位」。
// 守卫本身合理（缺座会让学生从座位图消失），但硬拦 + 泛化「座位保存失败」文案
// 让老师既改不了，也不知道为什么。
//
// 修法：①后端保留默认守卫，只有带匹配当前 usable/students 的确认凭证才放行；
//       ②占用格设空位弹确认后清学生 + 挖洞，不再先拦；
//       ③通知中心常驻「座位表位置不足」待办，避免确认完就忘。
//
// 变异反证：去掉确认凭证判定 / 去掉容量待办 / 把占用格挖洞退回硬拦都必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'seat-capacity-confirm' })
const GEOM = pathToFileURL(abs('student-frontend/src/composables/useSeatGrid.geometry.js')).href
const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

// 2 位学生 + 旧布局 3 个座位；新布局只留 1 个座位 → 旧守卫必拦，确认后才放行
const seedShortage = (c) => {
  c.prepare('INSERT INTO students (姓名) VALUES (?)').run('甲')
  c.prepare('INSERT INTO students (姓名) VALUES (?)').run('乙')
  // initSchema 已建好 4 个 kind 的默认行，这里改 current，别再 INSERT 撞主键
  c.prepare("UPDATE seat_slots SET rows = 1, cols = 3, seats = ?, types = ? WHERE kind = 'current'")
    .run('[[null,null,null]]', '[[0,0,0]]')
}
const shortLayout = {
  mode: 'single', rows: 1, cols: 1,
  seats: [[null]], types: [[0]],
}

test.before(async () => { await fx.mount('/api/seats', 'student-backend/routes/seats.js') })
test.after(() => fx.close())

// ---------- 后端：容量接口与确认凭证 ----------
test('GET /api/seats/capacity 现算 usable/students/shortage', async () => {
  fx.reset({ seed: seedShortage })
  const r = await fx.call('GET', '/capacity')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { usable: 3, students: 2, shortage: 0 })
})

test('无凭证仍按原样 400；凭证对得上才放行；旧数字不认', async () => {
  fx.reset({ seed: seedShortage })
  const noAck = await fx.call('PUT', '/', shortLayout)
  assert.equal(noAck.status, 400)
  assert.match(noAck.json.error, /还差 1 个座位/)

  const stale = await fx.call('PUT', '/', { ...shortLayout, _capacityAck: { usable: 3, students: 2 } })
  assert.equal(stale.status, 400, '拿旧布局的数字来蒙混不能放行')

  const ok = await fx.call('PUT', '/', { ...shortLayout, _capacityAck: { usable: 1, students: 2 } })
  assert.equal(ok.status, 200)
  const after = await fx.call('GET', '/capacity')
  assert.deepEqual(after.json, { usable: 1, students: 2, shortage: 1 })
})

test('[变异反证] 去掉凭证判定，400 守卫就形同虚设', () => {
  const src = read('student-backend/services/businessRules.js')
  const broken = src.replace(
    'if (table === \'seat_layout\' && !seatCapacityAckMatches(options.seatCapacityAck, types)) assertSeatCapacity(types);',
    'if (table === \'seat_layout\') assertSeatCapacity(types);',
  )
  assert.notEqual(broken, src, '变异未命中')
  assert.doesNotMatch(broken, /!seatCapacityAckMatches\(options\.seatCapacityAck/)
})

// ---------- 前端：占用格设空位 ----------
test('forceHole：确认后空位与清学生同时生效，走廊仍拒绝', async () => {
  const { forceHole, CELL } = await import(GEOM)
  const types = [[CELL.SEAT, CELL.AISLE]]
  const seats = [[12, null]]
  const res = forceHole(types, seats, 0, 0)
  assert.equal(res.ok, true)
  assert.equal(res.types[0][0], CELL.BLANK)
  assert.equal(res.seats[0][0], null)
  assert.equal(res.value, 12, '把被清掉的学生 id 带回去，便于提示/撤销')
  assert.equal(seats[0][0], 12, '不改入参')
  assert.equal(forceHole(types, seats, 0, 1).reason, 'aisle')
})

const checkOverwriteWired = (src) => {
  assert.match(src, /holeOverwriteConfirmVisible\.value = true/, '占用格先弹确认框——流程在，文案措辞不管')
  assert.match(src, /toggleHoleAt\(t\.rowIdx, t\.colIdx, true\)/, '确认后必须 force 重做，不能只弹框不改数据')
  assert.match(src, /res\.reason === 'occupied'/, '占用格不再直接 notifyError 硬拦')
}

test('SeatView：占用格走确认框，确认后 force=true 挖洞', () => {
  checkOverwriteWired(read('student-frontend/src/views/SeatView.vue'))
})

test('[变异反证] 占用格退回硬拦不弹确认框，判据必须红', () => {
  const src = read('student-frontend/src/views/SeatView.vue')
  const broken = src.replace('holeOverwriteConfirmVisible.value = true', '')
  assert.notEqual(broken, src, '变异锚点未命中：确认框接线写法变了，需同步更新变异串')
  assert.throws(() => checkOverwriteWired(broken))
})

// ---------- 前端：设置确认文案与凭证 ----------
const checkCapacityDialog = (src) => {
  assert.match(src, /capacityConfirmMessage\.value =/, '缺座时写了确认文案——数字口径在，措辞不管')
  assert.match(src, /\$\{usable\}/, '文案绑定了座位数')
  assert.match(src, /\$\{shortage\}/, '文案绑定了缺口人数')
  assert.match(src, /capacityPending\.value = \(\) => applySettingsFor\('active', settings, \{ usable, students \}\)/)
  assert.match(src, /reshapeGeometry\([\s\S]{0,240}settings\.mode/, '预览必须与保存共用同一套几何决策')
}

test('设置弹窗：缺座时用指定文案确认，并把 usable/students 作为凭证带上', () => {
  checkCapacityDialog(read('student-frontend/src/views/SeatView.vue'))
})

test('[变异反证] 摘掉容量确认凭证，判据必须红', () => {
  const src = read('student-frontend/src/views/SeatView.vue')
  const broken = src.replace("capacityPending.value = () => applySettingsFor('active', settings, { usable, students })",
    "capacityPending.value = () => applySettingsFor('active', settings)")
  assert.notEqual(broken, src, '变异未命中')
  assert.throws(() => checkCapacityDialog(broken))
})

// ---------- 通知中心：持续待办 ----------
const checkTodoWired = (src) => {
  assert.match(src, /import \{ DATA_CHANGED_EVENT \} from '\.\.\/utils\/dataChanged\.js'/)
  assert.match(src, /refreshSeatCapacity\(\)/)
  assert.match(src, /key: 'seat_shortage'/, '缺座位要作为一条常驻待办')
  assert.match(src, /description:[\s\S]{0,120}\$\{cap\.shortage\}/, '待办正文绑定了缺座人数——数字口径在，文案措辞不管')
  assert.match(src, /count: 1,[\s\S]{0,120}seat_shortage|seat_shortage[\s\S]{0,120}count: 1/, '铃铛按 1 条问题算，不把缺座人数塞进计数')
}

test('通知中心：座位不足常驻提醒，AI 写入也刷新，铃铛只算 1 条', () => {
  checkTodoWired(read('student-frontend/src/composables/useTodoCenter.js'))
  assert.match(read('student-frontend/src/components/dialogs/TodoCenterDialog.vue'), /\{\{ it\.description \}\}/)
  assert.match(read('student-frontend/src/App.vue'), /key === 'seat_shortage'[\s\S]{0,400}path: '\/seats'/)
})

test('[变异反证] 摘掉座位不足待办，判据必须红', () => {
  const src = read('student-frontend/src/composables/useTodoCenter.js')
  const broken = src.replace("key: 'seat_shortage', title: '座位表位置不足', count: 1,", "key: 'seat_shortage_disabled', title: '座位表位置不足', count: 1,")
  assert.notEqual(broken, src, '变异未命中')
  assert.throws(() => checkTodoWired(broken))
})
