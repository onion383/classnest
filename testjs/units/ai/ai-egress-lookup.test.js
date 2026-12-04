// =========================================================================
// AI 出站连接层：undici DNS lookup 回调契约（fetch failed 真凶）
//
// 现象：用户在「新建模型」里填好 DeepSeek 地址 + Key，点确定报「连接失败: fetch failed」。
// 根因不在 DeepSeek 地址，而在 makeDispatcher 的 connect.lookup：
//   undici 一律以 { all: true } 调进来，Node 约定此时回调必须回地址数组；
//   原实现无条件回 (address, family) 单个值 → net 拿到字符串当数组 →
//   ERR_INVALID_IP_ADDRESS → fetch 抛 TypeError，UI 只剩一句 fetch failed。
//
// 为什么老测试全绿：ai-egress.test.js 里每次 guardedFetch 都注入了 MockAgent
// dispatcher，正好跳过 makeDispatcher —— 纯函数/假 dispatcher 测不到连接层。
// 这里用本地 HTTP server 真跑一次，并配变异反证与安全反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const dns = require('node:dns')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')
const EP = require('../../../student-backend/services/aiEndpoint')

const REL = 'student-backend/services/aiEndpoint.js'

async function withLocalServer(run) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return await run(`http://localhost:${server.address().port}/x`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('makeDispatcher：undici all:true 回调回数组，真请求能到达 HTTP 层', async () => {
  await withLocalServer(async (url) => {
    // localhost 会走 dns.lookup（IP 字面量不会），正好覆盖修复点；
    // 回环地址在白名单里，连接层校验放行。
    const r = await EP.guardedFetch(url, {}, { allowHosts: ['localhost'] })
    assert.equal(r.status, 200)
    assert.equal(await r.text(), 'ok')
  })
})

test('变异反证：去掉 all:true 的数组回传，同一请求必须 fetch failed', async () => {
  // @pin student-backend/services/aiEndpoint.js#*
  const Broken = loadMutated(REL, (src) => src.replace(
    '          if (options && options.all) return cb(null, addrs)\n', ''
  ))
  await withLocalServer(async (url) => {
    await assert.rejects(
      Broken.guardedFetch(url, {}, { allowHosts: ['localhost'] }),
      (err) => {
        assert.match(err.message, /fetch failed/)
        assert.match(String(err.cause && (err.cause.code || err.cause.message)), /ERR_INVALID_IP_ADDRESS/)
        return true
      },
      '删掉数组回传后判据仍绿 = 这个守卫是假绿'
    )
  })
})

test('安全反证：回整组地址前仍逐个校验，组内混入私网 IP 必须拒', async () => {
  const orig = dns.lookup
  // 第一个地址合法、第二个是私网：只校验第一个的写法会漏掉后一个。
  dns.lookup = (hostname, options, cb) => {
    if (hostname !== 'evil.test') return orig(hostname, options, cb)
    const list = [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.7', family: 4 }]
    const reply = () => options && options.all
      ? cb(null, list, undefined)
      : cb(null, list[0].address, 4)
    process.nextTick(reply)
  }
  try {
    await assert.rejects(
      EP.guardedFetch('http://evil.test/v1/chat', {}, { allowHosts: [] }),
      (err) => {
        const msg = String((err.cause && err.cause.message) || err.message)
        assert.match(msg, /内网/)
        return true
      },
      '组内私网地址没被拦 = 修 DNS 回调时把 rebinding 防护改坏了'
    )
  } finally {
    dns.lookup = orig
  }
})
