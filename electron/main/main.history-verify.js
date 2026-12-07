// =========================================================================
// main.history-verify.js —— 历史目录的两级校验（纯逻辑，IO 全注入）
//
// 用于「从其他历史目录恢复」：用户指一个旧数据目录，必须先确认它真的是
// 本机能打开的账号库，才允许把 App 的数据目录指向它。
//   level 1 快检：core/index.db + db-master.key + 至少一个 @slug.db 在不在
//   level 2 真检：用传入的解密器解 core/db-master.key，确认是本 Windows 用户
//                 能解开的密钥（跨机器/换用户的目录会在这里失败）
//
// 为什么真检不在后端做：后端主密钥是模块级单例（env 注入的当前目录 key），
// 无法在不重启的情况下去解另一个目录的库。主进程有 safeStorage，能解目标
// 目录自己的 key，这是唯一不重启就能验证的地方。
//
// 本模块不 require electron / fs，解密器与文件检查全部由调用方注入，判据可真跑。
// 校验全程只读：不写、不删、不移动目标目录的任何文件。
// =========================================================================

const path = require('path')

const CLASS_DB_RE = /^@[A-Za-z0-9_@-]+\.db$/

/**
 * 快检：目标目录的关键文件是否齐全。
 * @returns {{ok:boolean, reason:string}}
 */
function quickCheck(targetDir, io = {}, pathApi = path) {
  const core = pathApi.join(targetDir, 'core')
  try {
    if (!io.existsSync || !io.existsSync(core)) return { ok: false, reason: '目录里没有 core 文件夹' }
    if (!io.existsSync(pathApi.join(core, 'index.db'))) return { ok: false, reason: '缺少 core/index.db' }
    if (!io.existsSync(pathApi.join(core, 'db-master.key'))) return { ok: false, reason: '缺少 core/db-master.key' }
    const names = io.readdirSync ? io.readdirSync(core) : []
    if (!Array.isArray(names) || !names.some((n) => CLASS_DB_RE.test(n))) {
      return { ok: false, reason: '没有找到有效的班级数据库' }
    }
    return { ok: true, reason: '' }
  } catch (err) {
    return { ok: false, reason: '目录无法读取：' + (err?.message || String(err)) }
  }
}

/**
 * 真检：用注入的 decrypt 解目标目录的 db-master.key。
 * decrypt(buf) 返回明文字符串即视为成功；抛错/空值视为失败。
 * @returns {{ok:boolean, reason:string, key?:string}}
 */
function keyCheck(targetDir, decrypt, io = {}, pathApi = path) {
  const keyFile = pathApi.join(targetDir, 'core', 'db-master.key')
  try {
    if (typeof decrypt !== 'function') return { ok: false, reason: '没有可用的解密器' }
    const blob = io.readFileSync(keyFile)
    const result = decrypt(blob)
    const key = result && typeof result === 'object' ? result.result : result
    if (typeof key !== 'string' || !key) return { ok: false, reason: '主密钥无法解开（可能来自另一台电脑或另一个用户）' }
    return { ok: true, reason: '', key }
  } catch (err) {
    return { ok: false, reason: '主密钥校验失败：' + (err?.message || String(err)) }
  }
}

/** 两级校验串联：快检不过就不做真检。 */
function verifyHistoryDir(targetDir, { io = {}, decrypt, pathApi = path } = {}) {
  const q = quickCheck(targetDir, io, pathApi)
  if (!q.ok) return q
  return keyCheck(targetDir, decrypt, io, pathApi)
}

// 只跑快检的入口：主进程要先异步解 key，再同步真检，所以需要一个不碰 decrypt 的快检出口。
function quickOnly(targetDir, { io = {}, pathApi = path } = {}) {
  return quickCheck(targetDir, io, pathApi)
}

module.exports = { CLASS_DB_RE, quickCheck, keyCheck, verifyHistoryDir, quickOnly }
