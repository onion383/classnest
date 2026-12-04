// =========================================================================
// seat-draft-split.test.js —— 智能排表草稿按目标表拆两份
//
// 背景：临时表（seat_layout）与模板表（seat_template）的几何独立后，草稿
// 如果仍只有一份，从模板排的草稿回到临时表会按错误几何对齐，走廊整体错位。
// 修法：库里新增 seat_draft_master 槽位，接口 ?target=master 切换；前端草稿
// 状态按 active/master 分桶，排表弹窗按 arrangeTarget 读写自己那份。
//
// 变异反证：①前端去掉 ?target=master（请求打到同一槽位）；②弹窗不传 target
// （表单读到错的草稿）；③后端 draftTableOf 退回恒用 seat_draft（两表混写）——
// 三种都必须红，否则只是源码里多了个名字，行为没拆。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'seat-draft-split' })
const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

test.before(async () => { await fx.mount('/api/seats', 'student-backend/routes/seats.js') })
test.after(() => fx.close())

const draftBody = (v) => ({
  mode: 'single', rows: 1, cols: 1,
  seats: [[v]], types: [[0]], conditions: [{ key: `c${v}` }],
})

// ---------- 后端：真 HTTP 两份草稿互不干扰 ----------
test('PUT/GET/DELETE /draft 与 /draft?target=master 各管各的', async () => {
  fx.reset()
  const putA = await fx.call('PUT', '/draft', draftBody(11))
  assert.equal(putA.status, 200, putA.text.slice(0, 160))
  const putM = await fx.call('PUT', '/draft?target=master', draftBody(22))
  assert.equal(putM.status, 200, putM.text.slice(0, 160))

  const getA = await fx.call('GET', '/draft')
  const getM = await fx.call('GET', '/draft?target=master')
  assert.equal(getA.json.seats[0][0], 11, '临时表草稿读回自己存的值')
  assert.equal(getM.json.seats[0][0], 22, '模板表草稿读回自己存的值')
  assert.deepEqual(getM.json.conditions, [{ key: 'c22' }])

  // 删模板草稿不能连临时草稿一起清掉
  const delM = await fx.call('DELETE', '/draft?target=master')
  assert.equal(delM.status, 200)
  const afterDelM = await fx.call('GET', '/draft?target=master')
  const afterA = await fx.call('GET', '/draft')
  assert.equal(afterDelM.json.exists, false)
  assert.equal(afterA.json.exists, true, '模板草稿清除不得影响临时草稿')
  assert.equal(afterA.json.seats[0][0], 11)
})

test('后端白名单与视图：seat_draft_master 一处不缺', () => {
  const registry = require('../../../student-backend/schema/tableRegistry')
  const store = require('../../../student-backend/services/slotStore')
  const ai = require('../../../student-backend/routes/ai/ai.constants')
  assert.equal(registry.LOGICAL.seat_draft_master, 'seat_slots')
  for (const col of ['mode', 'rows', 'cols', 'seats', 'types', 'conditions', 'saved_at']) {
    assert.ok(store.columnsOf('seat_draft_master').includes(col), `模板草稿缺可写列 ${col}`)
  }
  assert.ok(ai.READ_TABLES.seat_draft_master, 'AI 可读名单必须认得模板草稿')
  fx.reset({ seed: (c) => {
    const row = c.prepare('SELECT id, saved_at FROM seat_draft_master').get()
    assert.ok(row, 'seat_draft_master 视图必须真的可查')
  } })
})

// ---------- 前端：按目标分桶并读写对应草稿 ----------
function checkHook(hook) {
  assert.match(hook, /const TARGETS = \['active', 'master'\]/, '草稿状态必须分成两份')
  assert.match(hook, /Object\.fromEntries\(TARGETS/, '两份状态要各存各的')
  assert.match(hook, /bucket === 'master' \? '\?target=master' : ''/, '模板草稿必须走独立槽位')
}
function checkSeat(seat) {
  assert.match(seat, /:target="arrangeTarget"/, '弹窗要知道自己排的是哪张表')
}
function checkDialog(dlg) {
  assert.match(dlg, /target: \{ type: String, default: 'active' \}/)
  assert.match(dlg, /useSeatDraft\(props\.target\)/, '恢复草稿要按弹窗目标取')
}
function checkOptions(opts) {
  assert.equal((opts.match(/useSeatDraft\(ctx\.target\.value\)/g) || []).length, 2,
    '保存与清除都要按弹窗目标写，不能总是写默认那份')
}

test('前端草稿状态按 active/master 分桶，弹窗按目标读写', () => {
  checkHook(read('student-frontend/src/composables/useSeatDraft.js'))
  checkSeat(read('student-frontend/src/views/SeatView.vue'))
  checkDialog(read('student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.vue'))
  checkOptions(read('student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.options.js'))
})

test('[变异反证] 前端去掉 ?target=master：两份草稿混写同一槽位，判据必红', () => {
  const src = read('student-frontend/src/composables/useSeatDraft.js')
  const broken = src.replace("bucket === 'master' ? '?target=master' : ''", "''")
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkHook(broken), /独立槽位/)
})

test('[变异反证] 弹窗不传 target：读到错的草稿，判据必红', () => {
  const src = read('student-frontend/src/views/SeatView.vue')
  const broken = src.replace(':target="arrangeTarget"', '')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkSeat(broken), /哪张表/)
})

function checkBackend(src) {
  assert.match(src, /req\.query\.target === 'master' \? 'seat_draft_master' : 'seat_draft'/)
}

test('[变异反证] 后端 draftTableOf 退回恒用 seat_draft：两份草稿混写，判据必红', () => {
  const src = read('student-backend/routes/seats.js')
  const anchor = "return req.query.target === 'master' ? 'seat_draft_master' : 'seat_draft';"
  const broken = src.replace(anchor, "return 'seat_draft';")
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkBackend(broken), /seat_draft_master/)
})
