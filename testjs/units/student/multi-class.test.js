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
}

function resetState(over = {}) {
  state.registryBySlug = {}
  state.classesByName = {}
  state.protected = false
  state.user = { username: 'teacher', userId: 1, dbSlug: '@a', sid: 'sid-1', role: 'teacher' }
  state.log = []
  Object.assign(state, over)
}

const fx = createBackendDb({ label: 'multi-class-runtime' })
test.after(() => fx.close())

function loadAccountRouter() {
  const dbm = new Proxy({
    registryFindBySlug: (slug) => state.registryBySlug[slug] || null,
    registryFindAllByUsername: () => [],
    listClasses: (username) => state.classesByName[username] || [],
    resolveClass: () => {},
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
