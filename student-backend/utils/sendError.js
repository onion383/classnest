// =========================================================================
// sendError —— 路由 catch 里的统一错误响应（V9-K01-07 / K03-04 家族）
//
// 为什么要有这一层：全局 errorResponse 中间件已经做到「4xx 保留业务文案、
// 5xx 只回通用文案、原始现场只进日志」，但大量路由的 catch 直接写
// `res.status(500).json({ error: e.message })` 绕开了它 —— 每新增一个路由
// 就可能再漏一处。本工具把那句一行式替换成同一套分层语义，
// 与 errorResponse 共用同一个「5xx 文案」常量，不各写一份。
//
// 4xx 调用点不要改用本工具：业务校验错误的可读文案本来就该回给前端。
// =========================================================================
const { errorResponse } = require('../services/errorResponse')
const { INTERNAL_DETAIL_RE } = require('./publicToolError')

/** 与全局中间件同一口径：500 通用文案 + 原始现场只进日志；err.expose 才回原文。 */
function sendError(res, err, req = null) {
  // errorResponse 需要一个 req（日志里打 method/url）与 next；路由 catch 里通常没有 req，
  // 这里补一个最小形状，next 用空实现（这些落点本来就不是 headersSent 分支）。
  errorResponse(err, req || { method: '', originalUrl: '' }, res, () => {})
}

// 业务校验失败必须显式带 status=400，否则 catch 里的 sendError 会把它当 5xx
// 换成通用文案 —— 用户填错数据（技能名非法、未知操作类型、服务商没返回模型）
// 和服务器故障是两回事。与 businessRules.ValidationError 同形状，但不拉 db 依赖。
function clientError(message) {
  const err = new Error(message)
  err.status = 400
  return err
}

// 4xx 出口专用：业务文案原样回给用户，原生异常（SQL / 路径 / 堆栈）换成给定兜底文案。
// 与 publicToolError 共用同一张内部细节正则，避免两份清单漂移。
function userError(err, fallback) {
  const msg = String((err && err.message) || '')
  return msg && !INTERNAL_DETAIL_RE.test(msg) ? msg : (fallback || '操作失败，详情见应用日志')
}

module.exports = { sendError, clientError, userError }
