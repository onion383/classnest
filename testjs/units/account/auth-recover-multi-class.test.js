// =========================================================================
// auth-recover-multi-class.test.js —— 恢复词找回密码：同账号多班不得当成多个账号
//
// 原缺陷：registry 一库一行 = 一班一行，同一账号两个班有两条 username 相同的记录。
// findAccountsByPhrase 逐班遍历、每命中一次就 push 一次 username → 单账号多班
// 命中两次 → 后端报「恢复词匹配到多个账号，请填写账号」→ 找回密码页没有账号
// 输入框也不传 username → 死胡同，永远重置不了。
// 修法：命中时按 username 去重（pushUniqueAccount），与前端 groupLocalAccounts 同口径。
//
// 判据：① 纯函数真跑去重；② findAccountsByPhrase 注入假 dbManager 真跑（3 条登记出 2 账号）；
//       ③ 变异反证：去掉去重 → 重复计数回来 → 判据红。
// =========================================================================
const os = require('node:os')
const path = require('node:path')
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'auth-recover-multi-class-test-key'
process.env.DATA_DIR = process.env.DATA_DIR || path.join(os.tmpdir(), 'auth-recover-multiclass-' + process.pid)

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')

const AUTH = 'student-backend/routes/auth.js'
const src = fs.readFileSync(abs(AUTH), 'utf8')
const { pushUniqueAccount } = require(abs(AUTH))
const recovery = require(abs('student-backend/services/recoveryKey.js'))
const PHRASE = '山水日月风雨雷电云霞雪霜'
const HASH = recovery.deriveRestoreHash(PHRASE)

// 从源码里精确抽一个函数（大括号平衡），注入依赖真跑
function extract(srcText, anchor) {
  const start = srcText.indexOf(anchor)
  assert.ok(start > 0, `找不到函数 ${anchor}`)
  let depth = 0, end = -1
  for (let i = srcText.indexOf('{', start); i < srcText.length; i++) {
    if (srcText[i] === '{') depth++
    else if (srcText[i] === '}' && --depth === 0) { end = i + 1; break }
  }
  assert.ok(end > start, '函数边界解析失败')
  return srcText.slice(start, end)
}

// 假 dbManager：张三两个班 + 李四一个班，恢复词相同（账号级）
const fakeManager = {
  registryList: () => [
    { slug: '@aaaaaaaaaaaa', username: '张三', protect: 0 },
    { slug: '@bbbbbbbbbbbb', username: '张三', protect: 0 },
    { slug: '@cccccccccccc', username: '李四', protect: 0 },
  ],
  resolveByUsername: (name) => ({ conn: { name } }),
}
const fakeUserStore = { findByUsername: () => ({ recovery_hash: HASH }) }

function makeFinder(source, push) {
  const fnSrc = extract(source, 'function findAccountsByPhrase(phrase) {')
  return new Function('dbManager', 'userStore', 'normalizePhrase', 'verifyRestoreHash', 'pushUniqueAccount',
    `${fnSrc}; return findAccountsByPhrase;`)(
      fakeManager, fakeUserStore, recovery.normalizePhrase, recovery.verifyRestoreHash, push)
}

test('pushUniqueAccount：同账号多班只进一次，空值不进', () => {
  const hits = []
  pushUniqueAccount(hits, '张三')
  pushUniqueAccount(hits, '张三')
  pushUniqueAccount(hits, '李四')
  pushUniqueAccount(hits, '')
  assert.deepEqual(hits, ['张三', '李四'])
})

test('findAccountsByPhrase 真跑：3 条登记（张三两班+李四一班）只出 2 个账号', () => {
  const hits = makeFinder(src, pushUniqueAccount)(PHRASE)
  assert.deepEqual(hits, ['张三', '李四'], '张三两个班只算一个账号，不会误报多个账号')
})

test('[变异反证] 去掉去重：同账号两班被算成两个账号 → 判据必须红', () => {
  const mutant = src.replace('if (username && !hits.includes(username)) hits.push(username);', 'hits.push(username);')
  assert.notEqual(mutant, src, '变异锚点没命中，需同步改测试')
  // 变异后的 pushUniqueAccount 真跑
  const badFn = extract(mutant, 'function pushUniqueAccount(hits, username) {')
  const badPush = new Function('hits', 'username', `${badFn}; return pushUniqueAccount;`)()
  const hits = makeFinder(mutant, badPush)(PHRASE)
  assert.deepEqual(hits, ['张三', '张三', '李四'], '去重摘掉后重复计数回来 —— 判据抓到')
  assert.ok(hits.length > 2, '老逻辑 hits.length=3 → 后端误报「匹配到多个账号」')
})
