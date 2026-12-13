// =========================================================================
// export-password-rule.test.js —— 「独立导出密码」强度规则（前后端同源）
//
// 规则（2026-12-13 用户定）：至少 12 位，且必须同时含 字母 / 数字 / 特殊符号。
// 旧的「或 8 位含三类字符」短口令通道已取消 —— 下面的 8 位样例专门锁这一点。
//
// 为什么要有这份判据：规则被实现成两份（后端 CJS + 前端 ESM，不能共享文件），
// 任何一边单独改动都会让用户在界面上被拦一次、发到后端又被拒一次，或者更糟：
// 前端放行、后端拒绝后把三个输入框清空。所以用同一组样例同时喂两边，逐条比对。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const BE_REL = 'student-backend/utils/exportPassword.js'
const FE_REL = 'student-frontend/src/utils/exportPassword.js'
const ACCOUNT_REL = 'student-backend/routes/account.js'

const be = require(abs(BE_REL))

const MSG = '导出密码至少 12 位，且需包含字母、数字和特殊符号'
const EMPTY_MSG = '请设置独立导出密码'

// pwd 里的长度都按码点算（中文、emoji 各算 1 位），与实现一致
const CASES = [
  { pwd: '', why: '空口令', expect: EMPTY_MSG },
  { pwd: null, why: '非字符串', expect: EMPTY_MSG },
  { pwd: 'Abc1!xyz', why: '8 位含四类 —— 旧规则会放行，新规则必须拒', expect: MSG },
  { pwd: 'Abc1!xyzab', why: '11 位（差一位）', expect: MSG },
  { pwd: 'Abc1!xyzabcd', why: '12 位含字母/数字/符号', expect: null },
  { pwd: 'Abc12345678!', why: '12 位含字母/数字/符号（另一组）', expect: null },
  { pwd: 'abcdefghijkl', why: '12 位纯字母', expect: MSG },
  { pwd: 'abc123456789', why: '12 位字母+数字，缺符号', expect: MSG },
  { pwd: '123456789012', why: '12 位纯数字', expect: MSG },
  { pwd: '!@#$%^&*()_+', why: '12 位纯符号', expect: MSG },
  { pwd: 'Abc 12345678', why: '12 位但符号位是空格（空白不算特殊符号）', expect: MSG },
  { pwd: '中文密码中文Abc12!', why: '12 位：中文算符号，配字母数字', expect: null },
  { pwd: 'ＡＢＣ１２３！', why: '全角字符：全角字母数字不算 ASCII 字母数字', expect: MSG },
]

test('后端规则：12 位 + 字母/数字/特殊符号，短口令通道已取消', () => {
  for (const c of CASES) {
    assert.equal(be.exportPasswordError(c.pwd), c.expect, `${c.why}：${JSON.stringify(c.pwd)}`)
  }
})

test('前端镜像与后端逐样例一致（同一组输入必须给出同一结果）', async () => {
  const fe = await import(pathToFileURL(abs(FE_REL)).href)
  for (const c of CASES) {
    assert.equal(
      fe.exportPasswordError(c.pwd),
      be.exportPasswordError(c.pwd),
      `前后端不一致：${c.why}（${JSON.stringify(c.pwd)}）`,
    )
  }
})

test('两份实现的常量与文案必须同源，account.js 不再内联旧规则', () => {
  const feSrc = fs.readFileSync(abs(FE_REL), 'utf8')
  // @pin student-frontend/src/utils/exportPassword.js#EXPORT_PWD_MIN
  assert.match(feSrc, new RegExp(`EXPORT_PWD_MIN\\s*=\\s*${be.EXPORT_PWD_MIN}`), '前端最短长度必须与后端相同')
  // @pin student-frontend/src/utils/exportPassword.js#EXPORT_PWD_MSG
  assert.ok(feSrc.includes(MSG), '前端提示文案必须与后端逐字相同')
  assert.equal(be.EXPORT_PWD_MSG, MSG, '后端文案变了就同步改本判据与前端')

  const accSrc = fs.readFileSync(abs(ACCOUNT_REL), 'utf8')
  // @pin student-backend/routes/account.js#exportPasswordError
  assert.match(accSrc, /require\('\.\.\/utils\/exportPassword'\)/, 'account.js 必须引用统一规则模块')
  // @pin student-backend/routes/account.js#exportPasswordError
  assert.doesNotMatch(accSrc, /EXPORT_PWD_SHORT_MIN/, 'account.js 不应再保留 8 位短口令分支')
})
