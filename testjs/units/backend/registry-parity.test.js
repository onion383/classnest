// =========================================================================
// registry-parity.test.js —— v8 B-3 注册表/名单对账（Q3-01/02/03、X3-20~23）
//
// 判据：凡是「表名清单」都必须落在 tableRegistry 的已知名字里；
// 历史只读视图能真的被查询；AI 列表 / 搜索源 / 前端撤销 key 不再各自漂移。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const path = require('node:path')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createBackendDb, ROOT, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

// 夹具必须先建：searchQuery / ai.constants 在 require 时可能触碰 db 的初始化链
const fx = createBackendDb({ label: 'registry-parity' })
test.after(() => fx.close())

const registry = require('../../../student-backend/schema/tableRegistry')
const aiConstants = backendRequire(abs('student-backend/routes/ai/ai.constants.js'))
const { SEARCH_SOURCE_TABLES } = backendRequire(abs('student-backend/services/searchQuery.js'))

const unknown = (names) => names.filter((n) => !registry.isKnownName(n))

test('X3-20：三张历史只读视图登记为已知表名', () => {
  assert.deepEqual([...registry.HISTORY_VIEWS].sort(), ['duty_history', 'schedule_history', 'seat_history'])
  assert.deepEqual(unknown([...registry.HISTORY_VIEWS]), [])
})

test('X3-22：历史视图真实可查（不是只写在名单里）', () => {
  // 旧判据是「空视图 SELECT * LIMIT 1 返回数组」——空表也返回 []，永远绿，等于空转。
  // 真正要证明的是：AI 的读表路径能把历史快照取回来（V9-I-76 / C-065 的原症状是
  // 「名单里广告了 schedule_history，但没有任何读取器」）。
  const store = backendRequire(abs('student-backend/services/slotStore.js'))
  const mcpTools = backendRequire(abs('student-backend/services/mcpTools.js'))

  store.histInsert('schedule', {
    weekStart: '2026-11-16',
    payload: { cells: [[{ subject: '数学' }]], settings: { rows: 1, cols: 1 } },
  })
  store.histInsert('duty', {
    snapDate: '2026-11-16',
    mode: 'daily',
    payload: { cells: { daily: { 扫地: { 周一: ['张三'] } } } },
  })
  store.histInsert('seat', {
    snapDate: '2026-11-16',
    payload: { mode: 'grid', rows: 1, cols: 1, seats: [[{ name: '李四' }]] },
  })

  // 走 AI 实际用的那个入口（白名单校验 + 闸门 + 通用 SELECT），不是手写 SQL
  const sched = mcpTools.readTable({ table: 'schedule_history' }, { slug: 'testslug' })
  assert.equal(sched.ok, true, `AI 读 schedule_history 失败：${sched.error || ''}`)
  assert.equal(sched.rows.length, 1, '刚种的快照必须能读回来')
  assert.equal(sched.rows[0].week_start, '2026-11-16')
  assert.match(String(sched.rows[0].cells), /数学/, 'cells 必须是真实快照内容，不能是空壳行')
  assert.equal(sched.total, 1)

  for (const view of ['duty_history', 'seat_history']) {
    const r = mcpTools.readTable({ table: view }, { slug: 'testslug' })
    assert.equal(r.ok, true, `${view} 应可经 AI 读表路径取回：${r.error || ''}`)
    assert.equal(r.rows.length, 1, `${view} 读回的行数不对`)
  }
})

test('X3-21 / Q3-02：AI 可读 / 可写 / 搜索表名单都来自注册表已知名字', () => {
  assert.deepEqual(unknown(Object.keys(aiConstants.READ_TABLES)), [], 'READ_TABLES 出现未登记表名')
  assert.deepEqual(unknown(Object.keys(aiConstants.JSON_WRITE_TABLES)), [], 'JSON_WRITE_TABLES 出现未登记表名')
  assert.deepEqual(unknown(Object.keys(aiConstants.WRITE_TABLES)), [], 'WRITE_TABLES 出现未登记表名')
  assert.deepEqual(unknown([...registry.AI_SEARCH_TABLES]), [], 'AI_SEARCH_TABLES 出现未登记表名')
})

test('X3-23：全局搜索源表名引用注册表，不再手抄第三份', () => {
  assert.ok(SEARCH_SOURCE_TABLES.length >= 10)
  assert.deepEqual(unknown([...SEARCH_SOURCE_TABLES]), [])
  const src = fs.readFileSync(abs('student-backend/services/searchQuery.js'), 'utf8')
  assert.match(src, /require\('\.\.\/schema\/tableRegistry'\)/, '搜索源必须引用注册表')
})

test('Q3-01：前端 AI 表的 LABELS / DOC_UNDO_KEY 含 widget_settings', () => {
  const src = fs.readFileSync(abs('student-frontend/src/composables/ai/aiConstants.js'), 'utf8')
  const labels = src.slice(src.indexOf('export const LABELS'), src.indexOf('// 整块写入'))
  assert.match(labels, /widget_settings:/)
  const undo = src.slice(src.indexOf('export const DOC_UNDO_KEY'), src.indexOf('// 前端设置项'))
  assert.match(undo, /widget_settings:/)
})

test('K05-08：座位对象格参与姓名检索（不再落成 [object Object]）', () => {
  const src = fs.readFileSync(abs('student-backend/services/searchQuery.js'), 'utf8')
  assert.match(src, /if \(typeof v === 'object'\)\s*\{[\s\S]{0,160}?nameOfSeat\(v\.student_id\)/)
  assert.match(src, /String\(v\.name \|\| ''\)/)
})

test('E01-04 / F07-08 / K01-11：外壳返回值、代理现取、路径归一', () => {
  const dlg = fs.readFileSync(abs('electron/main/main.dialogs.js'), 'utf8')
  const openFolderAt = dlg.indexOf('CH.OPEN_FOLDER')
  const openFolder = dlg.slice(openFolderAt, dlg.indexOf('CH.GET_DATA_DIRECTORIES', openFolderAt))
  assert.match(openFolder, /const error = await shell\.openPath\(safe\.path\)/)
  assert.match(openFolder, /if \(error\) return contract\.fail\(error\)/)

  const vite = fs.readFileSync(abs('student-frontend/vite.config.js'), 'utf8')
  assert.equal((vite.match(/router: \(\) => ports\.backendOrigin/g) || []).length, 2,
    '两个代理目标都必须每请求现取')

  const build = fs.readFileSync(abs('student-backend/build.bundle.mjs'), 'utf8')
  assert.match(build, /out\.push\(path\.relative\(HERE, full\)/)
  assert.match(build, /path\.relative\(HERE, abs\)/)
})

test('SUPP-02 / X1-05 / X1-07：字段限定命中、boot-status 主窗口角色、生成入口', () => {
  const sq = fs.readFileSync(abs('student-backend/services/searchQuery.js'), 'utf8')
  assert.match(sq, /\(!t\.cols \|\| t\.cols\.includes\(c\)\)/, 'hitColumn 必须尊重字段限定')
  assert.deepEqual(require(abs('electron/ipc-policy.json'))['boot-status'].sort(), ['main', 'setup'])
  const pkg = JSON.parse(fs.readFileSync(abs('package.json'), 'utf8'))
  assert.ok(pkg.scripts['policy:gen'], '必须有策略生成入口')
})

test('Q1-01 / Q1-07 / X3-01：拼音命中与成绩列名口径统一', () => {
  const pinyin = fs.readFileSync(abs('student-frontend/src/utils/pinyinSearch.js'), 'utf8')
  assert.match(pinyin, /export function pinyinHit/)
  assert.match(fs.readFileSync(abs('student-frontend/src/utils/tableSearch.js'), 'utf8'), /pinyinHit\(val, kw\)/)
  assert.match(fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.vue'), 'utf8'), /pinyinHit\(label, q\)/)
  assert.match(fs.readFileSync(abs('student-frontend/src/components/data-manage/DataExportPanel.vue'), 'utf8'), /pinyinHit\(t\.label, q\)/)
  const score = fs.readFileSync(abs('student-frontend/src/views/ScoreManagement.vue'), 'utf8')
  assert.ok(!/加分原因/.test(score), '显示名应与存储列「原因」一致')
})

// ---------------------------------------------------------------------------
// B-003：AI 名单的**反向**对账（V9-I-15）
//
// 原 X3-21 只做「AI 名单 ⊆ registry 已知名字」：往 registry 里新加一张逻辑表
// 却忘了加进 READ_TABLES，判据照样绿 —— AI 会少查一张表而没人知道。
//
// 反向不能拿全部物理表做「集合相等」：users / ai_settings / access_log 这些
// 按设计就不该给 AI 读。真正的反向口径是「registry 专为 AI 语义定义的名字」：
// 全部逻辑表（座位/值日的当前表、模板、草稿、权重）+ 三张历史视图，
// 它们必须出现在 READ_TABLES 里。
// ---------------------------------------------------------------------------
function aiRosterProblems(reg, C) {
  const out = []
  const read = new Set(Object.keys(C.READ_TABLES))
  const write = new Set(Object.keys(C.WRITE_TABLES))
  const jsonWrite = new Set(Object.keys(C.JSON_WRITE_TABLES))
  const search = new Set(C.AI_SEARCH_TABLES)
  const known = (n) => reg.isKnownName(n)

  // 正向：名单里的名字都得在注册表登记过
  for (const [label, names] of [
    ['READ_TABLES', read], ['WRITE_TABLES', write],
    ['JSON_WRITE_TABLES', jsonWrite], ['AI_SEARCH_TABLES', search],
  ]) {
    for (const n of names) if (!known(n)) out.push(`${label} 出现未登记表名：${n}`)
  }
  // 反向：注册表专为 AI 语义定义的名字一个都不能漏出 READ_TABLES
  for (const n of [...reg.ALL_LOGICAL, ...reg.HISTORY_VIEWS]) {
    if (!read.has(n)) out.push(`READ_TABLES 漏了注册表里的 AI 语义表：${n}`)
  }
  // 名单之间的包含关系（写 / 搜索的表必然先可读）
  for (const n of write) if (!read.has(n)) out.push(`WRITE_TABLES 的 ${n} 不在 READ_TABLES`)
  // JSON_WRITE_TABLES 是「整块文档写」的独立命名空间，与 WRITE_TABLES（行式写）并列，
  // 不是它的子集（schedule/seat_layout 都只在 JSON 侧）——只要求它们先可读。
  for (const n of jsonWrite) if (!read.has(n)) out.push(`JSON_WRITE_TABLES 的 ${n} 不在 READ_TABLES`)
  for (const n of search) if (!read.has(n)) out.push(`AI_SEARCH_TABLES 的 ${n} 不在 READ_TABLES`)
  return out
}

test('X3-21 反向：注册表里的 AI 语义表（逻辑表 + 历史视图）一张都不能漏出 READ_TABLES', () => {
  const problems = aiRosterProblems(registry, aiConstants)
  assert.deepEqual(problems, [], `AI 名单与注册表双向对账不过：\n${problems.join('\n')}`)
  assert.ok(registry.ALL_LOGICAL.length >= 10 && registry.HISTORY_VIEWS.length === 3,
    '反向判据的前提集合被清空，会变成空转')
})

test('变异反证：注册表新增一张逻辑表却不进 READ_TABLES，同一判据必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  // 真编译一份改过的 tableRegistry：只加逻辑表，不改 AI 名单，模拟「加表漏登记」
  const anchor = "  seat_draft: 'seat_slots',"
  const mutated = loadMutated('student-backend/schema/tableRegistry.js', (src) => {
    if (!src.includes(anchor)) throw new Error('变异锚点未命中')
    return src.replace(anchor, anchor + "\n  ghost_layout: 'seat_slots',")
  })
  const problems = aiRosterProblems(mutated, aiConstants)
  assert.ok(problems.some((p) => p.includes('ghost_layout')),
    `反向判据没抓住漏登记的 ghost_layout：${JSON.stringify(problems)}`)
})
