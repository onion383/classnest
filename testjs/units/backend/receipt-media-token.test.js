// =========================================================================
// receipt-media-token.test.js —— 收据预览/下载要走媒体凭据刷新（v7 §5-9 / #28）
//
// 原缺陷：ReceiptDialog 用 `fetch(resourceUrl(path))` 直接取文件。resourceUrl() 只是把
// 当时 localStorage 里的媒体凭据拼进查询串 —— 凭据过期后一律 401，而这两处 fetch
// 既不会重试也不会续期，用户看到「无法读取该文件：HTTP 401」，重启应用又好了。
//
// 修法：统一走 fetchMedia()：先 ensureMediaToken()（缺失/临期才真的发请求），
// 401 时 refreshMediaToken() 强刷一次再重试。
//
// 判据：把真实的 fetchMedia 抽出来跑（fetch / resourceUrl / 两个刷新函数全部注入），
// 外加调用点接线判据。反证改成「同一判据对变异源码重跑」，不再只断言「替换发生」。
// 「刷新失败不重试」按**时序**判（刷新之后不许再有请求），不靠硬编码请求总数 ——
// 否则 fetchMedia 内部哪天多一次探测请求就会误红，而这条判据与探测无关。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const VUE = 'student-frontend/src/components/dialogs/ReceiptDialog.vue'
const src = fs.readFileSync(abs(VUE), 'utf8').replace(/\r\n/g, '\n')

// token 变量模拟 localStorage 里的媒体凭据：refresh 成功后换新值，
// resourceUrl 每次都现读 —— 与真实实现（resourceUrl 读 localStorage）同构。
// timeline 记录真实发生顺序，让「刷新之后不许再请求」这类判据可表达。
function build({ statuses = [200], refreshReturns = 'new-token' } = {}) {
  const timeline = []
  const fetches = []
  let token = statuses.length > 1 ? 'old-token' : 'good-token'
  const fetch = async (url) => {
    timeline.push({ type: 'fetch', url })
    fetches.push(url)
    const code = statuses[Math.min(fetches.length - 1, statuses.length - 1)]
    return { status: code, ok: code >= 200 && code < 300 }
  }
  const resourceUrl = (p) => `/api${p}?token=${token}`
  const ensureMediaToken = async () => { timeline.push({ type: 'ensure' }); return token }
  const refreshMediaToken = async () => {
    timeline.push({ type: 'refresh' })
    if (!refreshReturns) return null
    token = refreshReturns
    return token
  }
  const factory = new Function(
    'fetch', 'resourceUrl', 'ensureMediaToken', 'refreshMediaToken',
    `const fetchMedia = ${extractFunctionDecl(src, 'fetchMedia')};\nreturn fetchMedia;`,
  )
  return { fetchMedia: factory(fetch, resourceUrl, ensureMediaToken, refreshMediaToken), fetches, timeline }
}

test('行为：凭据可用时只取一次，且先确保凭据再发请求', async () => {
  const env = build()
  const res = await env.fetchMedia('/uploads/a.md')
  assert.equal(res.status, 200)
  assert.deepEqual(env.timeline.map((e) => e.type), ['ensure', 'fetch'], '必须先 ensureMediaToken 再 fetch')
})

test('行为：401 时强刷凭据并用新凭据重试一次', async () => {
  const env = build({ statuses: [401, 200], refreshReturns: 'fresh-token' })
  const res = await env.fetchMedia('/uploads/b.pdf')
  assert.equal(res.status, 200, '重试后应拿到 200')
  assert.deepEqual(env.timeline.map((e) => e.type), ['ensure', 'fetch', 'refresh', 'fetch'])
  assert.match(env.fetches[0], /old-token/, '第一次用的是旧凭据')
  assert.match(env.fetches[1], /fresh-token/, '重试必须带刷新后的凭据')
})

test('行为：刷新也失败时把 401 原样交回，且刷新之后不再发任何请求', async () => {
  const env = build({ statuses: [401], refreshReturns: null })
  const res = await env.fetchMedia('/uploads/c.png')
  assert.equal(res.status, 401)
  const refreshAt = env.timeline.findIndex((e) => e.type === 'refresh')
  assert.ok(refreshAt > 0, '没刷新过说明走错了分支')
  assert.equal(env.timeline.slice(refreshAt).filter((e) => e.type === 'fetch').length, 0,
    '拿不到新凭据就不要再发请求（重试只会再吃一个 401）')
  assert.equal(env.fetches.length, 1, '本轮只有最初那一次请求')
})

// ---- 接线：两个调用点都必须走 fetchMedia，且封装之外不许有裸 fetch ----
// 抽成函数：正向与变异反证跑同一份判据（旧版反证是「替换后匹配不到原模式」，同义反复）。
function wiringProblems(code) {
  const bad = []
  const openAt = code.indexOf('async function openMarkdown')
  const dlAt = code.indexOf('async function download')
  if (openAt < 0) bad.push('找不到 openMarkdown')
  else if (!/await fetchMedia\(f\.path\)/.test(code.slice(openAt, openAt + 800))) bad.push('Markdown 预览没用 fetchMedia')
  if (dlAt < 0) bad.push('找不到 download')
  else if (!/await fetchMedia\(f\.path\)/.test(code.slice(dlAt, dlAt + 800))) bad.push('下载没用 fetchMedia')

  // 不钉死总数 1（T06-06：fetchMedia 内部加一处探测/重试就会误红）；要求「函数体内至少一处、
  // 函数体外零处」，语义才与「只允许封装内部裸 fetch」一致。
  const body = extractFunctionInner(code, 'fetchMedia')
  if (!/fetch\(resourceUrl\(/.test(body)) bad.push('fetchMedia 内部必须真的走裸 fetch（否则判据空转）')
  const outside = code.split(body).join('')
  if ((outside.match(/fetch\(resourceUrl\(/g) || []).length > 0) bad.push('fetchMedia 之外还有裸 fetch(resourceUrl(...))')
  return bad
}

test('接线：预览与下载都走 fetchMedia，且封装之外没有裸 fetch', () => {
  assert.deepEqual(wiringProblems(src), [])
})

test('变异反证：下载改回裸 fetch 后，同一接线判据必须报错', () => {
  const mutated = src.replace(
    /(async function download[\s\S]*?)const res = await fetchMedia\(f\.path\)/,
    '$1const res = await fetch(resourceUrl(f.path))',
  )
  assert.notEqual(mutated, src, '变异没匹配到下载处的 fetchMedia')
  assert.ok(wiringProblems(mutated).length > 0, '同一判据对变异源码必须报错，否则接线判据是假绿')
})

test('变异反证：fetchMedia 去掉 401 重试后，「用新凭据重试」判据必须失败', async () => {
  const decl = extractFunctionDecl(src, 'fetchMedia')
  assert.match(decl, /refreshMediaToken\(/, '前置：真实实现要有刷新分支')
  const mutatedDecl = decl.replace(
    "  if (res.status !== 401) return res\n  if (!await refreshMediaToken()) return res\n  return get()",
    '  return res',
  )
  assert.notEqual(mutatedDecl, decl, '变异没匹配到 401 重试分支')
  const factory = new Function(
    'fetch', 'resourceUrl', 'ensureMediaToken', 'refreshMediaToken',
    `const fetchMedia = ${mutatedDecl};\nreturn fetchMedia;`,
  )
  // 模拟「第一次 401、刷新后就能成功」的环境：掉过重试的实现只能拿到 401
  let token = 'old-token'
  let n = 0
  const fetchMedia = factory(
    async () => { n += 1; return n === 1 ? { status: 401, ok: false } : { status: 200, ok: true } },
    (p) => `/api${p}?token=${token}`,
    async () => token,
    async () => { token = 'fresh-token'; return token },
  )
  const res = await fetchMedia('/uploads/b.pdf')
  assert.equal(res.status, 401, '去掉重试后只能拿到 401 —— 说明「用新凭据重试」那条判据抓得住')
  assert.equal(n, 1, '变异实现只请求了一次')
})
