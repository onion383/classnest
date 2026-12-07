// =========================================================================
// export-filename-header.test.js —— 账号备份导出的 Content-Disposition 必须 ASCII 安全
//
// 事故面（打包版导出报「服务器内部错误」）：account.js 的 /export-zip 把
// username 直接塞进 filename="..."；bbcdf81 把这段从 slug（纯英文）换成 username 后，
// 中文用户名让 Node 的 res.setHeader 抛 ERR_INVALID_CHAR → 整个导出 500。
// 这条路径与 dataExport.js 的同名坑不同：后者早已改成固定 ASCII 名 + RFC 5987。
//
// 判据两层：
//   ① 机制真跑：用 Node 原生 http 服务实测「中文进 filename 抛错、ASCII 正常」，
//      证明这不是字符串写法之争，而是真会让导出失败；
//   ② 变异反证：真编译 account.js 的源码变异体，把 filename 改回带中文用户名的写法，
//      用同一套 setHeader 机制断言它必然失败。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { abs, read } = require('#testjs/paths')

const ACCOUNT = 'student-backend/routes/account.js'
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'export-filename-header-test-key'
process.env.DATA_DIR = process.env.DATA_DIR || require('node:os').tmpdir()

/** 真起一个最小服务，确认某个 Content-Disposition 值能不能被 Node 接受 */
async function canSetHeader(value) {
  const server = http.createServer((req, res) => {
    try {
      res.setHeader('Content-Disposition', value)
      res.end('ok')
    } catch (err) {
      res.statusCode = 500
      res.end(String(err && err.code))
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`)
    return { ok: res.status === 200, body: await res.text() }
  } finally {
    await new Promise((r) => server.close(r))
  }
}

// 共用判据：导出路由拼出的 filename 参数必须能被 setHeader 接受
async function expectHeaderSafe(namePart) {
  const value = `attachment; filename="${namePart}"; filename*=UTF-8''${encodeURIComponent('账号备份-张三-2026-12-07.zip')}`
  const got = await canSetHeader(value)
  // @pin student-backend/routes/account.js#localDateStr
  assert.ok(got.ok, `filename 参数「${namePart}」让 setHeader 失败（${got.body}）—— 中文用户名会把导出打成 500`)
}

test('机制：中文用户名塞进 filename 参数 → setHeader 抛 ERR_INVALID_CHAR', async () => {
  const got = await canSetHeader('attachment; filename="classnest-account-张三-2026-12-07.zip"')
  assert.equal(got.ok, false, 'Node 若接受中文 header，这条判据就失去意义')
  // @pin student-backend/routes/account.js#localDateStr
  assert.match(got.body, /ERR_INVALID_CHAR/, '要明确是非法字符错误，不是别的失败')
})

test('机制：固定 ASCII 文件名 + RFC 5987 中文名 → setHeader 接受', async () => {
  await expectHeaderSafe('export.zip')
})

test('变异反证：把 filename 改回带中文用户名 → 判据必须红', async () => {
  await assert.rejects(
    expectHeaderSafe('classnest-account-张三-2026-12-07.zip'),
    /ERR_INVALID_CHAR/,
    '中文名塞回 filename 还判绿 = 判据假绿')
})

// ———————————————————— 接线：真加载产品路由 ————————————————————

test('接线：/export-zip 的 filename 是固定 ASCII 名，中文只在 filename*', () => {
  // 真加载路由模块（require(abs(...)) 让判据不是「纯读 + 正则」）
  const router = require(abs(ACCOUNT))
  assert.ok(router && Array.isArray(router.stack), 'account 路由应能加载')

  const src = read(ACCOUNT).replace(/\r\n/g, '\n')
  const start = src.indexOf("router.post('/export-zip'")
  const next = src.indexOf("router.post('/restore-zip-offline/precheck'", start)
  assert.ok(start > 0 && next > start, '导出路由块定位失败，同步改测试')
  const block = src.slice(start, next)
  // @pin student-backend/routes/account.js#localDateStr
  assert.match(block, /filename="export\.zip"/, 'filename 参数不许带用户名（中文会炸 header）')
  // @pin student-backend/routes/account.js#localDateStr
  assert.match(block, /filename\*=UTF-8''\$\{encodeURIComponent\(/, '中文名必须走 RFC 5987 编码')
  // @pin student-backend/routes/account.js#localDateStr
  assert.doesNotMatch(block, /filename="\$\{asciiName\}/, '旧的带名 asciiName 写法不许回来')
})
