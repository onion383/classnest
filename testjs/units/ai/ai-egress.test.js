// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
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
    .replace('if (isMetadataHost(u.hostname)) {', 'if (false) {')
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

// ---------- ⑤ IPv4-in-IPv6 的三种写法（V11-R-01 / R-02）----------
// 同一个内网地址有无数种写法，只按字面量拦一定漏。判据全部落在 classifyIp 的
// 归一结果上 —— 它一旦退回「字符串自己猜」，这批判据立刻红。

test('V11-R-01：IPv4-mapped 的十六进制压缩写法必须判 private', () => {
  // ::ffff:a9fe:a9fe === ::ffff:169.254.169.254 === 169.254.169.254
  assert.equal(EP.classifyIp('::ffff:a9fe:a9fe'), 'private')
  assert.equal(EP.classifyIp('::ffff:7f00:1'), 'loopback', '映射的回环也算回环')
  assert.equal(EP.canonicalIp('[::ffff:a9fe:a9fe]'), '169.254.169.254',
    '必须归一成点分 IPv4 才能和元数据黑名单比')
  assert.throws(() => normalizeAiBaseUrl('http://[::ffff:a9fe:a9fe]/latest/meta-data'), /元数据服务/,
    '映射写法绕过了字符串黑名单 —— 必须仍报元数据')
  assert.throws(() => normalizeAiBaseUrl('http://[::ffff:10.0.0.1]/v1'), /内网/)
})

test('V11-R-02：NAT64 与 6to4 内嵌的 IPv4 要解出来再判', () => {
  assert.equal(EP.classifyIp('64:ff9b::a9fe:a9fe'), 'private', 'NAT64 包着 169.254.169.254')
  assert.equal(EP.classifyIp('64:ff9b::a00:1'), 'private', 'NAT64 包着 10.0.0.1')
  // 只有 IPv6 的网络访问公网 IPv4 必须经 NAT64，包公网必须放行（不然误伤一大片）
  assert.equal(EP.classifyIp('64:ff9b::808:808'), 'public')
  assert.equal(EP.classifyIp('2002:a9fe:a9fe::'), 'private', '6to4 第 2~5 字节就是 IPv4')
  assert.equal(EP.classifyIp('2002:808:808::1'), 'public')
  assert.throws(() => normalizeAiBaseUrl('http://[2002:a9fe:a9fe::]/v1'), /元数据服务/)
})

test('V11-R-03：白名单域名解析到私网要留痕；IP 字面量不吵', () => {
  const seen = []
  const orig = console.warn
  console.warn = (...a) => seen.push(a.join(' '))
  try {
    // 用独一无二的 host 名，避开模块级去重表里可能已有的键
    EP.assertResolvedIpAllowed('r03-nas.local', '192.168.1.10', { allowHosts: ['r03-nas.local'] })
    EP.assertResolvedIpAllowed('r03-nas.local', '192.168.1.10', { allowHosts: ['r03-nas.local'] })
    assert.equal(seen.filter((x) => x.includes('r03-nas.local')).length, 1,
      '同一个 (host, ip) 只记一次，否则每个请求刷一行')
    const before = seen.length
    EP.assertResolvedIpAllowed('192.168.1.10', '192.168.1.10', { allowHosts: ['192.168.1.10'] })
    assert.equal(seen.length, before, '用户亲手填的 IP 字面量不该告警')
  } finally {
    console.warn = orig
  }
})

test('V11-R-04：临时白名单默认关闭，只有保存之前那次请求才开', () => {
  assert.deepEqual(EP.temporaryAllowHosts('http://10.0.0.9:11434/v1', false), [],
    '对话 / 记忆主路径默认拿不到临时授权')
  assert.deepEqual(EP.temporaryAllowHosts('http://10.0.0.9:11434/v1', true), ['10.0.0.9'])
  assert.deepEqual(EP.temporaryAllowHosts('', true), [])
  assert.deepEqual(EP.temporaryAllowHosts('not a url', true), [])
})

test('V11-R-04 行为：未保存的内网地址主路径拒、测试连接放行、保存后主路径通行', () => {
  // 白名单来源（aiConfigStore 查 ai_models）已由上面「白名单派生」那条真库覆盖；
  // 这里只关心一件事：temporary 这个开关到底有没有默认关上，所以把它 stub 成可控列表。
  const { abs } = require('#testjs/paths')
  const path = require('node:path')
  const Module = require('node:module')
  const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
  const fx = createBackendDb({ label: 'ai-egress-temporary' })
  const allowState = { hosts: [] }
  const origLoad = Module._load
  Module._load = function (req, parent, isMain) {
    if (req === '../../services/aiConfigStore' && /routes[\\/]ai[\\/]ai\.config\.js$/.test(parent && parent.filename || '')) {
      return { allowedEgressHosts: () => allowState.hosts }
    }
    return origLoad.call(this, req, parent, isMain)
  }
  const file = require.resolve(path.join(abs('student-backend'), 'routes', 'ai', 'ai.config.js'))
  delete require.cache[file]
  let cfgMod
  try {
    cfgMod = require(file)
  } finally {
    Module._load = origLoad
  }
  try {
    const cfg = { provider: 'custom', base_url: 'http://10.0.0.9:11434/v1', model: 'qwen' }
    assert.throws(() => cfgMod.resolveEndpoint(cfg), /内网/,
      'ai.llm / ai.memory 不传 temporary：未保存的内网地址必须拒（R-04 的副作用就在这里）')
    const ok = cfgMod.resolveEndpoint(cfg, { temporary: true })
    assert.equal(ok.url, 'http://10.0.0.9:11434/v1/chat/completions', '测试连接 / 发现模型要能试')
    assert.deepEqual(ok.egress.temporaryAllowHosts, ['10.0.0.9'])

    // 保存进模型表（白名单里有它）之后，主路径不靠临时授权也能通
    allowState.hosts = ['10.0.0.9']
    assert.equal(cfgMod.resolveEndpoint(cfg).url, 'http://10.0.0.9:11434/v1/chat/completions')
  } finally {
    delete require.cache[file]
    fx.close()
  }
})

test('接线：只有测试连接 / 发现模型显式传 temporary', () => {
  const cfg = read('student-backend/routes/ai/ai.config.js')
  // @pin student-backend/routes/ai/ai.config.js#egressOpts
  assert.equal((cfg.match(/temporary: true/g) || []).length, 2,
    'discoverModels 与 testConnection 各一处，多一处就是主路径又给自己发了授权')
  for (const rel of ['ai.llm.js', 'ai.memory.js']) {
    const src = read('student-backend/routes/ai/' + rel)
    // @pin student-backend/routes/ai/ai.config.js#resolveEndpoint
    assert.doesNotMatch(src, /temporary/, `${rel} 是对话主路径，不能传临时授权`)
  }
})

// ---- 变异反证：R-01 / R-02 / R-03 / R-04 各自的守位 ----

test('变异反证：摘掉 IPv4-mapped 分支，十六进制写法必须漏过去', () => {
  const anchor = 'if ((allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) || allZero(b, 0, 12)) {'
  assert.ok(fsHas(ENDPOINT, anchor), '映射分支锚点变了，同步改变异')
  const mut = loadMutated(ENDPOINT, (s) => s.replace(anchor, 'if (false) {'))
  assert.equal(mut.classifyIp('::ffff:a9fe:a9fe'), 'public', '摘掉后映射写法变公网 —— 正是 R-01')
  assert.equal(EP.classifyIp('::ffff:a9fe:a9fe'), 'private')
})

test('变异反证：摘掉 NAT64 / 6to4 分支，内嵌私网必须漏过去', () => {
  const nat64 = 'if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(b, 4, 12)) {'
  const s2 = 'if (b[0] === 0x20 && b[1] === 0x02) return classifyIpv4(b.slice(2, 6))'
  assert.ok(fsHas(ENDPOINT, nat64) && fsHas(ENDPOINT, s2), 'NAT64 / 6to4 锚点变了，同步改变异')
  const m1 = loadMutated(ENDPOINT, (s) => s.replace(nat64, 'if (false) {'))
  assert.equal(m1.classifyIp('64:ff9b::a9fe:a9fe'), 'public')
  const m2 = loadMutated(ENDPOINT, (s) => s.replace(s2, 'if (false) return classifyIpv4(b.slice(2, 6))'))
  assert.equal(m2.classifyIp('2002:a9fe:a9fe::'), 'public')
  assert.equal(EP.classifyIp('64:ff9b::a9fe:a9fe'), 'private')
  assert.equal(EP.classifyIp('2002:a9fe:a9fe::'), 'private')
})

test('变异反证：摘掉白名单漂移告警，DNS 劫持就完全无声', () => {
  const anchor = 'if (hostAllowed(hostname, opts.allowHosts) && !isIpLiteral(hostname)) warnAllowListDrift(hostname, ip)'
  assert.ok(fsHas(ENDPOINT, anchor), '告警锚点变了，同步改变异')
  const mut = loadMutated(ENDPOINT, (s) => s.replace(anchor, 'if (false) warnAllowListDrift(hostname, ip)'))
  const seen = []
  const orig = console.warn
  console.warn = (...a) => seen.push(a.join(' '))
  try {
    mut.assertResolvedIpAllowed('r03b-nas.local', '192.168.1.10', { allowHosts: ['r03b-nas.local'] })
  } finally {
    console.warn = orig
  }
  assert.equal(seen.length, 0, '摘掉后一条告警都不打 —— 正是 R-03 说的「静默放行」')
})

test('变异反证：临时白名单默认放行，对话主路径就自己发了内网授权', () => {
  const anchor = 'function temporaryAllowHosts(baseUrl, enabled) {\n  if (!enabled) return []'
  assert.ok(fsHas(ENDPOINT, anchor), '默认关闭锚点变了，同步改变异')
  const mut = loadMutated(ENDPOINT, (s) => s.replace(anchor, 'function temporaryAllowHosts(baseUrl, enabled) {\n  if (false) return []'))
  assert.deepEqual(mut.temporaryAllowHosts('http://10.0.0.9:11434/v1', false), ['10.0.0.9'],
    '默认值一改，未保存的内网地址在主路径上也放行了 —— 正是 R-04')
  assert.deepEqual(EP.temporaryAllowHosts('http://10.0.0.9:11434/v1', false), [])
})
