// =========================================================================
// secure-strict-no-plaintext.test.js —— 严格模式：安全通道建不起来就「不发」
//
// 背景：安全模式下后端只认 X-Auth-Proof（middleware/auth.js 的 resolveAuth 在
// hasMaster() 为真时把明文 Authorization 丢成 token: null），所以「降级明文」的收益是 0，
// 代价是把登录 token 和整份请求体（成绩 / 学生名单 / 请假记录）裸放在回环上。
//
// 约定（本文件守的就是这几条）：
//   ① applyAuthHeader 的 catch 只能抛，不能再往 headers 里塞 Authorization；
//   ② 请求体加密失败（secureAxios 拦截器）同样抛，不「明文直通」；
//   ③ 流式请求（encodeStreamRequest）加密失败抛，不再 return obj；
//   ④ 请求层认出这个 code 后不把「不可达探测 + 重试」套上去（否则白等好几轮）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const FRONTEND = abs('student-frontend')
const read = (rel) => fs.readFileSync(path.join(FRONTEND, 'src', rel), 'utf8')
const SECURE = 'composables/secureChannel.js'

// secureUnavailable 只依赖一个常量与入参，抽出来真跑（整个模块在 Node 里加载不起来：
// 它依赖 window / import.meta.env / Electron IPC）。
function loadSecureUnavailable(src = read(SECURE)) {
  const body = extractFunctionInner(src, 'secureUnavailable')
  const code = (src.match(/export const SECURE_UNAVAILABLE = '([^']+)'/) || [])[1]
  assert.ok(code, 'SECURE_UNAVAILABLE 常量没找到，判据已失效')
  const fn = new Function('SECURE_UNAVAILABLE', `
    return function secureUnavailable(cause) {${body}}
  `)(code)
  return { fn, code }
}

test('[行为] 网络型握手失败（没拿到 HTTP 应答）允许按不可达再试一次', () => {
  const { fn, code } = loadSecureUnavailable()
  const e = fn(new Error('fetch failed'))
  assert.equal(e.code, code, 'code 必须固定，请求层靠它识别')
  assert.equal(e.expose, true, '文案要能原样展示给用户，不被脱敏改写')
  assert.equal(e.retryable, true, '后端刚重启时值得再试——但重试走的仍是加密路径，不会发明文')
  assert.match(e.message, /不会以明文发送/, '文案要说清「被拦下了」，否则用户以为只是网络抖动')
  assert.match(e.message, /fetch failed/, '原因要带上，便于排查')
})

test('[行为] 4xx（后端没装握手端点）与本地故障不给重试', () => {
  const { fn } = loadSecureUnavailable()

  const notFound = Object.assign(new Error('secure channel: handshake failed 404'), { handshakeStatus: 404 })
  const a = fn(notFound)
  assert.equal(a.handshakeStatus, 404)
  assert.equal(a.retryable, false, '后端明确回了 4xx：重试一百次还是 404')

  const local = Object.assign(new Error('secure channel: no master key'), { code: 'SECURE_LOCAL' })
  assert.equal(fn(local).retryable, false, '拿不到主密钥是本机故障，重试无用（IPC 回程也是同一条断链）')

  assert.doesNotThrow(() => fn(undefined), 'cause 缺失也要能构造，不能把错误处理本身炸掉')
})

test('[接线] 凭据 / 请求体 / 流式三处都只抛不降级', () => {
  const secure = read(SECURE)

  // ① 凭据：安全分支里只剩「非安全模式」那一处 Authorization 赋值
  const authBody = extractFunctionInner(secure, 'applyAuthHeader')
  assert.equal((authBody.match(/h\.Authorization =/g) || []).length, 1,
    'catch 里不许再塞 Authorization —— 安全模式下它必然 401，只会白送 token')
  assert.match(authBody, /catch \(e\) \{[\s\S]{0,300}throw secureUnavailable\(e\)/, '凭据生成失败要抛')

  // ③ 流式：加密失败抛，不再 return 明文 obj
  const streamBody = extractFunctionInner(secure, 'encodeStreamRequest')
  assert.match(streamBody, /catch \(e\) \{\s*resetSession\(\)\s*throw secureUnavailable\(e\)/,
    '流式请求加密失败必须抛：早先 return obj 会把整段对话连同附件明文发出去')
  assert.doesNotMatch(streamBody, /catch \(_\)/, '别再有「吞掉错误返回明文」的旧写法')

  // ② 请求体：加密拦截器不「明文直通」
  const axiosSrc = read('composables/secureAxios.js')
  assert.doesNotMatch(axiosSrc, /回落明文直通/, '旧注释代表旧行为，改行为就要连注释一起改')
  assert.match(axiosSrc, /catch \(e\) \{[\s\S]{0,220}throw secureUnavailable\(e\)/,
    '请求体加密失败要抛，不能把 body 原样发出去')
})

test('[接线] 请求层与 AI 链路都认这个 code', () => {
  const http = read('utils/httpClient.js')
  assert.match(http, /error\.code === SECURE_UNAVAILABLE && !error\.retryable/,
    '不可重试的安全通道失败不能被当成「后端不可达」去探测 + 重试 6 轮')
  assert.match(http, /import \{[^}]*SECURE_UNAVAILABLE[^}]*\} from '\.\.\/composables\/secureChannel'/,
    '常量要从同一处引入，别写字符串字面量')

  const chat = read('composables/ai/aiChat.js')
  assert.match(chat, /if \(e && e\.code === SECURE_UNAVAILABLE && e\.retryable === false\) throw e/,
    '连接重试不该重发一条注定被拦下的流式请求')
  assert.match(chat, /'secure_blocked'/, '这类错误不给「重试」按钮（重发是同一结果）')
  assert.match(read('composables/ai/aiMessages.js'), /'secure_blocked'/,
    'NON_RETRYABLE_ERRORS 里要有它，否则按钮又冒出来')
})

test('[跨端] 握手桥的错误文案必须带状态码，否则分不清「值得重试」和「配置错」', () => {
  // 渲染层从 'handshake failed 404' 里抠状态码；主进程那句文案变了，这条就悄悄失效
  const bridge = fs.readFileSync(abs('electron/main/main.secure-bridge.js'), 'utf8')
  assert.match(bridge, /'handshake failed ' \+ \(res \? res\.status : 'no response'\)/,
    '主进程握手失败要带状态码')
  assert.match(read(SECURE), /\/handshake failed \(\\d\{3\}\)\/\.exec\(msg\)/,
    '渲染层要从 IPC 错误文案里解析状态码')
})

test('[变异反证] 把降级明文塞回去，接线判据必须红', () => {
  const src = read(SECURE).replace(/\r\n/g, '\n')
  const broken = src.replace(
    '      throw secureUnavailable(e)',
    '      h.Authorization = `Bearer ${token}`\n      return true',
  )
  assert.notEqual(broken, src, '变异未匹配：applyAuthHeader 的 catch 写法变了')
  const body = extractFunctionInner(broken, 'applyAuthHeader')
  assert.equal((body.match(/h\.Authorization =/g) || []).length, 2,
    '变异生效：catch 里又出现了 Authorization 赋值 → 原判据（只允许 1 处）确实在防降级')
})
