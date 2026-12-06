// =========================================================================
// duty-snapshot-origin.test.js —— 值日快照来源标记
//
// 指数要能屏蔽「补存已过日期」生成的推定值，前提是每条快照知道自己是补来的还是
// 当时真存的。判据（真库 + 真路由）：
//   1. 自动补存过去日期 = backfill；今天的覆盖 = real
//   2. 手动补录整周 = manual（用户明确要求的补记，不该被「屏蔽补存」吞掉）
//   3. /duty/daily 把 origin 透出给前端指数计算
//   4. 变异反证：删掉来源标记后守卫必须失败
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { localDateStr, shiftDateStr } = require(abs('student-backend/utils/date'))

const fx = createBackendDb({ label: 'duty-origin', extraDbExports: { renumber: () => {} } })

test.before(() => fx.mount('/api/duty', 'student-backend/routes/duty.js'))
test.after(() => fx.close())

function seed(days = 3) {
  const conn = fx.reset()
  const today = localDateStr(new Date())
  conn.prepare('INSERT INTO semesters (name, start_date, end_date, is_current) VALUES (?,?,?,1)')
    .run('学期', shiftDateStr(today, -days), shiftDateStr(today, 30))
  return today
}

const origins = (mode) => fx.conn
  .prepare('SELECT snap_date, origin FROM domain_history WHERE domain = ? AND mode = ? ORDER BY snap_date')
  .all('duty', mode)

test('自动补存：过去日期 backfill，今天 real', async () => {
  seed()
  const today = localDateStr(new Date())
  const r = await fx.call('POST', '/snapshot/backfill', { mode: 'daily', includeToday: true })
  assert.ok(r.status < 400, r.text.slice(0, 200))
  const rows = origins('daily')
  assert.ok(rows.length >= 4, '三天前到今天都应落库')
  for (const row of rows) {
    assert.equal(row.origin, row.snap_date === today ? 'real' : 'backfill', row.snap_date)
  }
})

test('手动补录整周：manual，不与自动补存混为一谈', async () => {
  const conn = fx.reset()
  conn.prepare('INSERT INTO semesters (name, start_date, end_date, is_current) VALUES (?,?,?,1)')
    .run('学期', '2026-03-02', '2027-01-31')
  const r = await fx.call('POST', '/history/week', { week_start: '2026-03-09', mode: 'daily' })
  assert.ok(r.status < 400, r.text.slice(0, 200))
  assert.equal(origins('daily').length, 7)
  assert.deepEqual([...new Set(origins('daily').map((x) => x.origin))], ['manual'])
})

test('/duty/daily 把 origin 透出给指数计算', async () => {
  const today = seed()
  await fx.call('POST', '/snapshot/backfill', { mode: 'daily', includeToday: true })
  const r = await fx.call('GET', `/daily?mode=daily&from=${shiftDateStr(today, -3)}&to=${today}`)
  assert.ok(r.status < 400, r.text.slice(0, 200))
  assert.ok(r.json.length >= 4)
  assert.ok(r.json.every((row) => ['real', 'backfill', 'manual'].includes(row.origin)))
  assert.ok(r.json.some((row) => row.origin === 'backfill'))
})

test('变异反证：删掉 backfill 来源标记后守卫必须失败', () => {
  const src = fs.readFileSync(abs('student-backend/services/dutyWrite.js'), 'utf8')
  const guard = (text) => /origin\s*=\s*'backfill'/.test(text) && /payload,\s*origin\s*\}\)/.test(text)
  assert.equal(guard(src), true, '当前实现必须带来源标记')
  assert.equal(guard(src.replace("origin = 'backfill'", '')), false, '变异后守卫必须失败')
})
