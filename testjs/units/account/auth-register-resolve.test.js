// =========================================================================
// auth-register-resolve.test.js —— 注册建库后定位新账号的窄窗口（V9-K03-05）
//
// 原缺陷：createTeacher 成功后 resolveByUsername 偶发返回 null，下一行直接
// `resolved.conn` → TypeError 落 500，且建好的库留在磁盘上没有账号记录。
// 修法：重试一次；仍定位不到就回滚建库并抛明确错误。
// 真跑抽出的纯函数（可注入 fake manager），并做变异反证。
// =========================================================================
const os = require('node:os')
const path = require('node:path')
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'auth-register-resolve-test-key'
process.env.DATA_DIR = process.env.DATA_DIR || path.join(os.tmpdir(), 'auth-register-resolve-' + process.pid)

const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const AUTH = 'student-backend/routes/auth.js'
const { resolveCreatedAccount } = require(abs(AUTH))

function guard(fn) {
  // ① 索引暂不可见 → 重试一次成功，不回滚
  let calls = 0
  const deleted = []
  const eventually = {
    resolveByUsername() { calls += 1; return calls === 1 ? null : { conn: { marker: 'ok' } } },
    deleteTeacher(slug) { deleted.push(slug) },
  }
  const resolved = fn(eventually, 'teacher', 'slug-1')
  assert.equal(resolved.conn.marker, 'ok', '重试后应拿到新建库的连接')
  assert.equal(calls, 2, '必须重试一次，不能第一次 null 就放弃')
  assert.deepEqual(deleted, [], '重试成功不该回滚建库')

  // ② 两次都定位不到 → 回滚建库并抛可读错误，不留半成品
  calls = 0
  deleted.length = 0
  const never = {
    resolveByUsername() { calls += 1; return null },
    deleteTeacher(slug) { deleted.push(slug) },
  }
  assert.throws(() => fn(never, 'teacher', 'slug-2'), /未能定位新建账号/,
    '定位不到必须抛明确错误，不能再解引用 null')
  assert.deepEqual(deleted, ['slug-2'], '定位不到必须回滚刚建的库')
}

test('V9-K03-05 建库后定位：重试一次成功；仍失败则回滚并抛错', () => {
  // @pin student-backend/routes/auth.js#resolveCreatedAccount
  guard(resolveCreatedAccount)
})

test('V9-K03-05 变异反证：去掉重试 → 窄窗口直接失败，判据红', () => {
  // @pin student-backend/routes/auth.js#resolveCreatedAccount
  const broken = loadMutated(AUTH,
    (s) => s.replace('if (!resolved) resolved = manager.resolveByUsername(username)', '// 变异：不重试'))
  assert.throws(() => guard(broken.resolveCreatedAccount), /必须重试一次|未能定位新建账号/,
    '去掉重试还判绿 = 窄窗口守卫是假的')
})

test('V9-K03-05 变异反证：定位失败不回滚 → 判据红', () => {
  // @pin student-backend/routes/auth.js#resolveCreatedAccount
  const broken = loadMutated(AUTH,
    (s) => s.replace('manager.deleteTeacher(slug)', '// 变异：不回滚'))
  assert.throws(() => guard(broken.resolveCreatedAccount), /必须回滚刚建的库/,
    '不回滚还判绿 = 半成品账号守卫是假的')
})
