// 行为归属：本文件是 multi-class.test.js 里三条「后端源码接线事实」的真跑版
//   —— 建库写班名并归属账号 / 改班名同步登记表 / 改用户名覆盖所有班级。
// 那三条静态断言只能证明「函数调用还在源码里」，接线被旁路（调用了但不生效、
// 或参数传错）照样绿。这里用真 index.db + 真库文件跑一遍，静态那份降级为旁证。
// =========================================================================
// multi-class-registry-real.test.js —— 多班级登记表的真行为（不是源码文本）
//
// 这三件事写漏了都不会报错，只会静默错：
//   · createTeacher 不写 class_name → 登录列表把班名显示成默认值，用户认不出哪个班；
//   · createTeacher 不做 linkAccount → 账号名下挂不上这个库，切班列表里看不到它；
//   · registrySetClassName 漏调 → 库内 class_info 改了，登录时读的却是 registry，一直显示旧名；
//   · accountRename 只改一行 → 按新名查不到别的班的登记，那些班从登录列表消失。
//
// 隔离：必须在 require dbManager 之前把 DATA_DIR 指到临时目录，
// 否则 createTeacher 会往真实数据目录里建库（下面有 assert 兜底）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BACKEND = abs('student-backend')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-mc-registry-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'mc-registry-test-key'
process.env.DATA_DIR = DATA_DIR
process.on('exit', () => {
  // Windows 上库连接可能仍占用；删不掉就留给系统临时目录
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* 清理失败不影响结果 */ }
})

const base = require(path.join(BACKEND, 'dbManager', 'dbManager.base'))
assert.strictEqual(base.dataDir, DATA_DIR, '隔离目录没生效：测试会写进真实数据目录')

const dbManager = require(path.join(BACKEND, 'dbManager', 'dbManager'))

// 每个用例用独立账号名，避免互相看到对方的班
let seq = 0
const who = () => `mc-real-${process.pid}-${seq += 1}`

test('建班：班名写进 registry，库归属到账号（登录列表看得到）', () => {
  const name = who()
  const { slug, accountId } = dbManager.createTeacher(name, 'h', 'teacher', false, '高二 3 班')

  assert.ok(accountId, 'createTeacher 必须返回账号 id（没做 linkAccount 就没有）')
  const acc = dbManager.accountFindByUsername(name)
  assert.ok(acc, '账号行必须真的落库，否则注册查重与登录定位都失效')

  const listed = dbManager.listClasses(name)
  assert.equal(listed.length, 1, `账号名下应有一个班，实际 ${listed.length}`)
  assert.equal(listed[0].slug, slug)
  assert.equal(listed[0].className, '高二 3 班',
    '班名没写进 registry：登录时读不到库，只能显示默认值')
})

test('建班：不传班名时落默认班名（证明上面那条不是空断言）', () => {
  const name = who()
  dbManager.createTeacher(name, 'h', 'teacher', false, '')
  const [c] = dbManager.listClasses(name)
  assert.equal(c.className, '我的班级', '空班名要落默认值，而不是空串或 undefined')
})

test('改班名：registry 跟着改，登录列表立刻显示新名', () => {
  const name = who()
  const { slug } = dbManager.createTeacher(name, 'h', 'teacher', false, '临时班名')
  dbManager.registrySetClassName(slug, '高一 7 班')

  const listed = dbManager.listClasses(name)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].className, '高一 7 班',
    'registry 没同步：库内 class_info 改了但登录时读的是 registry，会一直显示旧名')
})

test('registryListValid：同账号两个班带 account_id 与班名（登录页据此合并）', () => {
  const name = who()
  const { accountId } = dbManager.createTeacher(name, 'h', 'teacher', false, '班级1')
  dbManager.createTeacher(name, 'h', 'teacher', false, '班级2')

  const valid = dbManager.registryListValid().filter((r) => r.username === name)
  assert.equal(valid.length, 2, '两个班在登记表里本来就是两行，合并是前端的事')
  assert.ok(valid.every((r) => r.account_id === accountId),
    '缺 account_id 就只能按用户名分组，老数据没有稳定账号标识')
  assert.deepEqual(valid.map((r) => r.class_name).sort(), ['班级1', '班级2'],
    '缺 class_name 会让找回密码列表只能显示内部 slug')
})

test('改用户名：新名下能查到全部班级，旧名一条不剩', () => {
  const oldName = who()
  const newName = `${oldName}-renamed`
  const a = dbManager.createTeacher(oldName, 'h', 'teacher', false, 'A 班')
  const b = dbManager.createTeacher(oldName, 'h', 'teacher', false, 'B 班')
  assert.notEqual(a.slug, b.slug, '两次建班应得到两个不同的 slug')

  const acc = dbManager.accountFindByUsername(oldName)
  assert.ok(acc, '前提：账号行存在')
  for (const rec of dbManager.registryFindAllByUsername(oldName)) base.registryRename(rec.slug, newName)
  dbManager.accountRename(acc.id, newName)

  const after = dbManager.registryFindAllByUsername(newName).map((r) => r.slug).sort()
  assert.deepEqual(after, [a.slug, b.slug].sort(),
    '改名只改了一行：按新名查不到其它班的登记，那些班从登录列表消失')
  assert.equal(dbManager.registryFindAllByUsername(oldName).length, 0, '旧名不该还有残留登记')
  assert.equal(dbManager.accountFindByUsername(oldName), undefined,
    'accounts 里旧名还在 = 会造出一个「新名字的重复账号」')
  assert.equal(dbManager.listClasses(newName).length, 2, '登录列表按新名要列得出两个班')
})
