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
//   · 拒绝云厂商元数据地址（169.254.169.254 / metadata.google.internal）；
//   · **默认只放行公网与本机回环**，私网 / 链路本地 / CGNAT / IPv6 ULA 等一律拒绝，
//     除非目标 host 在显式白名单里（旋钮一 B，2026-12-01 用户拍板）；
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
const MAX_REDIRECTS = 5

// IP 分类：只输出 loopback / private / public 三档。
// private 含 RFC1918、链路本地(169.254/16 + fe80::/10)、CGNAT(100.64/10)、
// IPv6 ULA(fc00::/7)、0.0.0.0/8 与 IPv4-mapped IPv6 —— 这些都不能默认放行。
function classifyIp(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (s === '::1' || s === '0:0:0:0:0:0:0:1') return 'loopback'
  const mapped = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return classifyIp(mapped[1])
  const p = s.split('.').map(Number)
  if (p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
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
  if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s === '::') return 'private'
  // 其它 IPv6 形态（含正常公网地址）按公网处理；无法判定为私网就不误伤。
  return 'public'
}

function normalizeHost(h) {
  return String(h == null ? '' : h).trim().toLowerCase().replace(/\.$/, '')
}

// host 是否显式授权：精确匹配（不区分大小写、忽略末尾点）。
function hostAllowed(hostname, allowHosts) {
  const h = normalizeHost(hostname)
  if (!h) return false
  return Array.isArray(allowHosts) && allowHosts.some((x) => normalizeHost(x) === h)
}

// 连接层校验：DNS 解析出的每个 IP 都必须允许。
// 域名在白名单里 → 该域名的解析结果视为已授权；
// 否则私网 IP 一律拒绝，只有公网/回环放行。
function assertResolvedIpAllowed(hostname, ip, opts = {}) {
  const kind = classifyIp(ip)
  if (kind !== 'private') return
  if (hostAllowed(hostname, opts.allowHosts)) return
  if (hostAllowed(ip, opts.allowHosts)) return
  throw new Error(`模型地址解析到内网地址 ${ip}，未在允许列表中`)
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
  if (BLOCKED_HOSTS.has(u.hostname.toLowerCase())) {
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
  classifyIp, assertResolvedIpAllowed, hostAllowed,
  ALLOWED_PROTOCOLS, BLOCKED_HOSTS, MAX_REDIRECTS,
}
