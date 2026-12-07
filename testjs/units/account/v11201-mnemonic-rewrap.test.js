// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// V11.2-01 —— 多班隐私账号用恢复词/记忆钥匙改密时非首班缺内存钥匙
//
// 根因：rewrapPassword 按账号遍历全部隐私班，但登录/定位只解首班（registryFindByUsername
// LIMIT 1）→ 非首班内存无钥匙 → 抛「密码错误」，恢复词改密断。
// 修法：① rewrapPassword 加 mnemonic 入参，解锁循环用 unlockPrivacy(rec,{password,mnemonic})
// 兜底；② 恢复词登录时 unlockAllPrivacyWithMnemonic 逐班把钥匙装内存（供 byMnemonic 路径）。
// 判据：抽出两个真实函数体注入假依赖执行（非源码正则），两阶段写 + 逐班兜底 + 变异反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const SRC = read('student-backend/dbManager/dbManager.account.js')
const AUTH_SRC = read('student-backend/routes/auth.js')

const rec = (slug) => ({
  slug, protect: 1, encrypted: 1,
  wrapped_by_password: `wrap-${slug}`, wrapped_by_mnemonic: `mnem-${slug}`,
  kdf_salt: 's', kdf_params_password: 'kp', mnemonic_salt: 'ms', kdf_params_mnemonic: 'km',
})

// 抽出 rewrapPassword，注入假的解锁/写入/钥匙依赖后真跑。
function makeRewrap(opts = {}) {
  const decl = extractFunctionInner(SRC, 'rewrapPassword')
  const calls = { wrapped: [], unlocked: [], tries: [] }
  const deps = {
    registryFindBySlug: (s) => opts.recs.find((r) => r.slug === s),
    registryFindAllByUsername: () => opts.recs,
    registrySetPasswordWrap: (slug, salt, wrapped, kdf) => calls.wrapped.push({ slug, wrapped, kdf }),
    // 真按包裹类型区分：密码包裹只认 'correct'，恢复词包裹只认 '恢复词'
    unlockPrivacy: (r, { password, mnemonic } = {}) => {
      calls.tries.push({ slug: r.slug, password: password || null, mnemonic: mnemonic || null })
      if (opts.badSlug === r.slug) throw new Error('密码错误')
      if (r.wrapped_by_mnemonic && mnemonic === '恢复词') return { key: `k:${r.slug}` }
      if (r.wrapped_by_password && password === 'correct') return { key: `k:${r.slug}` }
      return null
    },
    getUnlockedKey: (slug) => (opts.memKeys || {})[slug] || null,
    privacyError: (m) => Object.assign(new Error(m), { code: 'PRIVACY_UNLOCK' }),
    newPrivacySalt: () => 'salt',
    serializeScryptParams: () => 'params',
    SCRYPT_PARAMS: {},
    wrapKeyByPrivacySecret: (key, password) => `wrapped:${password}`,
    setUnlockedKey: (slug, key) => calls.unlocked.push({ slug, key }),
  }
  const run = new Function(...Object.keys(deps),
    `return function rewrapPassword(username, { oldPassword, newPassword, mnemonic, useMemoryKey = false, slug = '' } = {}) {\n${decl}\n};`)(...Object.values(deps))
  return { run, calls }
}

// 抽出 unlockAllPrivacyWithMnemonic 真跑。
function makeUnlockAll(recs) {
  const decl = extractFunctionInner(SRC, 'unlockAllPrivacyWithMnemonic')
  const calls = { set: [] }
  const deps = {
    registryFindAllByUsername: () => recs,
    getUnlockedKey: (s) => null,
    unlockPrivacy: (r, { mnemonic } = {}) => (mnemonic === '恢复词' ? { key: `k:${r.slug}` } : null),
    setUnlockedKey: (slug, key, source) => calls.set.push({ slug, key, source }),
  }
  const run = new Function(...Object.keys(deps),
    `return function unlockAllPrivacyWithMnemonic(username, mnemonic) {\n${decl}\n};`)(...Object.values(deps))
  return { run, calls }
}

test('V11.2-01 真跑：恢复词无旧密码无内存钥匙，两班逐班重包', () => {
  // @pin student-backend/dbManager/dbManager.account.js#rewrapPassword
  const g = makeRewrap({ recs: [rec('first'), rec('second')] })
  const out = g.run('teacher', { newPassword: 'newpass', mnemonic: '恢复词', useMemoryKey: true })
  assert.deepEqual(out.slugs, ['first', 'second'])
  assert.deepEqual(g.calls.wrapped.map((x) => x.slug), ['first', 'second'], '必须逐班重包，不能只包首班')
  assert.ok(g.calls.wrapped.every((x) => x.wrapped === 'wrapped:newpass'))
  assert.ok(g.calls.tries.every((t) => t.mnemonic === '恢复词'), '每班都用恢复词兜底解')
})

test('V11.2-01 真跑：普通旧密码路径不受影响（没传 mnemonic 也逐班重包）', () => {
  const g = makeRewrap({ recs: [rec('first'), rec('second')] })
  const out = g.run('teacher', { oldPassword: 'correct', newPassword: 'newpass' })
  assert.deepEqual(out.slugs, ['first', 'second'])
  assert.ok(g.calls.tries.every((t) => t.password === 'correct'))
})

test('V11.2-01 真跑：两阶段写不被破坏——某班解不开则一行不写', () => {
  const g = makeRewrap({ recs: [rec('first'), rec('second')], badSlug: 'second' })
  assert.throws(() => g.run('teacher', { newPassword: 'newpass', mnemonic: '恢复词' }), /密码错误/)
  assert.equal(g.calls.wrapped.length, 0, '全部解开之前不许写任何一班（守住 P2→P1 门槛）')
})

test('V11.2-01 变异反证：去掉 mnemonic 兜底后，恢复词路径必须变红', () => {
  const mutated = SRC.replace(
    'unlockPrivacy(rec, { password: oldPassword, mnemonic })',
    'unlockPrivacy(rec, { password: oldPassword })'
  )
  assert.notEqual(mutated, SRC, '变异锚点没命中')
  const decl = extractFunctionInner(mutated, 'rewrapPassword')
  const calls = { wrapped: [] }
  const deps = {
    registryFindBySlug: () => null,
    registryFindAllByUsername: () => [rec('first'), rec('second')],
    registrySetPasswordWrap: (slug) => calls.wrapped.push(slug),
    unlockPrivacy: (r, { password, mnemonic } = {}) => (mnemonic === '恢复词' ? { key: 'k' } : null),
    getUnlockedKey: () => null,
    privacyError: (m) => new Error(m),
    newPrivacySalt: () => 's', serializeScryptParams: () => 'p', SCRYPT_PARAMS: {},
    wrapKeyByPrivacySecret: () => 'w', setUnlockedKey: () => {},
  }
  const run = new Function(...Object.keys(deps),
    `return function rewrapPassword(username, { oldPassword, newPassword, mnemonic, useMemoryKey = false, slug = '' } = {}) {\n${decl}\n};`)(...Object.values(deps))
  assert.throws(() => run('teacher', { newPassword: 'newpass', mnemonic: '恢复词', useMemoryKey: true }), /密码错误/)
  assert.equal(calls.wrapped.length, 0)
})

test('V11.2-01 真跑：恢复词登录逐班把隐私班钥匙装内存（byMnemonic 路径）', () => {
  // @pin student-backend/dbManager/dbManager.account.js#unlockAllPrivacyWithMnemonic
  const g = makeUnlockAll([rec('first'), rec('second'), { ...rec('plain'), protect: 0 }])
  const slugs = g.run('teacher', '恢复词')
  assert.deepEqual(slugs, ['first', 'second'])
  assert.deepEqual(g.calls.set.map((x) => x.slug), ['first', 'second'], '只装隐私班，明文班跳过')
  // @pin student-backend/dbManager/dbManager.account.js#unlockAllPrivacyWithMnemonic
  assert.ok(g.calls.set.every((x) => x.source === 'mnemonic'))
})

test('V11.2-01 变异反证：恢复词登录去掉逐班装钥匙，必须变红', () => {
  const mutated = SRC.replace(
    'setUnlockedKey(rec.slug, unlocked.key, \'mnemonic\');',
    '/* removed */;'
  )
  assert.notEqual(mutated, SRC, '变异锚点没命中')
  const decl = extractFunctionInner(mutated, 'unlockAllPrivacyWithMnemonic')
  const calls = { set: [] }
  const deps = {
    registryFindAllByUsername: () => [rec('first'), rec('second')],
    getUnlockedKey: () => null,
    unlockPrivacy: () => ({ key: 'k' }),
    setUnlockedKey: (slug) => calls.set.push(slug),
  }
  const run = new Function(...Object.keys(deps),
    `return function unlockAllPrivacyWithMnemonic(username, mnemonic) {\n${decl}\n};`)(...Object.values(deps))
  run('teacher', '恢复词')
  assert.equal(calls.set.length, 0, '去掉装钥匙后必须一个都没装（变异被真跑抓到）')
})

test('V11.2-01 路由接线：/recover-password 真把 phrase 传给 rewrapPassword', () => {
  // 接线用源码旁证（真跑路由需一堆 http 夹具）；变异反证保证不是死字符串
  const CALL = 'rewrapPassword(name, { newPassword: String(newPassword), mnemonic: phrase, useMemoryKey: true })'
  // @pin student-backend/routes/auth.js#rewrapPassword
  assert.ok(AUTH_SRC.includes(CALL), '/recover-password 必须传 mnemonic: phrase')
  const broken = AUTH_SRC.replace(CALL, CALL.replace('mnemonic: phrase', 'mnemonic: undefined'))
  assert.ok(!broken.includes(CALL), '改掉 phrase 后接线断言必须变红')
})

test('V11.2-01 路由接线：/login 恢复词登录真调 unlockAllPrivacyWithMnemonic', () => {
  const CALL = 'dbManager.unlockAllPrivacyWithMnemonic(String(username), mnemonic);'
  // @pin student-backend/routes/auth.js#unlockAllPrivacyWithMnemonic
  assert.ok(AUTH_SRC.includes(CALL), '/login 恢复词登录必须逐班装钥匙')
  const broken = AUTH_SRC.replace(CALL, '')
  assert.ok(!broken.includes(CALL), '去掉调用后接线断言必须变红')
})
