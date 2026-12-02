// V11-Q-01 —— 离线恢复判重必须核对班级归属
// 此前只按 slug 命中就让用户确认覆盖，确认文案还只报包内账号名；
// 包内账号可以借相同 slug 覆盖本机别人名下的班级，用户完全看不出来。
// 判据：真跑归属判重函数（口径单源，路由直接消费）+ 变异反证。
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'restore-ownership' })
test.after(() => fx.close())

const { checkRestoreOwnership } = require('../../../student-backend/services/bundleRestore')

const slug = '@aaaaaaaaaaaa'

test('同账号命中：只进确认流程，不判为越权', () => {
  const out = checkRestoreOwnership({
    slugs: [slug],
    username: '张三',
    findBySlug: () => ({ slug, username: '张三' }),
  })
  assert.equal(out.existing.length, 1)
  // @pin student-backend/services/bundleRestore.js#checkRestoreOwnership
  assert.deepEqual(out.foreign, [], '同账号的班级应可确认覆盖')
})

test('他人账号命中：foreign 带出真实归属，禁止覆盖', () => {
  const out = checkRestoreOwnership({
    slugs: [slug, '@bbbbbbbbbbbb'],
    username: '包内账号',
    findBySlug: (s) => (s === slug ? { slug, username: '本机李四' } : null),
  })
  assert.equal(out.existing.length, 1)
  // @pin student-backend/services/bundleRestore.js#checkRestoreOwnership
  assert.deepEqual(out.foreign.map((r) => r.username), ['本机李四'], '必须报出本机真实归属账号')
})

test('归属比较忽略大小写，避免中英文账号名大小写漂移造成误判', () => {
  const out = checkRestoreOwnership({
    slugs: [slug], username: 'Tom', findBySlug: () => ({ slug, username: 'tom' }),
  })
  // @pin student-backend/services/bundleRestore.js#checkRestoreOwnership
  assert.deepEqual(out.foreign, [])
})
