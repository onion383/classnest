// =========================================================================
// ai-egress.test.js —— AI 出站地址白名单（v8 审查 N3-08 · RC-EGRESS）
//
// 判据：
//   ① 行为：只放行 http/https；拒绝 file:/ftp:/非 URL/云元数据地址；
//   ② 不误伤：localhost / 局域网地址必须仍然可用（本地 LLM 是核心用法）；
//   ③ 接线：模型发现、连通测试、对话、记忆四条出站路径都走同一校验入口。
// 变异反证：用 loadMutated 真编译变异模块再跑同一批断言（不是改源码串自证）——
//   去掉协议白名单 / 去掉元数据黑名单，本文件的拒收判据必须分别失败。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')

const { normalizeAiBaseUrl } = require('../../../student-backend/services/aiEndpoint')

test('normalizeAiBaseUrl：放行 http/https 与本地/局域网地址', () => {
  assert.equal(normalizeAiBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1')
  assert.equal(normalizeAiBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1')
  assert.equal(normalizeAiBaseUrl('http://192.168.1.10:8000/v1'), 'http://192.168.1.10:8000/v1')
  assert.equal(normalizeAiBaseUrl(''), '', '空地址交给调用方报「尚未配置」')
})

test('normalizeAiBaseUrl：拒绝非 http(s)、非法 URL、云元数据地址', () => {
  assert.throws(() => normalizeAiBaseUrl('file:///etc/passwd'), /只支持 http/)
  assert.throws(() => normalizeAiBaseUrl('ftp://example.com/v1'), /只支持 http/)
  assert.throws(() => normalizeAiBaseUrl('not a url'), /不是合法 URL/)
  assert.throws(() => normalizeAiBaseUrl('http://169.254.169.254/latest/meta-data'), /元数据服务/)
  assert.throws(() => normalizeAiBaseUrl('http://metadata.google.internal/computeMetadata'), /元数据服务/)
})

test('接线：模型发现 / 对话 / 记忆四条出站路径都经过同一校验入口', () => {
  const cfg = read('student-backend/routes/ai/ai.config.js')
  assert.match(cfg, /require\('\.\.\/\.\.\/services\/aiEndpoint'\)/)
  const endpointFn = cfg.slice(cfg.indexOf('function resolveEndpoint'), cfg.indexOf('function reasoningParams'))
  assert.match(endpointFn, /normalizeAiBaseUrl\(/, 'resolveEndpoint 必须走校验')
  const discoverFn = cfg.slice(cfg.indexOf('async function discoverModels'), cfg.indexOf('// 通用连通性测试'))
  assert.match(discoverFn, /normalizeAiBaseUrl\(/, 'discoverModels 必须走校验')

  for (const rel of ['student-backend/routes/ai/ai.llm.js', 'student-backend/routes/ai/ai.memory.js']) {
    const src = read(rel)
    // @pin student-backend/routes/ai/ai.config.js#resolveEndpoint
    assert.match(src, /resolveEndpoint\(/, `${rel} 必须复用 resolveEndpoint（不要自己拼 base_url）`)
    assert.doesNotMatch(src, /\$\{base\}\/chat\/completions/, `${rel} 不能绕过校验直拼地址`)
  }
})

// ---- 变异反证：真编译变异模块，跑同一批判据 ----
// 旧版只在头注里写「改回直拼必须红」，没有可执行的反证；这里把 aiEndpoint 变异后
// 加载成真模块，同一批断言跑一遍，看它是否真的放行了本该拒的地址。
const ENDPOINT = 'student-backend/services/aiEndpoint.js'

test('变异反证：去掉协议白名单后，file:/ftp: 必须被放行（说明拒收判据抓得住）', () => {
  const mut = loadMutated(ENDPOINT, (s) => s.replace('if (!ALLOWED_PROTOCOLS.has(u.protocol)) {', 'if (false) {'))
  // 用带主机名的 file URL：无主机的 file:///etc/passwd 会被下一道「必须有主机名」挡住，
  // 那样测到的就不是协议白名单本身了。
  assert.equal(mut.normalizeAiBaseUrl('file://fileserver/share/x'), 'file://fileserver/share/x',
    '协议检查被拿掉后 file: 就进来了 —— 这正是 N3-08 要堵的口子')
  assert.equal(mut.normalizeAiBaseUrl('ftp://example.com/v1'), 'ftp://example.com/v1')
  // 真实模块仍拒
  assert.throws(() => normalizeAiBaseUrl('file:///etc/passwd'), /只支持 http/)
})

test('变异反证：去掉云元数据黑名单后，169.254.169.254 必须被放行', () => {
  const mut = loadMutated(ENDPOINT, (s) => s.replace('if (BLOCKED_HOSTS.has(u.hostname.toLowerCase())) {', 'if (false) {'))
  assert.equal(mut.normalizeAiBaseUrl('http://169.254.169.254/latest/meta-data'),
    'http://169.254.169.254/latest/meta-data', '黑名单被拿掉后元数据地址就通了')
  assert.throws(() => normalizeAiBaseUrl('http://169.254.169.254/latest/meta-data'), /元数据服务/)
})
