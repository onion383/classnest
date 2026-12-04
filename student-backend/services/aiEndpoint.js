// =========================================================================
// aiEndpoint.js —— AI 出站地址的唯一校验入口（v8 审查 N3-08 · RC-EGRESS）
//
// base_url 由用户在 AI 设置里填写，后端会拿它发真实请求（模型发现 / 连通测试 /
// 对话 / 记忆）。此前只做字符串拼接，连 `file:`、空主机、云元数据地址都能进入
// fetch，构成自指 SSRF 面。
//
// 这里统一收口「能出到哪」：
//   · 只允许 http / https；
//   · 必须有主机名；
//   · 拒绝云厂商元数据地址（169.254.169.254 / metadata.google.internal）——
//     按**归一后的 IPv4** 判，`[::ffff:a9fe:a9fe]` 这种写法同样拦得住；
//   · **默认只放行公网与本机回环**，私网 / 链路本地 / CGNAT / IPv6 ULA / 组播等
//     一律拒绝，除非目标 host 在显式白名单里（旋钮一 B，2026-12-01 用户拍板）；
//     IPv6 里内嵌的 IPv4（映射 / NAT64 / 6to4）先解出来再判，否则「换个写法」
//     就绕过去了（v11 · R-01/R-02）；
//   · redirects 手动跟随，每一跳都重新走上面全部校验（防「先公网后跳内网」）；
//   · 连接层校验 DNS 解析出的 IP 并 pin 住，防 DNS rebinding（解析到这里是公网、
//     真正连接时变成内网）。
//
// 白名单从哪来：由调用方从 ai_models 里已保存的 base_url host 派生。
// 用户「显式填一个内网地址并保存模型」= 显式授权这个 host；页面脚本拿不到这份
// 白名单的写权限（改模型要走鉴权 API），不能拿 base_url 当跳板探测别的内网机器。
// =========================================================================

const dns = require('node:dns')
const { Agent } = require('undici')
// 用全局 fetch（Node 22 内置 undici）而不是 import 的 undiciFetch：
// ① 生产语义完全一致；② 隐私/行为测试会替换 global.fetch 来抓出站 body，
// 走固定 import 会绕过它们的假实现，让「出站内容脱敏」这类判据静默假绿。

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])
const BLOCKED_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal'])
// 按「归一后的 IPv4」再拦一遍：169.254.169.254 有映射 / NAT64 / 6to4 等多种写法，
// 字符串集合一条都匹配不到（V11-R-01）。
const BLOCKED_ADDRS = new Set(['169.254.169.254'])
const MAX_REDIRECTS = 5

// --- IP 归一：先把各种写法还原成字节，再统一分类 ---
// 必须自己解，不能靠字符串：`new URL()` 会原样保留 `[::ffff:a9fe:a9fe]`，
// 它和 `[::ffff:169.254.169.254]` 是同一个地址；IPv6 又有三种合法写法能把 IPv4
// 塞进后半段（映射 / NAT64 / 6to4）。只认字面量一定漏（V11-R-01/R-02）。
function parseIpv4(raw) {
  const p = String(raw).split('.').map(Number)
  if (p.length !== 4 || !p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return null
  return p
}

// 返回 16 字节数组；非法返回 null
function parseIpv6(raw) {
  // 去掉 zone id（fe80::1%eth0）：dns.lookup 一般不带，但手填地址可能带。
  let s = String(raw == null ? '' : raw).trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  if (!s.includes(':')) return null
  // 末尾点分 IPv4（::ffff:1.2.3.4）先换成两个十六进制组，后面统一按组解析
  const tail = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (tail) {
    const v4 = parseIpv4(tail[2])
    if (!v4) return null
    s = `${tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  if (fill < 0) return null
  const groups = [...head, ...new Array(fill).fill('0'), ...rest]
  if (groups.length !== 8) return null
  const bytes = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    const n = parseInt(g, 16)
    bytes.push(n >> 8, n & 0xff)
  }
  return bytes
}

const allZero = (arr, from, to) => arr.slice(from, to).every((x) => x === 0)

function classifyIpv4(p) {
  if (p[0] === 127) return 'loopback'
  if (p[0] === 10) return 'private'
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return 'private'
  if (p[0] === 192 && p[1] === 168) return 'private'
  if (p[0] === 169 && p[1] === 254) return 'private'
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return 'private'
  if (p[0] === 0) return 'private'
  if (p[0] === 192 && p[1] === 0 && p[2] === 0) return 'private'
  return 'public'
}

function classifyIpv6(b) {
  if (allZero(b, 0, 15) && b[15] === 1) return 'loopback'
  // IPv4-mapped(::ffff:a.b.c.d) 与已废弃的 IPv4-compatible(::a.b.c.d)：
  // 后 4 字节就是 IPv4，直接递归分类（V11-R-01）。
  if ((allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) || allZero(b, 0, 12)) {
    return classifyIpv4(b.slice(12))
  }
  // NAT64 64:ff9b::/96：只有 IPv6 的网络访问 IPv4 公网必经此段，
  // 内嵌私网必须拒（V11-R-02）。
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(b, 4, 12)) {
    return classifyIpv4(b.slice(12))
  }
  // 6to4 2002::/16：第 2~5 字节就是 IPv4（V11-R-02）
  if (b[0] === 0x20 && b[1] === 0x02) return classifyIpv4(b.slice(2, 6))
  if ((b[0] & 0xfe) === 0xfc) return 'private'                    // fc00::/7 ULA
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'private'   // fe80::/10 链路本地
  if (b[0] === 0xff) return 'private'                            // ff00::/8 组播
  // Teredo 2001::/32：内嵌 IPv4 是**按位取反**存的、且必须经中继，正常模型 API
  // 不会用它；不费劲解嵌，整段拒绝。
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return 'private'
  return 'public'
}

// IP 分类：只输出 loopback / private / public 三档。
// private 含 RFC1918、链路本地(169.254/16 + fe80::/10)、CGNAT(100.64/10)、
// IPv6 ULA(fc00::/7)、0.0.0.0/8、组播，以及映射 / NAT64 / 6to4 里内嵌的私网 IPv4。
function classifyIp(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase().replace(/^\[|\]$/g, '')
  const v4 = parseIpv4(s)
  if (v4) return classifyIpv4(v4)
  const b = parseIpv6(s)
  if (b) return classifyIpv6(b)
  // 域名与非法字面量按公网处理：这里判不了，连接层解析后还会再判一次。
  return 'public'
}

function normalizeHost(h) {
  return String(h == null ? '' : h).trim().toLowerCase().replace(/\.$/, '')
}

// 把「同一个地址的不同写法」压成一种：能还原成 IPv4 的返回点分形式，其它返回 null。
// 元数据黑名单只能按这个比 —— 否则 `[::ffff:a9fe:a9fe]` 会从字符串精确匹配里溜走。
function canonicalIp(raw) {
  const s = normalizeHost(raw).replace(/^\[|\]$/g, '')
  const v4 = parseIpv4(s)
  if (v4) return v4.join('.')
  const b = parseIpv6(s)
  if (!b) return null
  if ((allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) || allZero(b, 0, 12)) return b.slice(12).join('.')
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(b, 4, 12)) return b.slice(12).join('.')
  if (b[0] === 0x20 && b[1] === 0x02) return b.slice(2, 6).join('.')
  return null
}

function isIpLiteral(raw) {
  const s = normalizeHost(raw).replace(/^\[|\]$/g, '')
  return !!(parseIpv4(s) || parseIpv6(s))
}

// 元数据服务：域名精确比 + 任意写法还原后的 IPv4 比。
function isMetadataHost(hostname) {
  const h = normalizeHost(hostname)
  if (BLOCKED_HOSTS.has(h)) return true
  const ip = canonicalIp(h)
  return ip ? BLOCKED_ADDRS.has(ip) : false
}

// host 是否显式授权：精确匹配（不区分大小写、忽略末尾点）。
function hostAllowed(hostname, allowHosts) {
  const h = normalizeHost(hostname)
  if (!h) return false
  return Array.isArray(allowHosts) && allowHosts.some((x) => normalizeHost(x) === h)
}

// 白名单域名解析到私网 = 内网 LLM 的正常用法，但也是 DNS 被劫持的症状。
// 静默放行等于让「白名单」变成永久后门，所以记一条 warn；按 (host, ip) 去重，
// 免得每个请求刷一行。IP 字面量不告警 —— 那是用户亲手填的地址。
const warnedDrift = new Set()
function warnAllowListDrift(hostname, ip) {
  const key = `${normalizeHost(hostname)}>${ip}`
  if (warnedDrift.has(key)) return
  if (warnedDrift.size > 200) warnedDrift.clear()
  warnedDrift.add(key)
  console.warn(`[ai-egress] 白名单域名 ${hostname} 解析到内网地址 ${ip}，按授权放行；如非预期请检查 DNS 或删除该模型配置`)
}

// 连接层校验：DNS 解析出的每个 IP 都必须允许。
// 域名在白名单里 → 该域名的解析结果视为已授权；
// 否则私网 IP 一律拒绝，只有公网/回环放行。
function assertResolvedIpAllowed(hostname, ip, opts = {}) {
  const kind = classifyIp(ip)
  if (kind !== 'private') return
  // 这里多算一次 hostAllowed，是为了让下面那行保持单句 —— 变异反证依赖它的字面形态。
  if (hostAllowed(hostname, opts.allowHosts) && !isIpLiteral(hostname)) warnAllowListDrift(hostname, ip)
  if (hostAllowed(hostname, opts.allowHosts)) return
  if (hostAllowed(ip, opts.allowHosts)) return
  throw new Error(`模型地址解析到内网地址 ${ip}，未在允许列表中`)
}

// 临时白名单：只有「保存之前那次请求」（测试连接 / 发现模型）才需要 —— 用户当场
// 填的地址还没进模型表。默认关闭：对话主路径不能自己给自己发内网授权（V11-R-04）。
function temporaryAllowHosts(baseUrl, enabled) {
  if (!enabled) return []
  try {
    const u = new URL(String(baseUrl || ''))
    return u.hostname ? [u.hostname.toLowerCase()] : []
  } catch (_) {
    return []   // 空地址 / 非法 URL：调用方会退回 preset，preset 都是公网
  }
}

function normalizeAiBaseUrl(raw, opts = {}) {
  const s = String(raw == null ? '' : raw).trim().replace(/\/+$/, '')
  if (!s) return ''
  let u
  try {
    u = new URL(s)
  } catch (_) {
    throw new Error('模型地址不是合法 URL')
  }
  if (!ALLOWED_PROTOCOLS.has(u.protocol)) {
    throw new Error('模型地址只支持 http / https')
  }
  if (!u.hostname) throw new Error('模型地址缺少主机名')
  if (isMetadataHost(u.hostname)) {
    throw new Error('不允许把模型地址指向云主机元数据服务')
  }
  // 字符串层：IP 字面量能立刻判私网；域名要到连接层解析后才能判。
  const kind = classifyIp(u.hostname)
  if (kind === 'private' && !hostAllowed(u.hostname, opts.allowHosts)
      && !hostAllowed(u.hostname, opts.temporaryAllowHosts)) {
    throw new Error('模型地址指向内网，需先在模型配置里显式填写该地址')
  }
  return s
}

// 构造连接层 dispatcher：在每次 TCP 连接的 lookup 回调里校验解析出的 IP，
// 并把已校验的 IP 返回给 net —— 后续连接直接用这个 IP（pin 住），
// 不会再解析一次，因此堵住 DNS rebinding。
function makeDispatcher(opts = {}) {
  return new Agent({
    connect: {
      lookup(hostname, options, cb) {
        dns.lookup(hostname, options, (err, address, family) => {
          if (err) return cb(err)
          const addrs = Array.isArray(address) ? address : [{ address, family }]
          try {
            for (const a of addrs) assertResolvedIpAllowed(hostname, a.address, opts)
          } catch (e) {
            return cb(e)
          }
          // undici 的 connect.lookup 一律带 all:true 调进来，按 Node 约定此时必须
          // 回地址数组。原来无条件回单个 (address, family)，net 会把字符串当成
          // 地址数组用 → ERR_INVALID_IP_ADDRESS → 用户在 UI 只看到「fetch failed」
          // （模型测试连接 / 发现 / 对话全挂，且错误 cause 被 publicToolError 吞掉）。
          // 回整组是安全的：上面已逐个校验过，不允许的地址在校验阶段就抛了。
          if (options && options.all) return cb(null, addrs)
          const first = addrs[0]
          cb(null, first.address, first.family)
        })
      },
    },
  })
}

// 受控出站：redirect: manual + 每跳重新校验 + 连接层解析 IP 校验。
// 返回原始 Response（3xx 已全部跟完或已耗尽跳数），调用方照常读 .ok/.json()/body。
async function guardedFetch(rawUrl, init = {}, opts = {}) {
  let url = normalizeAiBaseUrl(rawUrl, opts)
  const max = Number.isInteger(opts.maxRedirects) ? opts.maxRedirects : MAX_REDIRECTS
  const dispatcher = opts.dispatcher || makeDispatcher(opts)
  try {
    for (let hop = 0; hop <= max; hop++) {
      const r = await fetch(url, { ...init, redirect: 'manual', dispatcher })
      const loc = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null
      if (!loc) return r
      if (hop === max) {
        if (r.body && typeof r.body.cancel === 'function') await r.body.cancel()
        throw new Error(`模型地址重定向超过 ${max} 跳`)
      }
      // 相对 Location 先按当前 URL resolve，再整条重校验（协议/元数据/私网）。
      const next = new URL(loc, url).href
      url = normalizeAiBaseUrl(next, opts)
      if (r.body && typeof r.body.cancel === 'function') await r.body.cancel()
    }
  } finally {
    // 只清我们自己创建的 dispatcher；外部注入的由调用方管理。
    if (!opts.dispatcher && dispatcher && typeof dispatcher.close === 'function') dispatcher.close()
  }
}

module.exports = {
  normalizeAiBaseUrl, guardedFetch, makeDispatcher,
  classifyIp, assertResolvedIpAllowed, hostAllowed, temporaryAllowHosts,
  canonicalIp, isIpLiteral, isMetadataHost,
  ALLOWED_PROTOCOLS, BLOCKED_HOSTS, BLOCKED_ADDRS, MAX_REDIRECTS,
}
