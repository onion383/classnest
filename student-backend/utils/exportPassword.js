// =========================================================================
// exportPassword.js —— 导出备份包用的「独立导出密码」强度规则（唯一实现）
//
// 规则（2026-12-13 用户定，统一一档）：
//   · 至少 12 位（按码点计：中文、emoji 都算 1 位）
//   · 必须同时包含 字母、数字、特殊符号（非字母、非数字、非空白）
// 与前端 student-frontend/src/utils/exportPassword.js 是同一份规则的镜像 —— 前后端一个 CJS
// 一个 ESM 不能共享文件，两侧一致性由 testjs/units/security/export-password-rule.test.js
// 用同一组样例锁住；改规则必须同时改两处，否则判据会红。
// =========================================================================

const EXPORT_PWD_MIN = 12
const EXPORT_PWD_MSG = '导出密码至少 12 位，且需包含字母、数字和特殊符号'

function exportPasswordError(pwd) {
  const chars = typeof pwd === 'string' ? [...pwd] : []
  if (!chars.length) return '请设置独立导出密码'
  if (chars.length < EXPORT_PWD_MIN) return EXPORT_PWD_MSG
  const s = String(pwd)
  const hasLetter = /[A-Za-z]/.test(s)
  const hasDigit = /[0-9]/.test(s)
  const hasSymbol = /[^A-Za-z0-9\s]/.test(s)
  return hasLetter && hasDigit && hasSymbol ? null : EXPORT_PWD_MSG
}

module.exports = { EXPORT_PWD_MIN, EXPORT_PWD_MSG, exportPasswordError }
