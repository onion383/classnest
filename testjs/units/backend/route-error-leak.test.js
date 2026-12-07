// =========================================================================
// route-error-leak.test.js —— 路由 catch 不把内部错误回给前端（V12-09）
//
// /db-encryption 的 NDJSON done 帧原先直回 err.message，SQL / 路径 / 堆栈
// 都会泄漏给调用方。修法与 account.js 其它 catch 同一口径：userError 脱敏，
// 原始错误 console.error 只进日志。
//
// 判据把真实 catch 体从源码抽出来编译执行，注入假的 write/console/userError，
// 断言：done 帧不出现原始错误串、用的是脱敏文案、原始错误进了日志。
// 变异反证：把 catch 改回直回 err.message，守卫必须红。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')

const ACCOUNT = 'student-backend/routes/account.js'
const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8')

// 切出 /db-encryption handler 的 catch 体（从 catch (err) { 到匹配的 } finally）
function encryptionCatchBody(src) {
  const marker = "router.post('/db-encryption'"
  const start = src.indexOf(marker)
  assert.ok(start >= 0, '找不到 db-encryption handler')
  const tail = src.slice(start)
  const c = /\} catch \(err\) \{([\s\S]*?)\n  \} finally \{/.exec(tail)
  assert.ok(c, '找不到 db-encryption 的 catch 体')
  return c[1]
}

function runCatch(body, err) {
  const frames = []
  const logs = []
  const fakeUserError = (e, fallback) => {
    const msg = String((e && e.message) || '')
    // 与产品 userError 同口径：内部细节（SQL/路径/堆栈）一律换兜底
    return /no such table|SQLITE|EACCES|EPERM|C:\\|\/home\//i.test(msg) ? fallback : (msg || fallback)
  }
  const factory = new Function('err', 'slug', 'write', 'console', 'userError', body)
  factory(err, 'classA', (obj) => frames.push(obj), { error: (...a) => logs.push(a) }, fakeUserError)
  return { frames, logs }
}

function assertNoLeak(result, err) {
  const msg = result.frames.find((f) => f.type === 'done')?.message || ''
  assert.ok(!String(err.message).includes('') || !msg.includes(err.message),
    `done 帧泄漏了原始错误：${msg}`)
  assert.ok(result.logs.some((a) => a.includes(err)), '原始错误必须进日志')
}

test('V12-09 db-encryption 失败帧脱敏、原始错误只进日志', () => {
  const src = read(ACCOUNT)
  const err = new Error('SQLITE_BUSY: no such table: album_photos at C:\\data\\core')
  const r = runCatch(encryptionCatchBody(src), err)
  const done = r.frames.find((f) => f.type === 'done')
  assert.ok(done, '必须有 done 帧')
  assert.equal(done.ok, false)
  assert.ok(!done.message.includes('SQLITE_BUSY') && !done.message.includes('C:\\'),
    `done 帧不应含内部细节：${done.message}`)
  assert.ok(r.logs.some((a) => a.includes(err)), '原始错误必须 console.error 留现场')
})

test('V12-09 变异反证：改回直回 err.message，守卫必红', () => {
  const src = read(ACCOUNT)
  const broken = src.replace(
    "write({ type: 'done', ok: false, message: userError(err, '加密方式切换失败，详情见应用日志') });",
    "write({ type: 'done', ok: false, message: err.message || String(err) });"
  )
  assert.notEqual(broken, src, '变异锚点没命中')
  const err = new Error('SQLITE_BUSY: no such table: album_photos at C:\\data\\core')
  const r = runCatch(encryptionCatchBody(broken), err)
  assert.throws(() => assertNoLeak(r, err), /泄漏了原始错误/)
})
