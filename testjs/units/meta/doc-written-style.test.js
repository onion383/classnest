// 书面语守卫：开发文档必须使用书面语，口语词由词表统一拦截
//
// 为什么需要它：项目里早就有「开发文档一律书面语」的规定（topics/README.md §3.1），
// 但只有 `docs:verify` 的五个禁用词在拦，写的人换个说法就绕过去了。结果是文档里
// 混进「一句话」「坑」「卡死」「红了」这类口语句式 —— 规则写在纸上，没有可执行的判据。
//
// 判据来源：`testjs/tools/written-style.cjs` 的词表，`docs:verify` 与本测试共用同一份。
// 规则抄两份的结局是「工具放过、测试报红」，然后有人去改测试。
//
// 本文件锁四件事：
//   1. 词表自身完整（无重复、每条都给出替代写法）；
//   2. 匹配器真的会命中口语（正例），且不误伤技术同形词（反例）；
//   3. 全仓文档零命中（这是主判据）；
//   4. `docs:verify` 确实接在这份词表上（防止只留测试、工具脱钩）。

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')

const {
  COMMON, DEV_ONLY, EXEMPT_MARK, isDevDoc, scanText, formatHit,
} = require(abs('testjs/tools/written-style.cjs'))

const ROOT = abs('.')
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', 'tmp', '开发文档'])

// 文档范围与 docs-verify 对齐：根 README + doc/** + 四个仓库内说明
// （用户手册 doc/user 也在内，但只受 COMMON 约束）
function docFiles() {
  const out = [path.join(ROOT, 'README.md')]
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(path.join(dir, ent.name))
        continue
      }
      if (ent.name.endsWith('.md')) out.push(path.join(dir, ent.name))
    }
  }
  walk(path.join(ROOT, 'doc'))
  for (const rel of ['testjs/README.md', 'student-frontend/README.md', 'student-backend/migrations/README.md']) {
    const p = path.join(ROOT, rel)
    if (fs.existsSync(p)) out.push(p)
  }
  return out
}

test('词表自身完整：无重复、无空替代写法', () => {
  const all = COMMON.concat(DEV_ONLY)
  const terms = all.map(r => r.term)
  assert.equal(new Set(terms).size, terms.length, '词表里有重复词条')
  for (const r of all) {
    assert.ok(r.term && r.term.length > 0, '存在空词条')
    assert.ok(r.to && r.to.length > 0, `词条「${r.term}」没有给出替代写法`)
  }
  // 通用词与开发专用词不得重叠：重叠会让「用户手册豁免」变成半失效
  const overlap = COMMON.map(r => r.term).filter(t => DEV_ONLY.some(d => d.term === t))
  assert.deepEqual(overlap, [], `词条同时出现在通用与开发专用两组：${overlap.join('、')}`)
})

test('匹配器会命中口语（正例，防止守卫静默失效）', () => {
  const hits = scanText('这个坑其实挺深的，先别加代码。', { dev: true })
  const terms = hits.map(h => h.term)
  assert.ok(terms.includes('坑'), '「坑」未被命中')
  assert.ok(terms.includes('其实'), '「其实」未被命中')
  assert.ok(terms.includes('别加'), '「别加」未被命中')
})

test('不误伤技术同形词（反例）', () => {
  const clean = [
    '卡片跳转到首页，死循环由超时中断。',   // 跳转 / 死循环：术语
    '写入前清洗脏值，避免脏数据落库。',     // 脏值 / 脏数据：术语
    '毛玻璃主题下表格填充偏移。',           // 毛玻璃：主题名
    '两个字段分别用主题功能色。',           // 分别用：不是「别用」
    '类别与级别由清单决定。',               // 类别 / 级别：不是「别加」
  ]
  for (const line of clean) {
    assert.deepEqual(scanText(line, { dev: true }), [], `误报：${line}`)
  }
})

test('代码围栏与豁免标记内的口语不报', () => {
  const fenced = ['```', '别加、搞、坑', '```'].join('\n')
  assert.deepEqual(scanText(fenced, { dev: true }), [], '代码围栏内不应命中')
  const exempt = `- 不用口语词：搞、弄、坑 <!-- ${EXEMPT_MARK} -->`
  assert.deepEqual(scanText(exempt, { dev: true }), [], '豁免标记行不应命中')
})

test('同一行长词优先：命中「搞定」不再单独报「搞」', () => {
  const hits = scanText('这一步搞定了。', { dev: true })
  assert.deepEqual(hits.map(h => h.term), ['搞定'])
})

test('开发文档与用户手册的口径不同', () => {
  assert.ok(isDevDoc('doc/development/backend/routes.md'), 'doc/development 应算开发文档')
  assert.ok(!isDevDoc('doc/user/22-ai.md'), '用户手册不应算开发文档')
  // 「坑」「卡死」只在开发文档里禁，用户手册允许保留叙述口吻
  assert.deepEqual(scanText('这里有个坑。', { dev: false }), [])
  assert.equal(scanText('这里有个坑。', { dev: true }).length, 1)
})

test('全仓文档零命中', () => {
  const problems = []
  for (const file of docFiles()) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/')
    const hits = scanText(fs.readFileSync(file, 'utf8'), { dev: isDevDoc(rel) })
    for (const h of hits) problems.push(formatHit(rel, h))
  }
  assert.deepEqual(problems, [],
    `发现 ${problems.length} 处口语表述（词表见 testjs/tools/written-style.cjs）：\n` + problems.join('\n'))
})

test('docs:verify 接在同一份词表上（防止工具脱钩）', () => {
  const src = fs.readFileSync(abs('testjs/tools/docs-verify.mjs'), 'utf8')
  // @pin testjs/tools/docs-verify.mjs#scanText
  assert.match(src, /written-style\.cjs/, 'docs-verify.mjs 应引用 written-style.cjs，而不是自己抄一份词表')
  // @pin testjs/tools/docs-verify.mjs#scanText
  assert.match(src, /scanText/, 'docs-verify.mjs 应调用共享的 scanText()')
})
