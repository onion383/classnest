// V11-INCR-33 —— 切档必须作用于账号下所有班
// 此前 POST /security-level 只转当前登录班，其余班保持原档位，界面按当前班显示
// 「已加密」，用户据此认为全班已加密，实际别的班仍明文裸存。
// 判据：真跑 express 路由，断言 convertDbEncryption 逐班调用；变异反证改回单班必红。
const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'security-level-multiclass' })
test.after(() => fx.close())

function loadRouter(calls) {
  const dbm = new Proxy({
    registryFindAllByUsername: () => [{ slug: '@a' }, { slug: '@b' }],
    registryFindBySlug: (s) => ({ slug: s, encrypted: 1 }),
    isProtected: () => false,
    getUnlockSource: () => '',
    accountFindByUsername: () => ({ id: 1, password_hash: 'hash' }),
    accountSetPassword: () => {},
    convertDbEncryption: async (slug, encrypt) => { calls.convert.push({ slug, encrypt }) },
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })

  const authMw = () => (req, _res, next) => {
    req.user = { username: 'teacher', userId: 1, dbSlug: '@a', sid: 'test-sid' }
    next()
  }
  const userStore = { findCredentials: () => ({ password: 'hash' }), updatePassword: () => {}, findById: () => ({ password: 'hash' }) }
  const bcrypt = { hash: async () => 'new-hash', compare: async () => true }
  const secLevel = {
    resolveSecurityLevel: () => 'password',
    securityLevelForBundle: () => 'password',
    bundleNeedsNewPassword: () => true,
  }
  const cred = { revokeAccountSessions: () => {}, rotateAccountSessions: () => ({ sid: 'new-sid' }) }
  const authPolicy = { signOptsFor: () => ({}), daysFor: () => 30 }
  // 2026-12-07 整笔事务：prepare/commit 在 mock 库上是空操作，失败回滚也不做。
  // 这样本判据继续只盯「逐班转换」这一个对象，不被事务脚手架干扰。
  const transition = {
    begin: () => {}, markDone: () => {}, hasIntent: () => false,
    backupDb: (slug) => `backup-${slug}`,
  }
  const rollbackSvc = { rollback: () => ({ rolledBack: true, errors: [] }) }

  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]account\.js$/.test(parent.filename || '')) {
      if (req === '../middleware/auth') return { auth: authMw, SECRET: 'test', TOKEN_COOKIE_MAX_AGE: 1, signMediaToken: () => '' }
      if (req === '../services/userStore') return userStore
      if (req === '../dbManager/dbManager') return dbm
      if (req === '../utils/securityLevel') return secLevel
      if (req === '../services/bcryptAsync') return bcrypt
      if (req === '../services/credentialChange') return cred
      if (req === '../services/authPolicy') return authPolicy
      if (req === '../services/securityTransition') return transition
      if (req === '../services/securityRollback') return rollbackSvc
    }
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve('../../../student-backend/routes/account.js')
  delete require.cache[file]
  try { return require('../../../student-backend/routes/account.js') } finally { Module._load = orig }
}

test('V11-INCR-33 切档密码→明文：两个班都转换，不只当前班', async () => {
  const calls = { convert: [] }
  const router = loadRouter(calls)
  await fx.mount('/api/account', router)
  const r = await fx.call('POST', '/security-level', { level: 'plain', password: 'correct' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  // @pin student-backend/routes/account.js#classSlugs
  assert.deepEqual(calls.convert, [
    { slug: '@a', encrypt: false },
    { slug: '@b', encrypt: false },
  ], '当前班与另一班都要转成明文，否则界面显示与落盘分叉')
})
