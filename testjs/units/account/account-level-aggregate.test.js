// V11-INCR-03 / INCR-31 —— 账号级语义不能只看首班
// 多班账号里「隐私开关 / 改密重包 / 等级显示」此前各按不同的单行 registry 判定，
// 导致改密后其余班用旧密码包裹（整班锁死）、明文班被显示成已加密。
// 判据：真跑账号层函数（stub 纯密钥原语，不 stub 被测逻辑）+ 变异反证。
const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')

function loadAccount(recs, opts = {}) {
  const calls = { setPasswordWrap: [], setPrivacy: [], clearPrivacy: [], unlocked: [], unlockTries: 0 }
  const base = new Proxy({
    registryFindAllByUsername: () => recs,
    registryFindByUsername: () => recs[0],
    registryFindBySlug: (s) => recs.find((r) => r.slug === s),
    registrySetPasswordWrap: (slug, salt, wrapped, kdf) => calls.setPasswordWrap.push({ slug, salt, wrapped, kdf }),
    registrySetPrivacy: (slug, data) => calls.setPrivacy.push({ slug, data }),
    registryClearPrivacy: (slug, wrapped) => calls.clearPrivacy.push({ slug, wrapped }),
    unwrapKey: () => Buffer.alloc(32, 9),
    wrapKey: (key) => Buffer.concat([Buffer.from('master:'), Buffer.from(key)]),
    unwrapKeyByPrivacySecret: (_wrapped, password) => {
      calls.unlockTries += 1
      if (opts.badSlug && calls.unlockTries >= 2) throw new Error('密码错误')
      if (password !== 'correct') throw new Error('密码错误')
      return Buffer.alloc(32, 7)
    },
    wrapKeyByPrivacySecret: (_key, password) => Buffer.from(`wrapped:${password}`),
    newPrivacySalt: () => 'salt',
    serializeScryptParams: () => 'kdf-params',
    getUnlockedKey: () => null,
    setUnlockedKey: (slug) => calls.unlocked.push(slug),
  }, { get: (t, p) => (p in t ? t[p] : () => undefined) })

  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (req === './dbManager.base') return base
    if (req === './dbManager.conn') return { getConn: () => ({}), evictConn: () => {} }
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve('../../../student-backend/dbManager/dbManager.account.js')
  delete require.cache[file]
  try { return { api: require('../../../student-backend/dbManager/dbManager.account.js'), calls } }
  finally { Module._load = orig }
}

const rec = (slug, protect = 1, encrypted = 1) => ({
  slug, protect, encrypted,
  wrapped_by_password: `wrap-${slug}`, wrapped_by_mnemonic: `mnem-${slug}`,
  kdf_params_password: 'kdf-params',
})

test('V11-INCR-31：首班非隐私 + 次班隐私 → isProtected 为 true', () => {
  const { api } = loadAccount([rec('first', 0), rec('second', 1)])
  // @pin student-backend/dbManager/dbManager.account.js#isProtected
  assert.equal(api.isProtected('teacher'), true, '任一班开隐私就按隐私处理')
  const plain = loadAccount([rec('first', 0), rec('second', 0)])
  assert.equal(plain.api.isProtected('teacher'), false)
})

test('V11-INCR-03：改密逐班重包，两个隐私班都拿到新密码', () => {
  const { api, calls } = loadAccount([rec('first'), rec('second')])
  const out = api.rewrapPassword('teacher', { oldPassword: 'correct', newPassword: 'newpass' })
  // @pin student-backend/dbManager/dbManager.account.js#rewrapPassword
  assert.deepEqual(out.slugs, ['first', 'second'])
  assert.deepEqual(calls.setPasswordWrap.map((x) => x.slug), ['first', 'second'], '不能只包首班')
  assert.ok(calls.setPasswordWrap.every((x) => x.wrapped.toString() === 'wrapped:newpass'))
})

test('V11-INCR-03：某班解不开时整批不写，不留「首班已换其余未换」', () => {
  const { api, calls } = loadAccount([rec('first'), rec('second')], { badSlug: true })
  assert.throws(() => api.rewrapPassword('teacher', { oldPassword: 'correct', newPassword: 'newpass' }), /密码错误/)
  assert.equal(calls.setPasswordWrap.length, 0, '全部解开之前不许写任何一班')
})

test('V11-INCR-33 隐私开关逐班开启：加密班都包裹，明文库跳过', () => {
  const { api, calls } = loadAccount([rec('a', 0), rec('b', 0), rec('plain', 0, 0)])
  const out = api.enablePrivacy('teacher', { password: 'correct', mnemonic: '恢复词' })
  // @pin student-backend/dbManager/dbManager.account.js#enablePrivacy
  assert.deepEqual(out.slugs, ['a', 'b'], '两个加密班都要包，不能只有首班')
  assert.deepEqual(calls.setPrivacy.map((x) => x.slug), ['a', 'b'])
  assert.equal(calls.setPrivacy[0].data.wrappedByMnemonic.toString().startsWith('wrapped:'), true)
})

test('V11-INCR-33 隐私开关逐班关闭：先全解开再统一写', () => {
  const { api, calls } = loadAccount([rec('a'), rec('b')])
  const out = api.disablePrivacy('teacher', { password: 'correct' })
  // @pin student-backend/dbManager/dbManager.account.js#disablePrivacy
  assert.deepEqual(out.slugs, ['a', 'b'])
  assert.deepEqual(calls.clearPrivacy.map((x) => x.slug), ['a', 'b'])
  const bad = loadAccount([rec('a'), rec('b')], { badSlug: true })
  assert.throws(() => bad.api.disablePrivacy('teacher', { password: 'correct' }), /密码错误/)
  assert.equal(bad.calls.clearPrivacy.length, 0, '某班密码不对时不许留下半开半关')
})

test('V11-INCR-33：任一班明文 → 等级显示 plain，不按当前班显示已加密', () => {
  const dbm = {
    registryFindAllByUsername: () => [rec('plain', 0, 0), rec('enc', 0, 1)],
    registryFindBySlug: (s) => (s === 'enc' ? rec('enc', 0, 1) : rec('plain', 0, 0)),
    isProtected: () => false,
  }
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (req === '../dbManager/dbManager') return dbm
    return orig.call(this, req, parent, isMain)
  }
  const file = require.resolve('../../../student-backend/utils/securityLevel.js')
  delete require.cache[file]
  let sec
  try { sec = require('../../../student-backend/utils/securityLevel.js') } finally { Module._load = orig }
  const conn = { prepare: () => ({ get: () => ({ password: 'hash' }) }) }
  // @pin student-backend/utils/securityLevel.js#resolveSecurityLevel
  assert.equal(sec.resolveSecurityLevel(conn, { dbSlug: 'enc', username: 'teacher', userId: 1 }), 'plain')
})
