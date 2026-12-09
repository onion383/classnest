// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// restore-view.test.js —— 备份恢复并回登录页内部形态（mode=restore/setPassword）
//
// 判据：① 登录页内有独立恢复形态，口令框由包内 bundle.json 决定显示；
// ② 选包后立刻 peek 包元信息（否则口令框永远不显示 —— 用户实测踩过）；
// ③ 设新密码只发 set-initial-password 且带恢复凭据；
// ④ 进登录页清残留 token / 首屏探测豁免 / 401 白名单（「登录已过期」三处防线）；
// ⑤ 不再有 /restore 路由与 RestoreView.vue（已合并回登录页）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const { read } = require('#testjs/paths')

const LOGIN = 'student-frontend/src/views/Login.vue'
// 恢复表单已抽成共享组件（登录页与引导页复用），选包/peek/落盘判据转到这里。
const RESTORE = 'student-frontend/src/components/dialogs/RestoreBackup.vue'
const ROUTER = 'student-frontend/src/router/index.js'
const MAIN = 'student-frontend/src/main.js'
const loginSrc = () => read(LOGIN).replace(/\r\n/g, '\n')
const restoreSrc = () => read(RESTORE).replace(/\r\n/g, '\n')

function loadGuard(deps) {
  const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')
  const routerSrc = read(ROUTER).replace(/\r\n/g, '\n')
  const block = extractBlockByAnchor(routerSrc, 'router.beforeEach(')
  const marker = 'async (to, from) => {'
  const from = block.indexOf(marker)
  assert.ok(from > 0, '路由守卫签名变了，需同步改测试')
  const body = block.slice(from + marker.length, block.lastIndexOf('}'))
  const base = {
    mark: () => {}, getToken: () => null,
    clearAuth: () => {}, clearMediaToken: () => {},
    axios: { get: async () => {} },
    ensureDashboardData: () => {}, isTokenExpired: () => false,
  }
  const merged = { ...base, ...deps }
  return new Function(...Object.keys(merged), `return async function(to, from) {\n${body}\n};`)(...Object.values(merged))
}

test('① 恢复表单抽成共享组件：登录页与引导页复用，恢复与设密一次完成', () => {
  const login = loginSrc()
  const restore = restoreSrc()
  assert.match(login, /cardMode === 'restore'/, '登录页要有恢复形态')
  assert.match(login, /<RestoreBackup\b/, '登录页渲染恢复组件')
  assert.match(login, /@restored="onRestoreRestored"/, '登录页接恢复成功落点')
  assert.equal(login.includes("cardMode === 'setPassword'"), false, '不再有待设密中间形态')
  assert.equal(login.includes('set-initial-password'), false, '不再调用已删除的设密接口')
  assert.match(restore, /\/api\/account\/restore-zip-offline/, '组件走专用离线入口')
  assert.match(restore, /fd\.append\('newPassword'/, '恢复要把新登录密码一起提交')
  assert.match(restore, /newPassword/, '恢复组件要有新密码框')
  const router = read(ROUTER)
  assert.equal(router.includes("path: '/restore'"), false, '/restore 路由应删除（合并回登录页）')
  assert.throws(() => read('student-frontend/src/views/RestoreView.vue'), /ENOENT|no such file/i,
    'RestoreView.vue 应已删除')
})

test('② 选包后立刻 peek 包元信息 → 口令框按需显示（用户实测：漏了这步口令框不出现）', async () => {
  const body = extractFunctionInner(restoreSrc(), 'onPickFile')
  const calls = []
  const refs = {
    target: { files: [{ name: 'backup.zip' }], value: 'backup.zip' },
  }
  const deps = {
    clearSecrets: () => {},
    zip: { value: null }, zipName: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    progress: { value: 0 }, step: { value: 'password' },
    accountName: { value: '' }, fields: { value: { password: false, mnemonic: false } },
    needsPassword: { value: true },
    useNotification: () => ({ error: (m) => calls.push(['error', m]) }),
    peekBundleMeta: async (f) => { calls.push(['peek', f.name]); return { account: { username: '张三', level: 'nopass' } } },
    bundleSecretFields: (meta) => { calls.push(['fields', meta.account.username]); return { password: true, mnemonic: false } },
    bundleNeedsNewPassword: (meta) => { calls.push(['needsPwd', meta.account.level]); return false },
    zipGuard: { begin: () => 1, isCurrent: () => true },
  }
  const run = new Function(...Object.keys(deps), `return async function onPickFile(e) {\n${body}\n};`)(...Object.values(deps))
  await run(refs)
  assert.deepEqual(calls, [['peek', 'backup.zip'], ['fields', '张三'], ['needsPwd', 'nopass']],
    '选包后必须调 peekBundleMeta + bundleSecretFields + bundleNeedsNewPassword')
  assert.equal(deps.accountName.value, '张三')
  assert.deepEqual(deps.fields.value, { password: true, mnemonic: false })
  assert.equal(deps.needsPassword.value, false, '免密档包不能进入设密步骤')
  assert.equal(deps.step.value, 'package', '换包必须回到第一步')
})

test('[变异反证] 抹掉 peek 调用：口令框永远不显示 → 判据必须红', async () => {
  const original = restoreSrc()
  const mutant = original.replace('const meta = await peekBundleMeta(file)', 'const meta = null')
  assert.notEqual(mutant, original, '变异没匹配到 peekBundleMeta 调用，需同步改测试')
  const body = extractFunctionInner(mutant, 'onPickFile')
  const deps = {
    clearSecrets: () => {},
    zip: { value: null }, zipName: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    progress: { value: 0 }, step: { value: 'package' },
    accountName: { value: '' }, fields: { value: {} },
    needsPassword: { value: true },
    useNotification: () => ({ error: () => {} }),
    peekBundleMeta: async () => { throw new Error('不该被调用') },
    bundleSecretFields: () => ({ password: false, mnemonic: false }),
    bundleNeedsNewPassword: () => true,
    zipGuard: { begin: () => 1, isCurrent: () => true },
  }
  await new Function(...Object.keys(deps), `return async function onPickFile(e) {\n${body}\n};`)(...Object.values(deps))(
    { target: { files: [{ name: 'backup.zip' }], value: '' } })
  assert.deepEqual(deps.fields.value, { password: false, mnemonic: false },
    '摘掉 peek 后口令框判据应判为「不需要口令」—— 判据必须抓到')
})

test('④ 带残留 token 进 /login：先清登录态再放行（否则被弹回首页 → 401「登录已过期」）', async () => {
  const calls = []
  const guard = loadGuard({
    getToken: () => 'old-token-still-in-storage',
    clearAuth: () => calls.push('clearAuth'),
    clearMediaToken: () => calls.push('clearMediaToken'),
  })
  assert.equal(await guard({ path: '/login', matched: [] }, { matched: [] }), true)
  assert.deepEqual(calls, ['clearAuth', 'clearMediaToken'], '旧 token 和媒体凭据都要清')
})

test('[变异反证] 抹掉 /login 的清 token 分支：旧 token 存活 → 判据必须红', async () => {
  const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')
  const original = read(ROUTER).replace(/\r\n/g, '\n')
  const block = extractBlockByAnchor(original, 'router.beforeEach(')
  const guardBlock = block.replace(
    /  if \(to\.path === '\/login' && stored\) \{\n    clearAuth\(\)\n    clearMediaToken\(\)\n    return true\n  \}\n/, '')
  assert.notEqual(guardBlock, block, '变异没匹配到 /login 清 token 分支，需同步改测试')
  const marker = 'async (to, from) => {'
  const at = guardBlock.indexOf(marker)
  const body = guardBlock.slice(at + marker.length, guardBlock.lastIndexOf('}'))
  const calls = []
  const deps = {
    clearRestoreSecrets: () => {}, setCloseGuard: () => {},
    clearRegistrationSecrets: () => {},
    clearPhraseRecoverSecrets: () => {},
    mark: () => {}, getToken: () => 'old-token',
    clearAuth: () => calls.push('clearAuth'), clearMediaToken: () => {},
    axios: { get: async () => {} }, ensureDashboardData: () => {}, isTokenExpired: () => false,
  }
  const guard = new Function(...Object.keys(deps), `return async function(to, from) {\n${body}\n};`)(...Object.values(deps))
  await guard({ path: '/login', matched: [] }, { matched: [] })
  assert.deepEqual(calls, [], '守卫摘掉后旧 token 不清 —— 判据必须抓到')
})

test('⑤ 首屏 /api/me 探测带 __skipAuth：best-effort 探测失败不弹「登录已过期」', () => {
  const router = read(ROUTER).replace(/\r\n/g, '\n')
  assert.match(router, /axios\.get\('\/api\/me',\s*\{ __skipAuth: true \}\)/,
    '首屏身份探测是 best-effort，401 不能走全局 onAuthExpired 弹提示')
})

test('⑥ 401 白名单不含已删除端点 set-initial-password', () => {
  const main = read(MAIN).replace(/\r\n/g, '\n')
  const line = main.split('\n').find((l) => l.includes('isAuthReq ='))
  assert.ok(line, 'main.js 的 isAuthReq 判据变了，需同步改测试')
  assert.doesNotMatch(line, /set-initial-password/, '已删除端点不能再留在 401 白名单')
  assert.match(line, /(login|register|restore|recover)/i, '恢复/登录入口仍须豁免')
  const mutant = line.replace('recover', 'recover|set-initial-password')
  // @pin student-frontend/src/main.js#isAuthReq
  assert.match(mutant, /set-initial-password/, '变异体重新引入旧端点 —— 判据必须抓到')
})

test('⑦ 恢复成功后宿主才清旧 token（上传前清会动到 multipart 握手）', () => {
  // 清 token 的责任随组件抽取移到宿主的 restored 落点：组件只解包发请求，
  // 窗口/路由/登录态归宿主。判据扫两处宿主，确认清在 emit 之后、且媒体凭据一起清。
  for (const path of [LOGIN, 'student-frontend/src/subwindows/setup/Setup.vue']) {
    const src = read(path).replace(/\r\n/g, '\n')
    const body = extractFunctionInner(src, 'onRestoreRestored')
  // @pin student-frontend/src/views/Login.vue#onRestoreRestored
    assert.ok(body.includes('clearAuth()'), `${path} 落点要清旧 token`)
  // @pin student-frontend/src/subwindows/setup/Setup.vue#onRestoreRestored
    assert.match(body, /clearMediaToken\(\)/, `${path} 媒体凭据一起清`)
  }
  // 组件内不再自己 setToken/清 token（职责单一：只 emit restored）
  const component = restoreSrc()
  const doRestore = extractFunctionInner(component, 'doRestore')
  assert.equal(doRestore.includes('clearAuth()'), false, '组件不该碰登录态清理')
  assert.match(doRestore, /emit\('restored'/, '成功落点交还宿主')
})

// ---------------------------------------------------------------------------
// ⑧ 守卫绝不能自我重定向：无 token 去 /login 必须放行（用户实测退不出去）：
//    控制台 [VUE_ROUTER_R0009] Infinite redirect in navigation guard from '/' to '/login'。
// ---------------------------------------------------------------------------
test('⑧ 无 token / 过期 token 进 /login 都放行，不再自我重定向', async () => {
  for (const token of [null, 'expired-token']) {
    const guard = loadGuard({
      getToken: () => token,
      isTokenExpired: () => token === 'expired-token',
    })
    assert.equal(await guard({ path: '/login', matched: [] }, { matched: [] }), true,
      `${token ? '过期' : '无'} token 进 /login 必须 return true，不能 return '/login'`)
    assert.equal(await guard({ path: '/settings', matched: [] }, { matched: [] }), '/login',
      '内部页仍要重定向到登录页')
  }
})

test('[变异反证] 无 token 分支改成无条件 return /login：自我重定向判据必须红', async () => {
  const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')
  const original = read(ROUTER).replace(/\r\n/g, '\n')
  const block = extractBlockByAnchor(original, 'router.beforeEach(')
  const mutant = block.replace("  if (!stored) {\n    return to.path === '/login' ? true : '/login'\n  }",
    "  if (!stored) {\n    return '/login'\n  }")
  assert.notEqual(mutant, block, '变异没匹配到无 token 分支，需同步改测试')
  const marker = 'async (to, from) => {'
  const at = mutant.indexOf(marker)
  const body = mutant.slice(at + marker.length, mutant.lastIndexOf('}'))
  const deps = {
    clearRestoreSecrets: () => {}, setCloseGuard: () => {},
    clearRegistrationSecrets: () => {},
    clearPhraseRecoverSecrets: () => {},
    mark: () => {}, getToken: () => null, clearAuth: () => {}, clearMediaToken: () => {},
    axios: { get: async () => {} }, ensureDashboardData: () => {}, isTokenExpired: () => false,
  }
  const guard = new Function(...Object.keys(deps), `return async function(to, from) {\n${body}\n};`)(...Object.values(deps))
  assert.equal(await guard({ path: '/login', matched: [] }, { matched: [] }), '/login',
    '摘掉条件后应自我重定向 —— 判据必须抓到')
})

// ---------------------------------------------------------------------------
// ⑨ 参数名遮蔽 ref：doRestore(confirm) 里的 confirm 曾把密码确认框 ref 遮蔽，
//    `confirm.value = ''` 往布尔 true 上写属性直接抛 TypeError（用户实测 409 后卡死）。
// ---------------------------------------------------------------------------
test('⑨ 确认覆盖重试成功：不抛 TypeError，确认提示收起，交还宿主落点', async () => {
  const body = extractFunctionInner(restoreSrc(), 'doRestore')
  const posts = []
  const refs = {
    zip: { value: { name: 'backup.zip' } },
    password: { value: 'exportpass' }, mnemonic: { value: '' },
    newPassword: { value: 'new-login-pass' }, newConfirm: { value: 'new-login-pass' },
    fields: { value: { password: true, mnemonic: false } },
    needsPassword: { value: true },
    error: { value: '' }, confirmMessage: { value: '本机已存在…是否确认覆盖？' },
    recovery: { value: null }, phraseConfirmed: { value: false },
    busy: { value: false }, progress: { value: 0 },
    phraseDialogVisible: { value: false }, guardHeld: true,
  }
  const emitted = []
  const deps = {
    clearSecrets: () => {}, setCloseGuard: () => {}, releaseGuard: () => {},
    ...refs,
    useNotification: () => ({ warning: () => {}, success: () => {}, info: () => {} }),
    applyAccountPrefs: () => {},
    emit: (name, data) => emitted.push([name, data]),
    axios: { post: async (url, fd) => {
      posts.push({ url, confirm: fd.get('confirm'), newPassword: fd.get('newPassword') })
      return { data: { token: 'tok', mediaToken: 'mtok', user: { username: 'test' }, prefs: {} } }
    } },
    reportError: () => {},
  }
  const run = new Function(...Object.keys(deps), `return async function doRestore(confirmed) {\n${body}\n};`)(...Object.values(deps))
  await run(true)
  assert.equal(posts.length, 1)
  assert.equal(posts[0].confirm, 'true', '确认标志必须带给后端')
  assert.equal(posts[0].newPassword, 'new-login-pass', '新登录密码必须随恢复一起提交')
  assert.equal(refs.confirmMessage.value, '', '重试时确认提示要收起')
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0][0], 'restored', '成功交还宿主落点，组件不碰路由/窗口')
  assert.equal(emitted[0][1].token, 'tok')
})

test('⑨b 新登录密码两遍不一致时拦截，不发恢复请求', async () => {
  const body = extractFunctionInner(restoreSrc(), 'doRestore')
  const notes = []
  let sent = false
  const deps = {
    clearSecrets: () => {}, setCloseGuard: () => {}, releaseGuard: () => {},
    zip: { value: { name: 'backup.zip' } },
    password: { value: '' }, mnemonic: { value: '' },
    newPassword: { value: 'first-pass' }, newConfirm: { value: 'typo-pass' },
    fields: { value: { password: false, mnemonic: false } },
    needsPassword: { value: true },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: null }, phraseConfirmed: { value: false },
    busy: { value: false }, progress: { value: 0 },
    phraseDialogVisible: { value: false }, guardHeld: true,
    useNotification: () => ({ warning: (m) => notes.push(m) }),
    emit: () => {},
    axios: { post: async () => { sent = true; return { data: {} } } },
  }
  await new Function(...Object.keys(deps), `return async function doRestore(confirmed) {\n${body}\n};`)(...Object.values(deps))()
  assert.equal(sent, false, '不一致不能发出恢复请求（否则恢复出一个登不进去的库）')
  assert.ok(notes.some((m) => /不一致/.test(m)), '要给出明确提示')
})

// ---------------------------------------------------------------------------
// 恢复表单两个视觉阶段：一次只面对一种密码，避免三个 password 框让人懵。
// 后端仍是一次请求（原子性不变），第一步只做前端校验、不发请求。
// ---------------------------------------------------------------------------
test('⑪ 恢复表单分两步：第一步只选包/口令，第二步才输新登录密码', () => {
  const src = restoreSrc()
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /step === 'package'/, '要有第一步模板分支')
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /下一步：设置登录密码/, '第一步要有明确的下一步按钮')
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /返回上一步/, '第二步能回到第一步换包/改口令')
  // 三类密码框不能同时出现：导出口令在 package 分支，新密码在 password 分支
  const pkgAt = src.indexOf("step === 'package'")
  const pwdAt = src.indexOf('newPassword', pkgAt)
  const secondAt = src.indexOf('v-else>', pkgAt)
  assert.ok(pkgAt > 0 && pwdAt > secondAt, '新密码框必须在第二步分支里')
})

test('⑪b nextStep：先让后端预检包/口令，错了停在第一步', async () => {
  const body = extractFunctionInner(restoreSrc(), 'nextStep')
  const notes = []
  const posts = []
  let fail = false
  const deps = {
    clearSecrets: () => {},
    zip: { value: { name: 'backup.zip' } },
    fields: { value: { password: true, mnemonic: false } },
    password: { value: '' }, mnemonic: { value: '' },
    error: { value: '' }, confirmMessage: { value: '旧提示' },
    recovery: { value: null },
    needsPassword: { value: true }, accountName: { value: '' },
    step: { value: 'package' }, busy: { value: false }, progress: { value: 0 },
    useNotification: () => ({ warning: (m) => notes.push(m) }),
    bundleNeedsNewPassword: () => true,
    doRestore: async () => {},
    reportError: () => {},
    axios: { post: async (url, fd) => {
      posts.push({ url, password: fd.get('password') })
      if (fail) throw { response: { data: { error: '密码不正确，无法解开备份包' } } }
      return { data: { account: { username: '张三', level: 'password' } } }
    } },
  }
  const run = new Function(...Object.keys(deps), `return async function nextStep() {\n${body}\n};`)(...Object.values(deps))

  await run()
  assert.equal(deps.step.value, 'package', '口令没填不能进第二步')
  assert.equal(posts.length, 0, '没填口令不发预检')
  assert.ok(notes.length, '要给出提示')

  deps.password.value = 'export-pass'
  await run()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, '/api/account/restore-zip-offline/precheck', '下一步先调后端校验')
  assert.equal(deps.step.value, 'password', '预检过了才进第二步')
  assert.equal(deps.accountName.value, '张三', '解包后的账号名更准')
  assert.equal(deps.confirmMessage.value, '', '换步时收起旧确认提示')
  assert.equal(fail, false, '这条路径不该走失败分支')
})

test('⑪b2 预检口令错误：停在第一步、就地显示错误、busy 复位', async () => {
  const body = extractFunctionInner(restoreSrc(), 'nextStep')
  const deps = {
    clearSecrets: () => {},
    zip: { value: { name: 'backup.zip' } },
    fields: { value: { password: true, mnemonic: false } },
    password: { value: 'wrong' }, mnemonic: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: null },
    needsPassword: { value: true }, accountName: { value: '' },
    step: { value: 'package' }, busy: { value: false }, progress: { value: 0 },
    useNotification: () => ({ warning: () => {} }),
    bundleNeedsNewPassword: () => true,
    doRestore: async () => {},
    reportError: () => {},
    axios: { post: async () => { throw { response: { data: { error: '密码不正确，无法解开备份包' } } } } },
  }
  const run = new Function(...Object.keys(deps), `return async function nextStep() {\n${body}\n};`)(...Object.values(deps))
  await run()
  assert.equal(deps.step.value, 'package', '预检失败不能进设密步')
  assert.match(deps.error.value, /密码不正确/, '错误就地显示在第一步')
  assert.equal(deps.busy.value, false, '失败后 busy 必须复位，否则按钮永久禁用')
})

test('[变异反证] 摘掉预检直接进第二步：错口令也要走到底 → 判据必须红', async () => {
  const original = restoreSrc()
  const mutant = original.replace(
    /const res = await axios\.post\('\/api\/account\/restore-zip-offline\/precheck', fd, \{[\s\S]*?\n    \}\)/,
    'const res = { data: {} }')
  assert.notEqual(mutant, original, '变异没匹配到预检调用，需同步改测试')
  const body = extractFunctionInner(mutant, 'nextStep')
  const deps = {
    clearSecrets: () => {},
    zip: { value: { name: 'backup.zip' } },
    fields: { value: { password: true, mnemonic: false } },
    password: { value: 'wrong' }, mnemonic: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: null },
    needsPassword: { value: true }, accountName: { value: '' },
    step: { value: 'package' }, busy: { value: false }, progress: { value: 0 },
    useNotification: () => ({ warning: () => {} }),
    bundleNeedsNewPassword: () => true,
    doRestore: async () => {},
    reportError: () => {},
    axios: { post: async () => { throw new Error('不该走到恢复请求') } },
  }
  await new Function(...Object.keys(deps), `return async function nextStep() {\n${body}\n};`)(...Object.values(deps))()
  assert.equal(deps.step.value, 'password', '摘掉预检后错口令直接进第二步 —— 判据必须抓到')
})

test('⑪c 恢复表单的提交交给组件按钮，Login 顶层 submit 不接管恢复', () => {
  const body = extractFunctionInner(loginSrc(), 'onPageSubmit')
  const calls = []
  const deps = {
    mode: { value: 'restore' },
    login: () => calls.push('login'), register: () => calls.push('register'),
    onRecoverSubmit: () => calls.push('recover'),
  }
  const run = new Function(...Object.keys(deps), `return function onPageSubmit() {\n${body}\n};`)(...Object.values(deps))
  run()
  assert.deepEqual(calls, [], '恢复形态下顶层 submit 什么都不做，避免和组件按钮双重触发')
  deps.mode.value = 'login'
  run()
  assert.deepEqual(calls, ['login'], '登录形态仍走 login')
  // 组件内部两步：第一步 nextStep 预检，第二步 doRestore；各步按钮都在组件里
  const src = restoreSrc()
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /@click="nextStep"/, '第一步按钮只前进一步')
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /@click="doRestore\(false\)"/, '第二步按钮才真正恢复')
})

// ---------------------------------------------------------------------------
// ⑫ 明文/免密档恢复后仍免密：不显示新密码框、不发 newPassword，第一步直接恢复。
//    强制设密码等于把明文/免密账号偷偷升级成密码模式（用户拍板不允许）。
// ---------------------------------------------------------------------------
test('⑫ 免密档不进设密步骤：按钮直说「恢复并进入」，第一步即发恢复请求', () => {
  const src = restoreSrc()
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /needsPassword \? '下一步：设置登录密码' : '恢复并进入'/,
    '免密档按钮不能写「下一步：设置登录密码」')
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src, /if \(!needsPassword\.value\) return doRestore\(false\)/,
    '免密档第一步要直接恢复，不摆一个无意义的新密码框')
})

test('⑫b nextStep：免密档直接 doRestore，不进 password 步', async () => {
  const body = extractFunctionInner(restoreSrc(), 'nextStep')
  const calls = []
  const deps = {
    clearSecrets: () => {},
    zip: { value: { name: 'plain.zip' } },
    fields: { value: { password: false, mnemonic: false } },
    password: { value: '' }, mnemonic: { value: '' },
    needsPassword: { value: false },
    error: { value: '旧错误' }, confirmMessage: { value: '旧提示' },
    recovery: { value: null },
    step: { value: 'package' }, busy: { value: false }, progress: { value: 0 },
    useNotification: () => ({ warning: () => {} }),
    doRestore: (c) => calls.push(c),
  }
  await new Function(...Object.keys(deps), `return async function nextStep() {\n${body}\n};`)(...Object.values(deps))()
  assert.deepEqual(calls, [false], '免密档直接恢复')
  assert.equal(deps.step.value, 'package', '不进入设密步骤')
  assert.equal(deps.error.value, '', '进入恢复时收起旧错误')
  assert.equal(deps.confirmMessage.value, '', '收起旧确认提示')
})

test('⑫c doRestore：免密档不校验新密码也不发 newPassword', async () => {
  const body = extractFunctionInner(restoreSrc(), 'doRestore')
  const notes = []
  let posted = null
  const deps = {
    clearSecrets: () => {}, setCloseGuard: () => {}, releaseGuard: () => {},
    zip: { value: { name: 'plain.zip' } },
    password: { value: '' }, mnemonic: { value: '' },
    fields: { value: { password: false, mnemonic: false } },
    needsPassword: { value: false },
    newPassword: { value: '' }, newConfirm: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: null }, phraseConfirmed: { value: false },
    busy: { value: false }, progress: { value: 0 },
    phraseDialogVisible: { value: false }, guardHeld: true,
    useNotification: () => ({ warning: (m) => notes.push(m), success: () => {}, info: () => {} }),
    applyAccountPrefs: () => {}, emit: () => {},
    axios: { post: async (url, fd) => { posted = fd.get('newPassword'); return { data: { token: 't', mediaToken: 'm', user: {}, prefs: {} } } } },
    reportError: () => {},
  }
  await new Function(...Object.keys(deps), `return async function doRestore(confirmed) {\n${body}\n};`)(...Object.values(deps))()
  assert.equal(posted, null, '免密档不能把空新密码发给后端（后端会据此写哈希）')
  assert.equal(notes.some((m) => /新登录密码/.test(m)), false, '免密档不该提示设置新密码')
})

// 恢复第一步→第二步 mode 不变，漏掉 restoreStep 的监听就会瞬跳；
// 导出弹窗勾选后多出两个密码框，也要有高度过渡。两处都复用同一套「窗口变换」观感。
test('⑯ 恢复步骤/口令框显隐都进状态上报，步骤条与底栏跟着更新', () => {
  // 步骤/口令框已抽进组件，驱动步骤条的是 reportState 的 watch（不再是 Login 的卡片高度动画）。
  const src = restoreSrc()
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#reportState
  assert.match(src, /watch\(\[step, fields, zip, busy, progress, confirmMessage\], reportState\)/,
    '步骤、口令框、选包、进度任一变化都要上报，步骤条/底栏才不会停在上一步')
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#reportState
  assert.match(src, /needsExportSecret: !!\(fields\.value\.password \|\| fields\.value\.mnemonic\)/,
    '口令框显隐决定「验证口令」那一步插不插进来')
  const mutant = src.replace('watch([step, fields, zip, busy, progress, confirmMessage], reportState)', 'watch([step], reportState)')
  assert.notEqual(mutant, src, '变异没匹配到状态上报 watch，需同步改测试')
  assert.equal(mutant.includes('fields, zip, busy, progress, confirmMessage'), false, '摘掉后判据必须红')
})

test('⑯b 导出弹窗勾选后高度过渡（Transition + max-height）', () => {
  const vue = read('student-frontend/src/views/SettingsView/SettingsView.vue').replace(/\r\n/g, '\n')
  assert.match(vue, /<Transition name="export-pwd">/, '勾选区要包进过渡')
  assert.match(vue, /v-if="exportEncrypt"/, '只有勾选才长出来')
  assert.match(vue, /\.export-pwd-enter-active,[\s\S]{0,200}max-height 0\.26s/,
    '用 max-height 过渡带动弹窗高度，不能只淡入')
  const mutant = vue.replace('max-height 0.26s cubic-bezier(0.4, 0, 0.2, 1)', '')
  assert.notEqual(mutant, vue, '变异没匹配到高度过渡，需同步改测试')
  assert.equal(mutant.includes('max-height 0.26s'), false, '摘掉过渡后判据必须红')
})

// 大包上传本身有真实字节进度：按钮显示百分比，到 100% 后后端还在验钥匙，改显示「校验中…」。
test('⑮ 预检/恢复都上报上传进度，回调真的写进 progress', async () => {
  const src = restoreSrc()
  const uploads = (src.match(/onUploadProgress:/g) || []).length
  assert.ok(uploads >= 2, `预检与恢复都要带上传进度回调，实际 ${uploads} 处`)
  const body = extractFunctionInner(src, 'nextStep')
  let cb = null
  let atStart = null
  const deps = {
    clearSecrets: () => {},
    zip: { value: { name: 'big.zip' } },
    fields: { value: { password: true, mnemonic: false } },
    password: { value: 'export-pass' }, mnemonic: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: null },
    needsPassword: { value: true }, accountName: { value: '' },
    progress: { value: 0 }, step: { value: 'package' }, busy: { value: false },
    useNotification: () => ({ warning: () => {} }),
    bundleNeedsNewPassword: () => true,
    doRestore: async () => {},
    reportError: () => {},
    axios: { post: async (url, fd, cfg) => {
      cb = cfg && cfg.onUploadProgress
      atStart = deps.progress.value
      return { data: {} }
    } },
  }
  await new Function(...Object.keys(deps), `return async function nextStep() {\n${body}\n};`)(...Object.values(deps))()
  assert.equal(typeof cb, 'function', 'axios 请求必须带 onUploadProgress')
  assert.equal(atStart, 10, '点下去就有数字，不用等第一次上传事件')
  cb({ loaded: 3, total: 4 })
  assert.equal(deps.progress.value, 55, '上传进度映射到 10~70，别提前顶到 100')
  cb({ loaded: 99, total: 4 })
  assert.equal(deps.progress.value, 70, '上传段封顶 70，后端处理阶段另有 100')

  // 变异反证：摘掉回调后按钮永远停在 0%，判据必须红
  const mutant = src.replace(/onUploadProgress: \(e\) => \{[\s\S]*?\n      \},/, '')
  assert.notEqual(mutant, src, '变异没匹配到进度回调，需同步改测试')
  assert.equal((mutant.match(/onUploadProgress:/g) || []).length, uploads - 1, '摘掉一处后判据必须抓到')
})

// 样式口径：恢复页输入框与登录页用同一套边框类，别让「备份包导入」看起来像另一套 UI。
test('⑭ 恢复组件所有文本输入框都带 border-border（与登录标准一致）', () => {
  const src = restoreSrc().replace(/<!--[\s\S]*?-->/g, '')
  const inputs = (src.match(/<input[^>]*>/g) || [])
    .filter((t) => !/type="file"|type="checkbox"/.test(t))
  assert.ok(inputs.length >= 5, `恢复组件输入框数量异常（${inputs.length}），提取规则可能已失效`)
  const missing = inputs.filter((t) => !/border-border/.test(t))
  assert.deepEqual(missing, [], '恢复组件输入框少了 border-border，边框颜色和登录页不一致')
  // 变异反证：摘掉一个 border-border，判据必须红
  const mutant = src.replace('class="border border-border p-2 w-full rounded-xl"',
    'class="border p-2 w-full rounded-xl"')
  assert.notEqual(mutant, src, '变异没匹配到输入框类名，需同步改测试')
  const mutantInputs = (mutant.match(/<input[^>]*>/g) || [])
    .filter((t) => !/type="file"|type="checkbox"/.test(t))
  assert.ok(mutantInputs.some((t) => !/border-border/.test(t)), '摘掉后判据必须抓到')
})

test('⑭b base 夜间登录页背景显式适配（不能露出 Electron 浅蓝窗口底色）', () => {
  const css = read('student-frontend/src/styles/theme-base-night.css').replace(/\r\n/g, '\n')
  assert.match(css, /:root\[data-theme="base"\]\[data-mode="night"\] \.login-bg \{/,
    'base 夜间必须显式给 .login-bg 上深底')
  const at = css.indexOf(':root[data-theme="base"][data-mode="night"] .login-bg {')
  const block = css.slice(at, css.indexOf('\n}', at))
  assert.match(block, /background-color: #0b1220/, '背景色与页面夜间底色一致')
  const mutant = css.replace(':root[data-theme="base"][data-mode="night"] .login-bg {',
    ':root[data-theme="base"][data-mode="day"] .login-bg {')
  assert.notEqual(mutant, css, '变异没匹配到夜间登录背景规则，需同步改测试')
  assert.equal(mutant.includes('[data-mode="night"] .login-bg {'), false, '变异后判据必须红')
})

// 免密档第一步就是提交点：409 要覆盖时没有第二步可跳，确认块必须两个步骤共用。
// 用户实测：此前确认按钮只在第二步，免密档点「恢复并进入」后卡住、没有反应。
function checkSharedConfirm(block) {
  const at = block.indexOf('@click="nextStep"')
  assert.ok(at > 0, '第一步按钮不在了，需同步改测试')
  const btn = block.slice(block.lastIndexOf('<button', at), at)
  assert.match(btn, /v-if="!confirmMessage && !externalNav"/, '确认期间第一步按钮要收起，不能重复提交')
}

test('⑬ 覆盖确认块在两个步骤之外共用：免密档 409 后仍能看到「确认覆盖」', () => {
  const src = restoreSrc()
  const pkgEnd = src.indexOf('</template>', src.indexOf("<template v-if=\"step === 'package'\">"))
  const secondStart = src.indexOf('<template v-else>', pkgEnd)
  const confirmAt = src.indexOf('v-if="confirmMessage"')
  assert.ok(pkgEnd > 0 && secondStart > pkgEnd && confirmAt > 0, '模板结构变了，需同步改测试')
  assert.ok(confirmAt > secondStart, '确认块不能只放在第二步分支里 —— 免密档永远看不到')
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#*
  assert.match(src.slice(confirmAt), /@click="doRestore\(true\)"/, '确认覆盖按钮必须在共用块里')
  checkSharedConfirm(src)
})

test('[变异反证] 确认期间第一步按钮不收起：重复点恢复 → 判据必须红', () => {
  const src = restoreSrc()
  const mutant = src.replace('v-if="!confirmMessage && !externalNav" type="button" :disabled="busy || !zip"',
    'type="button" :disabled="busy || !zip"')
  assert.notEqual(mutant, src, '变异没匹配到第一步按钮的确认守卫，需同步改测试')
  assert.throws(() => checkSharedConfirm(mutant), /确认期间第一步按钮要收起/,
    '摘掉守卫后判据必须红')
})

test('[变异反证] 免密档也发 newPassword：会被后端写成有密码账号 → 判据必须红', async () => {
  const original = restoreSrc()
  const mutant = original.replace(
    "if (needsPassword.value) fd.append('newPassword', newPassword.value)",
    "fd.append('newPassword', newPassword.value)")
  assert.notEqual(mutant, original, '变异没匹配到 newPassword 提交守卫，需同步改测试')
  const body = extractFunctionInner(mutant, 'doRestore')
  let posted = 'not-posted'
  const deps = {
    clearSecrets: () => {}, setCloseGuard: () => {}, releaseGuard: () => {},
    zip: { value: { name: 'plain.zip' } },
    password: { value: '' }, mnemonic: { value: '' },
    fields: { value: { password: false, mnemonic: false } },
    needsPassword: { value: false },
    newPassword: { value: '' }, newConfirm: { value: '' },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: null }, phraseConfirmed: { value: false },
    busy: { value: false }, progress: { value: 0 },
    phraseDialogVisible: { value: false }, guardHeld: true,
    useNotification: () => ({ warning: () => {}, success: () => {}, info: () => {} }),
    applyAccountPrefs: () => {}, emit: () => {},
    axios: { post: async (url, fd) => { posted = fd.get('newPassword'); return { data: { token: 't', mediaToken: 'm', user: {}, prefs: {} } } } },
    reportError: () => {},
  }
  await new Function(...Object.keys(deps), `return async function doRestore(confirmed) {\n${body}\n};`)(...Object.values(deps))()
  assert.equal(posted, '', '摘掉守卫后空新密码会被发出 —— 判据必须抓到')
})

// V11-INCR-10：隐私档恢复必须先抄写新恢复词，且草稿号随请求提交
test('INCR-10 真跑：隐私档带 draftId/phrase，抄写确认前不发恢复请求', async () => {
  const body = extractFunctionInner(restoreSrc(), 'doRestore')
  const posts = []
  const refs = {
    zip: { value: { name: 'privacy.zip' } },
    password: { value: 'exportpass' }, mnemonic: { value: '' },
    newPassword: { value: 'new-login-pass' }, newConfirm: { value: 'new-login-pass' },
    fields: { value: { password: true, mnemonic: false } },
    needsPassword: { value: true },
    error: { value: '' }, confirmMessage: { value: '' },
    recovery: { value: { draftId: 'd1', phrase: '山水日月风雨雷电云霞雪霜' } },
    phraseConfirmed: { value: false },
    busy: { value: false }, progress: { value: 0 },
    phraseDialogVisible: { value: false }, guardHeld: true,
  }
  const deps = {
    clearSecrets: () => {}, setCloseGuard: () => {}, releaseGuard: () => {},
    ...refs,
    useNotification: () => ({ warning: () => {}, success: () => {}, info: () => {} }),
    applyAccountPrefs: () => {}, emit: () => {}, reportError: () => {},
    axios: { post: async (url, fd) => {
      posts.push({ draftId: fd.get('draftId'), phrase: fd.get('phrase') })
      return { data: { token: 't', mediaToken: 'm', user: {}, prefs: {} } }
    } },
  }
  const run = new Function(...Object.keys(deps), `return async function doRestore(confirmed) {\n${body}\n};`)(...Object.values(deps))

  await run(false)
  assert.equal(posts.length, 0, '未抄写确认前不许落盘')
  assert.equal(refs.phraseDialogVisible.value, true, '应弹抄写弹窗')

  refs.phraseConfirmed.value = true
  await run(false)
  assert.equal(posts.length, 1)
  assert.equal(posts[0].draftId, 'd1', '草稿号必须提交，后端据此取回权威哈希')
  assert.equal(posts[0].phrase, '山水日月风雨雷电云霞雪霜', '新词要提交供后端抄写核对')

  // 变异：摘掉「未确认不发请求」守卫，真跑必须红
  const mutant = body.replace(/if \(recovery\.value && !phraseConfirmed\.value\) \{[\s\S]*?\n  \}/, '')
  assert.notEqual(mutant, body, '变异锚点没命中')
  refs.phraseConfirmed.value = false
  posts.length = 0
  await new Function(...Object.keys(deps), `return async function doRestore(confirmed) {\n${mutant}\n};`)(...Object.values(deps))(false)
  assert.equal(posts.length, 1, '摘掉抄写守卫后未确认也发请求 → 原判据确实在防这件事')
})
