// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-upstream-error.test.js —— 上游错误要给人话 + 该不给重试的不给
//
// 现象：模型账户没钱时界面显示
//   模型服务错误 402: {"error":{"message":"Insufficient Balance",...}}
// 老师看不懂发生了什么，仍然看到「重试」按钮，点了还是同一句 —— 反复撞墙。
//
// 修法：ai.llm.upstreamError 把上游状态码映射成「一句人话 + 稳定 code」，
//   code 随 err 事件下发，前端 isRetryable 据此判掉不该重试的账户/参数错误。
//
// 判据：两个函数都抽出来真跑（文案与 code 的映射、重试闸门），再各做一条变异反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const LLM = 'student-backend/routes/ai/ai.llm.js'
const MSG = 'student-frontend/src/composables/ai/aiMessages.js'

function loadUpstreamError(src = read(LLM)) {
  const body = extractFunctionInner(src, 'upstreamError')
  return new Function(`return function upstreamError(status, text) {\n${body}\n}`)()
}

function loadIsRetryable(src = read(MSG)) {
  const auto = extractFunctionInner(src, 'isAutoMessage')
  const retry = extractFunctionInner(src, 'isRetryable')
  const setDecl = (src.match(/const NON_RETRYABLE_ERRORS = new Set\(\[[^\]]*\]\)/) || [])[0]
  assert.ok(setDecl, 'NON_RETRYABLE_ERRORS 没找到，判据已失效')
  return new Function(`
${setDecl}
function isAutoMessage(m) { ${auto} }
function isRetryable(list, i, busy) { ${retry} }
return isRetryable;`)()
}

test('[行为] 上游 402 变成「余额不足 + 怎么办」，而不是原样 JSON', () => {
  const upstreamError = loadUpstreamError()
  const raw402 = '{"error":{"message":"Insufficient Balance","type":"insufficient_balance_error"}}'
  const e = upstreamError(402, raw402)
  assert.equal(e.code, 'insufficient_balance', '要有稳定 code，前端据此判掉重试')
  assert.equal(e.expose, true, '文案要原样下发，不能再被脱敏改写')
  assert.match(e.message, /余额不足/, '说清是什么问题')
  assert.match(e.message, /充值|换一个|API Key/, '给下一步动作，不能只说「错误 402」')
  assert.doesNotMatch(e.message, /\{"error"/, '不要把上游 JSON 原样甩给老师')
  assert.ok(e.message.length < 200, '一句话说完，别把整段 body 塞进气泡')
})

test('[行为] 其它上游状态各自归类，没有把偶发故障当账户问题', () => {
  const upstreamError = loadUpstreamError()
  assert.equal(upstreamError(401, 'Unauthorized').code, 'auth_failed')
  assert.equal(upstreamError(403, 'Forbidden').code, 'auth_failed')
  assert.equal(upstreamError(429, 'rate limit').code, 'rate_limited')
  assert.equal(upstreamError(503, 'bad gateway').code, 'upstream_unavailable')
  assert.equal(upstreamError(400, '{"error":{"message":"invalid"}}').code, 'upstream_rejected')
  // 有的服务商把余额错误塞在 400 里，文案里出现 Insufficient Balance 也要认出来
  assert.equal(upstreamError(400, '{"message":"Insufficient Balance"}').code, 'insufficient_balance',
    '余额错误不能因为状态码不是 402 就漏判')
})

test('[行为] 重试闸门：账户级错误不给重试，偶发故障照旧给', () => {
  const canRetry = loadIsRetryable()
  const list = (errorCode) => ([
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '模型账户余额不足…', errorCode },
  ])
  assert.equal(canRetry(list('insufficient_balance'), 1, false), false, '余额不足重试一百次也一样，别给按钮')
  assert.equal(canRetry(list('auth_failed'), 1, false), false, '密钥不对也不该给')
  assert.equal(canRetry(list('upstream_unavailable'), 1, false), true, '服务端临时抽风，重试有意义')
  assert.equal(canRetry(list(''), 1, false), true, '没有 code 的普通失败保持原行为')
})

test('[接线] 抛错处与下发处都真的用上了 code', () => {
  const llm = read(LLM)
  assert.doesNotMatch(llm, /throw new Error\(`模型服务错误/, '不能再抛裸的「模型服务错误 N」')
  assert.equal((llm.match(/throw upstreamError\(r\.status, text\);/g) || []).length, 2,
    'callLLM 与 consumeStream 两条路径都要走映射')
  assert.match(read('student-backend/routes/ai/ai.conversations.js'),
    /const code = net \? net\.code : \(err && err\.code \? String\(err\.code\) : ''\)[\s\S]{0,300}send\(\{ type: 'err', \.\.\.\(code \? \{ code \} : \{\}\)/, '路由要把 code 一起下发')
  assert.match(read('student-frontend/src/composables/ai/aiChat.js'), /last\.errorCode = evt\.code \|\| ''/, '前端要把 code 记在这条消息上')
})

test('[变异反证] 402 分支失效 → 余额不足被归成「请求被拒」，判据必须红', () => {
  const src = read(LLM)
  const broken = src.replace('if (status === 402 || /insufficient[_\\s-]?balance/i.test(raw)) {', 'if (false) {')
  assert.notEqual(broken, src, '变异未匹配：余额判定的写法变了')
  const e = loadUpstreamError(broken)(402, '{"error":{"message":"Insufficient Balance"}}')
  assert.equal(e.code, 'upstream_rejected', '变异生效：余额不足落进兜底分支 → 老师看到的是「请求被拒」，不是「去充值」')
})

// ===== 错误气泡上的「打开设置更换密钥」按钮 =====
const MSGS_VUE = 'student-frontend/src/components/ai/AiChatMessages.vue'
function loadNeedAccountFix(src = read(MSGS_VUE)) {
  const body = extractFunctionInner(src, 'needAccountFix')
  return new Function(`return function needAccountFix(m) {\n${body}\n}`)()
}

test('[行为] 只有「换个模型/密钥才能继续」的错误才给设置入口', () => {
  const need = loadNeedAccountFix()
  assert.equal(need({ errorCode: 'insufficient_balance' }), true, '没钱了 → 该引导去换密钥/模型')
  assert.equal(need({ errorCode: 'auth_failed' }), true, '密钥失效同理')
  assert.equal(need({ errorCode: 'upstream_unavailable' }), false, '服务端临时抽风给设置入口是误导，该重试')
  assert.equal(need({ errorCode: 'rate_limited' }), false, '限流也不是换密钥能解决的')
  assert.equal(need({}), false, '普通消息没有按钮')
  assert.equal(need(null), false, '空值不能炸')
})

test('[接线] 按钮 → 事件 → 父侧打开设置弹窗', () => {
  const vue = read(MSGS_VUE)
  assert.match(vue, /v-if="needAccountFix\(m\)"[\s\S]{0,200}\$emit\('open-settings'\)/, '按钮要挂在错误气泡的操作行上')
  assert.match(vue, /defineEmits\(\['copy', 'retry', 'rollback', 'open-changes', 'goto', 'open-settings'\]\)/, '事件要登记')
  assert.match(vue, /打开设置更换密钥/, '按钮文案要说清动作')
  assert.match(read('student-frontend/src/views/AiAssistant.vue'), /@open-settings="showSettings = true"/,
    '父侧要真的打开设置弹窗（showSettings 是已有的 AiSettingsDialog 开关）')
})

test('[变异反证] 判据改成「有 code 就给」，临时故障也会冒出设置入口', () => {
  const src = read(MSGS_VUE)
  const brokenSrc = src.replace(
    "return code === 'insufficient_balance' || code === 'auth_failed'",
    'return !!code'
  )
  assert.notEqual(brokenSrc, src, '变异未匹配：判据写法变了')
  const broken = loadNeedAccountFix(brokenSrc)
  assert.equal(broken({ errorCode: 'upstream_unavailable' }), true,
    '变异生效：5xx 也会显示「换密钥」→ 原判据确实在收窄入口')
})

// ===== 网络层失败：也要有人话 =====
const CHAT = 'student-frontend/src/composables/ai/aiChat.js'
function loadNetworkError(src = read(LLM)) {
  const body = extractFunctionInner(src, 'networkError')
  const userErr = extractFunctionInner(src, 'userError')
  const setDecl = (src.match(/const NET_CODES = new Set\(\[[\s\S]*?\]\);/) || [])[0]
  assert.ok(setDecl, 'NET_CODES 没找到，判据已失效')
  return new Function(`
${setDecl}
function userError(code, message, extra) { ${userErr} }
return function networkError(err) { ${body} };`)()
}

function loadDescribeStreamError(src = read(CHAT)) {
  const body = extractFunctionInner(src, 'describeStreamError')
  return new Function(`return function describeStreamError(err) {\n${body}\n};`)()
}

test('[行为] 后端出站失败归类：fetch failed / 超时 → network_error，业务错误不重复包装', () => {
  const networkError = loadNetworkError()

  const dns = networkError({ message: 'fetch failed', cause: { code: 'ENOTFOUND' } })
  assert.equal(dns && dns.code, 'network_error', 'DNS 解析不出来要归成网络错误')
  assert.match(dns.message, /连不上|网络/, '文案要说人话')
  assert.match(dns.message, /网络|代理/, '要指出先查网络与代理')
  assert.equal(dns.expose, true, '原样下发，别被脱敏改写')

  assert.equal(networkError({ message: 'The operation was aborted due to timeout' }).code, 'network_error',
    '空闲超时掐断也算网络层失败')
  assert.equal(networkError({ message: 'socket hang up' }).code, 'network_error')

  assert.equal(networkError({ message: '密钥失效', expose: true, code: 'auth_failed' }), null,
    '已经是业务错误的不再包一层，否则 code 会被覆盖成 network_error')
  assert.equal(networkError({ message: 'Unexpected token < in JSON' }), null, '不相干的异常不要硬套')
})

test('[行为] 前端流失败翻译：Failed to fetch / 超时 → 人话且仍可重试', () => {
  const describe = loadDescribeStreamError()

  const down = describe(new TypeError('Failed to fetch'))
  assert.equal(down.code, 'network_error', '浏览器只说 Failed to fetch，得自己归因')
  assert.match(down.message, /本地 AI 转发服务/, '要说是本地转发服务连不上，不是「模型答不出来」')
  assert.match(down.message, /重启/, '给下一步动作')

  assert.equal(describe(new Error('NetworkError when attempting to fetch resource.')).code, 'network_error')
  assert.equal(describe(new Error('等待 AI 服务响应超时')).code, 'network_error')

  const other = describe(new Error('模型余额不足'))
  assert.equal(other.code, '', '后端已经给了人话的错误不要改写')
  assert.equal(other.message, '模型余额不足', '原文保留')
})

test('[接线] 路由与前端 catch 都真的用上了这两条归类', () => {
  assert.match(read('student-backend/routes/ai/ai.conversations.js'),
    /const net = networkError\(err\);[\s\S]{0,260}const message = net \? net\.message/, '路由要先问 networkError')
  const chat = read(CHAT)
  assert.match(chat, /const info = describeStreamError\(err\)/, 'catch 里要翻译网络错误')
  assert.match(chat, /last\.errorCode = [\s\S]{0,160}info\.code \|\| ''/, 'code 要记在这条消息上')
  assert.match(chat, /err\.code = resp\.status === 400 \? 'ai_disabled'/, 'HTTP 层的失败也要带 code')
})

test('[变异反证] 摘掉 Failed to fetch 的识别，网络错误又变回英文原文', () => {
  const src = read(CHAT)
  const brokenSrc = src.replace(
    'if (/failed to fetch|networkerror|load failed|net::err|connection (closed|reset)/i.test(raw)) {',
    'if (false) {'
  )
  assert.notEqual(brokenSrc, src, '变异未匹配：识别写法变了')
  const broken = loadDescribeStreamError(brokenSrc)
  const got = broken(new TypeError('Failed to fetch'))
  assert.equal(got.code, '', '变异生效：网络错误落回透传分支 → 用户看到的又变成 Failed to fetch')
})

// ===== 连接阶段：重试 + 进度文案 =====
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

function loadConnectWithRetry(src = read(CHAT)) {
  const decl = extractFunctionDecl(src, 'connectWithRetry')
  const delays = []
  const fakeDelay = (ms) => { delays.push(ms); return Promise.resolve() }
  const total = Number((src.match(/export const CONNECT_TOTAL = (\d+)/) || [])[1]) || 3
  // connectWithRetry 现在会拦「安全通道被拦下」的错误，常量要一起注入
  const fn = new Function('CONNECT_TOTAL', 'retryDelay', 'SECURE_UNAVAILABLE', `return ${decl};`)(total, fakeDelay, 'SECURE_UNAVAILABLE')
  return { fn, delays, total }
}

function loadLoadingLabel() {
  const body = extractFunctionInner(read(MSGS_VUE), 'loadingLabel')
  return new Function(`return function loadingLabel(m) {\n${body}\n};`)()
}

test('[行为] 连接重试：网络失败与 5xx 才重试，4xx 立即返回，中断立刻停', async () => {
  const ok = { ok: true, status: 200, body: {} }

  // 前两次抛错（后端没起来），第三次成功
  {
    const { fn, delays } = loadConnectWithRetry()
    const seen = []
    const resp = await fn(async () => {
      seen.push(1)
      if (seen.length < 3) throw new TypeError('Failed to fetch')
      return ok
    }, { onAttempt: (n) => seen.attempts = (seen.attempts || []).concat(n) })
    assert.equal(resp, ok, '第三次成功就要返回这条响应，不能把异常抛给用户')
    assert.deepEqual(seen.attempts, [1, 2, 3], '每次尝试都要报出去，界面才能显示 2/3')
    assert.equal(delays.length, 2, '失败两次 → 退避两次')
  }

  // 4xx 是配置/参数问题，重试没用
  {
    const { fn, delays } = loadConnectWithRetry()
    let calls = 0
    const resp = await fn(async () => { calls++; return { ok: false, status: 400 } })
    assert.equal(resp.status, 400)
    assert.equal(calls, 1, '4xx 不该重试')
    assert.equal(delays.length, 0)
  }

  // 5xx 一直失败：试满次数后把最后一次响应交回去（由上层报错）
  {
    const { fn, delays, total } = loadConnectWithRetry()
    let calls = 0
    const resp = await fn(async () => { calls++; return { ok: false, status: 503 } })
    assert.equal(resp.status, 503)
    assert.equal(calls, total, '5xx 要试满次数')
    assert.equal(delays.length, total - 1)
  }

  // 用户点中断：不吞掉、不再等退避
  {
    const { fn, delays } = loadConnectWithRetry()
    const abort = Object.assign(new Error('已取消'), { name: 'AbortError' })
    await assert.rejects(() => fn(async () => { throw abort }), (e) => e.name === 'AbortError')
    assert.equal(delays.length, 0, '中断不该再等退避')
  }
})

test('[行为] 等待文案：连接/重试进度与「思考中」分开说', () => {
  const label = loadLoadingLabel()
  assert.equal(label({ phase: 'connecting', connectAttempt: 1, connectTotal: 3 }), '正在连接…', '第一次连接说连接，不说思考')
  assert.equal(label({ phase: 'connecting', connectAttempt: 2, connectTotal: 3 }), '连接重试中… 2/3', '带进度，用户才知道还在动')
  assert.equal(label({ phase: 'thinking' }), '思考中…', '连上之后才是思考')
  assert.equal(label({}), '思考中…', '没有 phase 的历史消息保持原文案')
  assert.equal(label(null), '思考中…', '空值不能炸')
})

test('[接线] 连接重试接进流式请求，文案接进模板', () => {
  const chat = read(CHAT)
  assert.match(chat, /let resp = await connectWithRetry\(doSend, \{[\s\S]{0,200}onAttempt: \(n\) => \{ if \(last\) last\.connectAttempt = n \}/,
    '请求要经过 connectWithRetry，并把第几次报给消息')
  assert.match(chat, /last\.phase = 'connecting'[\s\S]{0,600}last\.phase = 'thinking'/, '两个阶段的标记都要写')
  assert.match(read(MSGS_VUE), /\{\{ loadingLabel\(m\) \}\}/, '模板要用这个文案函数')
})

test('[回归] ai.conversations 从 ai.llm 引入的每个名字都必须真的被导出', () => {
  // 踩过的坑：networkError 写了、也用了，但忘了加进 module.exports，
  // 运行期直接 "networkError is not a function"，整个流式请求 500。
  const conv = read('student-backend/routes/ai/ai.conversations.js')
  const imported = (conv.match(/const \{([^}]+)\} = require\('\.\/ai\.llm'\)/) || [])[1]
  assert.ok(imported, '没找到对 ai.llm 的解构引入')
  const exported = (read(LLM).match(/module\.exports = \{([^}]+)\};/) || [])[1] || ''
  for (const name of imported.split(',').map((s) => s.trim()).filter(Boolean)) {
    assert.ok(new RegExp(`(^|[\\s,{])${name}([\\s,}]|$)`).test(exported),
      `${name} 没从 ai.llm 导出 —— 运行期会变成 "${name} is not a function"`)
  }
})
