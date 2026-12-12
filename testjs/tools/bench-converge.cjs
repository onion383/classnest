// =========================================================================
// bench-converge.cjs —— converge.js 对账：旧写法(逐次查 sqlite_master) vs 现写法(预读 Map)
//
// 同机对比两种 diffSchema 实现的耗时，并对同一份结构清单做 JSON.stringify
// 逐字节比对：输出不一致立即 FAIL、退出码 1。不做门限判定（基准脚本的惯例）。
//
// 用法：
//   node --no-warnings testjs/tools/bench-converge.cjs --repo .
//   node --no-warnings testjs/tools/bench-converge.cjs --repo . --target /tmp/converge-old.js
//   node --no-warnings testjs/tools/bench-converge.cjs --repo . --quick --rounds 20
//
// 只依赖 Node 24 的 node:sqlite（不依赖 better-sqlite3 / sqlite3 CLI）。
// 详见 doc/开发文档/converge-对账性能改造.md。
// =========================================================================

const { DatabaseSync } = require('node:sqlite')
const path = require('path')
const fs = require('fs')

function parseArgs(argv) {
  const out = { repo: '.', target: null, quick: false, rounds: 5 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--repo') out.repo = argv[++i]
    else if (a === '--target') out.target = argv[++i]
    else if (a === '--quick') out.quick = true
    else if (a === '--rounds') out.rounds = Number(argv[++i])
  }
  return out
}

const q = (name) => `"${String(name).replace(/"/g, '""')}"`

// ---------- 旧写法：逐字复刻改造前的 hasTable / hasView / hasIndex ----------
function hasTable(db, t) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(String(t))
}
function hasView(db, n) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = ?").get(String(n))
}
function hasIndex(db, n) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(String(n))
}
function oldDiffSchema(db, spec) {
  const missing = [], extra = [], blocked = []
  const tables = spec.tables || {}
  for (const [table, cols] of Object.entries(tables)) {
    if (!hasTable(db, table)) { blocked.push({ kind: 'missing_table', target: table }); continue }
    const have = new Set(db.prepare(`PRAGMA table_info(${q(table)})`).all().map((c) => c.name))
    const want = cols && typeof cols === 'object' ? cols : {}
    for (const col of Object.keys(want)) if (!have.has(col)) missing.push({ kind: 'missing_column', target: `${table}.${col}` })
    for (const col of have) if (!Object.prototype.hasOwnProperty.call(want, col)) extra.push({ kind: 'extra_column', target: `${table}.${col}` })
  }
  for (const name of Object.keys(spec.indexes || {})) if (!hasIndex(db, name)) missing.push({ kind: 'missing_index', target: name })
  for (const name of Object.keys(spec.views || {})) if (!hasView(db, name)) missing.push({ kind: 'missing_view', target: name })
  return { missing, extra, blocked }
}

// ---------- 构造内存库：让 sqlite_master 里真有 n/m/k 个对象，避免提前 continue ----------
function makeCase(spec, colsFallback) {
  const db = new DatabaseSync(':memory:')
  const tables = spec.tables || {}
  const names = Object.keys(tables)
  if (!names.length) throw new Error('spec.tables 为空')
  for (const [table, cols] of Object.entries(tables)) {
    const defs = Object.keys(cols || {}).map((c) => `${q(c)} TEXT`)
    if (!defs.length) defs.push(`${q(colsFallback)} TEXT`)
    db.exec(`CREATE TABLE ${q(table)} (${defs.join(',')})`)
  }
  const first = names[0], firstCol = Object.keys(tables[first] || {})[0] || colsFallback
  for (const idx of Object.keys(spec.indexes || {})) db.exec(`CREATE INDEX ${q(idx)} ON ${q(first)}(${q(firstCol)})`)
  for (const view of Object.keys(spec.views || {})) db.exec(`CREATE VIEW ${q(view)} AS SELECT * FROM ${q(first)}`)
  return db
}

function syntheticSpec(n, m, k) {
  const spec = { tables: {}, indexes: {}, views: {} }
  for (let i = 0; i < n; i++) {
    const cols = {}
    for (let c = 0; c < 4; c++) cols[`c${c}`] = 'TEXT'
    spec.tables[`t_${i}`] = cols
  }
  for (let i = 0; i < m; i++) spec.indexes[`idx_${i}`] = ''
  for (let i = 0; i < k; i++) spec.views[`v_${i}`] = ''
  return spec
}

function bench(label, spec, diffSchema, rounds) {
  const db = makeCase(spec, 'c0')
  const a = JSON.stringify(oldDiffSchema(db, spec))
  const b = JSON.stringify(diffSchema(db, spec))
  if (a !== b) {
    console.error(`FAIL ${label}: 新旧输出逐字节不一致\n旧: ${a}\n新: ${b}`)
    db.close()
    process.exitCode = 1
    return
  }
  const o = JSON.parse(a)
  const counts = `缺${o.missing.length}/多${o.extra.length}/阻${o.blocked.length}`
  const time = (fn) => {
    let best = Infinity
    for (let r = 0; r < rounds; r++) {
      const t0 = process.hrtime.bigint()
      fn(db, spec)
      const ms = Number(process.hrtime.bigint() - t0) / 1e6
      if (ms < best) best = ms
    }
    return best
  }
  const old = time(oldDiffSchema), cur = time(diffSchema)
  console.log(`${label.padEnd(22)} 旧 ${old.toFixed(2).padStart(8)}ms  现 ${cur.toFixed(2).padStart(8)}ms  ${(old / cur).toFixed(1).padStart(5)}×  ${counts}`)
  db.close()
}

const args = parseArgs(process.argv.slice(2))
const repo = path.resolve(args.repo)
const target = args.target ? path.resolve(args.target) : path.join(repo, 'student-backend/migrations/converge.js')
const { diffSchema } = require(target)
const snapshotPath = path.join(repo, 'student-backend/migrations/snapshot.js')
const EXPECTED = require(snapshotPath).EXPECTED

console.log(`Node ${process.version} / sqlite ${new DatabaseSync(':memory:').prepare('select sqlite_version() as v').get().v}`)
console.log(`现实现: ${target}`)
console.log(`每档 ${args.rounds} 次取最快；新旧 JSON.stringify 逐字节比对，不一致即 FAIL\n`)

const n = Object.keys(EXPECTED.tables).length
const m = Object.keys(EXPECTED.indexes).length
const k = Object.keys(EXPECTED.views).length
bench(`${n}/${m}/${k} (真实snapshot)`, EXPECTED, diffSchema, args.rounds)
if (!args.quick) {
  bench('128/96/56', syntheticSpec(128, 96, 56), diffSchema, args.rounds)
  bench('512/384/224', syntheticSpec(512, 384, 224), diffSchema, args.rounds)
  bench('1024/768/448', syntheticSpec(1024, 768, 448), diffSchema, args.rounds)
}
