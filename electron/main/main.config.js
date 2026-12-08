// =========================================================================
// config.js —— 应用配置 / 路径 / 密钥
//
// 统一管理 userData 下的配置与密钥，供主进程各模块复用：
//   - app-config.json   —— 数据目录 / 缓存目录等可配置项（独立于业务数据目录，启动即读）
//   - node-compile-cache —— Node 侧模块字节码编译缓存目录
//   - 安全通道主密钥     —— 运行期随机，参与前后端 HKDF 派生态
//   - DB 静态加密主密钥  —— safeStorage/DPAPI 持久化（首启现场生成）
//
// 叶子模块：仅依赖 electron(app, safeStorage) 与 path/fs/crypto，不反向依赖其它业务模块。
// =========================================================================

const { app, safeStorage } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { atomicWriteFileSync, atomicWriteJsonSync } = require('./main.atomic-write')

// Node 编译缓存（code cache）：把主进程启动过程中加载的模块字节码缓存到磁盘，
// 下一次启动直接复用、跳过解析 + 编译（仅对 Node 侧模块生效，收益在后续启动）。
// 目录固定放 userData 下，随版本/源码变更自动失效重建。
function resolveCompileCacheDir() {
  return path.join(app.getPath('userData'), 'node-compile-cache')
}

// 安全通道主密钥（方案 A 的认证锚点 K_master）：本次运行周期内生成一次并复用于
// 「后端 fork env 注入」+「preload IPC 提供渲染层」。只参与前后端 HKDF 派生态，
// 不进线上传输。后端崩溃自动重启时复用同一值，保证已建立会话/前端持有的密钥仍一致。
let channelMasterKey = null
function getMasterKey() {
  if (!channelMasterKey) channelMasterKey = crypto.randomBytes(32).toString('hex')
  return channelMasterKey
}

// 数据目录解析（app-config.json，存于 userData，独立于业务数据目录以便启动即读）
//
// 【目录模型】可由用户配置的目录只有一个：dataDir（数据根目录）。根下固定四层：
//   core/（库与密钥）content/（用户内容）cache/（可再生缓存）logs/（运行日志）
// 不再有任何独立的子目录配置。这样「移动数据」= 搬一个目录 + 改一行配置。
// 代码本身只认四层布局（见 student-backend/dbManager/dbManager.paths.js）。
// 产品尚未对外发布、没有旧版数据需要升级，因此没有任何迁移或旧配置收敛逻辑。
function getAppConfigPath() {
  return path.join(app.getPath('userData'), 'app-config.json')
}
// 内存缓存：启动阶段 resolveDataDir / getDbMasterKey 会反复调用，
// 原先每次都同步 readFileSync 一次。同一进程内配置的唯一写入点是 saveAppConfig，保存后刷新缓存。
let appConfigCache = null

function resolveAppConfig() {
  if (appConfigCache) return appConfigCache
  try { appConfigCache = JSON.parse(fs.readFileSync(getAppConfigPath(), 'utf8')) || {} } catch (_) { appConfigCache = {} }
  return appConfigCache
}
function saveAppConfig(patch) {
  const prev = resolveAppConfig()
  const next = { ...prev, ...patch }
  // 数据目录变化时，把旧目录记入历史列表（去重/排序/上限交给纯函数）。
  // 只在配置真正切走时记，失败路径不经过这里（swap 后抛错前不会调 saveAppConfig）。
  if ('dataDir' in patch && prev.dataDir) {
    const { applyDirChange } = require('./main.history-dirs')
    next.historyDirs = applyDirChange(prev.historyDirs, prev.dataDir, next.dataDir)
  }
  if (!next.dataDir) delete next.dataDir
  // 写失败必须抛错：否则「切配置」这一步会静默失败，而调用方（如数据目录搬迁）
  // 会继续删掉旧目录，导致数据在新目录、配置却指向已删除的旧目录。
  // 原子写：中途掉电只会留下旧配置，不会把 app-config.json 截断成半截 JSON
  // 导致下次启动回退默认数据目录（E01-05）。
  try {
    atomicWriteJsonSync(getAppConfigPath(), next, 2)
  } catch (err) {
    console.error('[main] 写入 app-config 失败:', err?.message || err)
    throw new Error('配置文件写入失败：' + (err?.message || err))
  }
  appConfigCache = next
  return next
}
// 数据根目录：默认 userData/data，是唯一可由用户配置的目录
function resolveDataDir() {
  const cfg = resolveAppConfig()
  return cfg.dataDir ? path.resolve(cfg.dataDir) : path.join(app.getPath('userData'), 'data')
}
// 运行时端口发现文件：后端首选端口被占用时会顺延，而 MCP 转发器是 Claude Desktop
// 拉起的独立进程，读不到本进程内存，只能靠这个文件跟随真实端口。
// 位置固定在 userData 根 —— 不要挂到 dataDir 下：用户可以把数据目录改到别的盘，
// 外部进程不该跟着猜那个自定义路径。
function resolveRuntimePortPath() {
  return path.join(app.getPath('userData'), 'runtime-port.json')
}
// v2 分层布局：根下固定 core / content / cache / logs 四层。
// 主进程侧只做路径解析与目录初始化；与后端 dbManager.paths.js 的层级名保持一致，
// 改一处必须同步改另一处。
function resolveCoreDir() { return path.join(resolveDataDir(), 'core') }
function resolveContentDir() { return path.join(resolveDataDir(), 'content') }
function resolveCacheDir() { return path.join(resolveDataDir(), 'cache') }
function resolveLogsDir() { return path.join(resolveDataDir(), 'logs') }
function resolveIndexPath() { return path.join(resolveCoreDir(), 'index.db') }
function resolveDbMasterKeyPath() { return path.join(resolveCoreDir(), 'db-master.key') }
// 相册缩略图缓存：cache/album-thumbs（可再生的缓存，随根一起搬）
function resolveThumbsDir() {
  return path.join(resolveCacheDir(), 'album-thumbs')
}
// AI 技能 md：content/ai-skills（随根一起搬，也随备份包走）
function resolveSkillsDir() {
  return path.join(resolveContentDir(), 'ai-skills')
}
// 四层目录初始化：后端 paths.js 在模块加载时也会建，但主进程更早就要写主密钥
// 与后端日志（core/ 与 logs/），所以启动早期先统一建一次。纯 mkdir，不做任何搬迁。
function ensureDataDirs() {
  for (const dir of [resolveCoreDir(), resolveContentDir(), resolveCacheDir(), resolveLogsDir()]) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

// DB 静态加密主密钥（方案 A：首启现场随机生成 + safeStorage/DPAPI 持久化）：
// 取代原先明文写在 student-backend/.env、随安装包分发的 DB_MASTER_KEY。
// - Windows 上 safeStorage 底层走 DPAPI，密文绑定当前系统用户，解开安装包拿不到明文。
// - 首启：文件不存在 → 生成随机 32 字节 → 加密写 <数据根>/core/db-master.key。
// - 之后：解密文件复用同一把钥匙，保证持久库可连续打开。
// - 兜底：safeStorage 不可用（非 Windows 等）时仅返回运行期随机值，不落明文文件。
// - 46 适配：同步的 isEncryptionAvailable / encryptString / decryptString 在 Electron 46
//   移除，这里只用 isAsyncEncryptionAvailable / encryptStringAsync / decryptStringAsync。
//   官方保证 encryptString 的旧密文可被 decryptStringAsync 解开，故本次迁移不换钥匙、旧库照常打开。
//   异步加密器在 app ready 之后惰性初始化，所以调用点仍必须留在 whenReady 内（fork 不能提前）。

let dbMasterKey = null
// 单个在途 Promise：启动 fork、后端自动重连、数据目录搬迁重启都可能并发来取钥匙。
// 同步版靠「先查缓存再赋值」天然幂等；异步化后不锁这一步，两个调用会各生成一把新钥匙，
// 后者写回文件后旧库就再也打不开了。
let dbMasterKeyPromise = null

// 「已有密钥不可确认」是致命错误：必须穿透外层兜底，绝不能被降级成运行期随机值。
class DbMasterKeyUnavailableError extends Error {}

// 密钥备份轮转：每次重加密/解密失败都留一份 .bak-<ts>，长期排查会持续堆积（E01-06）。
// 保留最近 N 份足够回溯，更旧的直接删；清理失败不影响主流程。
const KEY_BACKUP_KEEP = 5
function pruneKeyBackups(keyFile) {
  try {
    const dir = path.dirname(keyFile)
    const prefix = path.basename(keyFile) + '.bak-'
    const backups = fs.readdirSync(dir)
      .filter((n) => n.startsWith(prefix))
      .map((n) => {
        const full = path.join(dir, n)
        let mtime = 0
        try { mtime = fs.statSync(full).mtimeMs } catch (_) { /* best-effort: 读不到按最旧处理 */ }
        return { full, mtime }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const f of backups.slice(KEY_BACKUP_KEEP)) {
      try { fs.unlinkSync(f.full) } catch (_) { /* best-effort: 删不掉留着，下次再试 */ }
    }
  } catch (_) { /* best-effort: 目录不可读时不影响主流程 */ }
}

// core/ 下的既有数据标记：主密钥文件缺失时，只要其中一个还在，就说明这不是全新库。
// 标记集与 student-backend/dbManager/dbManager.paths.js 的 core 层、main.history-verify.js
// 的快检保持一致 —— 只认 index.db 会在班库残留时写新钥匙，把旧库永久锁死（V12.1-01）。
const CORE_DATA_FILES = ['.jwt-secret', '.sessions.json', '.auth-policy.json', '.last-db']
const CLASS_DB_RE = /^@[A-Za-z0-9_@-]+\.db$/
function coreHasExistingData(coreDir) {
  let names
  try { names = fs.readdirSync(coreDir) } catch (err) {
    // 目录不存在 = 首启；目录在但读不到 = 有未知既有内容，一律按"有数据"拒绝建新钥匙
    if (err && err.code === 'ENOENT') return false
    return true
  }
  return names.some((n) => n === 'index.db' || CORE_DATA_FILES.includes(n) || CLASS_DB_RE.test(n))
}

async function resolveDbMasterKey() {
  // 主密钥文件与数据库同目录存放，随数据目录一起迁移；解析用配置后的 dataDir，保证两者一致
  const keyFile = resolveDbMasterKeyPath()
  const randomKey = () => crypto.randomBytes(32).toString('hex')
  try {
    const available = await safeStorage.isAsyncEncryptionAvailable()
    if (fs.existsSync(keyFile) && available) {
      const blob = fs.readFileSync(keyFile)
      try {
        const { result, shouldReEncrypt } = (await safeStorage.decryptStringAsync(blob)) || {}
        // 异步版返回对象而不是字符串。拿到空值必须当失败处理，否则会用空密钥 fork 后端，
        // 表现成「加密库打不开」，比解密抛错难查得多。这里只验非空，不改变原有明文格式口径。
        if (typeof result !== 'string' || !result) throw new Error('解密结果为空')
        if (shouldReEncrypt) {
          // 密钥轮换或出现更高安全级别的密钥：明文不变，只把密文用新密钥重新加密写回。
          // 覆盖前先备份；任一步失败都保留原密文，本次照常用解出的明文。
          try {
            const fresh = await safeStorage.encryptStringAsync(result)
            const backupFile = `${keyFile}.bak-${Date.now()}`
            fs.copyFileSync(keyFile, backupFile)
            pruneKeyBackups(keyFile)
            atomicWriteFileSync(keyFile, fresh)
            console.log('[main] DB 主密钥密文已按新安全级别重新加密，旧密文备份:', backupFile)
          } catch (reErr) {
            console.error('[main] DB 主密钥重加密失败，保留原密文:', reErr?.message || reErr)
          }
        }
        return result
      } catch (err) {
        // 已有密文不可解 = 旧库钥匙无法确认。生成新钥匙覆盖会让所有加密班级永久打不开 —
        // 绝不覆盖。只复制一份带时间戳的备份留排查，然后抛错让启动落到失败态提示用户恢复。
        const backupFile = `${keyFile}.bak-${Date.now()}`
        try {
          fs.copyFileSync(keyFile, backupFile)
          pruneKeyBackups(keyFile)
          console.error('[main] DB 主密钥解密失败，已保留原密文并备份:', err?.message || err, '→', backupFile)
        } catch (backupErr) {
          console.error('[main] DB 主密钥解密失败，备份也失败（原密文未动）:', backupErr?.message || backupErr)
        }
        throw new DbMasterKeyUnavailableError('数据库主密钥无法确认：已保留原密钥文件，请用备份恢复后重试', { cause: err })
      }
    }
    // 已有密文文件但 safeStorage 不可用：无法确认它是不是旧库的钥匙。
    // 生成一个新随机值会让旧库打不开 —— 拒绝启动，提示用户恢复环境。
    if (fs.existsSync(keyFile) && !available) {
      throw new DbMasterKeyUnavailableError('数据库主密钥密文存在，但当前环境无法解密：请在支持安全存储的环境中启动')
    }
    // 库在、钥匙不在 = 数据目录不完整（未挂载盘 / 迁移中断 / 同步盘未拉取完 / dataDir 指错）。
    // 这不是全新库：index.db / @slug.db / .jwt-secret 等与 db-master.key 同在 core/，
    // 钥匙缺失是可检测的矛盾状态。生成并写入新钥匙会让原有加密班级永久打不开，
    // 且这条路径不经过备份。必须拒绝启动，提示恢复钥匙后再来。
    if (!fs.existsSync(keyFile) && coreHasExistingData(resolveCoreDir())) {
      throw new DbMasterKeyUnavailableError('检测到已有数据库但主密钥缺失：请恢复 db-master.key 后再启动，不要继续（继续会覆盖可恢复状态）')
    }
    const key = randomKey()
    if (available) {
      try {
        fs.mkdirSync(path.dirname(keyFile), { recursive: true })
        atomicWriteFileSync(keyFile, await safeStorage.encryptStringAsync(key))
      } catch (err) {
        console.error('[main] DB 主密钥持久化失败，将仅本次运行有效:', err?.message || err)
      }
    }
    return key
  } catch (err) {
    // 已有密钥不可确认必须穿透，否则外层兜底又给一把新钥匙 → 旧库永久打不开
    if (err instanceof DbMasterKeyUnavailableError) throw err
    // 与解密失败分支的「绝不覆盖」口径对齐：密钥文件已存在时，任何意外错误（IO 报错、
    // safeStorage 探测抛错等）都不能兜底成新钥匙 —— 那会让外层拿错误 key 去 fork 后端，
    // 已有加密库被判损坏/永久打不开。只有密钥文件本来就不存在（全新库）才回退随机值。
    if (fs.existsSync(keyFile)) {
      throw new DbMasterKeyUnavailableError('数据库主密钥文件存在但无法读取：已保留原密钥文件，请用备份恢复后重试', { cause: err })
    }
    console.error('[main] DB 主密钥初始化失败，使用运行期随机值:', err?.message || err)
    return randomKey()
  }
}

// 切换数据目录后必须清缓存：dbMasterKey / dbMasterKeyPromise 是「当前目录」解出的钥匙，
// 指向另一个目录后若不清，重启的后端会拿旧 key 去开新库 → 判损坏 / 打不开。
// 仅供「指向历史目录」这类只改配置、不搬文件的切换使用。
function resetDbMasterKey() {
  dbMasterKey = null
  dbMasterKeyPromise = null
}

async function getDbMasterKey() {
  if (dbMasterKey) return dbMasterKey
  if (!dbMasterKeyPromise) {
    // 必须与所有等待者共享同一个 Promise；失败时保持 rejected（清掉会重新解析出第二把）。
    // 已知失败降级只在 resolveDbMasterKey 内部处理；这里不再给"意外失败"发随机钥匙 —
    // 那会让调用方拿错误 key fork 后端，把已有加密库判成损坏。
    dbMasterKeyPromise = resolveDbMasterKey()
      .then((key) => { dbMasterKey = key; return key })
      .catch((err) => {
        console.error('[main] DB 主密钥解析失败，后端启动中止:', err?.message || err)
        throw err
      })
  }
  return dbMasterKeyPromise
}

module.exports = {
  resolveCompileCacheDir,
  getMasterKey,
  getAppConfigPath,
  resolveAppConfig,
  saveAppConfig,
  resolveDataDir,
  resolveRuntimePortPath,
  ensureDataDirs,
  resolveCoreDir,
  resolveContentDir,
  resolveCacheDir,
  resolveLogsDir,
  resolveIndexPath,
  resolveDbMasterKeyPath,
  resolveThumbsDir,
  resolveSkillsDir,
  getDbMasterKey,
  resetDbMasterKey,
}