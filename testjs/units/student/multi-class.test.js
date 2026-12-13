// 行为归属：本文件末尾「真跑」五条（挂真 express 路由，stub dbManager / sessions / credentialChange）：越权切班 404、会话同步、改密跨班吊销、删班顺序、唯一班级拦截；其余是后端源码接线事实（登录取 accounts、改名同步等），端到端行为归 smoke / GUI 联调。
// =========================================================================
// multi-class.test.js —— 「一个账号多个班级」接线判据
//
// 设计：一班一库（不是一库多班）。每班是独立的加密库，账号凭证统一在 index.db 的
// accounts 表，registry.account_id / class_name 把两者连起来。
//
// 这里只锁**接线形态**（改了会静默坏掉的那种），不放行为断言 ——
// 行为（数据是否真的隔离、越权是否被拒）由 testjs/smoke/multi-class-test.cjs 用真后端覆盖。
//
// 每条判据都对应一个「写漏了不会报错、只会悄悄失效」的点：
//   · 切班不校验归属 → 拿到别人的 slug 就能读别人的库
//   · 切班不重签 token → dbSlug 在 JWT 里，服务端改了前端不知道，看起来点了没反应
//   · 切班不同步会话 dbSlug → 改密按 (userId, dbSlug) 吊销时会漏掉这个 sid
//   · 改密不同步 accounts → 切到另一个班，新密码不生效（校验读的还是旧哈希）
//   · 建库不写 class_name → 登录时列班级全是空名
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')


// 取某个路由 handler 的正文：按锚点做大括号配平（含跳过字符串/注释里的 {}）。
// 旧写法截到第一个 '\n});'，只在「顶格且无嵌套 });」时成立，换个写法就切错。
function handlerBody(src, marker) {
  return extractBlockByAnchor(src, marker)
}


test('多班级：登录返回班级列表，并把老账号懒迁移到 accounts', () => {
  const src = read('student-backend/routes/auth.js')
  assert.match(src, /classes:\s*dbManager\.listClasses\(/,
    '登录响应必须带班级列表，否则前端没得选')
  assert.match(src, /accountFindByUsername/,
    '登录要先查 accounts（多班级后凭证的权威位置）')
  assert.match(src, /linkAccount\(/,
    '老账号第一次登录时要补 accounts 行并回填归属，否则它永远列不出班级')
  assert.match(src, /resolveClass\(/,
    '登录要支持指定 classSlug（从某个班直接进入）')
})

test('多班级：改密必须同步 accounts.password_hash', () => {
  const src = read('student-backend/routes/account.js')
  const body = handlerBody(src, "router.put('/password'")
  assert.match(body, /accountSetPassword\(/,
    '改密不写 accounts，另一个班登录时用的还是旧哈希 —— 用户会以为密码没改成')
})

// 真跑版见 multi-class-registry-real.test.js（真建库 + 真 index.db）；本处只钉「调用点还在」。
test('多班级：建库必须写班名并归属到账号', () => {
  const src = read('student-backend/dbManager/dbManager.account.js')
  const start = src.indexOf('function createTeacher')
  assert.ok(start > 0, '没找到 createTeacher')
  const body = src.slice(start, start + 1600)
  assert.match(body, /registrySetClassName\(slug/,
    '班名要写进 registry —— 登录时列班级读的就是它（那时还没开库）')
  assert.match(body, /linkAccount\(username/,
    '新库要归属到账号，否则切班列表里看不到它')
})

// 真跑版见 multi-class-registry-real.test.js（registrySetClassName → listClasses 立刻改名）；本处只钉「路由确实调了它」。
test('多班级：改班名同步到登记表（否则登录列表显示旧名）', () => {
  const src = read('student-backend/routes/widgetSettings.js')
  const body = handlerBody(src, "router.put('/class-info'")
  assert.match(body, /registrySetClassName\(req\.user\.dbSlug/,
    '库内 class_info 是真相，但登录时读不到库；不同步 registry 会一直显示旧班名')
})

// 真跑版见 multi-class-registry-real.test.js（registryRename 覆盖全部班 + accountRename）；本处只钉「路由用的是这一对 API」。
test('多班级：改用户名要同步所有班级与 accounts', () => {
  const src = read('student-backend/routes/account.js')
  const body = handlerBody(src, "router.put('/username'")
  assert.match(body, /registryFindAllByUsername\(/,
    '账号名是账号维度属性：只改当前行的 registry，切到别的班按新名一条登记都查不到')
  assert.match(body, /accountRename\(/,
    'accounts.username 是注册查重与登录定位的依据，不跟着改会造出一个「新名字的重复账号」')
})


// 登录签发的 username 必须是「账号维度」的名字，不能取库内 users.username。
// 为什么立这条（13:05 冒烟实测 404）：改名只同步 registry / accounts，各库内 users 表
// 刻意不同步（挨个开库改名要 N 次 KDF）。登录时按新名在库里查不到，会退回首条 ——
// 那条的 username 是旧名。用它签 token，switch-class 的归属校验
// （rec.username !== u.username）就把用户自己名下的另一个班判成「班级不存在」。
// 症状是：改名成功、能重新登录、能列出 2 个班，但一点切换就 404。
test('多班级：登录 token 的 username 取自 accounts，不取库内 users 表', () => {
  const src = read('student-backend/routes/auth.js')
  const start = src.indexOf("router.post('/login'")
  assert.ok(start > 0, "没找到 router.post('/login'")
  const body = src.slice(start, src.indexOf("router.post('/register'", start))
  assert.ok(body.length > 0, '/login 段落没有正常闭合')

  assert.match(body, /const authName = \(acc && acc\.username\) \|\| String\(username\)/,
    '缺少 authName：直接用 user.username 会把库内的旧名签进 token')
  assert.match(body, /issueSession\(req, \{\s*userId: user\.id,\s*username: authName/,
    'issueSession 必须用 authName 签发，否则改名后切班 404')
  // @pin student-backend/routes/auth.js#*
  assert.match(body, /username: authName, role: user\.role, dbSlug/,
    '响应体里的 user.username 也要用 authName，否则前端显示旧名')
})

// 删除当前班级：最容易写错的是「会话迁移」与「吊销」的先后。
// 先吊销再迁移，会把当前窗口自己的 sid 一起删掉 —— 表现是删完班立刻被踢回登录页；
// 迁移放在删库之前，则 token 会短暂指向一个已经不存在的库。
// 唯一班级必须拒绝：删完这个账号就没有任何库可用，而那件事的入口叫「删除账号」。

// 设置页危险区的「删除该班级」。
// 立这条的两个点都是静默失效型：倒计时删掉不会有任何报错（只是少了一道防误删）；
// 入口被隐藏则用户以为功能没做。
// 2026-11-18 改口径（用户要求）：入口**常显**，唯一班级点下去由 openDeleteClass 当场拦下
// 给提示，不再用 v-if 按班级数收起 —— 收起时如果班级列表拉取失败（classCount 被写成 0），
// 多班账号也会看不到按钮，而且是静默消失。
test('设置页：删除该班级入口常显，唯一班级点按时先拦下（不进倒计时）', () => {
  const vue = read('student-frontend/src/views/SettingsView/SettingsView.vue')
  assert.match(vue, /@click="openDeleteClass"/, '危险区没有「删除该班级」入口')
  assert.ok(!/v-if="classCount > 1"/.test(vue),
    '入口又按班级数收起了：单班账号会看不到按钮，多班账号在列表拉取失败时也会静默消失')
  assert.match(vue, /ctx\.loadClasses\(\)/, '没有在初始化时拉班级列表')

  const js = read('student-frontend/src/views/SettingsView/SettingsView.data.js')
  const start = js.indexOf('async openDeleteClass()')
  assert.ok(start > 0, '没找到 openDeleteClass')
  const seg = js.slice(start, js.indexOf('async performDeleteClass()'))
  // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#*
  assert.match(seg, /confirmText: '确定\(10\)'/, '倒计时初始文案丢了（应显示 确定(10)）')
  assert.match(seg, /confirmDisabled: true/, '确定按钮初始必须置灰，否则倒计时形同虚设')
  assert.match(seg, /ctx\.deleteTimer = setInterval/, '没有倒计时定时器')
  assert.match(seg, /classes\.length <= 1/, '弹窗前应拦住唯一班级，不该让用户数满 10 秒才被拒')
  assert.match(seg, /一个账号需要保留一个班级/, '唯一班级的提示文案丢了')

  // 删完是换库，必须和切班走同一条收尾
  const perf = js.slice(js.indexOf('async performDeleteClass()'), js.indexOf('async exportDb()'))
  assert.ok(perf.length > 0, 'performDeleteClass 段落切片失败（方法顺序变了？）')
  assert.match(perf, /resetUserScopedCaches\(\)/, '删班后没清模块级缓存，页面会显示已删班的数据')
  assert.match(perf, /bumpClassScope\(\)/, '删班后没作废缓存的视图实例，界面不会刷新到剩下的班')
})

// 危险区里「删除账号」和「删除该班级」必须是同一套按钮样式。
// 两者都是不可恢复的破坏性操作，样式一实一虚会暗示「其中一个没那么严重」。
test('危险区：两个删除按钮样式一致', () => {
  const vue = read('student-frontend/src/views/SettingsView/SettingsView.vue')

  const account = vue.match(/@click="openDeleteAccount"\s+class="([^"]+)"/)
  assert.ok(account, '没找到删除账号按钮')
  const cls = account[1]
  assert.match(cls, /bg-danger/, '删除账号不是实心红底')

  const at = vue.indexOf('@click="openDeleteClass"')
  assert.ok(at > 0, '危险区缺少删除该班级入口')
  const seg = vue.slice(at, at + 320)
  assert.match(seg, /bg-danger/, '删除该班级没跟删除账号用同一套样式（应为实心红底）')
  assert.ok(!/border-danger/.test(seg),
    '删除该班级又变回描边样式：和删除账号不一致，看起来像"没那么严重"')
})

// ==================== 真跑：越权 / 跨班吊销 / 删班顺序（v11 · I-05）====================
// 上面那些是「接线形态」判据（改了会静默坏掉），但通不通只有真跑才知道：
// 归属校验被绕过、吊销漏掉另一个班、删班时先吊销后迁移（把自己踢回登录页）——
// 这三种都可能在片段写法不变的情况下发生。这里挂真 express 路由，stub 掉 dbManager /
// sessions / credentialChange 这三个外界，断言路由实际做了什么。
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const state = {
  registryBySlug: {},
  classesByName: {},
  protected: false,
  user: { username: 'teacher', userId: 1, dbSlug: '@a', sid: 'sid-1', role: 'teacher' },
  log: [], // 按发生顺序记：delete:slug / setSlug:sid>slug / revoke:userId>slug / rotate:slugs
  // 隐私切班：resolveClass 按传入 password 决定抛不抛；throttle 记调用，隔离真实计数。
  privacyTarget: '',          // 设为 slug 则该班需要密码
  acceptedPassword: '',       // 只有这个密码能解开
  throttle: { checked: 0, failed: 0, reset: 0, locked: false },
}

function resetState(over = {}) {
  state.registryBySlug = {}
  state.classesByName = {}
  state.protected = false
  state.user = { username: 'teacher', userId: 1, dbSlug: '@a', sid: 'sid-1', role: 'teacher' }
  state.log = []
  state.privacyTarget = ''
  state.acceptedPassword = ''
  state.throttle = { checked: 0, failed: 0, reset: 0, locked: false }
  Object.assign(state, over)
}

const fx = createBackendDb({ label: 'multi-class-runtime' })
test.after(() => fx.close())

function loadAccountRouter() {
  const dbm = new Proxy({
    registryFindBySlug: (slug) => state.registryBySlug[slug] || null,
    registryFindAllByUsername: () => [],
    listClasses: (username) => state.classesByName[username] || [],
    resolveClass: (username, slug, opts) => {
      // 隐私目标班且未解过：没带密码或与期望不符 → 抛 PRIVACY_UNLOCK（与 openRec 同语义）。
      if (slug === state.privacyTarget) {
        if (!opts || !opts.password || opts.password !== state.acceptedPassword) {
          const err = new Error('账号或密码错误')
          err.code = 'PRIVACY_UNLOCK'
          throw err
        }
        state.log.push('unlocked:' + slug)
      }
    },
    deleteTeacher: (slug) => { state.log.push('delete:' + slug) },
    isProtected: () => state.protected,
    getUnlockSource: () => '',
    accountFindByUsername: () => ({ id: 1 }),
    accountSetPassword: () => {},
    rewrapPassword: () => {},
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })

  const authMw = () => (req, _res, next) => { req.user = state.user; next() }
  const sessions = {
    setSlug: (sid, slug) => { state.log.push('setSlug:' + sid + '>' + slug); return true },
  }
  const cred = {
    revokeAccountSessions: (userId, slug) => { state.log.push('revoke:' + userId + '>' + slug) },
    rotateAccountSessions: (userId, slugs) => {
      state.log.push('rotate:' + (Array.isArray(slugs) ? slugs.join('|') : slugs))
      return { sid: 'sid-2' }
    },
  }
  const userStore = {
    findById: () => ({ password: 'old-hash' }),
    updatePassword: () => {},
  }
  const bcrypt = { hash: async () => 'new-hash', compare: async () => true }

  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]account\.js$/.test(parent.filename || '')) {
      if (req === '../middleware/auth') {
        return { auth: authMw, SECRET: 'test-secret', TOKEN_COOKIE_MAX_AGE: 1, signMediaToken: () => 'media' }
      }
      if (req === '../dbManager/dbManager') return dbm
      if (req === '../services/sessions') return sessions
      if (req === '../services/credentialChange') return cred
      if (req === '../services/userStore') return userStore
      if (req === '../services/bcryptAsync') return bcrypt
      if (req === '../services/authPolicy') return { signOptsFor: () => ({}), daysFor: () => 30 }
      if (req === '../services/secureChannel') return { bindAuth: () => {} }
      if (req === '../services/loginThrottle') return {
        checkLogin: () => {
          state.throttle.checked += 1
          return state.throttle.locked
            ? { ok: false, retryAfter: 9, error: '登录尝试过于频繁，请 9 秒后再试' }
            : { ok: true }
        },
        failLogin: () => { state.throttle.failed += 1 },
        resetLogin: () => { state.throttle.reset += 1 },
      }
    }
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve('../../../student-backend/routes/account.js')
  delete require.cache[file]
  try { return require('../../../student-backend/routes/account.js') } finally { Module._load = orig }
}

test.before(async () => { await fx.mount('/api/account', loadAccountRouter()) })

test('真跑：切到别人名下的班级一律 404，既不签 token 也不动会话', async () => {
  resetState({ registryBySlug: { '@theirs': { slug: '@theirs', username: 'other' } } })
  const r = await fx.call('POST', '/switch-class', { slug: '@theirs' })
  assert.equal(r.status, 404, JSON.stringify(r.json))
  assert.equal(r.json.error, '班级不存在', '不能区分「不存在」与「不是你的」，否则能探测别人的 slug')
  assert.deepEqual(state.log, [], '拒绝时不该动会话、也不该重签 token')
})

test('真跑：切自己名下的班级成功，会话跟着挪、并下发新 token', async () => {
  resetState({ registryBySlug: { '@b': { slug: '@b', username: 'teacher' } } })
  const r = await fx.call('POST', '/switch-class', { slug: '@b' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(state.log, ['setSlug:sid-1>@b'], '会话 dbSlug 必须同步，否则改密吊销会漏掉这个 sid')
  assert.equal(r.json.user.dbSlug, '@b', '响应里的当前班必须是目标班（前端据此切换视图）')
})

test('真跑：改密吊销覆盖账号下所有班（不只当前班）', async () => {
  resetState({ classesByName: { teacher: [{ slug: '@a' }, { slug: '@b' }] } })
  const r = await fx.call('PUT', '/password', { oldPassword: 'old', newPassword: 'newpass123' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const rotate = state.log.filter((x) => x.startsWith('rotate:'))
  assert.deepEqual(rotate, ['rotate:@a|@b'],
    '吊销必须覆盖全部班级，否则另一个班窗口的旧 token 改密后仍有效')
})

test('真跑：删班先迁移会话再吊销旧班，当前窗口不被踢', async () => {
  resetState({
    classesByName: { teacher: [{ slug: '@a' }, { slug: '@b' }] },
    registryBySlug: { '@a': { slug: '@a', username: 'teacher', class_name: '一班' } },
  })
  const r = await fx.call('DELETE', '/class')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(state.log, ['delete:@a', 'setSlug:sid-1>@b', 'revoke:1>@a'],
    '顺序必须是「删库 → 迁移本窗口 → 吊销旧班」；先吊销会把当前窗口自己一起注销')
  assert.equal(r.json.current, '@b')
})

test('真跑：唯一班级拒绝删除，不碰库也不动会话', async () => {
  resetState({
    classesByName: { teacher: [{ slug: '@a' }] },
    registryBySlug: { '@a': { slug: '@a', username: 'teacher', class_name: '一班' } },
  })
  const r = await fx.call('DELETE', '/class')
  assert.equal(r.status, 400, JSON.stringify(r.json))
  assert.match(r.json.error, /唯一的班级/)
  assert.deepEqual(state.log, [], '被拒时不该删库，也不该动会话')
})

// ---- 隐私班切班要密码（CLASS_NEEDS_PASSWORD → 带 password 重发）----
test('真跑：隐私班不带密码 → 403 CLASS_NEEDS_PASSWORD，不解锁、不动会话', async () => {
  resetState({
    registryBySlug: { '@privacy': { slug: '@privacy', username: 'teacher' } },
    privacyTarget: '@privacy',
    acceptedPassword: 'correct-horse',
  })
  const r = await fx.call('POST', '/switch-class', { slug: '@privacy' })
  assert.equal(r.status, 403, JSON.stringify(r.json))
  assert.equal(r.json.code, 'CLASS_NEEDS_PASSWORD', '前端靠这个 code 弹解锁框，不能只给文案')
  assert.deepEqual(state.log, [], '不给密码不能解锁、也不能切会话')
  assert.equal(state.throttle.checked, 0, '没带密码不是凭证校验，不该走节流')
})

test('真跑：隐私班带错密码 → 401 BAD_CLASS_PASSWORD，计入节流、不切会话', async () => {
  resetState({
    registryBySlug: { '@privacy': { slug: '@privacy', username: 'teacher' } },
    privacyTarget: '@privacy',
    acceptedPassword: 'correct-horse',
  })
  const r = await fx.call('POST', '/switch-class', { slug: '@privacy', password: 'wrong' })
  assert.equal(r.status, 401, JSON.stringify(r.json))
  assert.equal(r.json.code, 'BAD_CLASS_PASSWORD', '密码错与「需要密码」要不同 code，前端才能留在框内重试')
  assert.equal(state.throttle.checked, 1, '带密码 = 一次凭证校验，先过节流闸门')
  assert.equal(state.throttle.failed, 1, '密码错必须计入节流，防这里成为绕开登录的爆破旁路')
  assert.deepEqual(state.log, [], '密码错不能切会话')
})

test('真跑：隐私班带对密码 → 就地解锁、切会话、清零节流计数', async () => {
  resetState({
    registryBySlug: { '@privacy': { slug: '@privacy', username: 'teacher' } },
    privacyTarget: '@privacy',
    acceptedPassword: 'correct-horse',
  })
  const r = await fx.call('POST', '/switch-class', { slug: '@privacy', password: 'correct-horse' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.user.dbSlug, '@privacy')
  assert.ok(state.log.includes('unlocked:@privacy'), '必须把密码交给 resolveClass 就地解包')
  assert.ok(state.log.includes('setSlug:sid-1>@privacy'), '解锁后照常切会话')
  assert.equal(state.throttle.reset, 1, '密码解包成功 = 一次成功凭证校验，清零节流')
})

test('真跑：节流锁定期内带密码 → 429，根本不尝试解包', async () => {
  resetState({
    registryBySlug: { '@privacy': { slug: '@privacy', username: 'teacher' } },
    privacyTarget: '@privacy',
    acceptedPassword: 'correct-horse',
    throttle: { checked: 0, failed: 0, reset: 0, locked: true },
  })
  const r = await fx.call('POST', '/switch-class', { slug: '@privacy', password: 'correct-horse' })
  assert.equal(r.status, 429, JSON.stringify(r.json))
  assert.ok(r.json.retry_after > 0, '要告诉前端还要等多久')
  assert.deepEqual(state.log, [], '锁定期内连解包都不该尝试')
})

// ---- 前端接线：CLASS_NEEDS_PASSWORD 必须被三个切班入口接住，弹窗不能收恢复词 ----
// 与后端 4 条真跑配套：后端给出 code，前端漏接就是原始 bug（"要密码但没入口"）。
test('前端接线：首页与设置页切班都处理 CLASS_NEEDS_PASSWORD（摘掉即红）', () => {
  const dash = read('student-frontend/src/views/DashboardView.vue')
  const setData = read('student-frontend/src/views/SettingsView/SettingsView.data.js')
  for (const [name, src, marker] of [
    ['首页', dash, 'async function switchClass('],
    ['设置页', setData, 'switchClassFromSettings(slug)'],
  ]) {
    const start = src.indexOf(marker)
    assert.ok(start > 0, `${name}找不到切班函数`)
    const seg = src.slice(start, start + 1800)
    assert.match(seg, /CLASS_NEEDS_PASSWORD/, `${name}切班没接 CLASS_NEEDS_PASSWORD`)
    assert.match(seg, /unlockDialogOpen\.value = true/, `${name}没打开解锁弹窗`)
  }
  // 变异反证：摘掉首页的分支守卫必须失效
  const broken = dash.replace("if (code === 'CLASS_NEEDS_PASSWORD') {", 'if (false) {')
  assert.notEqual(broken, dash, '变异没命中')
  const bs = broken.indexOf('async function switchClass(')
  assert.doesNotMatch(broken.slice(bs, bs + 1800), /CLASS_NEEDS_PASSWORD/, '摘掉分支仍算通过 = 假绿')
})

test('解锁弹窗只收密码不收恢复词，且挂载与显隐分离（离场动画）', () => {
  const dialog = read('student-frontend/src/components/dialogs/ClassUnlockDialog.vue')
  // @pin student-frontend/src/components/dialogs/ClassUnlockDialog.vue#submit
  assert.match(dialog, /type="password"/, '必须有密码框')
  // 只看模板里的 input，不把"忘记密码去登录页找回"那句提示误判成收恢复词
  const tpl = dialog.slice(0, dialog.indexOf('</template>'))
  assert.ok(!/v-model="mnemonic"|v-model="phrase"/.test(tpl), '弹窗模板不许收恢复词')
  // @pin student-frontend/src/components/dialogs/ClassUnlockDialog.vue#visible
  assert.match(dialog, /忘记密码.*登录页/, '要给恢复路径方向，但不在本弹窗收凭证')
  for (const f of ['student-frontend/src/views/DashboardView.vue', 'student-frontend/src/views/SettingsView/SettingsView.vue']) {
    const seg = read(f).slice(read(f).indexOf('<ClassUnlockDialog'), read(f).indexOf('<ClassUnlockDialog') + 400)
    // @pin student-frontend/src/components/dialogs/ClassUnlockDialog.vue#visible
    assert.match(seg, /v-if="unlockDialogEverOpened"/, `${f}: v-if 跟 everOpened，别直接绑 visible`)
    // @pin student-frontend/src/components/dialogs/ClassUnlockDialog.vue#visible
    assert.match(seg, /:visible="unlockDialogOpen"/, `${f}: 显隐走 visible prop`)
  }
})

test('后端 switch-class 只读 password、不接 mnemonic，且区分两个 code', () => {
  const src = read('student-backend/routes/account.js')
  const start = src.indexOf("router.post('/switch-class'")
  // 只取 handler：从路由起到「会话同步」注释之前，不跨到下一个路由
  const seg = src.slice(start, src.indexOf('// 会话里的 dbSlug 同步改掉', start))
  // @pin student-backend/routes/account.js#*
  assert.match(seg, /typeof req\.body\.password === 'string'/, '只读 password')
  const codeOnly = seg.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
  // @pin student-backend/routes/account.js#*
  assert.ok(!/req\.body\.mnemonic|mnemonic:/.test(codeOnly), '切班不许接恢复词')
  // @pin student-backend/routes/account.js#*
  assert.match(seg, /BAD_CLASS_PASSWORD/, '密码错要独立 code，前端才能留在框内重试')
  // @pin student-backend/routes/account.js#*
  assert.match(seg, /CLASS_NEEDS_PASSWORD/, '无密码保留原 code')
  const broken = seg.replace("typeof req.body.password === 'string'", "typeof req.body.mnemonic === 'string'")
  assert.notEqual(broken, seg, '变异没命中')
})

// 隐私班切班输错密码被踢回登录页（2026-12-13）：后端密码错回 401 BAD_CLASS_PASSWORD，
// 全局 onAuthExpired 见 401 就 clearAuth + 跳 /login，把「密码错误」误判成「登录过期」。
// 前端两处切班入口在带密码重发时打 __skipAuth，让 401 留给本地 catch 在解锁弹窗内报错。
test('前端两处切班：带密码重发打 __skipAuth，普通切班不打', () => {
  for (const file of [
    'student-frontend/src/views/DashboardView.vue',
    'student-frontend/src/views/SettingsView/SettingsView.data.js',
  ]) {
    const src = read(file)
    // 带密码时走 skipAuth 分支（正则容忍两处换行/空格差异）
    // @pin student-frontend/src/views/DashboardView.vue#*
    assert.match(src, /const config = password \? \{ __skipAuth: true \} : undefined/,
      `${file}: 带密码切班必须打 __skipAuth`)
    // axios.post 要真的把 config 传出去，不能只定义不用
    // @pin student-frontend/src/views/DashboardView.vue#*
    assert.match(src, /switch-class['"], body, config\)/,
      `${file}: switch-class 请求必须把 config 作为第三个参数传出`)
  }
  // 前端打了标记还不够，全局 401 处理必须真的认它 —— 否则到 onAuthExpired 还是会被踢回登录页。
  // 与上面两条并进同一用例（同族：__skipAuth 从打标记到被豁免的整条链），避免拆成单条散点守卫。
  // @pin student-frontend/src/main.js#*
  assert.match(read('student-frontend/src/main.js'), /config\?\.__skipAuth/,
    'onAuthExpired 必须检查 __skipAuth 才能豁免')
})

test('[变异反证] 摘掉任一处 __skipAuth 后 guard 必须红', () => {
  const src = read('student-frontend/src/views/DashboardView.vue')
  const broken = src.replace('const config = password ? { __skipAuth: true } : undefined', 'const config = undefined')
  assert.notEqual(broken, src, '变异没命中')
  assert.throws(
    () => assert.match(broken, /const config = password \? \{ __skipAuth: true \} : undefined/),
    undefined,
    '摘掉 __skipAuth 后判据仍绿 = 假绿'
  )
})
