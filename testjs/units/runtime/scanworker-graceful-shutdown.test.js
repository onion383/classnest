// =========================================================================
// scanworker-graceful-shutdown.test.js —— V9-K01-05 SIGTERM 等 worker 真退出
//
// 原缺陷：shutdown() 只发 IPC 消息就同步返回，SIGTERM 里 finish() 调完立刻
// process.exit(0) —— worker 根本没收到消息（还在管道里），父进程一走它就成了
// 孤儿继续扫库写库。修法：shutdown() 返回 Promise，等 worker exit 或 2s 兜底
// 强杀后才 resolve；SIGTERM 的 finish() await 它再退出。
//
// 手法：loadMutated 真编译 scanWorker.js + stub 全部依赖（fork 返回假 child），
// 真调 shutdown() 断言 Promise 的 settle 时序。变异去掉等待即红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const Module = require('node:module')
const { read } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const SCANWORKER = 'student-backend/scanWorker.js'
const APP = 'student-backend/app.js'

test('SIGTERM 的 finish 必须 await shutdown 后才 exit（V9-K01-05）', () => {
  const src = read(APP)
  const at = src.indexOf("process.on('SIGTERM'")
  assert.ok(at >= 0, '找不到 SIGTERM 钩子')
  const block = src.slice(at, at + 500)
  // @pin student-backend/app.js#installExitHooks
  assert.match(block, /const finish = async \(\) => \{/, 'finish 必须是 async 才能 await')
  assert.match(block, /await require\('\.\/scanWorker'\)\.shutdown\(\)/, '必须先等 shutdown 完成')
  const exitAt = block.indexOf('await require')
  const exitCall = block.indexOf('process.exit(0)')
  assert.ok(exitAt >= 0 && exitCall > exitAt, 'process.exit 必须在 await 之后')
  // exit 钩子里保持同步调用（exit 事件里不能 await），不能被误改成 async
  const exitHook = src.slice(src.indexOf("process.on('exit'"))
  assert.match(exitHook.slice(0, 300), /shutdown\(\);/,
    'exit 钩子的同步 best-effort shutdown 不能被改掉')
})

// 用假 child 真跑 scanWorker：stub fork 返回可控 EventEmitter，其余依赖给空实现。
function loadWithFakeChild(fakeChild) {
  const realLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (/child_process$/.test(request)) return { fork: () => fakeChild }
    if (/(^|\/)dbManager(\.js)?$/.test(request)) return {}
    if (/(^|\/)albumThumbs(\.js)?$/.test(request)) return {}
    if (/(^|\/)albumScan(\.js)?$/.test(request)) return {}
    if (/scanTaskKey/.test(request)) return { scanTaskKey: () => 'key' }
    return realLoad.call(this, request, parent, isMain)
  }
  try {
    // 真编译，加一行注释触发 transform（loadMutated 要求真改到源码）
    return loadMutated(SCANWORKER, (s) => s.replace(
      'function shutdown() {', '/* graceful */\nfunction shutdown() {'))
  } finally {
    Module._load = realLoad
  }
}

test('shutdown() 返回 Promise，worker 未发 exit 前不 settle（V9-K01-05）', async () => {
  const child = new EventEmitter()
  child.send = () => true
  child.kill = () => { child.emit('exit', null, 'SIGTERM') }
  const sw = loadWithFakeChild(child)
  // 触发 fork，让模块内的 child 指向假进程
  sw.dispatchScan({ slug: 's', albumId: 1, mode: 'all' })

  let settled = false
  const p = sw.shutdown().then(() => { settled = true })
  await new Promise((r) => setImmediate(r))
  assert.equal(settled, false, 'worker 还没 exit，shutdown 的 Promise 不该 resolve')

  child.emit('exit', 0, null)
  await p
  assert.equal(settled, true, 'worker exit 后必须 resolve')
})

test('无 worker 时 shutdown() 也要返回已 resolve 的 Promise（不卡退出）', async () => {
  // 不调 dispatchScan，模块内 child 为 null
  const sw = loadWithFakeChild(new EventEmitter())
  await sw.shutdown() // 不应 hang
})

test('变异反证：shutdown 改成同步返回后，时序判据必须红', async () => {
  const child = new EventEmitter()
  child.send = () => true
  child.kill = () => {}
  const realLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (/child_process$/.test(request)) return { fork: () => child }
    if (/(^|\/)dbManager(\.js)?$/.test(request)) return {}
    if (/(^|\/)albumThumbs(\.js)?$/.test(request)) return {}
    if (/(^|\/)albumScan(\.js)?$/.test(request)) return {}
    if (/scanTaskKey/.test(request)) return { scanTaskKey: () => 'key' }
    return realLoad.call(this, request, parent, isMain)
  }
  let mutated
  try {
    // 把「返回 done」换成「立刻 resolve」——模拟旧的同步返回语义
    mutated = loadMutated(SCANWORKER, (s) => s.replace('  return done;', '  return Promise.resolve();'))
  } finally {
    Module._load = realLoad
  }
  mutated.dispatchScan({ slug: 's', albumId: 1, mode: 'all' })
  let settled = false
  const p = mutated.shutdown().then(() => { settled = true })
  await new Promise((r) => setImmediate(r))
  assert.equal(settled, true, '变异后应立刻 resolve——若仍 false 则变异没生效，反证是假绿')
  await p
})
