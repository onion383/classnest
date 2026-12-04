// =========================================================================
// error-leak.test.js —— 5xx 不回传内部细节（v8 审查 N3-09 · RC-ERROR-LEAK）
//
// 判据：全局 errorHandler 必须分层——4xx 保留业务文案，5xx 只回通用文案，
// 原始 message（SQL / 路径 / 模块名）只进本地日志；需要例外时显式 err.expose。
// N1-31：从读 app.js 内联源码正则改为真跑 services/errorResponse.js 的函数，
//   并断言 app.js 确实装的是这个函数（避免测试过了但生产没接）。
// 变异反证：把函数改回 `error: err.message` 一行直出 → 行为用例必须红。
// =========================================================================
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')

const { errorResponse } = require(abs('student-backend/services/errorResponse.js'))

function run(err, opts = {}) {
  const calls = []
  const res = {
    headersSent: !!opts.headersSent,
    status(code) { calls.push(['status', code]); return this },
    json(body) { calls.push(['json', body]); return this },
  }
  let nextErr
  const orig = console.error
  const logs = []
  console.error = (...args) => logs.push(args)
  try { errorResponse(err, { method: 'GET', originalUrl: '/api/x' }, res, (e) => { nextErr = e }) }
  finally { console.error = orig }
  return { calls, logs, nextErr }
}

test('行为：4xx 保留业务 message，5xx 只回通用文案，err.expose 显式例外', () => {
  const badRequest = run(Object.assign(new Error('班级库不存在'), { status: 404 }))
  assert.deepEqual(badRequest.calls, [['status', 404], ['json', { error: '班级库不存在' }]],
    '4xx 必须原样返回业务可读文案')

  // 原始 SQL / 路径细节不能出现在 5xx 响应体里
  const internal = run(new Error('SELECT * FROM users WHERE pwd = "secret"'))
  assert.deepEqual(internal.calls,
    [['status', 500], ['json', { error: '服务器内部错误，请查看日志后重试' }]],
    '5xx 不能把原始 message 回给客户端')
  assert.ok(internal.logs.some(args => args[0] === '[express-error]' && String(args[args.length - 1]).includes('secret')),
    '原始现场必须留在服务端日志')

  const exposed = run(Object.assign(new Error('可读原因'), { expose: true }))
  assert.deepEqual(exposed.calls, [['status', 500], ['json', { error: '可读原因' }]],
    '显式 expose 的 5xx 才回原始原因')
})

test('行为：响应头已发出时交回 Express，不再硬写状态码', () => {
  const r = run(new Error('boom'), { headersSent: true })
  assert.deepEqual(r.calls, [], 'headersSent 后不能改状态码')
  assert.equal(r.nextErr.message, 'boom', '原始错误交回 next')
})

test('接线：app.js 装的是 errorResponse，不是内联副本', () => {
  const src = read('student-backend/app.js')
  assert.match(src, /require\(['"]\.\/services\/errorResponse['"]\)/, // @pin student-backend/services/errorResponse.js#errorResponse
    'app.js 必须 require errorResponse 服务')
  assert.match(src, /app\.use\(errorResponse\)/, // @pin student-backend/services/errorResponse.js#errorResponse
    '全局错误处理必须挂抽出的函数')
})

test('V10-K01-01：路由 5xx 一律走 sendError，err.message 不进响应体', () => {
  const { sendError } = require(abs('student-backend/utils/sendError.js'))
  const calls = []
  const res = {
    status(code) { calls.push(['status', code]); return this },
    json(body) { calls.push(['json', body]); return this },
  }
  const orig = console.error
  console.error = () => {}
  try {
    sendError(res, new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.username at C:////data////index.db'))
  } finally { console.error = orig }
  const body = JSON.stringify(calls)
  // @pin student-backend/utils/sendError.js#sendError
  assert.doesNotMatch(body, /SQLITE_|UNIQUE|users\.username|index\.db/, '原生异常细节不能进响应体')
  assert.deepEqual(calls, [['status', 500], ['json', { error: '服务器内部错误，请查看日志后重试' }]])

  // 接线：account.js 的 5xx catch 必须经 sendError，不能自己拼 err.message
  const account = read('student-backend/routes/account.js')
  assert.match(account, /require\(['"]\.\.\/utils\/sendError['"]\)/, 'account.js 未引入 sendError')
  assert.ok((account.match(/sendError\(res, /g) || []).length >= 7,
    'account.js 的 5xx catch 应统一走 sendError')
  assert.doesNotMatch(account, /status\(500\)\.json\(\{ error: [^}]*err\.message/,
    '不能再有直接拼 err.message 的 500 响应')
})

test('V10-K03-02：动态 status 的 catch 收口到 sendError（4xx 业务文案仍保留）', () => {
  for (const rel of [
    'student-backend/routes/groupManage.js',
    'student-backend/routes/seats.js',
    'student-backend/routes/leaves.js',
    'student-backend/routes/dataExport.js',
  ]) {
    const src = read(rel)
    // @pin student-backend/utils/sendError.js#sendError
    assert.match(src, /require\(['"]\.\.\/utils\/sendError['"]\)/, `${rel} 未引入 sendError`)
    // @pin student-backend/utils/sendError.js#sendError
    assert.ok((src.match(/sendError\(res, err, req\)/g) || []).length >= 1,
      `${rel} 的动态 catch 未走 sendError`)
  }
  // 动态 status 直出 err.message 的形态必须清零（SeatWriteError 带 status 的业务分支除外）
  const gm = read('student-backend/routes/groupManage.js')
  assert.doesNotMatch(gm, /res\.status\(\(err && err\.status\) \|\| 500\)\.json\(\{ error: err\.message \}\)/,
    '不能再有动态 status 直出 err.message')
})

// V11.2-16：原判据是数 groupManage 源码里 `sendError(res, err, req)` 出现 >=9 次 ——
// 新增一处 catch 忘了收口但总数仍达标就不红，且从没验证过真实错误出口。
// 改为真挂 groupManage 路由，stub 底层 addGroup 抛带 SQL 细节的原生异常，
// 真跑路由 catch → sendError，断言 5xx 响应体不含原生 message；再验业务 4xx 文案不被吞。
// 断言对象是真 HTTP 响应，不是源码调用次数。
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

function loadGroupRouterWithFault(faultyAddGroup) {
  // 每次都从全新 groupDim 取真实方法，避免上一条用例的 stub 留在 require.cache 里
  const dimPath = require.resolve(abs('student-backend/services/groupDim.js'))
  delete require.cache[dimPath]
  const realGroupDim = require(dimPath)
  const stubDim = Object.create(realGroupDim)
  if (faultyAddGroup) stubDim.addGroup = faultyAddGroup
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]groupManage\.js$/.test(parent.filename || '')) {
      if (req === '../services/groupDim') return stubDim
    }
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve(abs('student-backend/routes/groupManage.js'))
  delete require.cache[file]
  try { return require(abs('student-backend/routes/groupManage.js')) } finally { Module._load = orig }
}

test('V11.2-16 真挂：groupManage 写失败经 sendError 收口，5xx 不泄露原生 message', async () => {
  const fx = createBackendDb({ label: 'error-leak-group' })
  try {
    const router = loadGroupRouterWithFault(() => {
      throw new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed at C:////data////groups.db')
    })
    await fx.mount('/api/group-manage', router)
    const dim = await fx.call('POST', '/dimensions', { name: '错误收口维度', group_count: 0 })
    assert.equal(dim.status, 200, dim.text)
    // @pin student-backend/routes/groupManage.js#sendError
    const r = await fx.call('POST', '/dimensions/' + dim.json.id + '/groups', { name: '新组' })
    assert.equal(r.status, 500, `写失败应回 500（实得 ${r.status}: ${r.text}）`)
    // @pin student-backend/routes/groupManage.js#sendError
    assert.doesNotMatch(r.text, /SQLITE_|UNIQUE|groups\.db|注入故障/i, '原生异常细节不能进响应体')
    // @pin student-backend/routes/groupManage.js#sendError
    assert.match(r.json.error, /内部错误|重试/, '5xx 必须是通用兜底文案')
  } finally { fx.close() }
})

test('V11.2-16 变异反证：业务异常（超长组名）是 4xx 业务文案，不混进 500 兜底', async () => {
  const fx = createBackendDb({ label: 'error-leak-group-4xx' })
  try {
    // 同样走 loader（传真实 addGroup），避免第 6 条 stub 污染 require.cache
    const router = loadGroupRouterWithFault(null)
    await fx.mount('/api/group-manage', router)
    const dim = await fx.call('POST', '/dimensions', { name: '文案维度', group_count: 0 })
    assert.equal(dim.status, 200, dim.text)
    const r = await fx.call('POST', '/dimensions/' + dim.json.id + '/groups', { name: 'x'.repeat(51) })
    assert.equal(r.status, 400, '超长组名是业务 4xx')
    // @pin student-backend/routes/groupManage.js#strictShortName
    assert.match(r.json.error, /50/, '4xx 保留可读业务文案')
    // @pin student-backend/routes/groupManage.js#sendError
    assert.doesNotMatch(r.text, /内部错误/, '4xx 不该走 500 兜底（判据能区分两类出口）')
  } finally { fx.close() }
})
