// =========================================================================
// undo-retention.test.js —— 撤销记录的保留策略（已改为 retentionStore 统一管理）
//
// 历史：以前 push 写死「每 key 50 条 + 超 30 天自动删」，本测试锁那个上限。
// 现在：撤销是后悔药，改为默认永久、系统绝不自动删；清理由设置页「账号数据管理」
//       用户显式触发（retentionStore 的 undo kind）。老上限已移除，本测试改锁新语义：
//   1. 同一 key 写 60 条 → 60 条全在（不再悄悄删最旧的）；
//   2. 超龄记录不因新写入被自动清掉；
//   3. retentionStore 默认策略里 undo=forever，且 undo_history 用 ts 列判超期；
//   4. 撤销 key 仍是固定字面量（分组口径稳定，虽然不再用于裁剪）。
// 变异反证：若 push 恢复「每 key 50 条」裁剪，第 1 条必红。
// =========================================================================
const path = require('node:path')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'undo-retention' })
const conn = fx.conn
test.after(() => fx.close())

const { pushRecord } = require('../../../student-backend/routes/undo/undo.records')

const count = (key) => conn.prepare('SELECT COUNT(*) AS c FROM undo_history WHERE key = ?').get(key).c

test('同一 key 连续写 60 条 → 60 条全留（不再每 key 50 条自动裁）', () => {
  for (let i = 0; i < 60; i++) pushRecord('album', 'album_add', `n${i}`, {}, '')
  assert.equal(count('album'), 60, '撤销是后悔药，系统不自动删')
})

test('不同 key 的记录都留着，互不挤掉', () => {
  for (let i = 0; i < 55; i++) pushRecord('座位表', 'seat_update', `s${i}`, {}, '')
  for (let i = 0; i < 8; i++) pushRecord('课程表', 'schedule_update', `c${i}`, {}, '')
  assert.equal(count('座位表'), 55)
  assert.equal(count('课程表'), 8)
})

test('超龄记录不因新写入被自动清掉（保留期由 retentionStore 管）', () => {
  const oldTs = new Date(Date.now() - (30 * 24 * 60 * 60 * 1000) - 60_000).toISOString()
  conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('旧表', 'row_update', 'old', '', 1, '', 'manual', ?)").run(oldTs)
  assert.equal(count('旧表'), 1)

  pushRecord('新表', 'row_update', 'x', {}, '')
  assert.equal(count('旧表'), 1, '超过 30 天也不自动删，等用户显式清理')
  assert.equal(count('新表'), 1)
})

test('retentionStore：undo 默认永久，且按 ts 列判超期（不是 created_at）', () => {
  const storeSrc = fs.readFileSync(abs('student-backend/services/retentionStore.js'), 'utf8')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(storeSrc, /undo: 'undo_history'/, 'undo kind 映射 undo_history 表')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(storeSrc, /const SQL_TIME_COL = \{ undo: 'ts' \}/, 'undo 用 ts 列（该表无 created_at）')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(storeSrc, /undo: 'forever'/, 'undo 默认永久')
  // 策略真跑：空库读出来 undo 必须是 forever
  const retention = require('../../../student-backend/services/retentionStore')
  assert.equal(retention.readPolicy().undo, 'forever')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(storeSrc, /timeColOf\(k\)/, 'preview/applyNow 按各表的时间列，不写死 created_at')
})

test('V12-12 autoClean(undo) 真跑不抛错，且只删过期行（按 ts 列）', () => {
  const retention = require('../../../student-backend/services/retentionStore')
  const oldPolicy = retention.readPolicy().undo
  try {
    retention.writePolicy({ undo: '7d' })
    const oldTs = new Date(Date.now() - 10 * 86400000).toISOString()
    const newTs = new Date().toISOString()
    conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('自动清理-旧', 'row_update', 'old', '', 1, '', 'manual', ?)").run(oldTs)
    conn.prepare("INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts) VALUES ('自动清理-新', 'row_update', 'new', '', 1, '', 'manual', ?)").run(newTs)
    assert.doesNotThrow(() => retention.autoClean('undo'), 'undo 表没有 created_at 列，写死它必抛 no such column')
    assert.equal(count('自动清理-旧'), 0, '过期行应被删掉')
    assert.equal(count('自动清理-新'), 1, '新鲜行不能删')
  } finally {
    retention.writePolicy({ undo: oldPolicy })
    conn.prepare("DELETE FROM undo_history WHERE key IN ('自动清理-旧', '自动清理-新')").run()
  }
})

test('V12-12 变异反证：autoClean 改回 created_at，真跑必抛', () => {
  const src = fs.readFileSync(abs('student-backend/services/retentionStore.js'), 'utf8')
  const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
  const decl = extractFunctionDecl(src, 'autoClean')
  const mutated = decl.replace('${timeColOf(kind)}', 'created_at')
  assert.notEqual(mutated, decl, '变异锚点没命中')
  const run = new Function('db', 'daysFromPolicy', 'readPolicy', 'FILE_KINDS', 'SQL_TABLES', 'sqlWhere', 'cutoffFor', 'timeColOf',
    `${mutated}\nreturn autoClean;`)(
    conn,
    (p) => (p === '1d' ? 1 : null),
    () => ({ undo: '1d' }),
    [],
    { undo: 'undo_history' },
    () => '',
    () => '2000-01-01 00:00:00',
    (k) => (k === 'undo' ? 'ts' : 'created_at')
  )
  assert.throws(() => run('undo'), /no such column/, '改回 created_at 后应抛列不存在')
})

test('前提：撤销记录的 key 仍是固定字面量（分组口径稳定）', () => {
  const front = abs('student-frontend/src')
  const walk = (d) => {
    let out = []
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) out = out.concat(walk(p))
      else if (/\.(js|vue)$/.test(e.name)) out.push(p)
    }
    return out
  }
  const offenders = []
  for (const f of walk(front)) {
    const s = fs.readFileSync(f, 'utf8')
    for (const m of s.matchAll(/recordUndo\w*\s*\(\s*\{([\s\S]{0,240}?)\}\s*,?\s*\)/g)) {
      if (/key:\s*`/.test(m[1])) offenders.push(path.relative(front, f))
    }
  }
  assert.deepEqual(offenders, [], `撤销调用的 key 变成了动态值：${offenders.join(', ')}`)
})

// =========================================================================
// 保留期可见性（2026-12-06）：撤销记录早就默认永久，但界面上只有「账号数据管理」
// 能看到这一点；「更改审查」面板是这份数据本身，却看不到保留期与总条数——
// 用户只能猜。这里钉两件事：
//   1. 老上限常量不许回来（它们早已不生效，却让人误以为「30 天后自动删」）；
//   2. 更改审查的保留期下拉真的接到 /api/retention（预览 → 确认 → applyNow）。
// =========================================================================
const SETTINGS_VUE = 'student-frontend/src/views/SettingsView/SettingsView.vue'
const SETTINGS_DATA = 'student-frontend/src/views/SettingsView/SettingsView.data.js'
const UNDO_STORE = 'student-backend/services/undoStore.js'

const GUARDS = [
  {
    name: '撤销保留上限常量已删除（它们不再生效，留着会误导）',
    file: UNDO_STORE,
    ok: (s) => !/^const MAX_KEYS\s*=/m.test(s) && !/^const MAX_AGE_MS\s*=/m.test(s),
    mutate: (s) => s.replace("let rewindSeq = 0", "const MAX_KEYS = 50\nlet rewindSeq = 0"),
  },
  {
    name: '更改审查面板摆出保留期与总条数',
    file: SETTINGS_VUE,
    ok: (s) => /:options="RETENTION_OPTIONS"/.test(s) && /@change="changeUndoRetention"/.test(s)
      && /已记 \{\{ undoPage\.total \}\} 条/.test(s),
    mutate: (s) => s.replace('@change="changeUndoRetention"', ''),
  },
  {
    name: '改档位先按后端口径预览、再确认、最后 applyNow',
    file: SETTINGS_DATA,
    ok: (s) => /\/api\/retention\/preview/.test(s) && /willDelete && data\.willDelete\.undo/.test(s)
      && /axios\.put\('\/api\/retention', \{ undo: val, applyNow: true \}\)/.test(s)
      && /ctx\.showConfirm\(/.test(s),
    mutate: (s) => s.replace(", applyNow: true }", ' }'),
  },
  {
    name: '只有会立刻删数据时才弹同款删除确认，没数据静默切档',
    file: SETTINGS_DATA,
    // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#*
    ok: (s) => /if \(will > 0\) \{[\s\S]*?ctx\.showConfirm\(\s*'您有部分数据在设置的保留时间之外，确认后会直接删除，是否继续？'/.test(s),
    mutate: (s) => s.replace('您有部分数据在设置的保留时间之外，确认后会直接删除，是否继续？', '改为新档位？'),
  },
]

for (const g of GUARDS) {
  test(`[接线] ${g.name}`, () => {
    const src = fs.readFileSync(abs(g.file), 'utf8')
    // @pin student-frontend/src/views/SettingsView/SettingsView.vue#*
    assert.ok(g.ok(src), `${g.file} 缺少${g.name}的接线`)
    // 变异反证：把守护改坏后同一判据必须判红（否则判据等于没写）
    const broken = g.mutate(src)
    assert.notEqual(broken, src, '变异体未生效（replace 没命中）')
    assert.ok(!g.ok(broken), `变异体仍被判绿：${g.name} 的判据没有实际约束力`)
  })
}
