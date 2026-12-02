// =========================================================================
// key-pair-prewarm.test.js —— 握手临时密钥对「预生成 + 用后补齐」回归
// 运行：node testjs/run-units.js --only=key-pair-prewarm
//
// 背景：P-256 generateKey 打包版实测 22~37ms，原先落在首屏首个请求的 ensureSession
// 里；改由 main.js 挂载前 prewarmKeyPair() 先备一把，握手时 takeKeyPair() 取用。
// 2026-11-14 修掉一个半拉子实现：takeKeyPair 里补的下一把「只发起、没写回槽位」，
// 于是只有首次握手吃到预生成，换号 / 重连又退回现生成，还白算一把没人用的密钥。
//
// 判据分两层：
//   ① **真跑**槽位逻辑（utils/keyPairSlot.js，Node 自带 webcrypto）：连取两把必须是
//      两把不同的密钥、用掉后槽位里始终有下一把在补、失败只清自己那一把。
//      这是 v11 · I-04 的修复点：原来这里是在 secureChannel.js 源码上正则匹配
//      `keyPairSlot = startKeyPair()`，补钥不写回、两把密钥相同但写法不变时照样绿。
//   ② 接线旁证（源码形态）：入口在挂载前、只在有登录态时预热，ensureSession 走
//      取钥而不是现生成 —— 这层只保证「谁在哪调用」，行为已由 ① 覆盖。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const SC = abs('student-frontend/src/composables/secureChannel.js')
const MAIN = abs('student-frontend/src/main.js')
const SLOT = pathToFileURL(path.join(abs('student-frontend'), 'src/utils/keyPairSlot.js')).href

const loadSlot = () => import(SLOT)

// 真生成一把 P-256 临时密钥对（与产品代码同一组参数）
const genRealKey = () => crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])

// 导出的公钥十六进制：两把「不同的密钥」最终要落成可比较的字节
async function pubHex(pair) {
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
  return Buffer.from(raw).toString('hex')
}

test('真跑：预热后连取两把，是两把不同的密钥（前向保密）', async () => {
  const { createKeyPairSlot } = await loadSlot()
  const slot = createKeyPairSlot(genRealKey)

  const warmed = await slot.prewarm()
  const first = await slot.take()
  assert.equal(first, warmed, '取到的必须是预热好的那一把')

  const second = await slot.take()
  assert.notEqual(second, first, '第二次握手不许复用同一把密钥')
  assert.notEqual(await pubHex(second), await pubHex(first), '两把密钥的公钥必须真的不同')
  assert.ok(slot.peek(), '取用后槽位里必须已经有下一把在补（否则第二次退回现生成）')
})

test('真跑：取用时补的那把真的写进了槽位，下次取到的就是它', async () => {
  const { createKeyPairSlot } = await loadSlot()
  const slot = createKeyPairSlot(genRealKey)
  await slot.prewarm()

  const taken = await slot.take()
  const pending = slot.peek()
  assert.ok(pending && pending !== taken, '槽位必须是新发起的那一把，而不是取走那把的引用')
  assert.equal(await pending, await slot.take(), '下次取到的就是这把补好的')
})

test('真跑：空槽直接取也能现生成（兜底路径）', async () => {
  const { createKeyPairSlot } = await loadSlot()
  const slot = createKeyPairSlot(genRealKey)
  assert.equal(slot.peek(), null, '初始槽位应为空')
  const pair = await slot.take()
  assert.ok(pair && pair.publicKey, '空槽时要自己生成一把')
  assert.ok(slot.peek(), '取用后仍要补下一把')
})

test('真跑：生成失败时清空槽位，下次重新生成（不复用已 reject 的 promise）', async () => {
  const { createKeyPairSlot } = await loadSlot()
  let calls = 0
  const slot = createKeyPairSlot(() => {
    calls++
    return calls === 1 ? Promise.reject(new Error('boom')) : genRealKey()
  })
  await assert.rejects(() => slot.prewarm(), /boom/, '失败要真的冒出来')
  // 失败清理挂在微任务里，等一拍
  await new Promise((r) => setImmediate(r))
  assert.equal(slot.peek(), null, '失败后槽位必须清空，否则下次复用一个坏 promise')
  const pair = await slot.take()
  // 失败那次 1 + 这次取用现成生成 1 + 取用后补下一把 1
  assert.equal(calls, 3, '失败后必须重新生成，且取用照常补位')
  assert.ok(pair.publicKey, '重新生成的那把可用')
})

test('真跑：失败清理按引用比对，别把别人在途补的那把清掉', async () => {
  const { createKeyPairSlot } = await loadSlot()
  const deferred = []
  const slot = createKeyPairSlot(() => {
    let resolve, reject
    const p = new Promise((res, rej) => { resolve = res; reject = rej })
    deferred.push({ p, resolve, reject })
    return p
  })

  const taken = slot.take()      // 取走 deferred[0]
  const refilled = slot.peek()   // 槽位换成 deferred[1]
  assert.equal(deferred.length, 2, '取用时应同时发起补钥')
  assert.equal(refilled, deferred[1].p)

  deferred[0].reject(new Error('取走的那把失败了'))
  await taken.catch(() => {})
  await new Promise((r) => setImmediate(r))

  assert.equal(slot.peek(), refilled, '清的是自己那一把：补的那把必须留在槽位里')
})

test('真跑：prewarm 幂等（重复调用不白算一把）', async () => {
  const { createKeyPairSlot } = await loadSlot()
  let calls = 0
  const slot = createKeyPairSlot(() => { calls++; return genRealKey() })
  const a = slot.prewarm()
  const b = slot.prewarm()
  assert.equal(a, b, '重复预热必须返回同一个 promise')
  await a
  assert.equal(calls, 1, '只生成一次')
})

// ---------------- ② 接线旁证（源码形态）----------------

// 只剥整行 // 注释：不剥的话，把调用注释掉之后，注释文字仍会被判据当成真接线，
// 变异反证实测假绿过一次。绝不用块注释正则（源码里有 url("image/*") 一类的属性值）。
const codeOnly = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line)).join('\n')

test('接线：挂载前、有登录态才预热，ensureSession 走取钥而不是现生成', () => {
  const main = codeOnly(MAIN)
  // @pin student-frontend/src/main.js#prewarmKeyPair
  assert.match(main, /import\s+\{\s*prewarmKeyPair\s*\}\s+from\s+'\.\/composables\/secureChannel'/)
  const callAt = main.indexOf('prewarmKeyPair()')
  const mountAt = main.indexOf('const mountStart')
  assert.ok(callAt > 0 && mountAt > 0, '预热调用与挂载起点都必须存在')
  assert.ok(callAt < mountAt, '预热必须在 Vue 挂载之前发起，否则赶不上首个握手')
  // @pin student-frontend/src/main.js#prewarmKeyPair
  assert.match(main, /if \(getToken\(\)\) prewarmKeyPair\(\)/, '未登录（登录页）不预热')

  const src = fs.readFileSync(SC, 'utf8')
  const es = src.slice(src.indexOf('async function ensureSession()'), src.indexOf('async function requestHandshake'))
  assert.ok(es.length > 0, '找不到 ensureSession 函数体')
  // @pin student-frontend/src/composables/secureChannel.js#ensureSession
  assert.match(es, /Promise\.all\(\[[\s\S]{0,400}?waitForBackendReady\([\s\S]{0,400}?takeKeyPair\(\)/, '取钥仍与后端就绪等待并行')
  // @pin student-frontend/src/composables/secureChannel.js#ensureSession
  assert.ok(!/subtle\.generateKey\(/.test(es), 'ensureSession 不许再直接 generateKey（那就白预热了）')
})
