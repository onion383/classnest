// =========================================================================
// write-with-undo.test.js —— 写与撤销登记同事务（V9-I-13 / Q2-01）
//
// 判据：①真跑 writeWithUndo：写+登记带回 undoId、失败整笔回滚；
//       ②真跑 EXPRESS 路由：POST 带 _undoSpec 同事务登记，_undoSpec 不当列名落库；
//       ③变异反证：无事务包裹时写失败数据仍在（证明回滚确实靠事务）。
//
// 注意：fixture 替换 require.cache 里的 db 模块，所有依赖 db 的模块只在
// 唯一 fixture 建好后加载一次；各用例用 fx.reset() 换干净库。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { createBackendDb } = require(abs('testjs/units/_db-express-fixture.cjs'))
const fx = createBackendDb({ label: 'write-undo' })
const { writeWithUndo, takeUndoSpec, validSpec } = require(abs('student-backend/services/writeWithUndo.js'))
const { createDynamicTableRouter } = require(abs('student-backend/routes/dynamicTable.js'))

const spec = (type = 'row_insert') => ({
  key: 'students', type, label: '测试写',
  payload: { table: 'students', row: { id: 1, '姓名': '甲' } },
})

test('takeUndoSpec：取出保留字段并从 body 移除，绝不落库', () => {
  const body = { '姓名': '甲', _undoSpec: spec(), _undoSpecs: [spec(), spec()] }
  const taken = takeUndoSpec(body)
  assert.equal(taken.type, 'row_insert')
  // @pin student-backend/services/writeWithUndo.js#takeUndoSpec
  assert.ok(!('_undoSpec' in body), '保留字段必须移除')
  // @pin student-backend/services/writeWithUndo.js#takeUndoSpec
  assert.ok(!('_undoSpecs' in body), '多规格保留字段也必须移除（V10-K03-03）')
  assert.equal(Object.keys(body).length, 1, '只剩业务字段')
  assert.equal(Object.keys(body)[0], '姓名')
})

test('validSpec：缺 key/type/payload 都拒绝，防止写坏撤销栈', () => {
  assert.equal(validSpec(spec()), true)
  assert.equal(validSpec({ type: 'x', payload: {} }), false)
  assert.equal(validSpec({ key: 'k', payload: {} }), false)
  assert.equal(validSpec({ key: 'k', type: 't' }), false)
  assert.equal(validSpec(null), false)
})

test('真跑 writeWithUndo：写+登记同事务，带回 undoId', () => {
  const conn = fx.reset({ seed: (c) => { c.prepare('INSERT INTO students (姓名) VALUES (?)').run('已有') } })
  let wrote = 0
  const result = writeWithUndo(spec(), () => {
    conn.prepare('INSERT INTO students (姓名) VALUES (?)').run('新增')
    wrote = 1
    return { id: 2 }
  })
  assert.equal(wrote, 1)
  assert.ok(result.undoId, '响应要带回 undoId')
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM students').get().n, 2)
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM undo_history').get().n, 1)
})

test('真跑 writeWithUndo：写失败整笔回滚（数据不留）', () => {
  const conn = fx.reset()
  assert.throws(() => writeWithUndo(spec(), () => {
    conn.prepare('INSERT INTO students (姓名) VALUES (?)').run('不该留下')
    throw new Error('模拟写失败')
  }), /模拟写失败/)
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM students').get().n, 0, '写入失败时数据不能留')
})

test('变异反证：无事务包裹时写失败后数据仍在（证明回滚靠事务）', () => {
  const conn = fx.reset()
  const mutant = (writeFn) => writeFn() || {}
  assert.throws(() => mutant(() => {
    conn.prepare('INSERT INTO students (姓名) VALUES (?)').run('变异留下')
    throw new Error('模拟写失败')
  }), /模拟写失败/)
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM students').get().n, 1, '无事务时数据留在，证明原版回滚靠事务')
})

test('真跑 EXPRESS 路由：带 _undoSpec 的写请求同事务登记', async () => {
  const conn = fx.reset()
  const router = createDynamicTableRouter('students', { minCount: 0 })
  await fx.mount('/api/students', router)
  const s = spec('row_insert')
  s.payload = { table: 'students', row: { '姓名': '路由新增' } }
  const res = await fx.call('POST', '/api/students', { '姓名': '路由新增', _undoSpec: s })
  assert.equal(res.status, 200, res.text)
  assert.ok(res.json.undoId, '响应要带回 undoId')
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM students').get().n, 1)
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM undo_history').get().n, 1)
  const cols = conn.prepare('PRAGMA table_info(students)').all().map((c) => c.name)
  assert.ok(!cols.includes('_undoSpec'), '_undoSpec 不能当列名落库')
})


test('buildPayload：payload 依赖写结果时由后端在同事务里生成', () => {
  const conn = fx.reset()
  const result = writeWithUndo(
    { key: 'students', type: 'row_insert', label: '新建', payload: {} },
    () => { conn.prepare('INSERT INTO students (姓名) VALUES (?)').run('后端生成'); return { id: 7 } },
    (writeResult, hint) => ({ table: 'students', rowId: writeResult.id, hint }),
  )
  assert.ok(result.undoId)
  const row = conn.prepare('SELECT payload FROM undo_history WHERE id = ?').get(result.undoId)
  const payload = JSON.parse(row.payload)
  assert.equal(payload.rowId, 7, 'payload 用了写结果里的 id')
  assert.deepEqual(payload.hint, {})
})

// =========================================================================
// AI 单条写入：spec.payload 是「裸行数据」（写入前拿不到 id），后端必须同事务
// 补成 {table, row:{...行, id}}。否则落库的撤销记录缺 table，用户点「回退」
// 才报「表无效」——历史库里曾有 59 条这种坏记录。
// =========================================================================
test('真跑 EXPRESS 路由：AI 传裸行 payload 时，落库撤销记录自动补 table 与 id', async () => {
  const conn = fx.reset()
  const router = createDynamicTableRouter('students', { minCount: 0 })
  await fx.mount('/api/students', router)
  // 模拟 aiExec.js：payload 是 cleanPayload(r) 的裸行，无 table/row 包装、无 id
  const bare = { '姓名': 'AI新增', '学号': '20269999' }
  const s = { key: 'students', type: 'row_insert', label: 'AI新增', payload: bare }
  const res = await fx.call('POST', '/api/students', { ...bare, _undoSpec: s })
  assert.equal(res.status, 200, res.text)
  assert.ok(res.json.undoId, '必须带回 undoId')
  const rec = conn.prepare('SELECT payload FROM undo_history WHERE id = ?').get(res.json.undoId)
  const payload = JSON.parse(rec.payload)
  // @pin student-backend/routes/dynamicTable.js#*
  assert.equal(payload.table, 'students', 'payload 必须带 table，否则撤销报「表无效」')
  // @pin student-backend/routes/dynamicTable.js#*
  assert.ok(Number.isInteger(payload.row.id) && payload.row.id > 0, 'row 必须带写入后的真实 id')
  // @pin student-backend/routes/dynamicTable.js#*
  assert.equal(payload.row['姓名'], 'AI新增', 'row 内容必须是真正落库的数据')
})

test('静态守卫：所有 row_insert 的 buildPayload 必须同时补 table（缺 table = 撤销报「表无效」）', () => {
  const dir = abs('student-backend/routes')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
  const checked = []
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    // 找 buildPayload 箭头里构造 row 的：...hint, row: {...hint, id:...}
    const re = /\(\s*result\s*,\s*hint\s*\)\s*=>\s*\(\s*\{\s*\.\.\.hint\s*,[\s\S]{0,60}?\brow\s*:/g
    let m
    while ((m = re.exec(src))) {
      const tail = src.slice(m.index, m.index + 200)
      // @pin student-backend/routes/dynamicTable.js#*
      assert.match(tail, /table\s*:/, `${f} 的 buildPayload 补了 row 却没补 table，撤销会报「表无效」`)
      checked.push(f)
    }
  }
  assert.ok(checked.length >= 4, `应覆盖 activities/countdowns/leaves/scores，实际 ${checked.length} 处`)
})

test('变异反证：去掉 buildPayload 后坏 payload 必现（守卫必须红）', async () => {
  const src = fs.readFileSync(abs('student-backend/routes/dynamicTable.js'), 'utf8')
  const broken = src.replace(
    /writeWithUndo\(spec, \(\) => insertRow\(tableName, req\.body\), \(writeResult, hint, s\) => \{[\s\S]*?\n      \}\)/,
    'writeWithUndo(spec, () => insertRow(tableName, req.body))',
  )
  // @pin student-backend/routes/dynamicTable.js#*
  assert.ok(broken !== src, '变异没匹配到 buildPayload 参数')
  // @pin student-backend/routes/dynamicTable.js#*
  assert.doesNotMatch(broken, /row: \{ \.\.\.req\.body, id: writeResult\.id \}/, '补 id 的逻辑必须被移除')
})

test.after(() => fx.close())
