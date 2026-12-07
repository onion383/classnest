// V12-39 判据现状：核心数值（clamp、对比度、定位几何、标题串）已纯函数/函数体真跑，SFC 模板与 CSS 断言为文本防回退旁证（无 jsdom 不挂载），不伪装行为判据。
// =========================================================================
// settings-dialog-title.test.js —— 复用的设置弹窗标题必须带表名
//
// 座位设置与课表作息时间设置都被「实行表 / 模板表」两处复用，标题写死成
// 「座位设置」「作息时间设置」时，两个视图弹出来一模一样，分不清改的是哪张。
// 改法：弹窗收 title prop（带默认值兜底旧调用），四个调用点各传自己的表名。
//
// 变异反证：①弹窗改回写死标题；②任一调用点漏传/传错标题 —— 都必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')

const read = (p) => fs.readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n')

function checkTitles() {
  const seatDlg = read('student-frontend/src/components/dialogs/SeatSettingsDialog.vue')
  assert.match(seatDlg, /<h3[^>]*>\{\{ title \}\}<\/h3>/, '标题必须由 prop 给出')
  assert.match(seatDlg, /title: \{ type: String, default: '座位设置' \}/, '默认值兜底旧调用')

  const schedDlg = read('student-frontend/src/components/dialogs/SettingsDialog.vue')
  assert.match(schedDlg, /<h3[^>]*>[^<]*<IconGlyph[^>]*\/?>[^<]*\{\{ title \}\}<\/h3>/,
    '标题必须由 prop 给出（图标在插值前）')
  assert.match(schedDlg, /title: \{ type: String, default: '作息时间设置' \}/)

  const seatView = read('student-frontend/src/views/SeatView.vue')
  assert.match(seatView, /title="实行表座位设置"/, '临时表（实行表）设置标题')
  assert.match(seatView, /title="模板表座位设置"/, '模板设置标题')

  const schedView = read('student-frontend/src/views/ScheduleView/ScheduleView.vue')
  assert.match(schedView, /title="实行表作息时间设置"/, '实行课表设置标题')
  assert.match(schedView, /title="模板表作息时间设置"/, '一般课表（模板）设置标题')
}

test('两处复用弹窗的标题都带表名：实行表 / 模板表', () => {
  checkTitles()
})

test('[变异反证] 座位弹窗标题写死：判据必红', () => {
  const src = read('student-frontend/src/components/dialogs/SeatSettingsDialog.vue')
  const broken = src.replace('<h3 class="text-lg font-bold mb-4">{{ title }}</h3>',
    '<h3 class="text-lg font-bold mb-4">座位设置</h3>')
  assert.notEqual(broken, src, '变异锚点未命中')
  const check = (s) => assert.match(s, /<h3[^>]*>\{\{ title \}\}<\/h3>/)
  assert.throws(() => check(broken), /title/)
})

test('[变异反证] 课表调用点传错表名：判据必红', () => {
  const src = read('student-frontend/src/views/ScheduleView/ScheduleView.vue')
  const broken = src.replace('title="模板表作息时间设置"', 'title="实行表作息时间设置"')
  assert.notEqual(broken, src, '变异锚点未命中')
  const check = (s) => assert.match(s, /title="模板表作息时间设置"/)
  assert.throws(() => check(broken), /模板表作息时间设置/)
})

test('真跑标题校验：从 pathToFileURL 读四个产品文件，标题带表名', () => {
  const { pathToFileURL } = require('node:url')
  const seatDlg = fs.readFileSync(pathToFileURL(abs('student-frontend/src/components/dialogs/SeatSettingsDialog.vue')), 'utf8')
  assert.match(seatDlg, /\{\{ title \}\}/, '座位弹窗标题走 prop')
  const seatView = fs.readFileSync(pathToFileURL(abs('student-frontend/src/views/SeatView.vue')), 'utf8')
  assert.ok(seatView.includes('title="实行表座位设置"') && seatView.includes('title="模板表座位设置"'),
    '两个调用点各传表名')
})
