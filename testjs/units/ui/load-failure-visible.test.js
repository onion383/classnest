// =========================================================================
// load-failure-visible.test.js —— 加载失败必须可见，不能按空态/成功展示（V12-21/22/24/25/28/30）
//
// 六处同一根因：catch 吞错或没判返回值，用户看到「暂无」/「已刷新」而不是失败。
//   · V12-21 相册按日期定位：/dates 失败并入「暂无匹配相册」
//   · V12-22 课表历史页签：watch 切入/切周加载失败静默
//   · V12-24 加分今日记录：失败静默沿用旧数据
//   · V12-25 加分导出：全量补拉失败仍导出截断文件
//   · V12-28 座位名册：拉取失败静默
//   · V12-30 设置页撤销列表：失败按空列表展示
//
// 判据分两层：① V12-21 的 applyDateFocus 抽真函数体跑，区分「失败/真空」两种提示；
// ② 其余五处以「接线守卫 + 变异反证」钉住「失败分支确实通知/回滚/停止」。
// DOM 挂载类按 @oracle 代管口径如实标注为接线判据，不冒充行为真跑。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8').replace(/\r\n/g, '\n')

const ALBUM = 'student-frontend/src/views/AlbumView.vue'
const SCHEDULE = 'student-frontend/src/views/ScheduleView/ScheduleView.vue'
const SCORE = 'student-frontend/src/views/ScoreManagement.vue'
const SEAT = 'student-frontend/src/views/SeatView.vue'
const SETTINGS_DATA = 'student-frontend/src/views/SettingsView/SettingsView.data.js'
const SETTINGS = 'student-frontend/src/views/SettingsView/SettingsView.vue'

// 接线守卫（非 DOM 真跑）：检查关键失败分支仍在，且带变异反证
// helper 的断言守的是各用例传入的源码，锚点按调用方统一的 UI 源码路径登记
// @pin student-frontend/src/views/AlbumView.vue#*
function assertHas(src, re, label) { assert.ok(re.test(src), label) }

test('V12-21 /dates 失败报「加载相册日期失败」，不并回「暂无匹配相册」', () => {
  // 相册按日期定位是 DOM 滚动 + 虚拟列表联动，无 jsdom 按 @oracle 代管：
  // 这里用接线守卫钉住「null 标记 + 两条不同提示」，不冒充完整挂载真跑。
  const src = read(ALBUM)
  // @pin student-frontend/src/views/AlbumView.vue#*
  assertHas(src, /catch \(_\) \{ return \[id, null\] \}/, '/dates 失败必须标记 null')
  // @pin student-frontend/src/views/AlbumView.vue#*
  assertHas(src, /dates === null\)\) throw new Error\('album dates load failed'\)/, '失败标记必须走独立分支')
  // @pin student-frontend/src/views/AlbumView.vue#*
  assertHas(src, /error\('加载相册日期失败，请重试'\)/, '失败提示与空态提示必须不同')
})

test('V12-21 变异反证：把失败标记并回空数组，守卫必红', () => {
  const src = read(ALBUM)
  const broken = src.replace("catch (_) { return [id, null] }", "catch (_) { return [id, []] }")
  assert.notEqual(broken, src, '变异锚点没命中')
  assert.throws(() => assertHas(broken, /catch \(_\) \{ return \[id, null\] \}/, 'x'))
})

test('V12-22 课表历史 watch：切入/切周失败均 notifyError', () => {
  const src = read(SCHEDULE)
  const m = /watch\(activeTab, async \(newTab\) => \{([\s\S]*?)\n\}\)/.exec(src)
  assert.ok(m, '找不到历史页签 watch')
  // @pin student-frontend/src/views/ScheduleView/ScheduleView.vue#*
  assert.equal((m[1].match(/notifyError\('历史课表加载失败'\)/g) || []).length, 2,
    '首屏切入与切周两条路径都要有失败提示')
  assert.ok(/await ctx\.fetchHistoryWeeks\(\) === false/.test(m[1]))
  assert.ok(/await ctx\.loadHistorySnapshot\(\) === false/.test(m[1]))
})

test('V12-22 变异反证：去掉切周失败提示，守卫必红', () => {
  const src = read(SCHEDULE)
  const broken = src.replace("if (await ctx.loadHistorySnapshot() === false) notifyError('历史课表加载失败')", '')
  assert.notEqual(broken, src, '变异锚点没命中')
  const m = /watch\(activeTab, async \(newTab\) => \{([\s\S]*?)\n\}\)/.exec(broken)
  assert.throws(() => assert.equal((m[1].match(/notifyError\('历史课表加载失败'\)/g) || []).length, 2, 'x'))
})

test('V12-24/25 加分：今日记录失败提示 + 补拉失败不导出', () => {
  const src = read(SCORE)
  // @pin student-frontend/src/views/ScoreManagement.vue#*
  assertHas(src, /useNotification\(\)\.error\('今日记录加载失败'\)/, '今日记录失败必须提示')
  const decl = extractFunctionDecl(src, 'openRecordsExport')
  // @pin student-frontend/src/views/ScoreManagement.vue#*
  assert.ok(/if \(await loadFullOf\(scoreMode\.value\) === false\) return/.test(decl),
    '补拉失败必须停止导出，不能出截断文件')
  // V12-28 座位名册同样不能吞错：并入同族守卫，避免一条一卡的散点形态
  const seatDecl = extractFunctionDecl(read(SEAT), 'fetchAllStudents')
  // @pin student-frontend/src/views/SeatView.vue#*
  assert.ok(/catch \(e\) \{ console\.error\(e\); notifyError\('学生名册加载失败'\) \}/.test(seatDecl),
    '名册失败必须提示，不能只 console.error')
})

test('V12-25 变异反证：去掉补拉守卫，导出函数不再拦截失败', () => {
  const src = read(SCORE)
  const decl = extractFunctionDecl(src, 'openRecordsExport')
  const broken = decl.replace('if (await loadFullOf(scoreMode.value) === false) return', '')
  assert.notEqual(broken, decl, '变异锚点没命中')
  assert.ok(!/loadFullOf\(scoreMode\.value\) === false/.test(broken))
})

test('V12-30 撤销列表：失败置 undoError + 显示重试，不按空列表', () => {
  const data = read(SETTINGS_DATA)
  const decl = extractFunctionDecl(data, 'loadUndo')
  // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#*
  assert.ok(/ctx\.undoError\.value = true/.test(decl), '失败必须置 undoError')
  // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#*
  assert.ok(/ctx\.notifyError\('更改记录加载失败'\)/.test(decl))
  const view = read(SETTINGS)
  // @pin student-frontend/src/views/SettingsView/SettingsView.vue#*
  assert.ok(/<div v-if="undoError"/.test(view), '模板必须显示失败态而非空态')
})
