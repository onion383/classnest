// =========================================================================
// test-assets.test.js —— 测试资产自身 13 条的回归（批 19：B13 5 条 + B14 8 条）
//
// 为什么单独一个文件：这 13 条修的都是**测试 / 工具本身**的问题
// （假覆盖、临时目录泄漏、死等、漏报、只杀直接子进程）。
// 它们坏了不会让业务代码挂，只会让「验证通过」这句话变得不可信 ——
// 所以更需要判据守着，否则下一轮审查会把这些原样再报一遍。
//
// ⚠️ 一律跑**真实源码**：正则从源码里抽出来真跑，路径从注释里解析出来真查存在性。
// =========================================================================

const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')


// ---------------------------------------------------------------------------
// 静态形态判据
// ---------------------------------------------------------------------------

const CASES = [
  {
    id: 'B13-01 设置探针的空串用例必须是三元组',
    file: 'testjs/smoke/theme-setting-probe.mjs',
    must: ["['空串（写坏）', '', 0.6]", 'if (expected === undefined)'],
    // 原来写成 `expected === undefined ? true` —— 缺 expected 时断言恒真，
    // 空串边界等于没测（就是这条 bug 本身）
    forbid: ['expected === undefined ? true'],
  },
  {
    id: 'B13-02 虚拟相册测试要删仓库内的 dataDir',
    file: 'testjs/units/storage/refresh-virtual.test.js',
    must: ['fs.rmSync(dataDir'],
  },
  {
    id: 'B13-03 页面探针用轮询而非固定死等 5 秒',
    file: 'testjs/tools/electron-page-probe.cjs',
    // 判据从「#out 文本非空即退出」升级为「页面自报 READ_DONE 才退出」：
    // 断言页的 #out 带占位文本，只判非空会读到半截结果。
    must: ['deadline', 'executeJavaScript(READ_DONE)', 'setTimeout(r, 100)'],
    forbid: ['setTimeout(r, 5000)'],
  },
  {
    id: 'B13-04 pathGuard 临时目录统一登记 + after 清理',
    file: 'testjs/units/security/pathGuard.test.js',
    must: ['createdDirs', 'after('],
  },
  {
    id: 'B13-05 错误边界扫描器要认跨行空 catch、且不把 .catch( 计入分母',
    file: 'testjs/tools/error-boundary-check.cjs',
    must: ['EMPTY_CATCH_BLOCK', 'CATCH_KEYWORD', '(?<![.\\w])catch'],
  },
  {
    id: 'B14-13 嵌入 Python 的路径必须用正斜杠',
    file: 'testjs/smoke/pptx-guard-test.cjs',
    must: ["TMP.replace(/\\\\/g, '/')"],
    // 反斜杠翻倍（`\\\\`）会让 Python 的 r'' 里出现两个反斜杠
    forbid: ['TMP.replace(/\\\\\\\\/g'],
  },
  {
    id: 'B14-15 关服务要 await closeServer（否则 keep-alive 挂着永不退出）',
    file: 'testjs/tools/search-bench.cjs',
    must: ['await closeServer(server)'],
  },
  {
    id: 'B14-16 结束 dev server 要杀整棵进程树',
    file: 'testjs/tools/vapor-verify.mjs',
    must: ['killTree(child)'],
    forbid: ['child.kill()'],
  },
  {
    id: 'B14-17 Electron 子进程要有超时上限',
    file: 'testjs/smoke/secure-channel-retry.js',
    must: ['ELECTRON_TIMEOUT_MS', 'killTree'],
  },
  {
    id: 'B14-18 撤销用例的断言标签要与逻辑一致',
    file: 'testjs/smoke/cadre-undo-test.cjs',
    must: ['王五不受影响'],
    // ⚠️ 不能用裸「成员再次清空」做 forbid：修复注释里就写着「标签原来写「成员再次清空」」，
    //   会命中自己的注释（这个坑批 18 踩过一次）。这里精确匹配断言调用形式。
    forbid: ["check('重做删除：成员再次清空'"],
  },
  {
    id: 'B14-19 未捕获异常要记日志后退出',
    file: 'testjs/probe/toplevel-bottom-probe.cjs',
    must: ['process.exit(3)'],
  },
  {
    id: 'B14-20 run-smoke 要有单脚本超时与统一临时根目录',
    file: 'testjs/run-smoke.cjs',
    must: ['SMOKE_TIMEOUT_MS', 'TMP_ROOT'],
  },
]

// 判定抽成纯函数：真实源码与变异样本走同一条逻辑，避免「判据对真源码恒绿」。
function checkCase(c, src) {
  const failures = []
  for (const s of c.must || []) {
    if (!src.includes(s)) failures.push(`${c.file} 应包含：${s}`)
  }
  for (const s of c.forbid || []) {
    if (src.includes(s)) failures.push(`${c.file} 不该再出现：${s}`)
  }
  return failures
}

for (const c of CASES) {
  test(`[静态] ${c.id}`, () => {
    const failures = checkCase(c, read(c.file))
    assert.deepEqual(failures, [], failures.join('；'))
  })
}

// V11-H-12：12 条资产判据逐条做变异反证——摘掉首个 must 片段后判定必须红。
// 这是「判据真跑」的证据：写法变了它就红，而不是永远绿。
test('[行为] V11-H-12 12 条资产判据全部可被变异反证', () => {
  for (const c of CASES) {
    const src = read(c.file)
    assert.deepEqual(checkCase(c, src), [], `${c.id} 基线必须先过`)
    const target = (c.must || [])[0]
    assert.ok(target, `${c.id} 没有 must 片段，无法做变异反证`)
    assert.ok(src.includes(target), `${c.id} 变异锚点没命中`)
    // 全部替换：有些片段在注释和实现里各出现一次，只摘第一处判据仍绿会假绿
    const mutant = src.split(target).join(' '.repeat(target.length))
    const failures = checkCase(c, mutant)
    assert.ok(failures.length > 0, `${c.id} 摘掉 ${target} 后判据仍绿 —— 这条守卫是假绿`)
  }
})

// ---------------------------------------------------------------------------
// B14-14：注释里的跑法路径必须真的存在（「路径漂移」的唯一硬判据）
//
// 7 个文件的头部注释都写了 `node testjs/xxx/yyy.mjs`，
// 文件被搬过目录而注释没跟着改 → 照注释跑必然 MODULE_NOT_FOUND。
// 这里把注释里的路径解析出来逐个查存在性 —— 比"看着像对的"可靠。
// ---------------------------------------------------------------------------

test('[行为] B14-14 头部注释里的跑法路径都指向真实文件', () => {
  const FILES = [
    'testjs/probe/ocr-probe.mjs',
    'testjs/smoke/api-smoke.cjs',
    'testjs/smoke/collator-equiv-probe.js',
    'testjs/smoke/pdf-subset-verify.mjs',
    'testjs/smoke/pptx-guard-test.cjs',
    'testjs/smoke/unzip-safe-test.cjs',
    'testjs/smoke/thumbs-cache-test.cjs',
  ]
  const HINT = /node\s+(testjs\/[\w./-]+\.(?:mjs|cjs|js))/g
  const missing = []
  for (const rel of FILES) {
    const head = read(rel).split(/\r?\n/).slice(0, 30).join('\n')
    const hits = [...head.matchAll(HINT)].map((m) => m[1])
    assert.ok(hits.length > 0, `${rel} 的头部注释里应写明跑法路径`)
    for (const p of hits) {
      if (!fs.existsSync(abs(p))) missing.push(`${rel} → ${p}`)
    }
  }
  assert.deepStrictEqual(missing, [], '注释里的路径不存在：' + missing.join('; '))
})

// ---------------------------------------------------------------------------
// B13-05 行为判据：把扫描器的两个正则从源码里抽出来真跑
//
// 只判「源码里有 EMPTY_CATCH_BLOCK 这个词」是假绿 ——
// 正则写成单行版（`catch\(...\)\s*\{\s*\}` 不含换行）同样有这个词，但多行空 catch 照样漏报。
// 所以这里抽真实正则、喂真实样本，看它到底认不认。
// ---------------------------------------------------------------------------

test('[行为] B13-05 扫描器能抓到多行空 catch，且不把 .catch( 计入 catch 分母', () => {
  const src = read('testjs/tools/error-boundary-check.cjs')

  // 从源码里取 `const NAME = /.../g` 的真身
  const pick = (name) => {
    const m = src.match(new RegExp('const ' + name + ' = (\\/[^\\n]+\\/g)'))
    assert.ok(m, `必须能找到 ${name} 的正则定义`)
    return new Function('return ' + m[1])() // eslint-disable-line no-new-func
  }

  const emptyBlock = pick('EMPTY_CATCH_BLOCK')
  const catchKeyword = pick('CATCH_KEYWORD')

  // ① 多行空块（中间只有换行与空白）必须命中 —— 这正是旧单行正则漏掉的那类
  assert.strictEqual(emptyBlock.test('try { a() } catch (e) {\n\n}'), true,
    '多行空 catch 必须被识别（旧单行正则漏报的就是这种）')

  // ② 块里有语句就不算空
  emptyBlock.lastIndex = 0
  assert.strictEqual(emptyBlock.test('try { a() } catch (e) { b() }'), false,
    '有语句的 catch 不该被算成空捕获')

  // ③ 注释行会被先抹平成空白，抹平后就算空 —— 这是"注释占几行"的场景
  const stripped = 'try { a() } catch (e) {\n      \n}'
  emptyBlock.lastIndex = 0
  assert.strictEqual(emptyBlock.test(stripped), true, '注释抹平后的空块也必须命中')

  // ④ `.catch(` 不是 catch 块，不能计入分母（原来 `/\bcatch\s*\(/` 会算进去）
  assert.strictEqual(('promise.catch(e => { go(e) })'.match(catchKeyword) || []).length, 0,
    '.catch( 不能被计入 catch 分母')
  catchKeyword.lastIndex = 0
  assert.strictEqual(('try { a() } catch (e) { b() }'.match(catchKeyword) || []).length, 1,
    '真正的 catch 块要计入')
})

// ---------------------------------------------------------------------------
// N1-24 行为判据：扫描器发现未标注静默捕获时，默认档必须非零退出。
// 只测正则会说"抓得到"，但抓得到却 exit 0 等于没拦（工具摆设）——必须真跑子进程看退出码。
// 做法：把工具复制进临时目录、把 ROOT 指向该目录，造一个未标注空 catch 的样本文件真跑。
// ---------------------------------------------------------------------------
test('[行为] N1-24 边界扫描器默认拦违规，--report-only 只报告不拦', () => {
  const { spawnSync } = require('node:child_process')
  const os = require('node:os')
  const toolSrc = read('testjs/tools/error-boundary-check.cjs')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'err-boundary-'))
  try {
    fs.mkdirSync(path.join(tmp, 'electron'))
    fs.writeFileSync(path.join(tmp, 'electron', 'sample.js'),
      'function f(){ try { g() } catch (e) {} }\n', 'utf8')
    // 把 ROOT 从真实仓库换成临时根：其余判定逻辑原样跑。
    const patched = toolSrc.replace(
      "const ROOT = path.join(__dirname, '..', '..')",
      'const ROOT = __dirname')
    assert.notStrictEqual(patched, toolSrc, '必须命中 ROOT 定义（锚点失效即假绿）')
    const toolPath = path.join(tmp, 'error-boundary-check.cjs')
    fs.writeFileSync(toolPath, patched, 'utf8')

    const run = (...flags) => spawnSync(process.execPath, [toolPath, ...flags],
      { encoding: 'utf8', timeout: 10000 })
    const def = run()
    assert.strictEqual(def.status, 1,
      '默认档发现未标注空 catch 必须 exit 1，不能只报告放行')
    assert.match(def.stdout, /未标注的静默捕获：1/, '必须真的扫到那处违规')

    const report = run('--report-only')
    assert.strictEqual(report.status, 0, '--report-only 是显式报告档，不拦')

    const legacy = run('--strict')
    assert.strictEqual(legacy.status, 1, '--strict 是历史别名，行为同默认必须拦')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
test('[变异反证] 两行连续空箭头 .catch 必须都报出（旧 /g 正则 lastIndex 漏第二条）', () => {
  const { spawnSync } = require('node:child_process')
  const os = require('node:os')
  const toolSrc = read('testjs/tools/error-boundary-check.cjs')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'err-boundary-arrows-'))
  try {
    fs.mkdirSync(path.join(tmp, 'electron'))
    fs.writeFileSync(path.join(tmp, 'electron', 'sample.js'),
      `p.catch(() => {})${' '.repeat(200)}\nq.catch(() => {})${' '.repeat(200)}\n`, 'utf8')
    const patched = toolSrc.replace(
      "const ROOT = path.join(__dirname, '..', '..')",
      'const ROOT = __dirname')
    assert.notStrictEqual(patched, toolSrc, '必须命中 ROOT 定义（锚点失效即假绿）')
    const toolPath = path.join(tmp, 'error-boundary-check.cjs')
    fs.writeFileSync(toolPath, patched, 'utf8')
    const out = spawnSync(process.execPath, [toolPath], { encoding: 'utf8', timeout: 10000 })
    // @pin testjs/tools/error-boundary-check.cjs#EMPTY_CATCH_ARROW
    assert.match(out.stdout, /未标注的静默捕获：2/,
      '连续两处空箭头都要算违规；带 /g 复用 lastIndex 时只报 1 条，就是修复前的 bug')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
test('[行为] K-02 注释改写判定只比注释：改写算保留，无关上下文不算', () => {
  const { extractFunctionBody } = require('#testjs/units/_mechanism.cjs')
  const src = read('testjs/tools/comment-audit.js').replace(/\r\n/g, '\n')
  // @pin testjs/tools/comment-audit.js#isRewritten
  assert.doesNotMatch(src, /allText\.includes\(probe\)/, '不能回到前 12 字符全文 includes')
  const body = (name) => extractFunctionBody(src, name).slice(1, -1)
  const { bigrams, isRewritten } = new Function(
    `function bigrams(text) { ${body('bigrams')} }` +
    `function isRewritten(comment, newGramSets) { ${body('isRewritten')} }` +
    `return { bigrams, isRewritten }`
  )()
  const old = '旧做法：每次导出都 fetch 整份字体到内存再解压';
  const rewritten = '旧做法：每次导出都 fetch 整份字体到内存，再解压一次';
  assert.equal(isRewritten(old, [bigrams(rewritten)]), true, '换行/措辞微调必须算保留')
  assert.equal(isRewritten(old, [bigrams('完全无关的注释：座位权重与网格几何')]), false,
    '无关注释不能算保留')
})

// ---------------------------------------------------------------------------
test('[行为] K-04 文档 token 匹配与路由就近配对', () => {
  const { extractFunctionBody } = require('#testjs/units/_mechanism.cjs')
  const src = read('testjs/tools/docs-verify.mjs').replace(/\r\n/g, '\n')
  const body = (name) => extractFunctionBody(src, name).slice(1, -1)
  // @pin testjs/tools/docs-verify.mjs#mentions
  assert.doesNotMatch(src, /docText\.includes\(s\.key\(p\)\)/, '不能回到子串 includes')
  const helpers = new Function(
    `function mentions(text, name) { ${body('mentions')} }` +
    `function pairRouteClaims(line) { ${body('pairRouteClaims')} }` +
    `return { mentions, pairRouteClaims }`
  )()
  const { mentions, pairRouteClaims } = helpers
  assert.equal(mentions('`main.js` 是入口', 'main.js'), true)
  assert.equal(mentions('main.jsx 用了 vite.config.js', 'main.js'), false, '子串命中不能算文档覆盖')
  assert.deepEqual(pairRouteClaims('`GET/PUT /config`、`GET /models`'),
    ['GET /config', 'PUT /config', 'GET /models'])
  assert.deepEqual(pairRouteClaims('| PUT | `/username` / `/password` |'),
    ['PUT /username', 'PUT /password'])
  const pair = pairRouteClaims('POST /a、DELETE /b')
  assert.deepEqual(pair, ['POST /a', 'DELETE /b'], '不同方法组不能串成笛卡尔积')
})

// ---------------------------------------------------------------------------
test('[行为] K-06 覆盖矩阵按职责发现入口，复核签字不钉行号', () => {
  const { extractFunctionBody } = require('#testjs/units/_mechanism.cjs')
  const cov = read('testjs/tools/audit-coverage.mjs').replace(/\r\n/g, '\n')
  const body = (name) => extractFunctionBody(cov, name).slice(1, -1)
  // @pin testjs/tools/audit-coverage.mjs#collectByRole
  assert.doesNotMatch(cov, /'student-backend\/routes\/auth\.js',\s*\n\s*'student-backend\/routes\/ai\/ai\.dataRoutes\.js'/, '不再硬编码目标文件清单')
  const collect = new Function('path', 'walk', 'relOf',
    `function collectByRole(ctx, dirs, kind, include) { ${body('collectByRole')} }` +
    `return collectByRole`
  )({ join: (...a) => a.join('/') }, () => ['/x/newbie.js', '/x/other.js'], (_r, abs) => abs.slice(3))
  const ctx = { root: '/x', read: (rel) => rel === 'newbie.js' ? 'const x = MARK' : 'const y = 1' }
  const entries = collect(ctx, ['x'], 'probe-file', (src) => src.includes('MARK'))
  assert.deepEqual(entries.map((e) => e.file), ['newbie.js'], '新增同职责文件必须自动进矩阵')
  const reviewKey = new Function(`function reviewKey(e) { ${body('reviewKey')} } return reviewKey`)()
  assert.equal(reviewKey({ kind: 'route', id: 'route:student-backend/routes/dynamicTable.js:999:put:/:id' }),
    'route:student-backend/routes/dynamicTable.js:put:/:id', '路由加几行 try/catch 不能让复核签字失效')
})

// ---------------------------------------------------------------------------
test('[行为] V9-T02a-01 data-write-guards 探针入闸且自带主密钥', () => {
  const runner = read('testjs/run-probes.cjs')
  const probe = read('testjs/probe/data-write-guards-probe.cjs')
  // @pin testjs/run-probes.cjs#PROBES
  assert.match(runner, /'testjs\/probe\/data-write-guards-probe\.cjs'/, '探针必须登记进自动闸门')
  // @pin testjs/probe/data-write-guards-probe.cjs#DB_MASTER_KEY
  assert.match(probe, /DB_MASTER_KEY\s*=\s*process\.env\.DB_MASTER_KEY\s*\|\|/, '不能依赖调用者终端 env')
  assert.match(probe, /process\.exit\(failed \? 1 : 0\)/, '失败必须非零退出')
})

// ---------------------------------------------------------------------------
test('[行为] V11-J-03 ETag 探针必须调用唯一判据，恒真写法不得残留', () => {
  const probe = read('testjs/probe/etag-revalidate-probe.cjs')
  // @pin testjs/probe/etag-revalidate-probe.cjs#reportChecks
  assert.match(probe, /require\('\.\.\/tools\/etag-check\.cjs'\)/, '探针必须接唯一判据')
  assert.match(probe, /evaluate\(input\)/, 'reportChecks 必须把全部读数交给判据')
  assert.doesNotMatch(probe, /a\.times\[1\] >= 0/, '旧恒真写法不得回潮')
})

// ---------------------------------------------------------------------------
// 新增：后端路由测试的样板不许继续扩散
//
// 21 个历史测试文件各自抄了一遍「env 兜底 → 内存库 → 替换 db.js 的 Proxy →
// express.listen(0)」的样板。已抽成 units/_db-express-fixture.cjs：
//   · 第一批：今天新增的 7 个路由测试
//   · 第二批：12 个旧文件（含 seat 系列、dashboard、批量删除等）改用夹具的
//     reset()/call()/多路由挂载
//   · 第三批：4 个 backend-* 数据层校验，靠新加的 faults:true / fx.inject()
//     拿到「第 K 次写抛错」「按 SQL 匹配抛错」的注入能力
//   · 第四批：最后 5 个只 require service 的文件（undo 系列 + 级联删除），
//     只用夹具的 db 部分（fx.reset() / fx.conn，不 mount）
// 基线已归零：往后新写的测试必须走公共夹具，自己再抄一份这里就会红。
// ---------------------------------------------------------------------------
test('[行为] 新增测试不许再抄一遍内存库 + db.js Proxy 样板', () => {
  const unitsDir = abs('testjs', 'units')
  // 必须递归：units 分了子目录之后，非递归扫描会扫不到任何文件，
  // legacy 恒为 0 —— 守卫看起来还在，实际永远不会再红（假绿）。
  const collect = (dir, base = dir, out = []) => {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      const full = path.join(base, e.name)
      if (e.isDirectory()) { collect(dir, full, out); continue }
      // 跳过以 . 开头的临时测试文件：u02-02 的变异反证会在 units/ui/ 下
      // 写 .oracle-probe-emptied.test.js 再删掉，并发跑到这里时 readFileSync 会 ENOENT。
      // 这种测试自建的临时产物不算正式测试文件。
      if (e.name.startsWith('.')) continue
      if (e.name.endsWith('.test.js')) out.push(path.relative(dir, full).split(path.sep).join('/'))
    }
    return out
  }
  const legacy = collect(unitsDir)
    .filter((rel) => {
      const src = fs.readFileSync(path.join(unitsDir, rel), 'utf8')
      return src.includes('require.cache[dbPath].exports') && !src.includes('_db-express-fixture')
    })
    .sort()
  const LEGACY_BASELINE = 0
  assert.ok(legacy.length <= LEGACY_BASELINE,
    `重复样板的测试文件增至 ${legacy.length} 个（基线 ${LEGACY_BASELINE}）：${legacy.join(', ')}；新测试请用 _db-express-fixture.cjs`)
  // 夹具自己也必须在，否则「接了夹具」这句话没有落点
  assert.ok(fs.existsSync(path.join(unitsDir, '_db-express-fixture.cjs')), '公共夹具文件缺失')
})
