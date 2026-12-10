// =========================================================================
// state-lifecycle.test.js —— 模块状态 / 用户级重置（v8 审查 B-6）
//
// 覆盖：F04-01+Q2-13（撤销状态换号复位）、K01-01（退出先收子进程）、
//       K01-02（取消保留续扫断点）、F05-02（后端探活结果必须判）、
//       F06-06（活动加载只认最后一次）、F06-08（登录口令清空）、
//       F02-04（推理开关回滚数据模型）、F04-05（保存队列随用户作废）、
//       SUPP-03（翻页失败回退页码）。
// 变异反证：去掉任一登记/守卫，对应断言即红。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')


test('F04-01 / Q2-13：useUndo 的跳过名单与撤销状态登记到用户级清理', () => {
  const src = read('student-frontend/src/composables/useUndo.js')
  assert.match(src, /import \{ registerUserScopedReset \} from '\.\.\/utils\/userScopedCache\.js'/)
  const fn = src.slice(src.indexOf('registerUserScopedReset(() => {'), src.indexOf('})', src.indexOf('registerUserScopedReset(() => {')))
  for (const key of ['resetUndoSkips()', 'activeCtx = null', '_lastProbe = { key: \'\', at: 0 }', 'undoState.busy = false']) {
    assert.ok(fn.includes(key), `换号清理缺少 ${key}`)
  }
})

test('K01-01：SIGTERM 先通知扫描子进程再退出', () => {
  const src = read('student-backend/app.js')
  const fn = src.slice(src.indexOf("process.on('SIGTERM'"), src.indexOf("process.on('exit'"))
  assert.match(fn, /require\('\.\/scanWorker'\)\.shutdown\(\)/)
  assert.match(fn, /currentServer\.close\(\(\) => finish\(\)\)/)
})

test('K01-02：扫描取消时保留断点行（三处 persistScanClear 前都有取消守卫）', () => {
  const src = read('student-backend/albumScan.js')
  const guards = src.match(/if \(task\.cancelled\) return;/g) || []
  assert.ok(guards.length >= 3, `三条扫描路径都要判取消，实际 ${guards.length} 处`)
  const clears = src.match(/persistScanClear\(conn, albumId, task\.token\)/g) || []
  assert.ok(clears.length >= 3)
})

test('F05-02：引导收尾必须判 waitBackend 返回值', () => {
  const src = read('student-frontend/src/subwindows/setup/Setup.vue')
  // @pin student-frontend/src/subwindows/setup/Setup.vue#waitBackend
  assert.match(src, /const backendReady = await waitBackend\(\)/)
  assert.match(src, /if \(!backendReady\) \{[\s\S]*?errorMsg\.value = '后端尚未就绪，请稍后重试'/)
})

test('F06-06：活动/倒计时加载只认最后一次', () => {
  const src = read('student-frontend/src/views/ActivitiesView.vue')
  assert.match(src, /const loadAllGuard = createLatest\(\)/)
  const fn = src.slice(src.indexOf('async function loadAll()'), src.indexOf('async function refreshActivities'))
  assert.match(fn, /const token = loadAllGuard\.begin\(\)/)
  assert.match(fn, /if \(!loadAllGuard\.isCurrent\(token\)\) return false/)
})

// F06-08 → V9-F06-01 / D-014：真跑 login()，按**分支**看口令清没清。
// 旧断言只检查「函数里出现过 clearPlainPassword()」——把它挪到 catch 里仍会绿，
// 而那样一来登录成功跳转前明文口令还留在内存里（正是要防的）。
const LOGIN = 'student-frontend/src/views/Login.vue'

function buildLogin() {
  const src = read(LOGIN)
  const factory = new Function(
    'loginError', 'loginErrorCode', 'busy', 'username', 'password', 'confirm', 'axios',
    'setToken', 'storeMediaToken', 'setCurrentUser', 'router',
    `${extractFunctionDecl(src, 'clearPlainPassword')}
${extractFunctionDecl(src, 'login')}
return { login, clearPlainPassword };`,
  )
  return (post) => {
    const state = {
      loginError: { value: '' }, loginErrorCode: { value: '' }, busy: { value: false },
      username: { value: 'teacher' }, password: { value: 'plain-secret' },
      confirm: { value: 'plain-secret' },
      token: null, media: null, user: null, pushed: [],
    }
    const api = factory(
      state.loginError, state.loginErrorCode, state.busy, state.username, state.password, state.confirm,
      { post },
      (t) => { state.token = t },
      (m) => { state.media = m },
      (u) => { state.user = u },
      { push: (p) => state.pushed.push(p) },
    )
    return { ...state, api }
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

test('F06-08 行为：登录成功 → 跳转前清掉明文口令（password + confirm）', async () => {
  const env = buildLogin()(async () => ({ data: { token: 'tk', mediaToken: 'mt', user: { id: 1 } } }))
  env.api.login()
  await settle()
  assert.deepEqual(env.pushed, ['/'], '成功后应跳转')
  assert.equal(env.password.value, '', '跳转前必须清口令 —— 否则明文一直留在内存里')
  assert.equal(env.confirm.value, '', '确认框里的明文同样要清')
  assert.equal(env.busy.value, false, 'finally 必须收掉 busy')
  assert.equal(env.loginError.value, '')
})

test('F06-08 行为：登录失败 → 清口令并把错误写进表单，不跳转', async () => {
  const env = buildLogin()(async () => { throw { response: { data: { error: '密码错误' } } } })
  env.api.login()
  await settle()
  assert.deepEqual(env.pushed, [], '失败不能跳转')
  assert.equal(env.loginError.value, '密码错误', '后端原因要显示出来')
  assert.equal(env.loginErrorCode.value, '', '密码错不是迁移失败：不许挂「从备份恢复」那种重手段')
  assert.equal(env.password.value, '', '失败也要清空，方便用户重试且不留明文')
  assert.equal(env.busy.value, false)
})

test('变异反证：把 clearPlainPassword() 从成功分支挪走，成功判据必须失败', async () => {
  const src = read(LOGIN)
  const decl = extractFunctionDecl(src, 'login').replace('\n    clearPlainPassword();', '')
  assert.notEqual(decl, extractFunctionDecl(src, 'login'), '变异没匹配到成功分支里的清口令调用')
  const factory = new Function(
    'loginError', 'loginErrorCode', 'busy', 'username', 'password', 'confirm', 'axios',
    'setToken', 'storeMediaToken', 'setCurrentUser', 'router',
    `${extractFunctionDecl(src, 'clearPlainPassword')}
${decl}
return { login, clearPlainPassword };`,
  )
  const password = { value: 'plain-secret' }
  const state = { loginError: { value: '' }, loginErrorCode: { value: '' }, busy: { value: false }, username: { value: 'u' }, confirm: { value: '' } }
  const api = factory(state.loginError, state.loginErrorCode, state.busy, state.username, password, state.confirm,
    { post: async () => ({ data: { token: 't', user: {} } }) },
    () => {}, () => {}, () => {}, { push: () => {} })
  api.login()
  await settle()
  assert.equal(password.value, 'plain-secret',
    '挪走清口令后明文仍在 —— 说明「成功分支必须清」这条判据抓得住（旧的源码出现性断言抓不住）')
})

test('F02-04：推理开关失败回滚数据模型，不只回滚 DOM', () => {
  const src = read('student-frontend/src/components/dialogs/AiSettingsDialog.vue')
  const fn = src.slice(src.indexOf('async function toggleReasoning'), src.indexOf('// 添加模型成功后的回调'))
  assert.match(fn, /m\.reasoning = !on/)
})

test('F04-05：桌面挂件保存队列随用户重置，并在执行时复查 appsLoaded', () => {
  const src = read('student-frontend/src/subwindows/desktop-widget/DesktopWidget.vue')
  const reset = src.slice(src.indexOf('function resetBusinessState()'), src.indexOf('function onAuthChanged()'))
  assert.match(reset, /appsSaveQueue = Promise\.resolve\(\)/)
  const put = src.slice(src.indexOf('const put = () =>'), src.indexOf('appsSaveQueue = appsSaveQueue.catch'))
  assert.match(put, /if \(!appsLoaded\.value\) return undefined/)
})

test('SUPP-03：翻页失败回退页码并恢复加载更多', () => {
  const src = read('student-frontend/src/components/base/SearchDialog.vue')
  const fn = src.slice(src.indexOf('async function fetchRemoteSearch'), src.indexOf('function showMoreRemote'))
  assert.match(fn, /remotePage\.value = Math\.max\(0, remotePage\.value - 1\)/)
  assert.match(fn, /remoteHasMore\.value = true/)
})
