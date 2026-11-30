// =========================================================================
// ai-egress.test.js —— AI 出站地址白名单（v8 N3-08 · RC-EGRESS + TBD-001 SSRF B 档）
//
// 判据：
//   ① 地址策略（旋钮一 B）：http/https + 公网 + 回环默认放行；私网 / 链路本地 /
//      CGNAT / ULA 默认拒绝，只有显式白名单（已保存模型 host / 本次填写 host）放行；
//   ② 重定向（旋钮二）：redirect: manual + 每跳 Location 重校验，公网跳内网必须被拒；
//   ③ 连接层：DNS 解析出的 IP 再校验一次，防 DNS rebinding（解析时公网、连接时内网）；
//   ④ 接线：模型发现 / 连通测试 / 对话 / 记忆 / 摘要五条出站路径都走同一入口。
// 变异反证全部用 loadMutated 真编译变异模块再跑同一批断言（不是改源码串自证）。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')
const { MockAgent } = require('undici')
const assert = require('node:assert/strict')

const EP = require('../../../student-backend/services/aiEndpoint')
const { normalizeAiBaseUrl } = EP

// ---------- ① 地址策略 ----------

test('地址策略：公网与本机回环默认放行', () => {
  assert.equal(normalizeAiBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1')
  assert.equal(normalizeAiBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1')
  assert.equal(normalizeAiBaseUrl('http://[::1]:11434/v1'), 'http://[::1]:11434/v1')
  assert.equal(normalizeAiBaseUrl(''), '', '空地址交给调用方报「尚未配置」')
})

test('地址策略：私网 / 链路本地 / CGNAT / ULA 默认拒绝（旋钮一 B）', () => {
  for (const bad of [
    'http://192.168.1.10:8000/v1', 'http://10.0.0.5/v1', 'http://172.16.3.4/v1',
    'http://169.254.169.254/latest/meta-data', 'http://100.64.1.2/v1',
    'http://[fc00::1]/v1', 'http://0.0.0.0:8080/v1',
  ]) {
    assert.throws(() => normalizeAiBaseUrl(bad), /内网|元数据/, `默认必须拒 ${bad}`)
  }
  assert.throws(() => normalizeAiBaseUrl('file:///etc/passwd'), /只支持 http/)
  assert.throws(() => normalizeAiBaseUrl('ftp://example.com/v1'), /只支持 http/)
  assert.throws(() => normalizeAiBaseUrl('not a url'), /不是合法 URL/)
  assert.throws(() => normalizeAiBaseUrl('http://metadata.google.internal/computeMetadata'), /元数据服务/)
})

test('地址策略：显式白名单（已保存模型 host / 本次填写 host）放行私网', () => {
  // 这是本地 LLM 的核心用法：用户显式填了并保存的地址必须还能用。
  assert.equal(normalizeAiBaseUrl('http://192.168.1.10:8000/v1',
    { allowHosts: ['192.168.1.10'] }), 'http://192.168.1.10:8000/v1')
  assert.equal(normalizeAiBaseUrl('http://nas.local:8000/v1',
    { allowHosts: ['NAS.local.'] }), 'http://nas.local:8000/v1', '大小写和末尾点归一')
  // 首次添加：地址还没进模型表，用临时白名单放行本次填写的 host
  assert.equal(normalizeAiBaseUrl('http://10.0.0.9:11434/v1',
    { temporaryAllowHosts: ['10.0.0.9'] }), 'http://10.0.0.9:11434/v1')
  // 白名单只放精确 host，不能拿它去访问同网段别的机器
  assert.throws(() => normalizeAiBaseUrl('http://192.168.1.11:8000/v1',
    { allowHosts: ['192.168.1.10'] }), /内网/)
})

test('classifyIp：三档分类覆盖 RFC1918 / 回环 / 公网 / IPv6', () => {
  for (const ip of ['127.0.0.1', '127.1.2.3', '::1']) assert.equal(EP.classifyIp(ip), 'loopback', ip)
  for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.0.1', '169.254.1.1',
    '100.64.0.1', '0.0.0.0', '192.0.0.5', 'fc00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.equal(EP.classifyIp(ip), 'private', ip)
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2001:4860:4860::8888']) {
    assert.equal(EP.classifyIp(ip), 'public', ip)
  }
})

// ---------- ② 连接层 DNS 校验 ----------

test('连接层：解析到公网放行、解析到私网拒绝；域名在白名单才放行其解析结果', () => {
  const base = { allowHosts: ['192.168.1.10'] }
  assert.doesNotThrow(() => EP.assertResolvedIpAllowed('api.example.com', '8.8.8.8', base))
  assert.doesNotThrow(() => EP.assertResolvedIpAllowed('127.0.0.1', '127.0.0.1', base))
  // DNS rebinding 的核心：域名解析成私网 → 必须拒
  assert.throws(() => EP.assertResolvedIpAllowed('evil.example.com', '10.0.0.7', base), /内网/)
  assert.throws(() => EP.assertResolvedIpAllowed('evil.example.com', '169.254.169.254', base), /内网/)
  // 白名单里的域名/IP 才放行其私网解析结果
  assert.doesNotThrow(() => EP.assertResolvedIpAllowed('192.168.1.10', '192.168.1.10', base))
  assert.doesNotThrow(() => EP.assertResolvedIpAllowed('nas.local', '192.168.1.10', { allowHosts: ['nas.local'] }))
})

// ---------- ③ 重定向：每跳重校验 ----------

test('guardedFetch：redirect manual，公网跳内网必须拒（真跑 MockAgent）', async () => {
  const mock = new MockAgent()
  mock.disableNetConnect()
  // 第一跳：合法公网返回 302 指向内网
  mock.get('https://redirect-src.example.com').intercept({ path: '/v1/chat', method: 'POST' })
    .reply(302, '', { headers: { location: 'http://192.168.1.1/admin' } })
  try {
    await assert.rejects(
      EP.guardedFetch('https://redirect-src.example.com/v1/chat', { method: 'POST' }, { dispatcher: mock }),
      /内网/, '第二跳指向私网必须被拒 —— 不能跟着跳过去')
  } finally {
    await mock.close()
  }
})

test('guardedFetch：正常 200 直接返回；跳数上限生效', async () => {
  const mock = new MockAgent()
  mock.disableNetConnect()
  mock.get('https://api.example.com').intercept({ path: '/ok', method: 'GET' })
    .reply(200, { ok: 1 }, { headers: { 'content-type': 'application/json' } })
  // 自环重定向：/loop → /loop
  mock.get('https://api.example.com').intercept({ path: '/loop', method: 'GET' })
    .reply(302, '', { headers: { location: '/loop' } }).persist()
  try {
    const r = await EP.guardedFetch('https://api.example.com/ok', {}, { dispatcher: mock })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { ok: 1 })
    await assert.rejects(
      EP.guardedFetch('https://api.example.com/loop', {}, { dispatcher: mock, maxRedirects: 2 }),
      /超过 2 跳/)
  } finally {
    await mock.close()
  }
})

// ---------- ④ 接线 ----------

test('接线：五条出站路径都走 guardedFetch，并继承 resolveEndpoint 给的 egress 口径', () => {
  const cfg = read('student-backend/routes/ai/ai.config.js')
  assert.match(cfg, /require\('\.\.\/\.\.\/services\/aiEndpoint'\)/)
  const endpointFn = cfg.slice(cfg.indexOf('function resolveEndpoint'), cfg.indexOf('// 推理开关'))
  assert.match(endpointFn, /normalizeAiBaseUrl\(/, 'resolveEndpoint 必须走校验')
  assert.match(endpointFn, /egressOpts\(/, '必须把白名单口径带给 fetch')
  const discoverFn = cfg.slice(cfg.indexOf('async function discoverModels'), cfg.indexOf('// 通用连通性测试'))
  assert.match(discoverFn, /guardedFetch\(/, 'discoverModels 必须走受控 fetch')
  const testFn = cfg.slice(cfg.indexOf('async function testConnection'), cfg.indexOf("router.get('/config'"))
  assert.match(testFn, /guardedFetch\(/, 'testConnection 必须走受控 fetch')

  for (const rel of ['student-backend/routes/ai/ai.llm.js', 'student-backend/routes/ai/ai.memory.js']) {
    const src = read(rel)
    const count = (src.match(/guardedFetch\(/g) || []).length
    const expect = rel.endsWith('ai.llm.js') ? 2 : 1
    assert.equal(count, expect, `${rel} 应有 ${expect} 处 guardedFetch，实际 ${count}`)
    // @pin student-backend/routes/ai/ai.config.js#resolveEndpoint
    assert.match(src, /resolveEndpoint\(/, `${rel} 必须复用 resolveEndpoint`)
    assert.doesNotMatch(src, /await fetch\(/, `${rel} 不能有裸 fetch 绕过校验`)
  }
  // 联网搜索是写死的公网 URL，不是用户可控 base_url —— 明确记录它不走这套。
  const exec = read('student-backend/routes/ai/ai.tools/tools.executors/executors.js')
  assert.match(exec, /fetch\('https:\/\/api\.deepseek\.com\/v1\/tools\/search'/)
})

test('白名单派生：从已保存模型 base_url 取 host，与模型列表同步', () => {
  // 用真库夹具跑，不是扫源码：allowedEgressHosts 是 SQL 小函数，必须真查表。
  const { abs } = require('#testjs/paths')
  const path = require('node:path')
  const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
  const fx = createBackendDb({ label: 'ai-egress-allowlist' })
  const store = backendRequire(path.join(abs('student-backend'), 'services', 'aiConfigStore.js'))
  try {
    assert.deepEqual(store.allowedEgressHosts(), [])
    store.insertModel({ name: 'local', provider: 'custom', base_url: 'http://192.168.1.10:11434/v1',
      model: 'qwen', api_key: 'k', is_active: 0 })
    assert.deepEqual(store.allowedEgressHosts(), ['192.168.1.10'])
    store.insertModel({ name: 'cloud', provider: 'deepseek', base_url: 'https://api.deepseek.com/v1',
      model: 'x', api_key: 'k', is_active: 0 })
    assert.deepEqual(store.allowedEgressHosts().sort(), ['192.168.1.10', 'api.deepseek.com'].sort())
    // 无效 base_url 不进白名单（脏数据不该变成授权）
    store.insertModel({ name: 'junk', provider: 'custom', base_url: 'not-a-url',
      model: 'x', api_key: 'k', is_active: 0 })
    assert.deepEqual(store.allowedEgressHosts().sort(), ['192.168.1.10', 'api.deepseek.com'].sort())
  } finally {
    fx.close()
  }
})

// ---- 变异反证：真编译变异模块，跑同一批判据 ----
const ENDPOINT = 'student-backend/services/aiEndpoint.js'
// 私网闸的完整两行（替换时必须整体换掉，否则残留 && 后半截会语法错）
const PRIVATE_GUARD = "if (kind === 'private' && !hostAllowed(u.hostname, opts.allowHosts)\n      && !hostAllowed(u.hostname, opts.temporaryAllowHosts)) {"

test('变异反证：去掉协议白名单后，file:/ftp: 必须被放行', () => {
  const mut = loadMutated(ENDPOINT, (s) => s.replace('if (!ALLOWED_PROTOCOLS.has(u.protocol)) {', 'if (false) {'))
  assert.equal(mut.normalizeAiBaseUrl('file://fileserver/share/x'), 'file://fileserver/share/x')
  assert.equal(mut.normalizeAiBaseUrl('ftp://example.com/v1'), 'ftp://example.com/v1')
  assert.throws(() => normalizeAiBaseUrl('file:///etc/passwd'), /只支持 http/)
})

test('变异反证：去掉云元数据黑名单后（同时放开私网闸），169.254.169.254 必须被放行', () => {
  // 元数据地址 169.254.* 同时命中私网闸；只搬掉黑名单仍会被私网闸拦住，
  // 所以两道都拿掉，才能单独验证「黑名单本身」是不是判据的一部分。
  const mut = loadMutated(ENDPOINT, (s) => s
    .replace('if (BLOCKED_HOSTS.has(u.hostname.toLowerCase())) {', 'if (false) {')
    .replace(PRIVATE_GUARD, 'if (false) {\n      /* x */'))
  assert.equal(mut.normalizeAiBaseUrl('http://169.254.169.254/latest/meta-data'),
    'http://169.254.169.254/latest/meta-data')
  assert.throws(() => normalizeAiBaseUrl('http://169.254.169.254/latest/meta-data'), /元数据服务/)
})

test('变异反证：去掉私网闸后 192.168.* 被放行；关掉连接层 IP 校验后 rebinding 漏过', () => {
  assert.ok(fsHas(ENDPOINT, PRIVATE_GUARD), '私网闸锚点变了，同步改变异')
  const a = loadMutated(ENDPOINT, (s) => s.replace(PRIVATE_GUARD, 'if (false) {\n      /* x */'))
  assert.equal(a.normalizeAiBaseUrl('http://192.168.1.10/v1'), 'http://192.168.1.10/v1',
    '私网闸拿掉后内网地址就进来了')
  assert.throws(() => normalizeAiBaseUrl('http://192.168.1.10/v1'), /内网/)

  const ipGuard = 'if (hostAllowed(hostname, opts.allowHosts)) return'
  assert.ok(fsHas(ENDPOINT, ipGuard), '连接层校验锚点变了，同步改变异')
  const b = loadMutated(ENDPOINT, (s) => s.replace(ipGuard, 'if (true) return'))
  assert.doesNotThrow(() => b.assertResolvedIpAllowed('evil.example.com', '10.0.0.7', {}),
    '连接层校验被短路后，解析到内网也不拦 —— 正是 DNS rebinding 的口子')
  assert.throws(() => EP.assertResolvedIpAllowed('evil.example.com', '10.0.0.7', {}), /内网/)
})

function fsHas(rel, needle) {
  return read(rel).includes(needle)
}
