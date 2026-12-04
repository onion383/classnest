// =========================================================================
// secure-session-gen.test.js —— 会话过期重置不得推进「代次」
//
// 背景（真实现象）：杀掉后端后，控制台成片出现
//   [secure-channel] 信道凭据生成失败，降级明文 Bearer： secure channel: session invalidated
// 后面紧跟一串 401。根因不是握手坏了，而是**代次被会话过期推进**：
//   · sessionGen 的语义是「用户换了」（登出/换号），用来作废旧用户的在途握手；
//   · 后端一重启，内存里的安全会话全丢，每个并发请求各撞一次 401 → 各清一次会话 →
//     各推一次代次 → 互相把对方正在飞的握手判成「属于旧用户」作废 → 降级明文 → 必然 401。
// 修法：过期类重置走 resetSession()（只清密钥与绑定），登出/换号仍走 clearSession()（推进代次）。
//
// 判据口径：两个重置函数从源码抽出**真跑**（不是断言字符串长什么样），
// 再配合接线断言与变异反证（把 resetSession 塞回 sessionGen++ 必须变红）。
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

// 抽出两个重置函数，挂到一份「真实模块同形」的状态上执行。
// 不 import 整个 secureChannel.js：它依赖 window / import.meta.env / Electron IPC，
// 在 Node 里加载不起来；而这两个函数只碰四个模块级变量，抽出来跑就是真行为。
function loadResetApi(src = read(SECURE)) {
  const reset = extractFunctionInner(src, 'resetSession')
  const clear = extractFunctionInner(src, 'clearSession')
  return new Function('state', `
    let sessionKey = state.sessionKey
    let sessionId = state.sessionId
    let authBound = state.authBound
    let sessionGen = state.sessionGen
    function resetSession() {${reset}}
    function clearSession() {${clear}}
    return {
      resetSession,
      clearSession,
      snap: () => ({ sessionKey, sessionId, authBound, sessionGen }),
    }
  `)({ sessionKey: 'k-1', sessionId: 'sid-1', authBound: true, sessionGen: 3 })
}

test('[行为] 会话过期重置：清密钥与身份绑定，但不动代次', () => {
  const api = loadResetApi()
  api.resetSession()
  const s = api.snap()
  assert.equal(s.sessionKey, null, '会话密钥必须清掉，下次请求才会重新握手')
  assert.equal(s.sessionId, null, '会话 id 同步清掉')
  assert.equal(s.authBound, false, '新会话在后端没有绑定，下次必须重新带 token')
  assert.equal(s.sessionGen, 3, '代次只标记「用户换了」；过期重置推进它会误伤并发请求在飞的握手')
})

test('[行为] 登出/换号：必须推进代次（守卫不能为了消错被削弱）', () => {
  const api = loadResetApi()
  api.clearSession()
  const s = api.snap()
  assert.equal(s.sessionGen, 4, '换用户要让旧用户的在途握手作废，代次必须 +1')
  assert.equal(s.sessionKey, null)
  assert.equal(s.authBound, false)
})

test('[行为] 后端重启的语义：过期重置不会把并发握手的代次判成「旧用户」', () => {
  // 握手开始时捕获代次（对应 ensureSession 里的 const gen = sessionGen）
  const expired = loadResetApi()
  const genAtHandshake = expired.snap().sessionGen
  expired.resetSession()               // 期间另一个请求撞 401，按「会话过期」重置
  assert.equal(expired.snap().sessionGen, genAtHandshake,
    '代次没变 → 握手回来能正常写回（gen !== sessionGen 不成立）')

  // 对照组：真换号时必须判成旧用户，否则登出后会话会被“复活”
  const switched = loadResetApi()
  const genAtHandshake2 = switched.snap().sessionGen
  switched.clearSession()
  assert.notEqual(switched.snap().sessionGen, genAtHandshake2,
    '换号后代次必须变化 → 在途握手作废')
})

test('[接线] 过期类路径全部走 resetSession，登出仍走 clearSession', () => {
  const axiosSrc = read('composables/secureAxios.js')
  assert.doesNotMatch(axiosSrc, /clearSession/,
    '解密失败 / degraded / session-expired 都是「换会话」，用 clearSession 会作废并发握手')
  assert.equal((axiosSrc.match(/resetSession\(\)/g) || []).length, 3,
    '三处过期路径（解密失败、凭据降级重试、会话过期重试）都要换成 resetSession')

  assert.match(read('composables/ai/aiChat.js'),
    /if \(resp\.status === 401 && safe\(\)\) \{ resetSession\(\); resp = await doSend\(\) \}/,
    'AI 流式的 15 分钟被动过期同样是「换会话」，不能推进代次')

  const secure = read(SECURE)
  assert.match(secure, /registerUserScopedReset\(clearSession\)/,
    '登出/换号的用户级清理必须还是 clearSession（推进会作废在途握手）')
  assert.match(secure, /if \(gen !== sessionGen\) throw[^\n]*session invalidated/,
    '代次守卫本身不能为了让报错消失而删掉 —— 它是登出后防“会话复活”的唯一防线')
})

test('[变异反证] 让 resetSession 也推进代次，过期重置的判据必须红', () => {
  // 源码是 CRLF：先归一化成 LF 再按行替换，否则锚点永远匹配不上（变异会静默失效）
  const src = read(SECURE).replace(/\r\n/g, '\n')
  const brokenSrc = src.replace(
    'export function resetSession() {\n  sessionKey = null',
    'export function resetSession() {\n  sessionGen++\n  sessionKey = null',
  )
  assert.notEqual(brokenSrc, src, '变异未匹配：resetSession 的写法变了，判据要跟着改')
  const api = loadResetApi(brokenSrc)
  api.resetSession()
  assert.equal(api.snap().sessionGen, 4,
    '变异生效：过期重置也推进了代次 → 并发请求会互相作废握手，这正是要修的问题')
})
