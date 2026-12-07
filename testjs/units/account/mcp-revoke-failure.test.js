// =========================================================================
// mcp-revoke-failure.test.js —— V12-01：MCP 令牌吊销失败不再静默
//
// 缺陷：credentialChange.revokeAccountSessions 里 revokeBySlug 的空 catch 把
// 「core 索引写失败」吞掉，改密后旧 token 仍可访问 /mcp，用户却以为全部失效。
// 注意因果链：mcpTokenStore 内部对库行删除已有 best-effort 兜底，鉴权认的是
// core 索引里的 revoked_at —— 真正会让旧 token 续命的是 core 文件写失败。
//
// 判据：抽 revokeAccountSessions 函数体真跑（注入 sessions / require / console），
// 断言失败时留日志 + 收集 slug、成功时不收集；再对「摘日志」「摘收集」做变异反证。
// 接线守卫单独扫五条凭证变更响应，防止只改底座、路由没接。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert')
const { read } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const CRED = 'student-backend/services/credentialChange.js'
const ACCOUNT = 'student-backend/routes/account.js'
const AUTH = 'student-backend/routes/auth.js'

// 真跑：把被测函数体原样编译，依赖全部注入，不改产品代码。
function compileRevoke(source) {
  const body = extractFunctionInner(source, 'revokeAccountSessions')
  return new Function('sessions', 'require', 'console',
    `return function revokeAccountSessions(userId, dbSlug, mcpFailures) {\n${body}\n}`)
}

function runRevoke(source, { throws }) {
  const logs = []
  const failures = []
  const sessions = { revokeAllByUser: () => 2 }
  const requireStub = () => ({ revokeBySlug: () => { if (throws) throw new Error('EACCES: permission denied') } })
  const consoleStub = { error: (...args) => logs.push(args) }
  const revoked = compileRevoke(source)(sessions, requireStub, consoleStub)(7, ['@aclass0000001', '@bclass0000002'], failures)
  return { revoked, failures, logs }
}

test('V12-01 行为：MCP 吊销失败留日志并收集受影响 slug，成功时静默', () => {
  const source = read(CRED)

  const bad = runRevoke(source, { throws: true })
  assert.strictEqual(bad.revoked, 4, '会话吊销不能因为令牌文件写失败而中断')
  assert.deepStrictEqual(bad.failures, ['@aclass0000001', '@bclass0000002'])
  assert.strictEqual(bad.logs.length, 2, '每个失败的班都要留一条日志')
  assert.match(bad.logs[0][0], /MCP token 吊销失败/)
  assert.strictEqual(bad.logs[0][1].slug, '@aclass0000001')
  assert.match(String(bad.logs[0][1].err), /EACCES/, '原始错误必须进服务端日志')

  const good = runRevoke(source, { throws: false })
  assert.deepStrictEqual(good.failures, [], '成功时不能往 partial 里塞东西')
  assert.strictEqual(good.logs.length, 0, '成功时不能打错误日志')
})

test('V12-01 变异反证：摘掉日志或摘掉收集，真跑必须变样', () => {
  const source = read(CRED)
  const noLogSrc = source.replace(/^\s*console\.error\('\[credentialChange\].*$/m, '')
  assert.notStrictEqual(noLogSrc, source, '变异没命中，反证是假绿')
  const noLog = runRevoke(noLogSrc, { throws: true })
  assert.strictEqual(noLog.logs.length, 0, '摘掉日志后还能看到日志 = 断言没真跑')
  assert.deepStrictEqual(noLog.failures, ['@aclass0000001', '@bclass0000002'], '摘日志不能顺带破坏收集')

  const noCollectSrc = source.replace(/if \(Array\.isArray\(mcpFailures\)\) mcpFailures\.push\(s\);/, '')
  assert.notStrictEqual(noCollectSrc, source, '变异没命中，反证是假绿')
  const noCollect = runRevoke(noCollectSrc, { throws: true })
  assert.deepStrictEqual(noCollect.failures, [], '摘掉收集后仍收集到 = 断言没真跑')
  assert.strictEqual(noCollect.logs.length, 2, '摘收集不能顺带破坏日志')
})

test('V12-01 响应口径：只回固定文案与 slug，不泄露原始错误', () => {
  const source = read(CRED)
  const warn = new Function(`return function mcpRevokeWarning(failures) {\n${extractFunctionInner(source, 'mcpRevokeWarning')}\n}`)()
  assert.deepStrictEqual(warn([]), {})
  assert.deepStrictEqual(warn(null), {})
  const partial = warn(['@aclass0000001'])
  assert.deepStrictEqual(partial.mcpRevokeFailures, ['@aclass0000001'])
  assert.match(partial.warning, /手动清理/)
  assert.ok(!JSON.stringify(partial).includes('EACCES'), '原始 err.message 只能进日志，不能回前端')
})

test('V12-01 接线守卫：六条凭证变更响应都传收集器、带 partial，文案与权威口径一致', () => {
  // @pin student-backend/services/credentialChange.js#mcpRevokeWarning
  const cred = read(CRED)
  const authority = new Function(`return function mcpRevokeWarning(failures) {\n${extractFunctionInner(cred, 'mcpRevokeWarning')}\n}`)()
  const official = authority(['@aclass0000001']).warning

  const account = read(ACCOUNT)
  assert.ok(/rotateAccountSessions\(u\.userId, accountSlugsForRevoke\(u\), mcpFailures\)/.test(account),
    '改密/切等级：必须把收集器传进动作层')
  assert.ok(/revokeAccountSessions\(u\.userId, slugs, mcpFailures\)/.test(account),
    '删账号：必须把收集器传进动作层')

  const auth = read(AUTH)
  assert.strictEqual((auth.match(/revokeAccountSessions\([^\n]*mcpFailures\)/g) || []).length, 2,
    '恢复词重置两条分支都要传收集器')

  // 路由刻意不新增依赖（既有测试把 handler 切片后 eval，注入面固定），warning 对象内联。
  // 用权威文案反查内联值，两处一旦分叉这条必红。
  const inline = (src, count, label) => {
    assert.strictEqual((src.match(/\.\.\.\(mcpFailures\.length \? \{ warning: '[^']+', mcpRevokeFailures: mcpFailures \} : \{\}\)/g) || []).length,
      count, `${label} 的 partial 响应数量不对`)
    // @pin student-backend/services/credentialChange.js#mcpRevokeWarning
    assert.ok(src.includes(`warning: '${official}'`), `${label} 的警告文案与 credentialChange 权威口径不一致`)
  }
  inline(account, 4, 'account.js（改密两条分支 + 删号 + 切换安全等级）')
  inline(auth, 2, 'auth.js（恢复词重置两条分支）')

  // 变异：摘掉任一处参数，守卫必须红
  const broken = account.replace('revokeAccountSessions(u.userId, slugs, mcpFailures)', 'revokeAccountSessions(u.userId, slugs)')
  assert.ok(!/revokeAccountSessions\(u\.userId, slugs, mcpFailures\)/.test(broken), '变异样本必须真的去掉了参数')
})
