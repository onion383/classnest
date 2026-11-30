// =========================================================================
// bundleRestore.js —— 把「已校验通过的 v5 账号备份包」落到磁盘
//
// v5 = 一个账号一个包：账号凭证 + 该账号名下每个班的库/文件 + 账号偏好。
// 上一版是单班包，恢复两个班要分两次，留下 accounts 行缺失、班名为空、隐私降级、
// 密码哈希分叉等半截状态。账号包一次性落位，恢复完就是完整账号。
//
// 这一步动的是用户的整库和全部文件，所以只有一份实现：
//   · 登录页离线恢复（POST /api/account/restore-zip-offline）
// 调用约定：receiveAndVerify() 必须先跑完（包是好的），applyVerifiedAccountBundle() 才开始动数据。
// =========================================================================
const fs = require('node:fs')
const path = require('node:path')
const dbManager = require('../dbManager/dbManager')
// service 反向引用 route 层唯一的一处，是为了让「整库被换掉 → 列缓存必须失效」
// 跟着落盘一起做：拆给调用方去调，就等于又留了一个「谁忘了调」的坑。
const aiHelpers = require('../routes/ai/ai.helpers')
const { extractAndVerify, replaceDir } = require('./backupArchive')
const authPolicy = require('./authPolicy')
const { pickPrefs } = require('./accountPrefs')

const SLUG_RE = /^@[0-9a-f]{12}$/

// 上传落地的临时文件 → 解到数据目录下的 .restore-<时间戳> → 逐项校验清单。
// **这一步不碰任何现有数据**：包坏、缺项、名字不安全全在这里失败，用户的库和文件还是原样。
async function receiveAndVerify(file) {
  if (!file || !file.path) throw new Error('没有收到备份文件')
  const tmpDir = path.join(dbManager.dataDir, `.restore-${Date.now()}`)
  try {
    const verified = await extractAndVerify(file.path, tmpDir)
    return { tmpDir, ...verified }
  } catch (err) {
    dropTmp(tmpDir, null)
    throw err
  }
}

function dropTmp(tmpDir, filePath) {
  if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_) { /* best-effort */ } }
  if (filePath) { try { fs.rmSync(filePath, { force: true }) } catch (_) { /* best-effort */ } }
}

// 包里的目录 → 本机落点。base 是 `classes/<slug>`，单班目录整份替换 + .bak。
// 所有内容目录都按 slug 分桶（C-041），恢复 A 班不可能覆盖 B 班文件。
function dirPlanOf(slug, base = '') {
  const name = (n) => (base ? `${base}/${n}` : n)
  return [
    { prefix: name('uploads'), dest: dbManager.uploadsDirFor(slug) },
    { prefix: name('ai-skills'), dest: dbManager.skillsDir(slug) },
    { prefix: name('album-trash'), dest: dbManager.trashDirFor(slug) },
    { prefix: name('receipt-trash'), dest: dbManager.receiptTrashDirFor(slug) },
    { prefix: name('snapshots'), dest: dbManager.snapshotsDir(slug) },
  ]
}

// 目录阶段失败的补偿：把库文件换回恢复前的 .bak，并把登记整行恢复原样。
function rollbackDbAfterFailedRestore(slug, result) {
  try {
    const file = dbManager.dbFilePath(slug)
    dbManager.evictConn(slug, { force: true })
    if (result && result.bakPath && fs.existsSync(result.bakPath)) {
      fs.copyFileSync(result.bakPath, file)
    }
    // 旧库尾页留底：evictConn 不保证 checkpoint，只回主 .db 会丢最近提交（D-027）。
    for (const [side, dst] of [['bakWalPath', file + '-wal'], ['bakShmPath', file + '-shm']]) {
      const src = result && result[side]
      if (src && fs.existsSync(src)) fs.copyFileSync(src, dst)
      else { try { fs.rmSync(dst, { force: true }) } catch (_) { /* best-effort */ } }
    }
    if (result && result.prevRec) {
      // v5 必须整行回滚：班名 / protect / 隐私包裹也跟着库一起回到恢复前。
      dbManager.registryImportRow(result.prevRec)
    } else {
      dbManager.registryDelete(slug)
    }
    aiHelpers.clearTableColumnsCache()
  } catch (e) {
    console.error('[restore] 数据库回滚失败：', e.message)
  }
}

function isEncryptedClass(c) {
  return !(c.encrypted === false || c.encrypted === 0 || c.encrypted === '0')
}

// 从包内班级元信息构造 registry 整行。抽成纯函数是为了真跑判据：
// 班名 / protect / 隐私包裹 / 账号归属任何一项被丢，恢复后都是用户能看见的错。
function buildRegistryRow(c, username, dbKey, encrypted) {
  const rec = c.registry || {}
  const protect = rec.protect ? 1 : 0
  return {
    slug: String(c.slug || ''),
    username,
    // 普通班用本机主密钥重新包裹；隐私班保留包里原有的密码/恢复词包裹。
    wrapped_key: protect ? String(rec.wrapped_key || '') : (encrypted ? dbManager.wrapKey(dbKey) : ''),
    encrypted: encrypted ? 1 : 0,
    protect,
    wrapped_by_password: String(rec.wrapped_by_password || ''),
    wrapped_by_mnemonic: String(rec.wrapped_by_mnemonic || ''),
    kdf_salt: String(rec.kdf_salt || ''),
    mnemonic_salt: String(rec.mnemonic_salt || ''),
    kdf_params_password: String(rec.kdf_params_password || ''),
    kdf_params_mnemonic: String(rec.kdf_params_mnemonic || ''),
    account_id: Number(rec.account_id) || 0,
    class_name: String(rec.class_name || c.className || ''),
  }
}

function findDbFile(dir) {
  try {
    return (fs.readdirSync(dir) || []).find((n) => n.endsWith('.db') && !/-(wal|shm)$/.test(n)) || null
  } catch (_) { return null }
}

/**
 * 把已校验的 v5 账号包落盘。
 * @param {object} p
 * @param {string} p.tmpDir 解包目录
 * @param {object} p.meta   bundle.json
 * @param {object} p.manifest manifest.json
 * @param {object} [p.body] 请求体：password / mnemonic（解库钥匙用）
 * @returns {{username:string, classes:Array, prefs:object}}
 */
async function applyVerifiedAccountBundle({ tmpDir, meta, manifest, body = {} }) {
  const account = meta.account || {}
  const username = String(account.username || meta.username || '').trim()
  if (!username) throw new Error('备份包缺少账号名')
  const classes = Array.isArray(meta.classes) ? meta.classes : []
  if (!classes.length) throw new Error('备份包里没有班级数据')

  const stamp = Date.now()
  const done = []
  try {
    for (const c of classes) {
      const slug = String(c.slug || '')
      if (!SLUG_RE.test(slug)) throw new Error('备份包里的班级标识无效：' + slug)
      const encrypted = isEncryptedClass(c)
      const dbKey = encrypted
        ? dbManager.decryptBundleKey({
          key: c.key,
          wrappedByPassword: c.wrappedByPassword,
          wrappedByMnemonic: c.wrappedByMnemonic,
          passwordSalt: c.passwordSalt,
          mnemonicSalt: c.mnemonicSalt,
          kdfParamsPassword: c.kdfParamsPassword,
          kdfParamsMnemonic: c.kdfParamsMnemonic,
          password: body.password,
          mnemonic: body.mnemonic,
        })
        : null

      // 整行落位：班名 / protect / 隐私包裹 / 账号归属都从包里带回来。
      const registryRow = buildRegistryRow(c, username, dbKey, encrypted)
      const protect = registryRow.protect

      const base = `classes/${slug}`
      const dbDir = path.join(tmpDir, base, 'db')
      const dbFile = findDbFile(dbDir)
      if (!dbFile) throw new Error(`备份包里班级 ${slug} 缺少数据库文件`)
      const dbResult = await dbManager.restoreBundle({
        slug,
        username,
        srcPath: path.join(dbDir, dbFile),
        srcWal: path.join(dbDir, `${dbFile}-wal`),
        dbKey,
        encrypted,
        registryRow,
      })
      aiHelpers.clearTableColumnsCache()

      const replaced = []
      for (const it of dirPlanOf(slug, base)) {
        const src = path.join(tmpDir, it.prefix)
        let has = false
        try { has = fs.statSync(src).isDirectory() && fs.readdirSync(src).length > 0 } catch (_) { has = false }
        if (!has) continue
        replaced.push({ dir: it.prefix, backup: replaceDir(src, it.dest, stamp) })
      }
      const memPath = path.join(tmpDir, base, 'memory.md')
      if (fs.existsSync(memPath)) dbManager.writeMemory(slug, fs.readFileSync(memPath, 'utf8'))

      done.push({ slug, className: registryRow.class_name, protect: !!protect, dbResult, dirs: replaced })
    }

    // 账号凭证最后写：库都落位后才建 accounts 行，中途失败由上面的反向回滚兜底。
    const passwordHash = String(account.passwordHash || '')
    dbManager.accountImportRow({ username, passwordHash, role: String(account.role || 'teacher') })
    const accountId = dbManager.linkAccount(username, passwordHash)
    dbManager.backfillPasswordHash(accountId, passwordHash)

    // 账号偏好：字符串偏好过白名单；登录保持天数是数字且由 authPolicy 归一，
    // pickPrefs 只收字符串，所以这里单独取 days，不能让它被过滤掉。
    const prefs = pickPrefs(meta.prefs)
    const rawDays = meta.prefs && meta.prefs.days
    if (rawDays !== undefined && Number.isFinite(Number(rawDays))) {
      const days = Number(rawDays)
      try { authPolicy.setDays(username, days); prefs.days = days } catch (_) { /* best-effort: 偏好失败不影响数据恢复 */ }
    }
    return {
      username,
      classes: done.map((d) => ({ slug: d.slug, className: d.className, protect: d.protect, dirs: d.dirs.length })),
      prefs,
    }
  } catch (err) {
    for (const d of done.slice().reverse()) rollbackDbAfterFailedRestore(d.slug, d.dbResult)
    throw err
  }
}

module.exports = { receiveAndVerify, applyVerifiedAccountBundle, dropTmp, dirPlanOf, rollbackDbAfterFailedRestore, buildRegistryRow }
