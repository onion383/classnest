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

// V11.2-15：原「接线」用例 read account.js 后 indexOf 切片 + 正则钉 tryAcquire/409/release，
// 路由声明顺序或缩进一变就假红，而 409 分支漏接但文本仍在时假绿。改为真挂 export-zip：
// 用**真互斥锁**先占住，再发真 HTTP 请求，断言回 409 + 锁仍被占用（路由不误放别人的锁）；
// 再放开锁发一次，断言不再是 409 —— 判据对锁的真实状态敏感，不是恒真的文本匹配。
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

function loadAccountRouterForMutex() {
  const authMw = () => (req, _res, next) => {
    req.user = { username: 'teacher', userId: 1, dbSlug: '@a', sid: 's' }
    next()
  }
  const dbm = new Proxy({
    listClasses: () => [],
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })
  const userStore = { findById: () => ({ id: 1, username: 'teacher', password: '' }) }
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]account\.js$/.test(parent.filename || '')) {
      if (req === '../middleware/auth') return { auth: authMw, SECRET: 's', TOKEN_COOKIE_MAX_AGE: 1, signMediaToken: () => '' }
      if (req === '../dbManager/dbManager') return dbm
      if (req === '../services/userStore') return userStore
    }
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve(abs('student-backend/routes/account.js'))
  delete require.cache[file]
  try { return require(abs('student-backend/routes/account.js')) } finally { Module._load = orig }
}

test('V11.2-15 真挂：锁被占时 export-zip 回 409，且路由不误放别人的锁', async () => {
  const fx = createBackendDb({ label: 'backup-mutex-wiring' })
  try {
    await fx.mount('/api/account', loadAccountRouterForMutex())
    // 真互斥锁先占住 export（模拟另一个导出正在跑）
    const hold = mutex.tryAcquire('export', 'teacher')
    // @pin student-backend/routes/account.js#backupMutex
    assert.equal(hold.ok, true, '前置：锁必须真的被占住')
    try {
      const r = await fx.call('POST', '/export-zip', {})
      assert.equal(r.status, 409, `锁被占必须回 409（实得 ${r.status}: ${r.text}）`)
      assert.equal(r.json.code, 'BACKUP_BUSY')
      assert.equal(mutex.busyInfo().kind, 'export', '409 分支不能误释放别人的锁')
    } finally { hold.release() }
  } finally { fx.close() }
})

test('V11.2-15 变异反证：锁空闲时 export-zip 不再回 409（判据对锁状态敏感）', async () => {
  const fx = createBackendDb({ label: 'backup-mutex-wiring-neg' })
  try {
    await fx.mount('/api/account', loadAccountRouterForMutex())
    mutex.reset()
    const r = await fx.call('POST', '/export-zip', {})
    assert.notEqual(r.status, 409, '锁空闲时不该回 409 —— 否则上一条是恒真判据')
  } finally { fx.close(); mutex.reset() }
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
