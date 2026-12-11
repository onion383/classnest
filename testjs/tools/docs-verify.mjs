// =========================================================================
// docs-verify.mjs —— 开发文档一致性校验（只读，不改任何文件）
//
// 目的：把「文档写的」与「源码里的」做机器比对，给出可复现的 PASS/FAIL。
// 共七组断言（数量类一律从源码现算，不在脚本里写死）：
//   1) 文档内部相对链接必须能解析（无死链）
//   2) 源码文件必须被文档覆盖（组件/页面/composable/util/路由/服务/主进程模块）
//   3) backend/routes.md 必须覆盖 routes/ 里实际注册的每个 (METHOD, path)
//   4) 依赖版本与许可证标识必须与 package.json / node_modules 一致
//   5) 文档里的关键计数必须与源码现算值一致（组件/组合式/utils/主进程/依赖/页面/导出表/测试文件/路由）
//   6) npm 脚本、.env/运行时环境变量、IPC 通道必须与配置和源码一致
//   7) Mermaid 图必须围栏闭合、首行是受支持的图表类型
//
// 用法：node testjs/tools/docs-verify.mjs [--json]
// 退出码：0 = 全通过；1 = 有不一致（明细打印到 stdout）
// =========================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { countExpectations } from './docs-counts.mjs'

// 书面语词表与单元测试共用一份（testjs/tools/written-style.cjs）。
// 规则抄两份的结局是「工具放过、测试报红」，然后有人去改测试。
const require = createRequire(import.meta.url)
const { scanText, isDevDoc, formatHit } = require('./written-style.cjs')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DOC_DIR = path.join(ROOT, 'doc')
const JSON_OUT = process.argv.includes('--json')
const problems = []
const checks = []
// 3) 路由断言里现算出来的条数，供 5) 的「路由数对账」使用
let routeCount = 0

function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/') }
function exists(p) { try { return fs.existsSync(p) } catch { return false } }
function walk(dir, filter) {
  const out = []
  if (!exists(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p, filter))
    else if (!filter || filter(p)) out.push(p)
  }
  return out
}
function docFiles() {
  return [
    path.join(ROOT, 'README.md'),
    ...walk(DOC_DIR, (p) => p.endsWith('.md') && !p.includes(`${path.sep}开发文档${path.sep}`))
  ]
}
function read(p) { return fs.readFileSync(p, 'utf8') }
function pass(name, detail) { checks.push({ name, ok: true, detail }) }
function fail(name, detail) { checks.push({ name, ok: false, detail }); problems.push(`${name}: ${detail}`) }

// 1) 死链 ------------------------------------------------------------------
{
  let bad = 0
  const checkTarget = (f, raw) => {
    const t = raw.trim()
    if (!t || /^(?:https?|mailto|data):/i.test(t)) return
    const target = t.split('#')[0].trim()
    if (!target) return
    const abs = path.resolve(path.dirname(f), target)
    if (!exists(abs)) { bad++; problems.push(`DEAD LINK ${rel(f)} -> ${target}`) }
  }
  for (const f of docFiles()) {
    const text = read(f)
    for (const m of text.matchAll(/\]\((?![#])([^)]+)\)/g)) checkTarget(f, m[1])
    for (const m of text.matchAll(/<(?:img|a|source)\b[^>]*\b(?:src|srcset|href)\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
      for (const part of m[1].split(',')) checkTarget(f, part.trim().split(/\s+/)[0])
    }
  }
  checks.push({ name: '文档内部链接', ok: bad === 0, detail: `${docFiles().length} 份文档，死链 ${bad}` })
  if (bad) problems.push(`死链合计 ${bad}`)
}

// 2) 源码覆盖 --------------------------------------------------------------
// 文档「提到某个文件名/通道名」必须按 token 边界匹配：
// 原来用 text.includes(name)，子串命中（如 main.js 命中 main.jsx、通道名命中更长通道）会假绿。
function mentions(text, name) {
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(?:^|[^A-Za-z0-9_.-])${esc}(?:$|[^A-Za-z0-9_.-])`, "m").test(text)
}

// 同一行里方法与路径要就近配对，不能方法 × 路径笛卡尔积：
// 「POST /a、DELETE /b」曾被误记成 DELETE /a + POST /b，文档少写一个接口也能过。
function pairRouteClaims(line) {
  // 表格里写 `GET / POST | /path` 时，中间的裸斜杠是分隔符不是接口路径。
  const text = line.replace(/\b(GET|POST|PUT|PATCH|DELETE)\s*\/\s*(GET|POST|PUT|PATCH|DELETE)\b/g, '$1/$2')
  const METHOD = /\b(GET|POST|PUT|PATCH|DELETE)\b/g
  const PATH = /\/(?:[A-Za-z0-9_:{}.*-]+(?:\/[A-Za-z0-9_:{}.*-]+)*)?/g
  const base = [
    ...[...text.matchAll(METHOD)].map((m) => ({ kind: 'm', at: m.index, v: m[1] })),
    // GET/PUT 里的斜杠不是路径：剔掉，否则会误记成 GET /PUT 这条接口
    ...[...text.matchAll(PATH)].filter((m) => !/^(?:\/(?:GET|POST|PUT|PATCH|DELETE))+$/.test(m[0]))
      .map((m) => ({ kind: 'p', at: m.index, v: m[0] }))
  ].sort((a, b) => a.at - b.at)
  // 表格单元格里的 ` / ` 是两个路径之间的分隔符，不是根路径。
  const events = base.filter((e, i) => !(e.kind === 'p' && e.v === '/' && base[i - 1]?.kind === 'p' && base[i + 1]?.kind === 'p'))
  const claims = []
  for (let i = 0; i < events.length;) {
    if (events[i].kind !== 'm') { i++; continue }
    const methods = []
    while (i < events.length && events[i].kind === 'm') methods.push(events[i++].v)
    const paths = []
    while (i < events.length && events[i].kind === 'p') paths.push(events[i++].v)
    if (!paths.length) continue
    // 只在同组（多方法 + 紧跟的多路径）里做笛卡尔积：GET/PUT /config、PUT /username / /password；
    // 不同组互不串联：POST /a、DELETE /b 不会再产出 DELETE /a。
    for (const method of methods) for (const path of paths) claims.push(`${method} ${path}`)
  }
  return claims
}
const suite = [
  {
    name: '组件覆盖',
    src: walk(path.join(ROOT, 'student-frontend/src/components'), (p) => p.endsWith('.vue')),
    docs: walk(path.join(DOC_DIR, 'development/frontend/components'), (p) => p.endsWith('.md')),
    key: (p) => path.basename(p)
  },
  {
    name: '页面覆盖',
    src: walk(path.join(ROOT, 'student-frontend/src/views'), (p) => /\.(vue|js)$/.test(p) && !p.includes(`${path.sep}components${path.sep}`)),
    docs: [path.join(DOC_DIR, 'development/frontend/views.md')],
    key: (p) => path.basename(p)
  },
  {
    name: '组合式函数覆盖',
    src: walk(path.join(ROOT, 'student-frontend/src/composables'), (p) => p.endsWith('.js')),
    docs: [path.join(DOC_DIR, 'development/frontend/composables.md')],
    key: (p) => path.basename(p)
  },
  {
    name: '前端 utils 覆盖',
    src: walk(path.join(ROOT, 'student-frontend/src/utils'), (p) => p.endsWith('.js')),
    docs: [path.join(DOC_DIR, 'development/frontend/misc.md')],
    key: (p) => path.basename(p)
  },
  {
    name: '后端文件覆盖',
    src: [
      ...walk(path.join(ROOT, 'student-backend/routes'), (p) => p.endsWith('.js')),
      ...walk(path.join(ROOT, 'student-backend/services'), (p) => p.endsWith('.js')),
      ...walk(path.join(ROOT, 'student-backend/dbManager'), (p) => p.endsWith('.js')),
      ...walk(path.join(ROOT, 'student-backend/schema'), (p) => p.endsWith('.js')),
      ...walk(path.join(ROOT, 'student-backend/middleware'), (p) => p.endsWith('.js')),
      ...walk(path.join(ROOT, 'student-backend/utils'), (p) => p.endsWith('.js')),
      ...['app.js', 'db.js', 'init.js', 'albumScan.js', 'scanWorker.js', 'worker.scan.js', 'albumThumbs.js', 'albumExif.js', 'albumOps.js']
        .map((n) => path.join(ROOT, 'student-backend', n)).filter(exists)
    ],
    docs: walk(path.join(DOC_DIR, 'development/backend'), (p) => p.endsWith('.md')),
    key: (p) => path.basename(p)
  },
  {
    name: '主进程文件覆盖',
    src: [
      ...walk(path.join(ROOT, 'electron/main'), (p) => p.endsWith('.js')),
      ...walk(path.join(ROOT, 'electron/inno')),
      ...walk(path.join(ROOT, 'electron/installer-assets')),
      ...['preload.js', 'ipc-channels.json', 'afterPack.js', 'startup.html']
        .map((n) => path.join(ROOT, 'electron', n)).filter(exists)
    ],
    docs: [
      path.join(DOC_DIR, 'development/main-process/README.md'),
      path.join(DOC_DIR, 'development/main-process/entry.md'),
      path.join(DOC_DIR, 'development/main-process/modules.md'),
      path.join(DOC_DIR, 'development/main-process/root-files.md')
    ],
    key: (p) => path.basename(p)
  },
  {
    name: '构建配置覆盖',
    src: [
      'electron-builder.json',
      'eslint.config.mjs',
      'student-frontend/vite.config.js',
      'student-frontend/vite.perf.config.js',
      'student-frontend/dev-vite.js'
    ].map((n) => path.join(ROOT, n)).filter(exists),
    docs: [
      path.join(DOC_DIR, 'development/topics/build-and-branches.md'),
      path.join(DOC_DIR, 'development/frontend/entry.md'),
      path.join(DOC_DIR, 'development/dependencies/desktop.md'),
      path.join(ROOT, 'README.md')
    ],
    key: (p) => path.basename(p)
  }
]
for (const s of suite) {
  const docText = s.docs.filter(exists).map(read).join('\n')
  const missing = s.src.filter((p) => !mentions(docText, s.key(p)))
  checks.push({ name: s.name, ok: missing.length === 0, detail: `源码 ${s.src.length} 个，未覆盖 ${missing.length}` })
  for (const p of missing) problems.push(`${s.name} 未覆盖：${rel(p)}`)
}

// 3) 路由断言 --------------------------------------------------------------
{
  const docText = read(path.join(DOC_DIR, 'development/backend/routes.md'))
  const routeFiles = walk(path.join(ROOT, 'student-backend/routes'), (p) => p.endsWith('.js') && !p.includes('tools.executors') && !p.includes('ai.tools'))
  const actual = []
  const CATCH = /router\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/g
  for (const f of routeFiles) {
    for (const m of read(f).matchAll(CATCH)) actual.push({ method: m[1].toUpperCase(), p: m[2], file: rel(f) })
  }
  // 工厂路由同样从源码现算，不写死 4 条（新增工厂路由时文档计数不能漏）。
  for (const m of read(path.join(ROOT, 'student-backend/routes/historyRoutes.js')).matchAll(CATCH)) {
    actual.push({ method: m[1].toUpperCase(), p: m[2], file: 'routes/historyRoutes.js (factory)' })
  }

  // 文档写法混合：表格行、正文「GET/PUT /a、POST /b」。按行收集方法与路径，成对登记。
  const claimed = new Set()
  for (const line of docText.split(/\r?\n/)) {
    for (const c of pairRouteClaims(line)) claimed.add(c)
  }
  const missing = actual.filter((a) => !claimed.has(`${a.method} ${a.p}`))
  routeCount = actual.length
  checks.push({ name: '后端路由断言', ok: missing.length === 0, detail: `实际 ${actual.length} 条，文档缺 ${missing.length}` })
  for (const a of missing) problems.push(`routes.md 缺接口：${a.method} ${a.p}（${a.file}）`)
}

// 4) 依赖版本 / 许可证 -------------------------------------------------------
{
  const pkgRoot = JSON.parse(read(path.join(ROOT, 'package.json')))
  const pkgFe = JSON.parse(read(path.join(ROOT, 'student-frontend/package.json')))
  const pkgBe = JSON.parse(read(path.join(ROOT, 'student-backend/package.json')))
  const depDocs = walk(path.join(DOC_DIR, 'development/dependencies'), (p) => p.endsWith('.md') && !p.endsWith('licenses.md')).map(read).join('\n')
  const licDoc = read(path.join(DOC_DIR, 'development/dependencies/licenses.md'))
  const all = { ...pkgRoot.dependencies, ...pkgRoot.devDependencies, ...pkgFe.dependencies, ...pkgFe.devDependencies, ...pkgBe.dependencies }
  const missingDoc = [], versionMismatch = [], missingLic = []
  for (const [name, range] of Object.entries(all)) {
    if (/^(file:|https?:)/.test(String(range))) continue
    if (!depDocs.includes(name)) { missingDoc.push(name); continue }
    // 只认 package.json 的声明版本（去掉 ^/~）。不要再拿 node_modules 的 installed 兜底：
    // 本地 node_modules 常停留在旧版本（升了 package.json 没重装），会让「文档写旧版本」
    // 在本地假绿、CI 里 npm ci 按 lock 装新版本才报版本不符。文档应写声明版本。
    const declared = String(range).replace(/^[~^]/, '')
    if (!depDocs.includes(declared)) versionMismatch.push(`${name}@${range}`)
    if (!licDoc.includes(name)) missingLic.push(name)
  }
  const ok = missingDoc.length === 0 && versionMismatch.length === 0 && missingLic.length === 0
  checks.push({ name: '依赖版本与许可', ok, detail: `共 ${Object.keys(all).length} 项；缺文档 ${missingDoc.length}，版本不符 ${versionMismatch.length}，缺许可 ${missingLic.length}` })
  for (const n of missingDoc) problems.push(`依赖未写入文档：${n}`)
  for (const n of versionMismatch) problems.push(`依赖版本与文档不符：${n}`)
  for (const n of missingLic) problems.push(`licenses.md 缺：${n}`)
}

// 5) 关键计数对账 ------------------------------------------------------------
// 一律从源码现算，再取文档里写出的数字比对 —— 只检查「有没有写」等于没检查：
// 源码涨到 81 而文档还写 76 时，原实现依然 PASS（这是 5-1 要修掉的漂移根源）。
{
  // 同一份文档里同一个计数可能出现多次：只取第一个会让「前面写对、后面写旧」假绿。
  // 取全部匹配，只要有一处与源码现算值不符就报。
  const docNumbers = (file, re) => {
    const text = exists(file) ? read(file) : ''
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
    return [...text.matchAll(global)].map((m) => Number(m[1]))
  }
  // 计数口径与 docs-sync 共用 docs-counts.mjs 一张表：verify 只「比」，sync 只「写」，
  // 避免出现「校验和改数各抄一遍，改漏一处还以为是通过」。
  const expectations = countExpectations(routeCount)
  for (const e of expectations) {
    const found = docNumbers(e.file, e.re)
    const ok = found.length > 0 && found.every((n) => n === e.actual)
    const shown = found.length === 0 ? '未标注' : found.join('/')
    checks.push({ name: `计数：${e.name}`, ok, detail: `源码 ${e.actual}，文档 ${shown}` })
    if (!ok) problems.push(`计数不符：${e.name}（源码 ${e.actual}，文档 ${shown}）`)
  }
}

// 6) npm 脚本 / 环境变量 / IPC 通道 -----------------------------------------
{
  const rootReadme = read(path.join(ROOT, 'README.md'))
  const pkg = JSON.parse(read(path.join(ROOT, 'package.json')))
  const missingScripts = Object.keys(pkg.scripts).filter((s) => !rootReadme.includes(s))
  checks.push({ name: 'npm 脚本已写入 README', ok: missingScripts.length === 0, detail: `共 ${Object.keys(pkg.scripts).length} 个，缺 ${missingScripts.length}` })
  for (const s of missingScripts) problems.push(`README 缺 npm 脚本：${s}`)

  // .env 可能不存在（干净 clone / CI）：缺失时按「没有环境变量需要说明」处理，
  // 不能让整个文档校验在这里崩掉、后面的检查全不跑（审查 v4 · B13-09）
  let envKeys = []
  try {
    envKeys = fs.readFileSync(path.join(ROOT, '.env'), 'utf8')
      .split(/\r?\n/).filter((l) => /^\s*[A-Z_]+\s*=/.test(l)).map((l) => l.split('=')[0].trim())
  } catch (_) { envKeys = [] }
  const undocumentedEnv = envKeys.filter((k) => !rootReadme.includes(k))
  checks.push({ name: '.env 变量已说明', ok: undocumentedEnv.length === 0, detail: `.env ${envKeys.length} 个，README 未提及 ${undocumentedEnv.length}` })
  for (const k of undocumentedEnv) problems.push(`README 未说明 .env 变量：${k}`)

  // 文档里出现的「运行时环境变量」必须在源码里真的被读取
  const envUsed = new Set()
  const ENV_RE = /process\.env\.([A-Z_][A-Z0-9_]*)/g
  const srcAll = [
    ...walk(path.join(ROOT, 'electron'), (p) => p.endsWith('.js')),
    ...walk(path.join(ROOT, 'student-backend'), (p) => p.endsWith('.js') && !p.includes('node_modules')),
    ...walk(path.join(ROOT, 'student-frontend/src'), (p) => p.endsWith('.js')),
    ...walk(path.join(ROOT, 'testjs'), (p) => p.endsWith('.js') || p.endsWith('.mjs') || p.endsWith('.cjs'))
  ]
  for (const f of srcAll) for (const m of read(f).matchAll(ENV_RE)) envUsed.add(m[1])
  // 目录模型统一为单一根后，AI 技能目录固定由 DATA_DIR 派生，AI_SKILLS_DIR 覆盖已移除。
  // ALBUM_THUMBS_DIR 仍被 testjs 的冒烟脚本赋值（兼容旧夹具），故保留在清单里。
  const documentedRuntimeEnv = ['PORT', 'JWT_SECRET', 'DB_MASTER_KEY', 'SECURE_MASTER', 'DATA_DIR', 'ALBUM_THUMBS_DIR']
  const notUsed = documentedRuntimeEnv.filter((k) => !envUsed.has(k))
  checks.push({ name: '环境变量真实存在', ok: notUsed.length === 0, detail: `文档声明 ${documentedRuntimeEnv.length} 个，源码未读 ${notUsed.length}` })
  for (const k of notUsed) problems.push(`文档声明但源码未读取的环境变量：${k}`)

  const channels = JSON.parse(read(path.join(ROOT, 'electron/ipc-channels.json')))
  const docIpc = read(path.join(DOC_DIR, 'development/main-process/README.md'))
    + read(path.join(DOC_DIR, 'development/main-process/entry.md'))
    + read(path.join(DOC_DIR, 'development/main-process/modules.md'))
    + read(path.join(DOC_DIR, 'development/main-process/root-files.md'))
    + read(path.join(DOC_DIR, 'development/topics/security.md'))
  const list = [...(channels.send || []), ...(channels.invoke || []), ...(channels.receive || [])]
  const missingChannels = list.filter((c) => !mentions(docIpc, c))
  checks.push({ name: 'IPC 通道已写入文档', ok: missingChannels.length === 0, detail: `通道 ${list.length} 个，文档缺 ${missingChannels.length}` })
  for (const c of missingChannels) problems.push(`IPC 通道未写入文档：${c}`)
}

// 7) Mermaid 图结构 --------------------------------------------------------
{
  const TYPES = /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram-v2|stateDiagram|erDiagram|gantt|pie|gitGraph|journey|mindmap|timeline|quadrantChart|block-beta|packet-beta|architecture-beta|radar-beta|treemap|sankey-beta|xyChart)\b/
  const badType = []
  const unclosed = []
  const noCjk = []
  let total = 0
  for (const f of docFiles()) {
    const text = read(f)
    // 反引号围栏必须成对，否则后面的正文会被吞进代码块
    const fenceCount = (text.match(/^```/gm) || []).length
    if (fenceCount % 2) unclosed.push(rel(f))
    for (const m of text.matchAll(/```mermaid\r?\n([\s\S]*?)```/g)) {
      total++
      const first = m[1].split(/\r?\n/).find((l) => l.trim())
      if (!first || !TYPES.test(first.trim())) badType.push(`${rel(f)}: ${first ? first.trim() : '空块'}`)
      if (!/[\u4e00-\u9fff]/.test(m[1])) noCjk.push(rel(f))
    }
  }
  const ok = badType.length === 0 && unclosed.length === 0 && noCjk.length === 0
  checks.push({ name: 'Mermaid 图结构', ok, detail: `图 ${total} 张；围栏未闭合 ${unclosed.length}，图表类型非法 ${badType.length}，图内无中文 ${noCjk.length}` })
  for (const f of unclosed) problems.push(`代码块围栏未闭合：${f}`)
  for (const b of badType) problems.push(`Mermaid 首行不是受支持的图表类型：${b}`)
  for (const f of noCjk) problems.push(`Mermaid 图内没有中文节点文字：${f}`)
}

// 8) 用户手册索引 / 工具脚本覆盖 / doc-tree 结构 -----------------------------
{
  const userDir = path.join(DOC_DIR, 'user')
  const userIndexFile = path.join(userDir, 'README.md')
  const userIndex = exists(userIndexFile) ? read(userIndexFile) : ''
  const userDocs = walk(userDir, (p) => p.endsWith('.md')).filter((p) => path.basename(p) !== 'README.md')
  const notIndexed = userDocs.filter((p) => !mentions(userIndex, path.basename(p)))
  checks.push({ name: '用户手册索引', ok: notIndexed.length === 0, detail: `手册 ${userDocs.length} 篇，未进目录 ${notIndexed.length}` })
  for (const p of notIndexed) problems.push(`用户手册未写入 user/README.md：${rel(p)}`)

  const toolDir = path.join(ROOT, 'testjs/tools')
  const toolsDocFile = path.join(DOC_DIR, 'development/testing/tools.md')
  const toolsDoc = exists(toolsDocFile) ? read(toolsDocFile) : ''
  const toolFiles = walk(toolDir, (p) => /\.(js|mjs|cjs|ps1)$/.test(p))
  const notDocumented = toolFiles.filter((p) => !mentions(toolsDoc, path.basename(p)))
  checks.push({ name: '工具脚本覆盖', ok: notDocumented.length === 0, detail: `脚本 ${toolFiles.length} 个，未写入 tools.md ${notDocumented.length}` })
  for (const p of notDocumented) problems.push(`工具脚本未写入 testing/tools.md：${rel(p)}`)

  const testDocText = walk(path.join(DOC_DIR, 'development/testing'), (p) => p.endsWith('.md')).map(read).join('\n')
  const testFiles = ['units', 'behavior', 'smoke', 'probe']
    .flatMap((d) => walk(path.join(ROOT, 'testjs', d), (p) => /\.(js|mjs|cjs|ps1)$/.test(p)))
  const testNotDocumented = testFiles.filter((p) => !mentions(testDocText, path.basename(p)))
  checks.push({ name: '测试脚本覆盖', ok: testNotDocumented.length === 0, detail: `脚本 ${testFiles.length} 个，未写入 testing/ ${testNotDocumented.length}` })
  for (const p of testNotDocumented) problems.push(`测试脚本未写入 testing/：${rel(p)}`)

  // 6-2：AI 专题文档里的写类工具名必须与 tools.schema.js 双向相等。
  // 只查「文档写了但源码没有」不够——漏写（源码有、文档缺）同样算漂移，
  // 所以两边各求一次差集，任何一边非空即 FAIL。
  const schemaSrc = exists(path.join(ROOT, 'student-backend/routes/ai/ai.tools/tools.schema.js'))
    ? read(path.join(ROOT, 'student-backend/routes/ai/ai.tools/tools.schema.js')) : ''
  const schemaTools = new Set(Array.from(schemaSrc.matchAll(/name:\s*'(propose_\w+)'/g), (m) => m[1]))
  const aiDocFile = path.join(DOC_DIR, 'development/topics/ai.md')
  const aiDoc = exists(aiDocFile) ? read(aiDocFile) : ''
  const docTools = new Set(Array.from(aiDoc.matchAll(/`(propose_\w+)`/g), (m) => m[1]))
  const missingDoc = [...schemaTools].filter((t) => !docTools.has(t))
  const staleDoc = [...docTools].filter((t) => !schemaTools.has(t))
  const toolsOk = schemaTools.size > 0 && missingDoc.length === 0 && staleDoc.length === 0
  checks.push({ name: 'AI 提案工具名', ok: toolsOk,
    detail: `schema ${schemaTools.size} 个，文档缺 ${missingDoc.length}，文档多余 ${staleDoc.length}` })
  for (const t of missingDoc) problems.push(`AI 专题文档漏写工具名：${t}`)
  for (const t of staleDoc) problems.push(`AI 专题文档工具名已不在 schema：${t}`)

  // doc-tree：标记成对，且树里每个路径在当前仓库真实存在（防止移动文件后目录树过期）
  const MARK = /<!-- doc-tree:start -->([\s\S]*?)<!-- doc-tree:end -->/g
  let treeDocs = 0
  const badBlocks = []
  const missingPaths = new Set()
  for (const f of docFiles()) {
    const text = read(f)
    if (!text.includes('<!-- doc-tree:start -->')) continue
    treeDocs++
    const starts = (text.match(/<!-- doc-tree:start -->/g) || []).length
    const ends = (text.match(/<!-- doc-tree:end -->/g) || []).length
    if (starts !== 1 || ends !== 1) { badBlocks.push(`${rel(f)}（标记 ${starts}/${ends}）`); continue }
    MARK.lastIndex = 0
    let m
    while ((m = MARK.exec(text)) !== null) {
      const fence = m[1].match(/```text\r?\n([\s\S]*?)```/)
      if (!fence) { badBlocks.push(`${rel(f)}（缺少 text 代码块）`); continue }
      const stack = []
      for (const line of fence[1].split(/\r?\n/)) {
        if (!line.trim()) continue
        const branchAt = line.search(/[├└]── /)
        if (branchAt < 0) continue // 根行（仓库目录名），不参与路径拼接
        if (branchAt % 4 !== 0) { badBlocks.push(`${rel(f)}（缩进 ${branchAt}：${line.trim()}）`); continue }
        const level = branchAt / 4
        const label = line.slice(branchAt + 4).split('  # ')[0].trim().replace(/\/$/, '')
        stack.length = level
        stack[level] = label
        const target = path.join(ROOT, ...stack.slice(0, level + 1).filter(Boolean))
        if (!exists(target)) missingPaths.add(rel(target))
      }
    }
  }
  const ok = badBlocks.length === 0 && missingPaths.size === 0
  checks.push({ name: 'doc-tree 结构', ok, detail: `树 ${treeDocs} 份；标记异常 ${badBlocks.length}，路径不存在 ${missingPaths.size}` })
  for (const b of badBlocks) problems.push(`doc-tree 标记/缩进异常：${b}`)
  for (const p of missingPaths) problems.push(`doc-tree 列出但文件不存在：${p}`)
}

// 9) 书面语 / 英文标识配中文 / 字段标签加粗 --------------------------------
{
  // 书面语：词表与单元测试共用 testjs/tools/written-style.cjs（唯一来源）。
  // 开发文档口径更严（另含「坑」「卡死」「红了」等专用词与句尾语气词），
  // 用户手册与 README 只受通用词约束。豁免写在行内：<!-- 书面语守卫豁免 -->
  const style = []
  for (const f of docFiles()) {
    for (const h of scanText(read(f), { dev: isDevDoc(rel(f)) })) style.push(formatHit(rel(f), h))
  }
  checks.push({ name: '文档书面语', ok: style.length === 0, detail: `命中 ${style.length} 处` })
  for (const s of style.slice(0, 20)) problems.push(`书面语：${s}`)

  // 英文标识配中文：代码围栏外的正文行，出现反引号标识时整行不能没有中文
  // licenses.md 为许可证原文（法律文本必须保留英文），单独豁免
  const bare = []
  for (const f of docFiles()) {
    if (!rel(f).startsWith('doc/development/') || path.basename(f) === 'licenses.md') continue
    let inFence = false
    read(f).split(/\r?\n/).forEach((line, i) => {
      if (/^\s*```/.test(line)) { inFence = !inFence; return }
      if (inFence) return
      if (/`[^`]+`/.test(line) && !/[\u4e00-\u9fff]/.test(line)) bare.push(`${rel(f)}:${i + 1}`)
    })
  }
  checks.push({ name: '英文标识配中文', ok: bare.length === 0, detail: `裸英文行 ${bare.length}` })
  for (const b of bare.slice(0, 20)) problems.push(`正文只有英文标识、没有中文说明：${b}`)

  // 字段标签加粗：条目内的固定标签必须写成 **定位**： 形式
  const LABEL = /^(\s*[-*]\s*)?(定位|对外接口|内部实现|依赖与调用方|依赖|注意点|注意事项|入参|校验|撤销|用法|返回值|公共逻辑|局限)：/
  const unbolded = []
  for (const f of docFiles()) {
    if (!rel(f).startsWith('doc/development/')) continue
    let inFence = false
    read(f).split(/\r?\n/).forEach((line, i) => {
      if (/^\s*```/.test(line)) { inFence = !inFence; return }
      if (inFence) return
      if (LABEL.test(line)) unbolded.push(`${rel(f)}:${i + 1}`)
    })
  }
  checks.push({ name: '字段标签加粗', ok: unbolded.length === 0, detail: `未加粗标签 ${unbolded.length}` })
  for (const b of unbolded.slice(0, 20)) problems.push(`字段标签未加粗（应为 **标签**：）：${b}`)
}

// 10) 模块与文末分隔线 ------------------------------------------------------
{
  const bad = []
  const tailBad = []
  for (const f of docFiles()) {
    if (!rel(f).startsWith('doc/development/')) continue
    const lines = read(f).split(/\r?\n/)
    let inFence = false
    let seen = false
    lines.forEach((line, i) => {
      if (/^\s*```/.test(line)) { inFence = !inFence; return }
      if (inFence || !/^## /.test(line)) return
      if (seen) {
        let j = i - 1
        while (j >= 0 && lines[j].trim() === '') j--
        if (j < 0 || lines[j].trim() !== '---') bad.push(`${rel(f)}:${i + 1}`)
      }
      seen = true
    })
    let last = lines.length - 1
    while (last >= 0 && lines[last].trim() === '') last--
    if (last < 0 || lines[last].trim() !== '---') tailBad.push(rel(f))
  }
  const ok = bad.length === 0 && tailBad.length === 0
  checks.push({ name: '模块与文末分隔线', ok, detail: `模块间缺 ${bad.length}，文末缺 ${tailBad.length}` })
  for (const b of bad.slice(0, 20)) problems.push(`H2 前缺 --- 分隔线：${b}`)
  for (const t of tailBad.slice(0, 20)) problems.push(`文件末尾缺 --- 收尾：${t}`)
}

// 11) 用户手册结构 ----------------------------------------------------------
{
  const USER_DIR = path.join(DOC_DIR, 'user')
  const REQUIRED = ['## 前言', '## 具体方法', '## 相关篇目', '## 维护记录']
  const bad = []
  const userDocs = walk(USER_DIR, (p) => p.endsWith('.md') && path.basename(p) !== 'README.md')
  for (const f of userDocs) {
    const text = read(f)
    const lines = text.split(/\r?\n/)
    const heads = []
    let inFence = false
    lines.forEach((line) => {
      if (/^\s*```/.test(line)) inFence = !inFence
      else if (!inFence && /^## /.test(line)) heads.push(line.trim())
    })
    if (heads.join('|') !== REQUIRED.join('|')) {
      bad.push(`${rel(f)}（二级标题：${heads.join(' / ')}）`)
      continue
    }
    for (let k = 1; k < heads.length; k++) {
      let j = lines.indexOf(heads[k]) - 1
      while (j >= 0 && lines[j].trim() === '') j--
      if (j < 0 || lines[j].trim() !== '---') bad.push(`${rel(f)}（${heads[k]} 前缺 ---）`)
    }
    let last = lines.length - 1
    while (last >= 0 && lines[last].trim() === '') last--
    if (last < 0 || lines[last].trim() !== '---') bad.push(`${rel(f)}（文末缺 ---）`)
    const front = text.split('## 前言')[1]?.split('## 具体方法')[0] || ''
    for (const label of ['适用对象', '本篇解决的问题', '前提条件']) {
      if (!front.includes(`- **${label}**`)) bad.push(`${rel(f)}（前言缺 ${label}）`)
    }
    const maint = text.split('## 维护记录')[1] || ''
    if (!/版本/.test(maint) || !/改动/.test(maint)) bad.push(`${rel(f)}（维护记录缺版本/改动列）`)
  }
  checks.push({ name: '用户手册结构', ok: bad.length === 0, detail: `手册 ${userDocs.length} 篇，问题 ${bad.length}` })
  for (const b of bad.slice(0, 20)) problems.push(`用户手册结构：${b}`)
}

// 输出 --------------------------------------------------------------------
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: problems.length === 0, checks, problems }, null, 2))
} else {
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  ${c.detail}`)
  if (problems.length) {
    console.log('\n--- 问题明细 ---')
    for (const p of problems) console.log('- ' + p)
  }
}
process.exit(problems.length ? 1 : 0)
