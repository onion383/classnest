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
  assert.match(storeSrc, /const SQL_TIME_COL = \{ undo: 'ts' \}/, 'undo 用 ts 列（该表无 created_at）')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(storeSrc, /undo: 'forever'/, 'undo 默认永久')
  // 策略真跑：空库读出来 undo 必须是 forever
  const retention = require('../../../student-backend/services/retentionStore')
  assert.equal(retention.readPolicy().undo, 'forever')
  // @pin student-backend/services/retentionStore.js#*
  assert.match(storeSrc, /timeColOf\(k\)/, 'preview/applyNow 按各表的时间列，不写死 created_at')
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
