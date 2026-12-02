// =========================================================================
// restoreWriteGuard.js —— 恢复期间拒绝写请求（V11-INCR-06）
//
// 离线恢复会 evictConn + 换库文件 + 整份替换目录。这段时间里任何写请求都可能：
//   · 拿着恢复前缓存的连接，写进「已经被替换掉的旧库文件」——提交落在没人会读的文件上；
//   · 往正在被 rename 的目录里落文件 —— rename 之后那个文件跟着 .bak 走了。
// 恢复是从登录页发起的，但同一账号可能还有另一个窗口在编辑（同一个后端进程），
// 所以必须在入口处拒绝，而不是指望「用户在恢复时不会去点别的」。
//
// 只拦写方法：GET/HEAD/OPTIONS 保持可用（恢复完成前首页仍要能读），
// 恢复自身的两个 POST 入口放行，否则会把自己挡住。
// =========================================================================
const backupMutex = require('./backupMutex')

const RESTORE_PATHS = new Set([
  '/api/account/restore-zip-offline',
  '/api/account/restore-zip-offline/precheck',
])

function restoreWriteGuard(req, res, next) {
  const method = String(req.method || '').toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next()
  if (RESTORE_PATHS.has(req.path)) return next()
  if (!backupMutex.restoreInProgress()) return next()
  return res.status(503).json({ error: '正在恢复备份，请等恢复结束后再操作', code: 'RESTORE_IN_PROGRESS' })
}

module.exports = { restoreWriteGuard, RESTORE_PATHS }
