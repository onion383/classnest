// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// resource-bounds.test.js —— v8 B-4（RC-RESOURCE-BOUND）资源上限/往返
//
// 覆盖：K03-09 首屏聚合下推、K04-07 访问时间线下推、K05-03/N3-10 解压闸、
//       F03-13 上下文裁剪、P3-02 排座 id 索引、P3-16 点名并行。
// 变异反证：去掉任一上限/下推，对应断言即红。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')


test('K03-09：首屏学生/班费只取所需列与 SQL 聚合', () => {
  const route = read('student-backend/routes/dashboard.js')
  assert.match(route, /require\('\.\.\/services\/dashboardAgg'\)/)
  assert.match(route, /studentsLite\(\)/)
  assert.match(route, /feeSummary\(monthPrefix\)/)
  assert.ok(!/queryAll\('students'\)|queryAll\('fee_records'\)/.test(route), '不能再整表读 students/fees')
  const agg = read('student-backend/services/dashboardAgg.js')
  assert.match(agg, /SELECT id, 姓名 FROM students/)
  assert.match(agg, /SUM\(CASE WHEN TRIM\(收支类型\)/)
})

test('K04-07：访问时间写的过滤下推到 SQL，不整表读 undo_history', () => {
  const store = read('student-backend/services/undoStore.js')
  // @pin student-backend/services/undoStore.js#listForAccess
  assert.match(store, /function listForAccess\(source/)
  assert.match(store, /WHERE source = \? AND \(\? = '' OR ts >= \?\)/)
  const timeline = read('student-backend/services/accessTimeline.js')
  assert.match(timeline, /undoStore\.listForAccess\(want/)
  assert.ok(!/undoStore\.listAll\(\)/.test(timeline), '不能再 listAll 全表')
})

test('K05-03 / N3-10：两条解压路径都有条目数/体积闸', () => {
  const u = read('student-backend/services/unzipSafe.js')
  assert.match(u, /const MAX_ENTRIES = \d+/)
  assert.match(u, /const MAX_ENTRY_BYTES =/)
  assert.match(u, /const MAX_TOTAL_BYTES =/)
  assert.match(u, /entryCount > MAX_ENTRIES/)
  assert.match(u, /actual > MAX_ENTRY_BYTES/)
  const b = read('student-backend/services/backupArchive.js')
  assert.match(b, /MAX_ENTRIES/)
  assert.match(b, /entryBytes >|totalBytes >/)
})

// F03-13 真跑：切出上下文裁剪的产品代码原文，喂真消息看条数和字符两道闸。
// 原来只数源码里有没有 60 / 30000，把任一上限调大 10 倍照样绿 —— 单侧上限
// 「有字面量就算数」正是这张卡点名的问题。
const CHAT = 'student-frontend/src/composables/ai/aiChat.js'
function loadContextClip(src = read(CHAT), messages = []) {
  const norm = src.replace(/\r\n/g, '\n') // CRLF checkout 下锚点要归一化
  const START = 'const usable = ctx.messages.value'
  const END = '          historyChars += len\n        }'
  const start = norm.indexOf(START)
  const end = norm.indexOf(END, start)
  assert.ok(start >= 0 && end > start, '找不到上下文裁剪段锚点：源码写法变了，需同步更新')
  const code = norm.slice(start, end + END.length)
  const ctx = { messages: { value: messages } }
  return new Function('ctx', `return function clipHistory() {\n${code}\nreturn kept;\n};`)(ctx)
}
const msg = (i, content = '短消息', extra = {}) => ({ role: 'user', content, ...extra })

// V11-H-02：把解压闸的两个纯函数真跑，源码判据只作旁证
function loadUnzipGuards(src) {
  const pick = (name) => {
    const at = src.indexOf(`function ${name}(`)
    assert.ok(at > 0, `找不到 ${name}`)
    const open = src.indexOf('{', at)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
    }
    throw new Error(`${name} 花括号不配平`)
  }
  const UNIX_MADE_BY = 3
  const names = new Function('return function isUnsafeName(name) {' + pick('isUnsafeName') + '}')()
  const special = new Function('UNIX_MADE_BY', 'return function isSpecialEntry(entry) {' + pick('isSpecialEntry') + '}')(UNIX_MADE_BY)
  return { names, special }
}

test('V11-H-02 真跑：解压闸挡路径穿越/盘符/反斜杠与符号链接', () => {
  const src = read('student-backend/services/unzipSafe.js')
  const { names, special } = loadUnzipGuards(src)
  for (const safe of ['uploads/2026/照片.jpg', 'core/index.db', 'a/b/c.txt', '']) {
    assert.equal(names(safe), safe === '', `正常路径 ${safe} 不该被误拦`)
  }
  for (const evil of ['../escape.jpg', 'a/../../b', '/abs/path', 'C:\\Windows\\x', 'a\\b', ...['..']]) {
    assert.equal(names(evil), true, `危险路径 ${evil} 必须被拦`)
  }
  assert.equal(special({ versionMadeBy: 3 << 8, externalFileAttributes: (0xa000 << 16) }), true, '符号链接必须拦')
  assert.equal(special({ versionMadeBy: 3 << 8, externalFileAttributes: (0x8000 << 16) }), false, '普通文件放行')
  assert.equal(special({ versionMadeBy: 0, externalFileAttributes: (0xa000 << 16) }), false, '非 Unix 条目不按 mode 判')

  // 变异：去掉反斜杠检查，真跑必须红
  const mutant = src.split('\n').filter((l) => !l.includes('反斜杠会被部分解压器当分隔符')).join('\n')
  assert.notEqual(mutant, src, '变异锚点没命中')
  assert.equal(loadUnzipGuards(mutant).names('a\\b'), false, '摘掉反斜杠检查后危险路径被放行 → 原判据确实在防这件事')
})

// V12-38 定修法：资源上限类必须真跑边界值，不能只数源码里有没有 MAX_* 字面量
// （把阈值调大 100 倍，纯文本断言照样绿）。做法是照 V11-H-02 的口径，把产品源码里
// 两段闸判断原文抽出、注入假 entry/chunk 真跑，并钉住三个阈值本身。
function loadUnzipSizeGuards(src) {
  const norm = src.replace(/\r\n/g, '\n')
  const num = (name) => {
    const m = new RegExp(`const ${name} = ([^\\n]+)`).exec(norm)
    assert.ok(m, `找不到常量 ${name}`)
    return Function(`"use strict"; return (${m[1]})`)()
  }
  const MAX = {
    entries: num('MAX_ENTRIES'),
    entryBytes: num('MAX_ENTRY_BYTES'),
    totalBytes: num('MAX_TOTAL_BYTES'),
  }
  const closeRe = /\n\s*\}/
  // 声明闸：++entryCount / declared / totalBytes 三道判断
  const dStart = norm.indexOf('if (++entryCount > MAX_ENTRIES) {')
  const dMark = '\u0060压缩包解压总量超过 ${MAX_TOTAL_BYTES} 字节，已中止\u0060))'
  const dAt = norm.indexOf(dMark, dStart)
  assert.ok(dStart > 0 && dAt > dStart, '声明闸锚点没命中')
  const dEnd = closeRe.exec(norm.slice(dAt))
  assert.ok(dEnd, '声明闸闭合锚点没命中')
  const declaredBody = norm.slice(dStart, dAt + dMark.length + dEnd[0].length)
  // 实际字节闸：actual / actualTotalBytes 两道判断
  const aStart = norm.indexOf('actual += chunk.length')
  const aMark = '\u0060压缩包实际解压总量超过 ${MAX_TOTAL_BYTES} 字节，已中止\u0060))'
  const aAt = norm.indexOf(aMark, aStart)
  assert.ok(aStart > 0 && aAt > aStart, '实际闸锚点没命中')
  const aEnd = closeRe.exec(norm.slice(aAt))
  assert.ok(aEnd, '实际闸闭合锚点没命中')
  const actualBody = norm.slice(aStart, aAt + aMark.length + aEnd[0].length)
  const constants = `const MAX_ENTRIES=${MAX.entries};const MAX_ENTRY_BYTES=${MAX.entryBytes};const MAX_TOTAL_BYTES=${MAX.totalBytes};`
  const declared = new Function('entry', 'state', 'fail', `${constants}
let entryCount=state.entryCount,totalBytes=state.totalBytes
${declaredBody}
state.entryCount=entryCount;state.totalBytes=totalBytes`)
  const actual = new Function('chunk', 'state', 'fail', 'entry', 'stream', 'ws', `${constants}
let actual=state.actual,actualTotalBytes=state.actualTotalBytes
${actualBody}
state.actual=actual;state.actualTotalBytes=actualTotalBytes`)
  return { MAX, declared, actual }
}

test('V12-38 真跑：解压声明闸三道边界（条目数/单条体积/总量）', () => {
  const src = read('student-backend/services/unzipSafe.js')
  const { MAX, declared } = loadUnzipSizeGuards(src)
  // 钉住阈值本身：被悄悄改大时这里先红，防止边界测试跟着新阈值一起"假绿"
  assert.equal(MAX.entries, 5000)
  assert.equal(MAX.entryBytes, 512 * 1024 * 1024)
  assert.equal(MAX.totalBytes, 2 * 1024 * 1024 * 1024)
  const entry = (size) => ({ fileName: 'x.bin', uncompressedSize: size })
  const run = (n, size, total) => {
    const errs = []
    const state = { entryCount: n, totalBytes: total }
    declared(entry(size), state, (e) => errs.push(e.message))
    return errs
  }
  assert.deepEqual(run(4999, 0, 0), [], '第 5000 条应放行')
  assert.match(run(5000, 0, 0)[0] || '', /条目数超过上限/, '第 5001 条必须拦')
  assert.deepEqual(run(0, MAX.entryBytes, 0), [], '声明恰好 512MB 放行')
  assert.match(run(0, MAX.entryBytes + 1, 0)[0] || '', /单条目解压后超过/, '声明超 512MB 拦')
  assert.match(run(0, 1, MAX.totalBytes)[0] || '', /解压总量超过/, '声明总量超 2GB 拦')
})

test('V12-38 真跑：实际字节闸两道边界（单条/跨条累计）', () => {
  const src = read('student-backend/services/unzipSafe.js')
  const { MAX, actual } = loadUnzipSizeGuards(src)
  const noop = () => {}
  const fakeStream = { destroy: noop }
  const run = (a, total, chunkLen) => {
    const errs = []
    actual({ length: chunkLen }, { actual: a, actualTotalBytes: total },
      (e) => errs.push(e.message), {}, fakeStream, fakeStream)
    return errs
  }
  assert.deepEqual(run(MAX.entryBytes - 1, 0, 1), [], '实际恰好 512MB 放行')
  assert.match(run(MAX.entryBytes, 0, 1)[0] || '', /单条目实际解压超过/, '实际超 512MB 拦')
  assert.match(run(0, MAX.totalBytes, 1)[0] || '', /实际解压总量超过/, '跨条目累计超 2GB 拦')
})

test('V12-38 变异反证：把条目数上限调大，边界真跑必红', () => {
  const src = read('student-backend/services/unzipSafe.js')
  const mutant = src.replace('const MAX_ENTRIES = 5000', 'const MAX_ENTRIES = 999999')
  assert.notEqual(mutant, src, '变异锚点没命中')
  assert.notEqual(loadUnzipSizeGuards(mutant).MAX.entries, 5000, '阈值被改大必须被钉住')
  // 用变异后的闸真跑：第 5001 条不再被拦 → 证明边界真跑确实在守上限
  const entry = () => ({ fileName: 'x.bin', uncompressedSize: 0 })
  const errs = []
  loadUnzipSizeGuards(mutant).declared(entry(), { entryCount: 5000, totalBytes: 0 }, (e) => errs.push(e.message))
  assert.equal(errs.length, 0, '变异后第 5001 条被放行')
})

test('[行为·F03-13] 条数闸：只留最近 60 条，不是把整段历史塞进请求', () => {
  const all = Array.from({ length: 100 }, (_, i) => msg(i))
  const kept = loadContextClip(read(CHAT), all)()
  assert.equal(kept.length, 60, '条数上限必须是 60，不能随会话无限增长')
  assert.strictEqual(kept[0], all[40], '留下的应该是最近 60 条，不能从头截')
  assert.strictEqual(kept[59], all[99])
})

test('[行为·F03-13] 字符闸：总量到顶就停，不带超长历史', () => {
  const all = [msg(1, 'x'.repeat(15000)), msg(2, 'y'.repeat(15000)), msg(3, 'z'.repeat(15000))]
  const kept = loadContextClip(read(CHAT), all)()
  assert.equal(kept.length, 2, '最早那条会让总量超过 30000，必须丢掉')
  assert.strictEqual(kept[0], all[1], '从最近往前留，保住的是后两条')
  assert.strictEqual(kept[1], all[2])
})

test('[行为·F03-13] 占位/提案/空正文消息不进历史', () => {
  const all = [
    msg(1, '加载中', { loading: true }),
    msg(2, '', { proposal: { kind: 'data' } }),
    { role: 'assistant', content: '' },
    msg(4, '真问题'),
  ]
  const kept = loadContextClip(read(CHAT), all)()
  assert.deepEqual(kept, [all[3]], '三类占位消息都不能算进上下文')
})

test('[变异反证·F03-13] 把两道上限调大后，行为判据必须红', () => {
  const norm = read(CHAT).replace(/\r\n/g, '\n')
  const noCount = norm.replace('kept.length >= 60', 'kept.length >= 600')
  const noChars = norm.replace('historyChars + len > 30000', 'historyChars + len > 300000')
  assert.notEqual(noCount, norm, '变异未匹配：条数上限写法变了')
  assert.notEqual(noChars, norm, '变异未匹配：字符上限写法变了')

  const hundred = Array.from({ length: 100 }, (_, i) => msg(i))
  assert.equal(loadContextClip(noCount, hundred)().length, 100, '条数闸被调大后必须抓到')

  const three = [msg(1, 'x'.repeat(15000)), msg(2, 'y'.repeat(15000)), msg(3, 'z'.repeat(15000))]
  assert.equal(loadContextClip(noChars, three)().length, 3, '字符闸被调大后必须抓到')
})

test('P3-02：排座初始化先建 id 索引，不再逐格 find', () => {
  const pipe = read('student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.pipeline.js')
  assert.match(pipe, /const byId = new Map\(ctx\.students\.value\.map/)
  assert.match(pipe, /s = byId\.get\(val\) \|\| null/)
  const opts = read('student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.options.js')
  assert.ok(!/ctx\.students\.value\.find\(s => s\.id ===/.test(opts), '不能退回逐格 find')
  assert.match(opts, /byId\.get\(v\) \|\| null/)
})

test('P3-16：点名器一次请求拿候选名单（取数搬到后端，省往返）', () => {
  const src = read('student-frontend/src/subwindows/widget/RollCall.vue')
  // 取数+请假过滤已搬到后端 /api/widget-settings/rollcall-candidates：
  // 前端不再并行拉学生+请假，也不再 allSettled 分路判失败（那些失败由后端统一返回）。
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.match(src, /axios\.get\('\/api\/widget-settings\/rollcall-candidates'\)/)
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.doesNotMatch(src, /axios\.get\('\/api\/leaves'\)/)
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.doesNotMatch(src, /Promise\.allSettled/)
})

test('V9-K01-05：首屏打点数的是已解析数组，不是函数引用', () => {
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../../../student-backend/routes/dashboard.js'), 'utf8')
  // @pin student-backend/routes/dashboard.js#dashboardSummary
  assert.doesNotMatch(src, /students \$\{n\(studentsLite\)\}/,
    'n(studentsLite) 数的是函数形参个数（恒 0），必须数已解析的 students')
  // @pin student-backend/routes/dashboard.js#dashboardSummary
  assert.match(src, /students \$\{n\(students\)\}/)
})
