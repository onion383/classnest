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
const { removeHistoryDir } = require('./main.history-dirs')

// safeStorage 的 decryptStringAsync 兼容两种返回：字符串 / {result, shouldReEncrypt}
function asKey(out) {
  return out && typeof out === 'object' ? out.result : out
}

function registerHistoryIpc(opts = {}) {
  const pathGuard = opts.pathGuard || require('./main.path-guard')
  const backend = opts.backend || require('./main.backend')
  const io = opts.io || fs
  const storage = opts.safeStorage || safeStorage
  // 切目录会写配置、清钥匙缓存、停/启后端，三步必须串行；并发第二次直接拒绝。
  // 对照搬迁链路 SET_DATA_DIR 的 migrationRunning 守卫（V12.1-24）。
  let switching = false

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

  async function pointToHistoryDir(rawDir) {
    const r = await resolveAndVerify(rawDir)
    if (!r.ok) throw new Error(r.reason || '历史目录校验失败')
    const target = r.target
    const current = resolveDataDir()
    if (target.toLowerCase() === current.toLowerCase()) return { ok: true, changed: false }

    // 通过后才动配置：只切指向。历史列表由 saveAppConfig → applyDirChange 统一记录
    // 旧目录与新目录（V12.1-39）；这里再算一遍会被覆盖，属死代码，不再预计算。
    saveAppConfig({ dataDir: target })
    // 清主密钥缓存：否则重启的后端拿旧 key 去开新目录 → 判损坏。
    resetDbMasterKey()
    await backend.stopBackendProcess()
    backend.startBackend()
    // startBackend 内部吞掉 fork 错误并落失败态，返回不代表后端已就绪。必须等真正的
    // backend-ready 才能宣布切换成功；否则配置已指新目录、失败遮罩又盖住重选入口，
    // 用户被卡在起不来的目录上（V12.1-23）。
    const ready = await backend.waitForBackendReadySignal()
    if (!ready) {
      // 只回写 dataDir：目标目录作为「访问过」留在历史列表里，下次还能重试。
      // 切回旧目录后必须清钥匙缓存并重启后端，否则新目录的钥匙会被拿去开旧库。
      saveAppConfig({ dataDir: current })
      resetDbMasterKey()
      await backend.stopBackendProcess()
      backend.startBackend()
      throw new Error(`历史目录已校验通过，但本地服务在新目录无法启动，已恢复到原数据目录：${current}`)
    }
    // 交给主进程重建主窗口、关引导窗、弹成功提示条（handler 不直接碰窗口）
    if (typeof opts.onSwitched === 'function') opts.onSwitched(target)
    return { ok: true, changed: true, dataDir: target }
  }

  IPC.handle(CH.POINT_TO_HISTORY_DIR, contract.safeReject(async (_event, rawDir) => {
    if (switching) throw new Error('已有数据目录切换正在进行，请稍后重试')
    switching = true
    try { return await pointToHistoryDir(rawDir) } finally { switching = false }
  }))

  // 重新引导（recover 屏的「重新引导」按钮）：放弃恢复、从头开始时，才清掉指向坏目录的配置。
  // 关键约束：只能在用户点按钮那一刻清，绝不能在判定出 recover 时自动清 —— 否则用户把盘
  // 插回来重启也仍指向默认空目录，"插回来就好"这条最自然的恢复路径就被废掉了。
  // dataDir 清为 undefined → resolveDataDir 回退默认 userData/data；旧目录由配置层
  // applyDirChange 自动记进 historyDirs（V12.1-39），仍能从此登录页指回去。
  IPC.handle(CH.RESET_DATA_DIR, contract.safeReject(async () => {
    saveAppConfig({ dataDir: undefined })
    resetDbMasterKey()
    await backend.stopBackendProcess()
    backend.startBackend()
    return { ok: true, dataDir: resolveDataDir() }
  }))
}

module.exports = { registerHistoryIpc }
