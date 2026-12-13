// =========================================================================
// export-password.test.js —— X-04：导出密码强制独立 + 最低强度
//
// 判据锁三件事：① 有登录密码的账号不得回退到登录密码包裹库钥匙；
// ② 独立导出密码必须满足强度且不能与登录密码相同；③ 抽掉任一守卫后
// 弱口令 / 登录口令会被接受（变异反证）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert')
const { read, abs } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const ACCOUNT = 'student-backend/routes/account.js'
const src = () => read(ACCOUNT).replace(/\r\n/g, '\n')

// 强度规则已抽到 utils/exportPassword.js（前后端各一份镜像，由
// security/export-password-rule.test.js 逐样例锁一致）。这里直接 require 真实现，
// 不再从 account.js 里抽函数体 —— 规则搬走后再抽就是「抽不到 → 假绿」。
function loadStrength() {
  return require(abs('student-backend/utils/exportPassword.js')).exportPasswordError
}

function loadKeying(source, compare = async (pwd, hash) => pwd === hash) {
  const wrapped = []
  const dbManager = {
    exportBundle: () => ({ encrypted: true, key: 'KEY', filePath: '/x.db' }),
    newPrivacySalt: () => 'salt',
    SCRYPT_PARAMS: {},
    serializeScryptParams: () => 'params',
    wrapKeyByPrivacySecret: (key, pwd) => { wrapped.push(pwd); return `wrapped:${pwd}` },
  }
  const body = extractFunctionInner(source, 'resolveExportKeying')
  const run = new Function('dbManager', 'bcryptCompare', 'exportPasswordError',
    `return async function resolveExportKeying({ slug, user, password, encrypt, dbPassword }) {\n${body}\n};`)(
    dbManager, compare, loadStrength())
  return { run, wrapped }
}

const LOGIN = 'LoginPass123!'
const arg = (dbPassword) => ({ slug: 's', user: { password: LOGIN }, password: LOGIN, encrypt: '1', dbPassword })

test('① 强度：至少 12 位，且必须同时含字母/数字/特殊符号', () => {
  const check = loadStrength()
  assert.equal(check('Abc1!xyzabcd'), null, '12 位含字母/数字/符号应放行')
  assert.equal(check('中文密码中文Abc12!'), null, '中文算特殊符号，配字母数字可放行')
  assert.match(check(''), /请设置独立导出密码/)
  assert.match(check('Abcdef1!'), /至少 12 位/, '8 位即使四类字符也必须拒（短口令通道已取消）')
  assert.match(check('abcdefghijkl'), /字母、数字和特殊符号/, '12 位纯字母必须拒')
  assert.match(check('abc123456789'), /字母、数字和特殊符号/, '12 位缺特殊符号必须拒')
})

test('② 有登录密码账号：不传导出密码 / 弱口令 / 与登录密码相同一律拒', async () => {
  const { run, wrapped } = loadKeying(src())
  assert.match((await run(arg(''))).error, /请设置独立导出密码/, '不得回退到登录密码')
  assert.match((await run(arg('bad'))).error, /至少 12 位/, '弱口令被拒')
  assert.match((await run(arg(LOGIN))).error, /不能与登录密码相同/)
  assert.deepEqual(wrapped, [], '三条拒绝路径都不该包裹库钥匙')
})

test('③ 独立密码通过校验：用它包裹库钥匙，不复用登录密码', async () => {
  const { run, wrapped } = loadKeying(src())
  const out = await run(arg('独立口令ABC1234!'))
  assert.equal(out.error, undefined)
  assert.equal(out.wantEncrypt, true)
  assert.equal(out.keyFields.wrappedByPassword, 'wrapped:独立口令ABC1234!')
  assert.deepEqual(wrapped, ['独立口令ABC1234!'])
})

test('④ 无登录密码账号同样必须单独设置导出密码', async () => {
  const { run, wrapped } = loadKeying(src())
  const base = { slug: 's', user: { password: '' }, password: '', encrypt: '1' }
  assert.match((await run({ ...base, dbPassword: '' })).error, /请设置独立导出密码/)
  const out = await run({ ...base, dbPassword: '独立口令ABC1234!' })
  assert.equal(out.error, undefined)
  assert.deepEqual(wrapped, ['独立口令ABC1234!'])
})

test('[变异反证] 摘掉强度守卫：弱口令会被用来包裹库钥匙', async () => {
  const original = src()
  const mutant = original.replace(
    '    const pwdErr = exportPasswordError(dbPassword);\n    if (pwdErr) return { error: pwdErr, status: 400 };\n', '')
  assert.notEqual(mutant, original, '变异没匹配到强度守卫，需同步改测试')
  const { run, wrapped } = loadKeying(mutant)
  await run(arg('bad'))
  assert.deepEqual(wrapped, ['bad'], '守卫摘掉后弱口令应被接受 —— 判据必须抓到')
})

test('[变异反证] 摘掉「不得与登录密码相同」：登录口令回头被复用', async () => {
  const original = src()
  const mutant = original.replace(
    '    if (hasPassword && await bcryptCompare(dbPassword, user.password)) {\n      return { error: \'导出密码不能与登录密码相同\', status: 400 };\n    }\n', '')
  assert.notEqual(mutant, original, '变异没匹配到独立性守卫，需同步改测试')
  const { run, wrapped } = loadKeying(mutant)
  await run(arg(LOGIN))
  assert.deepEqual(wrapped, [LOGIN], '守卫摘掉后登录口令应被接受 —— 判据必须抓到')
})


test('导出包不再携带 passwordHash：恢复与设密已合成一步', () => {
  const accountSrc = require('#testjs/paths').read('student-backend/routes/account.js').replace(/\r\n/g, '\n')
  const at = accountSrc.indexOf('    account: {')
  assert.ok(at > 0, '导出 meta.account 段变了，需同步改测试')
  const block = accountSrc.slice(at, accountSrc.indexOf('    classes: classMetas', at))
  assert.equal(block.includes('passwordHash:'), false, '包里不能再出现明文 hash')
  assert.match(block, /passwordHashOmitted: true/, '恢复侧靠这个标记确认是新包')
  assert.match(block, /level: securityLevelForBundle\(/,
    '包内必须带安全等级：明文/免密档恢复时不能再强制设新登录密码')
})

// 明文库没有库钥匙可包裹：勾选加密时改用独立口令把整个包加密。
// 强度 / 不得与登录密码相同的规则必须与加密库导出完全一致，不能在这里放宽。
function loadPackagePwd(source) {
  const start = source.indexOf('  // 明文库勾了加密')
  const end = source.indexOf('\n  const meta = {', start)
  assert.ok(start > 0 && end > start, '导出侧整包加密校验段变了，需同步改测试')
  const block = source.slice(start, end)
  const build = (code) => new Function(
    'allPlain', 'encrypt', 'dbPassword', 'user', 'res', 'exportPasswordError', 'bcryptCompare',
    `return async function(allPlain, encrypt, dbPassword, user, res, exportPasswordError, bcryptCompare){\n${code}\n return packagePwd };`)()
  return { block, build }
}

function packageRes() {
  const errors = []
  return { errors, res: { status: () => ({ json: (o) => { errors.push(o.error); return {} } }) } }
}

test('⑤ 明文库整包加密：复用同一套导出密码规则，弱口令/与登录密码相同都拒', async () => {
  const source = src()
  const { block, build } = loadPackagePwd(source)
  const check = loadStrength()
  const compare = async (pwd, hash) => pwd === hash
  const user = { password: LOGIN }
  const { errors, res } = packageRes()
  const run = build(block)

  await run(true, '1', 'bad', user, res, check, compare)
  assert.match(errors.at(-1) || '', /至少 12 位/, '弱口令要被拒')
  await run(true, '1', LOGIN, user, res, check, compare)
  assert.match(errors.at(-1) || '', /不能与登录密码相同/, '不能复用登录密码')
  assert.equal(await run(true, '1', '独立口令ABC1234!', user, res, check, compare), '独立口令ABC1234!',
    '合法口令用于整包加密')
  assert.equal(await run(false, '1', 'bad', user, res, check, compare), null, '加密库仍走 files.bin 分支')
  // 真输出必须走容器（而不是普通 zip），且容器头带档位供前端只读判断
  // @pin student-backend/routes/account.js#packagePwd
  assert.match(source, /createBundleContainer\(tmpZip, packagePwd, \{ username, level: meta\.account\.level \}\)/)
  // @pin student-backend/routes/account.js#packagePwd
  assert.match(source, /packageEncrypted: !!packagePwd/)
})

test('⑥ 设置页：明文库勾选加密也校验两遍并传独立导出密码', () => {
  const data = read('student-frontend/src/views/SettingsView/SettingsView.data.js').replace(/\r\n/g, '\n')
  const guard = 'if (ctx.exportEncrypt.value) {'
  assert.ok(data.includes(guard), '明文库不再被 dbEncrypted 挡在加密之外')
  assert.equal(data.includes('ctx.dbEncrypted.value && ctx.exportEncrypt.value'), false, '旧限制必须删掉')
  // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#exportDb
  assert.match(data, /if \(ctx\.exportEncrypt\.value && ctx\.exportDbPwd\.value\) body\.dbPassword/,
    '勾选加密就把导出密码带给后端')
  const mutant = data.replace(guard, 'if (ctx.dbEncrypted.value && ctx.exportEncrypt.value) {')
  assert.notEqual(mutant, data, '变异没匹配到设置页加密判据，需同步改测试')
  assert.equal(mutant.includes(guard), false, '变异后回到旧限制 —— 判据必须抓到')
  const vue = read('student-frontend/src/views/SettingsView/SettingsView.vue')
  assert.equal(vue.includes('当前数据库未加密，导出的备份包为明文'), false, '旧文案必须删掉')
})

// 第一步的预检：与恢复共用 receiveAndVerify，只验包/口令，不落盘、不签登录态。
test('⑦ 预检接口：只解包校验、清临时目录，不碰现有数据', () => {
  const s = src()
  const at = s.indexOf("router.post('/restore-zip-offline/precheck'")
  assert.ok(at > 0, '预检路由不在了，需同步改测试')
  const block = s.slice(at, s.indexOf("router.post('/restore-zip-offline'", at + 1))
  // @pin student-backend/routes/account.js#receiveAndVerify
  assert.match(block, /receiveAndVerify\(req\.file, req\.body\)/, '先解外层 zip 与容器')
  // 只解 zip 不够：库钥匙/files.bin 才用导出密码，必须跑完整 prepare 才能验出口令错。
  // @pin student-backend/routes/account.js#applyVerifiedAccountBundle
  assert.match(block, /applyVerifiedAccountBundle\(\{[\s\S]{0,220}verifyKeysOnly: true/,
    '预检跑完整准备阶段（验库钥匙/文件容器），但不进 commit')
  assert.equal(block.includes('useJwt()'), false, '预检不能签登录态')
  // @pin student-backend/routes/account.js#dropTmp
  const cleanups = block.match(/dropTmp\(recv\.tmpDir, req\.file\.path\)/g) || []
  assert.equal(cleanups.length, 2, '成功和失败两条路径都要清临时目录与上传文件')
  assert.match(block, /ok: true/)
  // 变异反证：verifyKeysOnly 改成 false → 预检会走完整落盘，判据必须抓到
  const mutant = block.replace('verifyKeysOnly: true', 'verifyKeysOnly: false')
  assert.notEqual(mutant, block, '变异没匹配到 verifyKeysOnly，需同步改测试')
  assert.equal(mutant.includes('verifyKeysOnly: true'), false, '摘掉只验钥匙标记后判据必须红')
})

test('⑦b INCR-24 预检路由真跑：验钥匙但不落盘，两条失败路径都清临时文件', async () => {
  function handler(source) {
    source = source.replace(/\r\n/g, '\n')
    const at = source.indexOf("router.post('/restore-zip-offline/precheck'")
    assert.ok(at > 0, '预检路由不在了')
    const block = source.slice(at, source.indexOf("router.post('/restore-zip-offline'", at + 1))
    const marker = 'async (req, res) => {'
    const open = block.indexOf(marker)
    assert.ok(open > 0, '预检 handler 形态变了')
    // lastIndexOf 命中的是路由结尾 `\n});`，handler 自己的 `}` 就在那一字符上，要带上
    const body = block.slice(open + marker.length - 1, block.lastIndexOf('\n});') + 2)
    const calls = []
    const drafts = {}
    const run = new Function(
      'receiveAndVerify', 'applyVerifiedAccountBundle', 'dropTmp', 'userError',
      'restoreLevelOf', 'pickPhrase', 'formatPhrase', 'deriveRestoreHash', 'normalizePhrase', 'pendingRegs',
      `return async function precheck(req, res) {${body}};`)(
      async (file, body) => {
        calls.push(['receive', file, body])
        if (body.failReceive) throw new Error('包坏了')
        const meta = body.privacy
          ? { account: { username: '张三', level: 'privacy' }, username: '张三', classes: [{ registry: { protect: 1 } }] }
          : { account: { username: '张三', level: 'plain' }, username: '张三' }
        return { tmpDir: '/tmp/recv', meta, manifest: {} }
      },
      async (args) => {
        calls.push(['apply', args])
        if (args.verifyKeysOnly === false) throw new Error('预检居然落盘了')
        return { username: '张三' }
      },
      (...a) => calls.push(['drop', ...a]),
      (err, fallback) => fallback,
      (account, classes) => String((account && account.level) || 'password'),
      () => '山水日月风雨雷电云霞雪霜',
      (p) => p.split('').map((c, i) => `${i + 1}.${c}`).join('  '),
      (p) => `hash:${p}`,
      (p) => String(p || ''),
      { put: (d) => { drafts['d1'] = d; return 'd1' }, get: (id) => drafts[id], remove: (id) => delete drafts[id] }
    )
    return { run, calls, drafts }
  }
  const makeRes = () => {
    const res = { statusCode: 200, body: null }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (x) => { res.body = x; return res }
    return res
  }

  const { run, calls } = handler(src())
  const noFile = makeRes()
  await run({ body: {} }, noFile)
  assert.equal(noFile.statusCode, 400)
  // @pin student-backend/routes/account.js#*
  assert.match(noFile.body.error, /没有收到备份文件/)

  calls.length = 0
  const ok = makeRes()
  await run({ file: { path: '/tmp/upload.zip' }, body: {} }, ok)
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, { ok: true, account: { username: '张三', level: 'plain' } })
  const apply = calls.find((c) => c[0] === 'apply')[1]
  assert.equal(apply.verifyKeysOnly, true, '预检只验钥匙，不进 commit')
  assert.equal(calls.filter((c) => c[0] === 'drop').length, 1, '成功路径要清临时目录与上传文件')

  calls.length = 0
  const bad = makeRes()
  await run({ file: { path: '/tmp/upload.zip' }, body: { failReceive: true } }, bad)
  assert.equal(bad.statusCode, 400)
  assert.equal(calls.filter((c) => c[0] === 'drop').length, 1, '解包失败也要清')

  // 变异：verifyKeysOnly 改 false → 真跑会落盘并被判据抓住
  const mutant = src().replace('verifyKeysOnly: true', 'verifyKeysOnly: false')
  assert.notEqual(mutant, src(), '变异锚点没命中')
  const bm = handler(mutant)
  const mRes = makeRes()
  await bm.run({ file: { path: '/tmp/upload.zip' }, body: {} }, mRes)
  assert.equal(mRes.statusCode, 400, '摘掉只验钥匙标记后预检会落盘 → 原判据确实在防这件事')
})

test('⑦c INCR-10 预检真跑：隐私档返回新恢复词与草稿号，普通档不带', async () => {
  // 复用⑦b 的 handler 构造：把 handler 抽出来在这里重建一份（同一份产品源码）
  const source = src().replace(/\r\n/g, '\n')
  const at = source.indexOf("router.post('/restore-zip-offline/precheck'")
  const block = source.slice(at, source.indexOf("router.post('/restore-zip-offline'", at + 1))
  const marker = 'async (req, res) => {'
  const open = block.indexOf(marker)
  const body = block.slice(open + marker.length - 1, block.lastIndexOf('\n});') + 2)
  const calls = []
  const drafts = {}
  const run = new Function(
    'receiveAndVerify', 'applyVerifiedAccountBundle', 'dropTmp', 'userError',
    'restoreLevelOf', 'pickPhrase', 'formatPhrase', 'deriveRestoreHash', 'normalizePhrase', 'pendingRegs',
    `return async function precheck(req, res) {${body}};`)(
    async (file, b) => ({ tmpDir: '/tmp/r', meta: b.privacy
      ? { account: { username: '张三', level: 'privacy' }, username: '张三', classes: [{ registry: { protect: 1 } }] }
      : { account: { username: '张三', level: 'plain' }, username: '张三' }, manifest: {} }),
    async (args) => { calls.push(['apply', args]); return { username: '张三' } },
    (...a) => calls.push(['drop', ...a]),
    (err, fallback) => fallback,
    (account) => String((account && account.level) || 'password'),
    () => '山水日月风雨雷电云霞雪霜',
    (p) => `formatted:${p}`,
    (p) => `hash:${p}`,
    (p) => String(p || ''),
    { put: (d) => { drafts.d1 = d; return 'd1' }, get: (id) => drafts[id], remove: (id) => delete drafts[id] }
  )
  const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this }, json(x) { this.body = x; return this } })

  const plain = res()
  await run({ file: { path: '/tmp/u.zip' }, body: {} }, plain)
  assert.equal(plain.body.recovery, undefined, '普通档不生成恢复词')

  const privacy = res()
  await run({ file: { path: '/tmp/u.zip' }, body: { privacy: true } }, privacy)
  assert.equal(privacy.statusCode, 200)
  assert.equal(privacy.body.recovery.phrase, '山水日月风雨雷电云霞雪霜')
  assert.equal(privacy.body.recovery.draftId, 'd1')
  assert.equal(drafts.d1.privacy, true)
  assert.equal(drafts.d1.restoreHash, 'hash:山水日月风雨雷电云霞雪霜', '草稿只存哈希，不存词明文')
  assert.equal(drafts.d1.username, '张三', '草稿绑定账号名，防跨账号混用')

  // 变异：隐私档不生成草稿，判据必须红
  const mutant = source.replace("if (level === 'privacy') {", 'if (false) {')
  assert.notEqual(mutant, source, '变异锚点没命中')
  const mAt = mutant.indexOf("router.post('/restore-zip-offline/precheck'")
  const mBlock = mutant.slice(mAt, mutant.indexOf("router.post('/restore-zip-offline'", mAt + 1))
  const mBody = mBlock.slice(mBlock.indexOf(marker) + marker.length - 1, mBlock.lastIndexOf('\n});') + 2)
  const mRun = new Function(
    'receiveAndVerify', 'applyVerifiedAccountBundle', 'dropTmp', 'userError',
    'restoreLevelOf', 'pickPhrase', 'formatPhrase', 'deriveRestoreHash', 'normalizePhrase', 'pendingRegs',
    `return async function precheck(req, res) {${mBody}};`)(
    async () => ({ tmpDir: '/tmp/r', meta: { account: { username: '张三', level: 'privacy' }, username: '张三', classes: [] }, manifest: {} }),
    async () => ({ username: '张三' }), () => {}, (e, f) => f,
    (a) => String((a && a.level) || 'password'), () => '词', (p) => p, (p) => `hash:${p}`, (p) => String(p || ''),
    { put: (d) => { drafts.d1 = d; return 'd1' }, get: (id) => drafts[id], remove: (id) => delete drafts[id] }
  )
  const mRes = res()
  await mRun({ file: { path: '/tmp/u.zip' }, body: {} }, mRes)
  assert.equal(mRes.body.recovery, undefined, '摘掉隐私档草稿生成后新词不再返回 → 原判据确实在防这件事')
})

test('[变异反证] 摘掉明文库整包加密守卫：弱口令直接被收下 → 判据必须红', async () => {
  const source = src()
  const { block, build } = loadPackagePwd(source)
  const mutant = block.replace('    if (pwdErr) return res.status(400).json({ error: pwdErr });\n', '')
  assert.notEqual(mutant, block, '变异没匹配到强度守卫，需同步改测试')
  const { errors, res } = packageRes()
  const got = await build(mutant)(true, '1', 'bad', { password: LOGIN }, res,
    loadStrength(), async (pwd, hash) => pwd === hash)
  assert.equal(got, 'bad', '摘掉守卫后弱口令会被收下 —— 判据必须抓到')
  assert.deepEqual(errors, [])
})
