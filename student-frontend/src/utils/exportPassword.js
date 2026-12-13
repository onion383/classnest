// =========================================================================
// exportPassword.js —— 「独立导出密码」强度规则（前端镜像）
//
// 与后端 student-backend/utils/exportPassword.js 完全同规则：至少 12 位，且同时含
// 字母、数字、特殊符号（非字母、非数字、非空白）。前端先校验一次，弱口令就地提示、
// 不发请求 —— 后端仍会再判（防绕过），两侧一致性由
// testjs/units/security/export-password-rule.test.js 锁住。
// =========================================================================

export const EXPORT_PWD_MIN = 12
export const EXPORT_PWD_MSG = '导出密码至少 12 位，且需包含字母、数字和特殊符号'

export function exportPasswordError(pwd) {
  const chars = typeof pwd === 'string' ? [...pwd] : []
  if (!chars.length) return '请设置独立导出密码'
  if (chars.length < EXPORT_PWD_MIN) return EXPORT_PWD_MSG
  const s = String(pwd)
  const hasLetter = /[A-Za-z]/.test(s)
  const hasDigit = /[0-9]/.test(s)
  const hasSymbol = /[^A-Za-z0-9\s]/.test(s)
  return hasLetter && hasDigit && hasSymbol ? null : EXPORT_PWD_MSG
}
