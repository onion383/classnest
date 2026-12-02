// =========================================================================
// backup-mutex.test.js —— 导出 / 恢复互斥（V11-INCR-06 / INCR-13）
//
// 缺互斥的后果不是「慢」，是「包是拼起来的」：导出逐班 checkpoint + 逐班读文件，
// 两次导出交错就会产出「主库来自 A 次、WAL 来自 B 次」的组合；恢复正在 replaceDir
// 时导出在读同一个目录，读到半新半旧；两个恢复会互相 rename 对方的 .bak。
//
// 判据：真跑 tryAcquire/release（锁是纯内存状态机，没有 IO 可 mock），
// 断言「第二个人拿不到且知道谁在跑」「释放可重复调但不误删后来者的锁」，
// 再接一条路由接线断言（拿了锁却不回 409 等于没接）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { abs, read } = require('#testjs/paths')

const REL = 'student-backend/services/backupMutex.js'
const mutex = require(abs(REL))

test.afterEach(() => mutex.reset())

test('占锁期间第二个人拿不到，且能说出谁在跑', () => {
  const a = mutex.tryAcquire('export', '张三')
  assert.equal(a.ok, true, '第一个人应该拿到')
  const b = mutex.tryAcquire('export', '李四')
  assert.equal(b.ok, false, '第二个导出必须被拒 —— 否则两份快照时点交错')
  assert.match(b.reason, /导出备份/, '提示里要说清正在做什么')
  assert.match(b.reason, /张三/, '提示里要说清谁在跑')
  assert.equal(mutex.busyInfo().kind, 'export')
})

test('跨类型也互斥：导出期间不能恢复，恢复期间不能导出', () => {
  const a = mutex.tryAcquire('export', '张三')
  assert.equal(a.ok, true)
  const r = mutex.tryAcquire('restore', '')
  assert.equal(r.ok, false, '导出在读目录时恢复会把它换掉，必须拒绝')
  a.release()

  const r2 = mutex.tryAcquire('restore', '')
  assert.equal(r2.ok, true)
  const e2 = mutex.tryAcquire('export', '张三')
  assert.equal(e2.ok, false, '恢复正在换文件时导出会读到半新半旧，必须拒绝')
  r2.release()

  const e3 = mutex.tryAcquire('export', '张三')
  assert.equal(e3.ok, true, '两把都释放后应能正常拿到')
  e3.release()
})

test('释放幂等：重复释放不会把后来者的锁删掉', () => {
  const a = mutex.tryAcquire('export', '张三')
  a.release()
  a.release() // 路由里 res.on('close') 与 finally 可能都调
  const b = mutex.tryAcquire('export', '李四')
  assert.equal(b.ok, true)
  a.release() // 老令牌再释一次，不能影响 b
  assert.equal(mutex.busyInfo().kind, 'export', 'b 的锁必须还在')
  assert.equal(mutex.busyInfo().user, '李四')
  b.release()
  assert.equal(mutex.busyInfo(), null, 'b 释放后应空闲')
})

test('[变异反证] 摘掉「已有锁就拒绝」：第二个人也能拿到 → 判据必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const src = fs.readFileSync(abs(REL), 'utf8')
  const anchor = '  const busy = busyInfo()\n  if (busy) {'
  // @pin student-backend/services/backupMutex.js#busyInfo
  assert.ok(src.includes(anchor), '互斥判断锚点变了，同步改变异')
  const mut = loadMutated(REL, (x) => x.replace(anchor, '  const busy = null\n  if (busy) {'))
  const a = mut.tryAcquire('export', '张三')
  assert.equal(a.ok, true)
  const b = mut.tryAcquire('export', '李四')
  assert.equal(b.ok, true, '变异体让两个导出同时跑（正是这条要挡的行为）')
  mut.reset()
})

test('接线：导出与离线恢复路由都先拿锁、拿不到回 409', () => {
  const src = read('student-backend/routes/account.js').replace(/\r\n/g, '\n')
  for (const [route, kind] of [["router.post('/export-zip'", 'export'], ["router.post('/restore-zip-offline'", 'restore']]) {
    const at = src.indexOf(route)
    assert.ok(at > 0, `缺少路由 ${route}`)
    const next = src.indexOf('router.post(', at + 10)
    const block = src.slice(at, next > at ? next : src.length)
    // @pin student-backend/routes/account.js#backupMutex
    assert.match(block, new RegExp(`backupMutex\\.tryAcquire\\('${kind}'`), `${route} 必须先拿 ${kind} 锁`)
    // @pin student-backend/routes/account.js#backupMutex
    assert.match(block, /if \(!lock\.ok\) return res\.status\(409\)/, `${route} 拿不到锁必须回 409`)
    // @pin student-backend/routes/account.js#backupMutex
    assert.match(block, /res\.on\('close', \(\) => lock\.release\(\)\)/, `${route} 必须在响应结束时释放锁`)
  }
})

// ---------------------------------------------------------------------------
// 恢复期间的写闸（INCR-06 的另一半：不只是「两个恢复互斥」，还有「恢复与业务写」）
// 真跑中间件，用假 req/res 收集 status/json —— 它不接受任何 IO，也不依赖 express。
// ---------------------------------------------------------------------------
const { restoreWriteGuard, RESTORE_PATHS } = require(abs('student-backend/services/restoreWriteGuard'))

function runGuard(method, pathname) {
  const out = { status: null, body: null, nexted: false }
  const res = {
    status(code) { out.status = code; return res },
    json(body) { out.body = body; return res },
  }
  restoreWriteGuard({ method, path: pathname }, res, () => { out.nexted = true })
  return out
}

test('恢复进行中：写请求被 503 挡住，读请求放行', () => {
  const lock = mutex.tryAcquire('restore', '')
  try {
    assert.equal(mutex.restoreInProgress(), true)
    const w = runGuard('POST', '/api/students')
    assert.equal(w.status, 503, '恢复期间写请求必须被拒 —— 否则会写进已被换掉的旧库')
    assert.equal(w.nexted, false)
    assert.equal(w.body.code, 'RESTORE_IN_PROGRESS')
    assert.equal(runGuard('GET', '/api/students').nexted, true, '读请求要放行，恢复完成前首页还得能读')
    assert.equal(runGuard('HEAD', '/api/students').nexted, true)
  } finally { lock.release() }
})

test('恢复进行中：恢复自身的两个入口不被自己挡住', () => {
  const lock = mutex.tryAcquire('restore', '')
  try {
    for (const p of RESTORE_PATHS) {
      // @pin student-backend/services/restoreWriteGuard.js#RESTORE_PATHS
      assert.equal(runGuard('POST', p).nexted, true, `${p} 必须放行，否则恢复把自己拦死`)
    }
  } finally { lock.release() }
})

test('空闲时写请求照常放行；导出占锁不挡写（导出只读）', () => {
  assert.equal(runGuard('POST', '/api/students').nexted, true)
  const exp = mutex.tryAcquire('export', '张三')
  try {
    assert.equal(mutex.restoreInProgress(), false)
    assert.equal(runGuard('POST', '/api/students').nexted, true, '导出只读，不该阻塞业务写')
  } finally { exp.release() }
})

test('[变异反证] 去掉「恢复进行中」判断：写请求照常放行 → 判据必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL2 = 'student-backend/services/restoreWriteGuard.js'
  const src = fs.readFileSync(abs(REL2), 'utf8')
  const anchor = 'if (!backupMutex.restoreInProgress()) return next()'
  // @pin student-backend/services/restoreWriteGuard.js#restoreWriteGuard
  assert.ok(src.includes(anchor), '写闸锚点变了，同步改变异')
  const mut = loadMutated(REL2, (x) => x.replace(anchor, 'return next()'))
  const lock = mutex.tryAcquire('restore', '')
  try {
    const out = { status: null, nexted: false }
    const res = { status(c) { out.status = c; return res }, json() { return res } }
    mut.restoreWriteGuard({ method: 'POST', path: '/api/students' }, res, () => { out.nexted = true })
    assert.equal(out.nexted, true, '变异体在恢复期间放行了写请求（正是这条要挡的行为）')
  } finally { lock.release() }
})
