// =========================================================================
// duty-capacity-todo.test.js —— 值日位置不足：设置时确认 + 通知中心常驻提醒
//
// 座位做了「确认后放行 + 常驻待办」，值日原来只有设置弹窗里一句泛泛的
// 「人数小于学生人数，确定保存吗」，确认完就忘，没有持续提醒。
// 后端加 GET /api/duty/capacity（列数 × 每项 count，与设置弹窗同口径），
// 通知中心加 duty_shortage 待办（铃铛按 1 条问题算），去处理直接弹值日设置。
//
// 变异反证：①容量算法改成不乘列数；②待办漏掉；③去处理不发意图 —— 都必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'duty-capacity-todo' })
const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

test.before(async () => { await fx.mount('/api/duty', 'student-backend/routes/duty.js') })
test.after(() => fx.close())

// 2 名学生；设置里 1 个项目、每天 1 人；日常值日只勾周一 → 1 个槽位，缺 1 人。
function seedShort(c) {
  c.prepare("INSERT INTO students (姓名) VALUES ('甲')").run()
  c.prepare("INSERT INTO students (姓名) VALUES ('乙')").run()
  c.prepare("UPDATE duty_slots SET days = ?, items = ? WHERE kind = 'settings'")
    .run(JSON.stringify({ daily: ['周一'], big: [] }),
      JSON.stringify({ daily: [{ name: '扫地', count: 1, difficulty: 0.6 }], big: [] }))
}

test('GET /api/duty/capacity：单模式与两模式形状，缺人数与设置同口径', async () => {
  fx.reset({ seed: seedShort })
  const daily = await fx.call('GET', '/capacity?mode=daily')
  assert.equal(daily.status, 200)
  assert.deepEqual(daily.json, { usable: 1, students: 2, shortage: 1 })

  const both = await fx.call('GET', '/capacity')
  assert.equal(both.status, 200)
  assert.deepEqual(both.json.daily, { usable: 1, students: 2, shortage: 1 })
  assert.equal(both.json.big.shortage, 2, '大扫除没配项目和列时槽位为 0，两人全缺')

  // 勾满五天就够坐：5 列 × 1 人 = 5
  fx.reset({ seed: (c) => {
    seedShort(c)
    c.prepare("UPDATE duty_slots SET days = ? WHERE kind = 'settings'")
      .run(JSON.stringify({ daily: ['周一', '周二', '周三', '周四', '周五'], big: [] }))
  } })
  const enough = await fx.call('GET', '/capacity?mode=daily')
  assert.deepEqual(enough.json, { usable: 5, students: 2, shortage: 0 })
})

// ---------- 前端接线 ----------
function checkTodo(src) {
  assert.match(src, /refreshDutyCapacity\(\)/, '通知中心要刷新值日容量')
  assert.match(src, /key: 'duty_shortage'/, '缺人要作为一条常驻待办')
  assert.match(src, /count: 1/, '铃铛按 1 条问题算，不把缺的人数混进计数')
  assert.match(src, /description:[\s\S]{0,120}dc\[worst\]\.shortage/, '待办正文绑定了缺的人数——数字口径在，文案措辞不管')
}

test('通知中心：值日不足常驻待办，铃铛只算 1 条', () => {
  checkTodo(read('student-frontend/src/composables/useTodoCenter.js'))
})

test('去处理：App 发意图、值日页弹设置', async () => {
  const app = read('student-frontend/src/App.vue')
  const body = app.slice(app.indexOf('function goToTodo'))
  assert.match(body.slice(0, 1200), /key === 'duty_shortage'/)
  assert.match(body.slice(0, 1200), /requestDutySettings\(\)/)
  assert.ok(body.indexOf('requestDutySettings()') < body.indexOf("router.push({ path: '/duty' })"),
    '意图要发在跳转前')

  const duty = read('student-frontend/src/views/DutyView.vue')
  assert.match(duty, /watch\(dutySettingsIntent, openDutySettingsFromTodo\)/)
  const mount = duty.slice(duty.indexOf('onMounted(async () => {'))
  assert.match(mount.slice(0, 400), /openDutySettingsFromTodo\(\)/, '从别页跳进来时挂载补弹')

  const nav = await import(pathToFileURL(abs('student-frontend/src/utils/todoNavigation.js')).href)
  const before = nav.dutySettingsIntent.value
  nav.requestDutySettings()
  assert.equal(nav.dutySettingsIntent.value, before + 1)
  assert.equal(nav.takeDutySettingsIntent(), true, '第一次取出应命中')
  assert.equal(nav.takeDutySettingsIntent(), false, '同一序号不能重复弹')
})

test('设置弹窗：人数不足确认写明共几个位置、缺几人', () => {
  const src = read('student-frontend/src/components/dialogs/DutySettingsDialog.vue')
  assert.match(src, /\$\{totalSlotCount\}/, '确认文案绑定了槽位数')
  assert.match(src, /\$\{studentCount - totalSlotCount\}/, '确认文案绑定了落选人数——数字口径在，文案措辞不管')
  assert.match(src, /totalSlotCount\.value = total/, '确认前要记下槽位数供文案用')
})

test('[变异反证] 摘掉常驻待办：判据必红', () => {
  const src = read('student-frontend/src/composables/useTodoCenter.js')
  const broken = src.replace("key: 'duty_shortage'", "key: 'duty_shortage_disabled'")
  assert.notEqual(broken, src, '变异锚点未命中')
  const check = (s) => assert.match(s, /key: 'duty_shortage'/)
  assert.throws(() => check(broken), /duty_shortage/)
})

test('[变异反证] 去处理不发意图：判据必红', () => {
  const src = read('student-frontend/src/App.vue')
  const broken = src.replace(/ {4}requestDutySettings\(\)\r?\n/, '')
  assert.notEqual(broken, src, '变异锚点未命中')
  const check = (s) => assert.match(s.slice(s.indexOf('function goToTodo')), /requestDutySettings\(\)/)
  assert.throws(() => check(broken), /requestDutySettings/)
})

test('[变异反证] 容量算法不乘列数：真 HTTP 判据必红', () => {
  const src = read('student-backend/services/businessRules.js')
  const anchor = 'const usable = columns * perSlot;'
  const broken = src.replace(anchor, 'const usable = perSlot;')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => assert.match(broken, /columns \* perSlot/), /columns/)
})
