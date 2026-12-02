// =========================================================================
// V11-D-03 / V9-K03-05 —— 注册确认失败必须撤掉刚建的班
//
// 病根：confirm 里建库后有好几步（写恢复词哈希、开隐私、取 userRow 签登录态）。
// 原来只有 enablePrivacy 失败回滚；userRow 为空时直接解引用 TypeError，
// catch 只删草稿 —— 库、registry、accounts 行都留着：下次注册同名判重复，
// 登录又找不到用户，用户被永久卡死。
//
// 修法：建库后设 createdSlug，任何失败都集中在一处 deleteTeacher 回滚；
// 成功才把它清掉。真跑 express 路由 + 真 sqlite 断言残留，变异反证摘掉回滚必红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { read } = require('#testjs/paths')

const fx = createBackendDb({ label: 'register-confirm-rollback' })
const dbm = require('../../../student-backend/dbManager/dbManager')
const userStore = require('../../../student-backend/services/userStore')

let mutRouter
test.before(async () => {
  const express = backendRequire('express')
  await fx.mount('/api', 'student-backend/routes/auth.js')
  // 变异路由单独挂一个前缀：草稿由原路由生成，两者共享 pendingRegs 模块实例
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const anchor = 'if (createdSlug) {\n      try { dbManager.deleteTeacher(createdSlug); }'
  const src = read('student-backend/routes/auth.js')
  // @pin student-backend/routes/auth.js#createdSlug
  assert.ok(src.includes(anchor), '回滚锚点变了，同步改变异')
  mutRouter = loadMutated('student-backend/routes/auth.js', (s) => s.replace(anchor,
    'if (false && createdSlug) {\n      try { dbManager.deleteTeacher(createdSlug); }'))
  await fx.mount('/api/mut', mutRouter)
})
test.after(() => fx.close())

let seq = 0
function uniqueName() { return `confirm-rollback-${process.pid}-${++seq}` }

async function makeDraft(name) {
  const r = await fx.call('POST', '/api/register', {
    username: name, role: 'teacher', level: 'password', password: '123456', defer: 1,
  })
  assert.equal(r.status, 200, `建草稿失败：${r.text}`)
  assert.ok(r.json.draftId, 'defer 注册必须给 draftId')
  return r.json.draftId
}

test('行为：userRow 为空 → 报注册失败，班/registry/accounts 全部回滚，同名可重注册', async () => {
  const name = uniqueName()
  const draftId = await makeDraft(name)
  const orig = userStore.findByUsername
  // 只让 confirm 里取 userRow 的那次落空，不碰 resolveCreatedAccount（它走 dbManager）
  userStore.findByUsername = () => null
  try {
    const r = await fx.call('POST', '/api/register/confirm', { draftId, password: '123456' })
    assert.equal(r.status, 500)
    assert.equal(r.json.error, '注册失败，请稍后重试')
    // @pin student-backend/routes/auth.js#createdSlug
    assert.ok(!dbm.registryFindByUsername(name), 'registry 不能留下半注册的班')
    assert.ok(!dbm.accountFindByUsername(name), 'accounts 行必须一并撤掉')
    assert.equal(dbm.listClasses(name).length, 0, '班级库必须被删掉')
    // 用户真正卡死的场景：同名再注册必须可用
    const again = await makeDraft(name)
    assert.ok(again, '回滚后同名账号应能重新注册')
  } finally { userStore.findByUsername = orig }
})

test('行为：正常确认仍能注册成功（回滚没有误伤成功路径）', async () => {
  const name = uniqueName()
  const draftId = await makeDraft(name)
  const r = await fx.call('POST', '/api/register/confirm', { draftId, password: '123456' })
  assert.equal(r.status, 200, `正常确认应该成功：${r.text}`)
  assert.equal(r.json.message, '注册成功')
  assert.ok(r.json.token, '成功应签发登录态')
  assert.equal(dbm.listClasses(name).length, 1)
})

test('[变异反证] 摘掉建库回滚：userRow 为空时留下半注册账号 → 判据红', async () => {
  const name = uniqueName()
  const draftId = await makeDraft(name)
  const orig = userStore.findByUsername
  userStore.findByUsername = () => null
  try {
    const r = await fx.call('POST', '/api/mut/register/confirm', { draftId, password: '123456' })
    assert.equal(r.status, 500, '变异体同样报错')
    // @pin student-backend/routes/auth.js#createdSlug
    assert.ok(dbm.registryFindByUsername(name), '变异体应留下 registry 残留 —— 正是修复前的 bug')
    assert.ok(dbm.listClasses(name).length > 0, '变异体应留下班级库 —— 正是修复前的 bug')
    // 实测用户后果：同名再注册被判重复
    const blocked = await fx.call('POST', '/api/register', {
      username: name, role: 'teacher', level: 'password', password: '123456', defer: 1,
    })
    assert.equal(blocked.status, 409, '变异体里同名账号被半注册记录占死')
  } finally { userStore.findByUsername = orig }
})
