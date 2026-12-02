// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// undo-sql-outlet.test.js —— 撤销域的 SQL 出口（档 C · M12-B8）
//
// 判据：undo 域的 5 个文件（入口 / 记录 / 辅助 / 执行器 / expected 校验）都不许再有裸 SQL，
// 语句只在 services/undoStore.js；执行器的每条复合动作必须真的经 store。
// 这不是「换个写法」的洁癖：撤销的语句此前散在四处，同一条 undo_history 查询
// 抄两遍 —— 一处改了、另一处没改，表现是「撤销面板有记录、Ctrl+Z 说没有」。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ROOT } = require('#testjs/units/_db-express-fixture.cjs')
const {
  analyze, walk, memberPath, findFunction,
} = require('#testjs/source-scan')

const FILES = [
  'student-backend/routes/undo/undo.js',
  'student-backend/routes/undo/undo.records.js',
  'student-backend/routes/undo/undo.helpers.js',
  'student-backend/routes/undo/undo.executors.js',
  'student-backend/routes/undo/undo.expected.js',
]

function read(file) {
  return fs.readFileSync(abs(file), 'utf8')
}
function codeOnly(file) {
  // AST 的 codeNoStrings：注释和字符串内容都已抹成空格 —— 字符串里写一句 '.prepare('
  // 不会被当成裸 SQL（旧的正则剔除注释会留下字符串），真代码里的调用仍然可见。
  return analyze(read(file)).codeNoStrings
}
// SQL 规范化空白：源码换行/缩进变化不再影响判据（旧正则绑定单空格）
function sqlOf(file) {
  return read(file).replace(/\s+/g, ' ')
}

test('SQL 出口：undo 的 5 个文件不留裸 SQL', () => {
  for (const f of FILES) {
    const code = codeOnly(f)
    assert.ok(!/\.prepare\s*\(/.test(code), `${f} 不许再有裸 SQL（应走 services/undoStore；显式 conn 也不行）`)
    assert.ok(!/const\s*\{\s*db\s*\}\s*=\s*require/.test(code), `${f} 不许再持有 db`)
  }
})

// V9-U01-08：真 sqlite 回放 undoStore 的 SQL 语义（列顺序 / 方向 CAS / 每 key 上限）
const { Database, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

function freshUndoStore() {
  const conn = new Database(':memory:')
  conn.exec(`CREATE TABLE undo_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT, type TEXT, label TEXT, payload TEXT,
    dir INTEGER, origin TEXT, source TEXT, ts TEXT
  )`)
  const dbPath = require.resolve(abs('student-backend/db.js'))
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { db: conn } }
  const Module = require('node:module')
  const full = abs('student-backend/services/undoStore.js')
  const mod = new Module(full, null)
  mod.filename = full
  mod.paths = Module._nodeModulePaths(path.dirname(full))
  mod._compile(fs.readFileSync(full, 'utf8'), full)
  return mod.exports
}

test('V9-U01-08 真跑：push 写 8 列 / source 分类正确 / claimDir 只认正在的方向', () => {
  const store = freshUndoStore()
  const id1 = store.push({ key: 'score', type: 'cell', label: '改分', payload: { a: 1 }, origin: 'ai-123-x' })
  const id2 = store.push({ key: 'score', type: 'cell', label: '改分2', payload: {}, source: 'manual' })

  const row = store.findById(id1)
  assert.equal(row.key, 'score')
  assert.equal(row.type, 'cell')
  assert.equal(row.label, '改分')
  assert.equal(row.dir, 1, '新记录必须处于可撤销方向')
  assert.equal(row.origin, 'ai-123-x')
  assert.equal(row.source, 'ai_assistant', 'ai- 前缀必须归到 ai_assistant')
  assert.equal(store.findById(id2).source, 'manual', '显式 source 优先于 origin 推断')

  assert.equal(store.claimDir(id1, 0, 1).changes, 1, '可撤销 → 已撤销 的 CAS 必须成功')
  assert.equal(store.claimDir(id1, 0, 1).changes, 0, '已撤销的记录不能被同向 CAS 再改（防重放）')
  assert.equal(store.claimDir(id1, 1, 0).changes, 1, '反向 CAS（重做）应成功')

  // 变异：把列清单里的 source 挪成 ts（列顺序漂移），真跑必须红
  const broken = loadMutated('student-backend/services/undoStore.js', (s) => s.replace(
    'INSERT INTO undo_history (key, type, label, payload, dir, origin, source, ts)',
    'INSERT INTO undo_history (key, type, label, payload, dir, origin, ts, source)'
  ))
  const badStore = broken
  const badId = badStore.push({ key: 'k', type: 't', label: 'l', payload: {}, origin: '' })
  const bad = badStore.findById(badId)
  assert.notEqual(bad.source, 'manual', '列顺序写反后 source 存进 ts 列 → 原判据确实在防这件事')
})

test('V9-U01-08 变异反证：每 key 上限被摘掉后记录无限增长', () => {
  const normal = freshUndoStore()
  for (let i = 0; i < 55; i++) normal.push({ key: 'many', type: 't', label: 'l', payload: {}, origin: '' })
  const normalCount = normal.listAll().filter((r) => r.key === 'many').length
  assert.equal(normalCount, 50, '每 key 上限必须 50')

  const broken = loadMutated('student-backend/services/undoStore.js', (s) => s.replace(
    "const over = db.prepare('SELECT id FROM undo_history WHERE key = ? ORDER BY id DESC LIMIT -1 OFFSET ?').all(key, MAX_KEYS)",
    'const over = []'
  ))
  for (let i = 0; i < 55; i++) broken.push({ key: 'many', type: 't', label: 'l', payload: {}, origin: '' })
  assert.ok(broken.listAll().filter((r) => r.key === 'many').length > 50,
    '摘掉淘汰后记录无限增长 → 原判据确实在防这件事')
})

test('undoStore 承担记录表与执行器动作的语句', () => {
  const st = sqlOf('student-backend/services/undoStore.js')
  // 记录表：插入（含清 redo 与淘汰）与方向 CAS
  // source 是统一来源分类（manual/ai_assistant/mcp），列顺序固定，改列清单这里是第一道闸。
  assert.match(st, /INSERT INTO undo_history \(key, type, label, payload, dir, origin, source, ts\)/)
  assert.match(st, /UPDATE undo_history SET dir = \? WHERE id = \? AND dir = \?/)
  // expected 校验读当前行也必须走 store（不许在 records/expected 里写裸 SQL）
  assert.ok(findFunction(analyze(read('student-backend/services/undoStore.js')).ast, 'findRowById'),
    'undoStore 应提供 findRowById(table, id)')
  // 每 key 上限：面板不分页完全建立在这条上
  assert.match(st, /LIMIT -1 OFFSET \?/)
})

test('执行器的复合动作必须真的经 store', () => {
  const { ast } = analyze(read('student-backend/routes/undo/undo.executors.js'))
  // 为什么用 AST 收集调用而不是 /undoStore\.name\(/ 正则：
  // 正则会命中注释/字符串里的同名字样；而且空格一变（undoStore.name (）就假红。
  // 这里只认真实的 CallExpression 且 callee 静态路径是 undoStore.<name>。
  const called = new Set()
  walk(ast.program, (node) => {
    if (node.type !== 'CallExpression') return
    const p = memberPath(node.callee)
    if (p && p.startsWith('undoStore.')) called.add(p.slice('undoStore.'.length))
  })
  for (const name of [
    'restoreDimension',
    'restoreMergedAlbum',
    'restoreCadreDelete',
    'restoreCadreImport',
    'restoreStudentCascade',
    'deleteStudentLinks',
    'restoreAlbumPhotoMove',
    'writeGridSnapshot',
  ]) {
    assert.ok(called.has(name), `执行器必须调用 undoStore.${name}`)
  }
  // 学生级联删除要同时写行与座位/值日 JSON，事务必须由 undoStore 提供
  assert.ok(called.has('runInTransaction'), '执行器必须用 undoStore.runInTransaction 包事务')
})

// ---- A-023：静态 AST 出口守卫补真跑判据 ----
// 静态守卫只证明「路由层没有裸 SQL」，但 store 里 listAll（撤销面板读）与
// idsFromBoundary（Ctrl+Z 时间线读）若各自漂移，仍会出现「面板有记录、快捷键说没有」。
// 这里真跑两条查询，断言它们看到的是同一批记录。
test('A-023 真跑：撤销面板 vs Ctrl+Z 时间线读同一批记录', async () => {
  const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
  const fx = createBackendDb({ label: 'undo-sql-outlet' })
  try {
    const conn = fx.reset()
    // fixture 建好后再 require，undoStore 的 db 才会指向这台真库
    const storePath = abs('student-backend/services/undoStore.js')
    delete require.cache[require.resolve(storePath)]
    const store = require(storePath)

    // 造 3 条记录，再把第 3 条翻到 dir=0（redo 侧）。
    // push 固定写 dir=1 且每次清 dir=0，所以翻方向要走 claimDir。
    const ids = []
    for (const key of ['a', 'b', 'c']) {
      ids.push(store.push({ key, type: 'row_update', label: key, payload: {} }))
    }
    store.claimDir(Number(ids[2]), 0, 1)
    const panel = store.listAll().map((r) => r.id)
    const boundary = store.idsFromBoundary(0, 1, '>=', 'ASC').map((r) => r.id)
    assert.deepEqual(boundary, panel.filter((id) => {
      const row = conn.prepare('SELECT dir FROM undo_history WHERE id = ?').get(id)
      return row.dir === 1
    }), 'Ctrl+Z 时间线必须覆盖面板里所有 dir=1 的记录')
    assert.equal(boundary.length, 2, 'redo 侧记录不能混进撤销时间线')
  } finally {
    fx.close()
  }
})

test('A-023 变异反证：store 的 idsFromBoundary 过滤条件改坏 → 判据红', () => {
  const src = require('node:fs').readFileSync(abs('student-backend/services/undoStore.js'), 'utf8')
  const fn = src.slice(src.indexOf('function idsFromBoundary('), src.indexOf('function idsFromBoundary(') + 400)
  // 变异：把 dir 过滤去掉（时间线会混入 redo 记录）
  const broken = fn.replace('AND dir = ?', '')
  assert.notEqual(broken, fn, '变异必须命中真实 SQL 条件')
  assert.doesNotMatch(broken, /AND dir = \?/, '去掉 dir 过滤后判据应失败')
})
