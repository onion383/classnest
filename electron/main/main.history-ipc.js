// =========================================================================
// main.history-ipc.js —— 「从其他历史目录恢复」的 IPC handler 接线
//
// 两个通道：
//   verify-history-dir   只校验目标目录，返回 {ok, reason}，不写不改
//   point-to-history-dir 校验通过后才切配置指向 + 重启后端（不搬任何文件）
//
// 全程不碰目标目录里的任何文件：这是用户定的红线——不合并、不移动、只改指向。
// 校验逻辑在 main.history-verify.js（纯函数、可注入 IO 真跑）；这里只做 electron 接线。
// =========================================================================

const fs = require('fs')
const path = require('path')
const { safeStorage } = require('electron')
const { CH, IPC } = require('./channels')
const contract = require('./main.ipc-contract')
const { saveAppConfig, resolveDataDir, resolveAppConfig, resetDbMasterKey } = require('./main.config')
const { verifyHistoryDir, quickOnly } = require('./main.history-verify')
const { recordHistoryDir, sanitizeHistoryList, removeHistoryDir } = require('./main.history-dirs')

// safeStorage 的 decryptStringAsync 兼容两种返回：字符串 / {result, shouldReEncrypt}
function asKey(out) {
  return out && typeof out === 'object' ? out.result : out
}

function registerHistoryIpc(opts = {}) {
  const pathGuard = opts.pathGuard || require('./main.path-guard')
  const backend = opts.backend || require('./main.backend')
  const io = opts.io || fs
  const storage = opts.safeStorage || safeStorage

  // 异步解出目标目录自己的主密钥：返回 {ok, key, reason}。
  // 用目标目录的 db-master.key，而不是当前目录的（后端主密钥是单例，无法切）。
  async function decryptTargetKey(target) {
    const keyFile = path.join(target, 'core', 'db-master.key')
    let blob
    try { blob = io.readFileSync(keyFile) } catch (_) { return { ok: false, reason: '历史目录缺少主密钥文件' } }
    let available = false
    try { available = await storage.isAsyncEncryptionAvailable() } catch (_) {} // best-effort: 探测抛错当作不可用，下面照常返回「当前环境无法解密」
    if (!available) return { ok: false, reason: '当前环境无法解密历史目录的主密钥' }
    try {
      const key = asKey(await storage.decryptStringAsync(blob))
      if (typeof key !== 'string' || !key) return { ok: false, reason: '历史目录的主密钥无效' }
      return { ok: true, key }
    } catch (_) {
      return { ok: false, reason: '历史目录的主密钥无法解开（可能来自另一台电脑或另一个用户）' }
    }
  }

  // 只读校验：路径先过安全白名单，再快检文件 + 用目标 key 做真检。不改任何东西。
  async function resolveAndVerify(rawDir) {
    const safe = pathGuard.resolveSafeWriteDir(String(rawDir || ''))
    if (safe.error) return { ok: false, reason: safe.error }
    const target = safe.path
    // 先跑快检（不碰 decrypt），快检过了再异步解 key 做真检。
    const quick = quickOnly(target, { io, pathApi: path })
    if (!quick.ok) return quick
    const dec = await decryptTargetKey(target)
    if (!dec.ok) return dec
    const result = verifyHistoryDir(target, { io, decrypt: () => dec.key, pathApi: path })
    return { ...result, target }
  }

  IPC.handle(CH.VERIFY_HISTORY_DIR, contract.safeReject(async (_event, rawDir) => {
    const r = await resolveAndVerify(rawDir)
    return { ok: r.ok, reason: r.reason || '' }
  }))

  // 移除一条历史目录记录：校验失败、用户确认后调用。只改配置里的列表，不碰任何目录文件。
  IPC.handle(CH.REMOVE_HISTORY_DIR, contract.safeReject(async (_event, rawDir) => {
    const cfg = resolveAppConfig()
    const next = removeHistoryDir(cfg.historyDirs, String(rawDir || ''))
    saveAppConfig({ historyDirs: next })
    return { ok: true, historyDirs: next }
  }))

  IPC.handle(CH.POINT_TO_HISTORY_DIR, contract.safeReject(async (_event, rawDir) => {
    const r = await resolveAndVerify(rawDir)
    if (!r.ok) throw new Error(r.reason || '历史目录校验失败')
    const target = r.target
    const current = resolveDataDir()
    if (target.toLowerCase() === current.toLowerCase()) return { ok: true, changed: false }

    // 通过后才动配置：把刚验证的目录也记进历史 + 切指向。
    const cfg = resolveAppConfig()
    const history = recordHistoryDir(sanitizeHistoryList(cfg.historyDirs), target)
    saveAppConfig({ dataDir: target, historyDirs: history })
    // 清主密钥缓存：否则重启的后端拿旧 key 去开新目录 → 判损坏。
    resetDbMasterKey()
    await backend.stopBackendProcess()
    backend.startBackend()
    // 交给主进程重建主窗口、关引导窗、弹成功提示条（handler 不直接碰窗口）
    if (typeof opts.onSwitched === 'function') opts.onSwitched(target)
    return { ok: true, changed: true, dataDir: target }
  }))
}

module.exports = { registerHistoryIpc }
