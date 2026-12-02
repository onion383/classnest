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
const { deriveRestoreHash, normalizePhrase } = require('./recoveryKey')
const { assertEnoughSpace, requiredBytes } = require('./diskSpace')
const authPolicy = require('./authPolicy')
const { pickPrefs } = require('./accountPrefs')
const { extractFilesContainer, readContainerHeader, extractBundleContainer } = require('./filesContainer')
const { bundleNeedsNewPassword } = require('../utils/securityLevel')

const SLUG_RE = /^@[0-9a-f]{12}$/

// V11-INCR-10：恢复隐私班时重包 mnemonic 侧 —— 换机后旧恢复词必须失效。
// 纯函数（只吃 dbManager 注入的三个能力），便于真跑判据验证「新词不同 + 旧包裹被换掉」。
// 只改 mnemonic 三个字段；password 侧由调用方用新登录密码另行重包，互不干扰。
function rewrapMnemonicForRestore(registryRow, dbKey, phrase, deps) {
  const salt = deps.newPrivacySalt()
  const params = deps.SCRYPT_PARAMS
  const next = { ...registryRow }
  next.wrapped_by_mnemonic = deps.wrapKeyByPrivacySecret(dbKey, normalizePhrase(phrase), salt, params)
  next.mnemonic_salt = salt
  next.kdf_params_mnemonic = deps.serializeScryptParams(params)
  return { registryRow: next, restoreHash: deriveRestoreHash(normalizePhrase(phrase)) }
}

// 上传落地的临时文件 → 解到数据目录下的 .restore-<时间戳> → 逐项校验清单。
// **这一步不碰任何现有数据**：包坏、缺项、名字不安全全在这里失败，用户的库和文件还是原样。
async function receiveAndVerify(file, body = {}) {
  if (!file || !file.path) throw new Error('没有收到备份文件')
  const tmpDir = path.join(dbManager.dataDir, `.restore-${Date.now()}`)
  let decryptedZip = null
  try {
    let bundlePath = file.path
    // 明文库可以整包加密导出：外层是 CNFC 容器（不是 zip），先用导出密码解出内层 zip。
    // 口令错 / tag 校验失败在这里就抛，后面 extractAndVerify 与落盘一步都不会走。
    const container = readContainerHeader(file.path)
    if (container) {
      if (container.header.kind !== 'bundle') throw new Error('不是账号备份包加密容器')
      decryptedZip = path.join(dbManager.dataDir, `.restore-${Date.now()}-decrypted.zip`)
      await extractBundleContainer(file.path, body.password, decryptedZip)
      bundlePath = decryptedZip
    }
    const verified = await extractAndVerify(bundlePath, tmpDir)
    return { tmpDir, ...verified }
  } catch (err) {
    dropTmp(tmpDir, null)
    throw err
  } finally {
    if (decryptedZip) { try { fs.rmSync(decryptedZip, { force: true }) } catch (_) { /* best-effort */ } }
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


/**
 * 目录内所有文件的字节数（磁盘预检的输入）。best-effort：单个 stat 失败按 0 计，
 * 预检的固定余量兜住误差，不因为一个读不到的文件让整次恢复中止。
 * @param {string} dir 目录绝对路径
 * @returns {number} 字节数
 */
function dirSizeBytes(dir) {
  let total = 0
  const walk = (p) => {
    let entries = []
    try { entries = fs.readdirSync(p, { withFileTypes: true }) } catch (_) { return }
    for (const e of entries) {
      const abs = path.join(p, e.name)
      if (e.isDirectory()) walk(abs)
      else { try { total += fs.statSync(abs).size } catch (_) { /* 见函数注释 */ } }
    }
  }
  walk(dir)
  return total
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

// 恢复前的归属判重（V11-Q-01）：只按 slug 命中与「包内账号名」无关，
// 包内账号可借相同 slug 覆盖本机别人名下的班级。这里把归属口径收成单源：
// 命中但属于别的账号 → foreign，调用方必须拒绝；同账号命中才走「确认覆盖」。
function checkRestoreOwnership({ slugs, username, findBySlug }) {
  const existing = (slugs || []).map((s) => findBySlug(s)).filter(Boolean)
  const norm = (v) => String(v || '').toLowerCase()
  const foreign = existing.filter((r) => norm(r.username) !== norm(username))
  return { existing, foreign }
}

/**
 * 把已校验的 v5 账号包落盘。
 * @param {object} p
 * @param {string} p.tmpDir 解包目录
 * @param {object} p.meta   bundle.json
 * @param {object} p.manifest manifest.json
 * @param {object} [p.body] 请求体：password / mnemonic（解库钥匙用）
 * @param {string} [p.newPassword] 新登录密码明文：阶段①在临时目录写进库、重包隐私钥匙；免密档不需要
 * @param {string} [p.newHash] 新登录密码的 bcrypt：写进 accounts 与各库 users；免密档不需要
 * @param {string} [p.newMnemonic] 新恢复词（已由路由按草稿哈希核对）：隐私档重包 mnemonic 侧用；其余档忽略
 * @returns {{username:string, classes:Array, prefs:object}}
 *
 * 两阶段提交：① prepare 全部在临时目录做（解钥匙/写密码/重包/解文件容器），
 * 任何一步失败都不碰现有数据；② 全部成功后才 commit 落盘（换库+换目录+写账号）。
 * 用户拍板：不在「账号还没设密码」时就替换旧数据 —— 中途退出旧账号必须照常可用。
 * 明文/免密档包不带登录密码，恢复后仍是免密档，不能被悄悄升级成密码模式。
 *
 * verifyKeysOnly：预检专用 —— 只解库钥匙验证导出密码（几十字节的 scrypt + GCM），
 * 不解 files.bin、不开临时库、不写任何数据。大库最重的解密只会在真正恢复时跑一遍。
 */
async function applyVerifiedAccountBundle({ tmpDir, meta, manifest, body = {}, newPassword, newHash, newMnemonic, verifyKeysOnly = false }) {
  const account = meta.account || {}
  const username = String(account.username || meta.username || '').trim()
  if (!username) throw new Error('备份包缺少账号名')
  const classes = Array.isArray(meta.classes) ? meta.classes : []
  if (!classes.length) throw new Error('备份包里没有班级数据')
  // 不做旧包兼容：在任何落盘动作之前就拒掉没有新版标记的包。
  if (!meta.account || meta.account.passwordHashOmitted !== true) {
    throw new Error('备份包缺少新版账号标记，请用新版导出账号备份')
  }
  // 同理不兼容「有账号标记但没有文件模式」的过渡包：明确区分加密容器包与明文库包。
  if (meta.filesMode !== 'encrypted' && meta.filesMode !== 'plain') {
    throw new Error('备份包缺少新版文件模式标记，请用新版导出账号备份')
  }
  // 新流程不再有「待设密」中间态：设密档必须同时拿到新密码与已算好的哈希；
  // 明文/免密档按包内档位保持免密，不写任何密码。
  const needsNewPassword = bundleNeedsNewPassword(account.level)
  if (needsNewPassword && !verifyKeysOnly && (!newPassword || !newHash)) throw new Error('恢复需要同时设置新的登录密码')

  // 预检只验导出密码。库钥匙和 files.bin 用同一口令派生，钥匙解开就说明口令对；
  // files.bin 的 GCM tag / 库文件损坏这类「包坏了」留到恢复时发现（自己导出的包不会遇到）。
  if (verifyKeysOnly) {
    for (const c of classes) {
      if (!isEncryptedClass(c)) continue
      dbManager.decryptBundleKey({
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
    }
    return { username, verifyKeysOnly: true }
  }

  // ---------- 阶段① prepare：只动临时目录，失败时现有数据一根指头都没碰 ----------
  const prepared = []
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
    const base = `classes/${slug}`
    const registryRow = buildRegistryRow(c, username, dbKey, encrypted)
    const protect = registryRow.protect

    // 隐私班：包里带来的是源机器的「导出密码」包裹，这里改用新登录密码重新包裹。
    // 必须在临时目录里用明钥匙做 —— 落盘后再做就又回到「先替换后失败」的老问题。
    let newRestoreHash = ''
    if (needsNewPassword && protect === 1 && dbKey) {
      const salt = dbManager.newPrivacySalt()
      const params = dbManager.SCRYPT_PARAMS
      registryRow.wrapped_by_password = dbManager.wrapKeyByPrivacySecret(dbKey, newPassword, salt, params)
      registryRow.kdf_salt = salt
      registryRow.kdf_params_password = dbManager.serializeScryptParams(params)

      // V11-INCR-10：恢复词同样换新 —— 旧词随包流转，换机后必须失效。
      // 路由已按草稿哈希核对过 newMnemonic；这里缺词就抛，绝不能静默留着旧包裹。
      if (!newMnemonic) throw new Error('隐私班恢复缺少新恢复词，请重新预检备份包')
      const rew = rewrapMnemonicForRestore(registryRow, dbKey, newMnemonic, dbManager)
      Object.assign(registryRow, rew.registryRow)
      newRestoreHash = rew.restoreHash
    }

    const dbDir = path.join(tmpDir, base, 'db')
    const dbFile = findDbFile(dbDir)
    if (!dbFile) throw new Error(`备份包里班级 ${slug} 缺少数据库文件`)
    const srcPath = path.join(dbDir, dbFile)

    // 写新哈希到**临时库**：openFile 走的是解出的库钥匙，不依赖本机 registry 包裹。
    // 这样「密码能不能写进去」在落盘前就验过了；写失败直接抛，现有库不动。
    const tmpConn = dbManager.openFile(srcPath, dbKey, encrypted)
    try {
      const u = tmpConn.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()
      if (!u) throw new Error(`备份包里班级 ${slug} 没有账号记录`)
      // 免密档保留包内原样（users.password 本来就是空的），不在这里凭空造一个密码。
      if (needsNewPassword) tmpConn.prepare('UPDATE users SET password = ? WHERE id = ?').run(newHash, u.id)
      // 隐私档的新恢复词哈希写进临时库：忘记密码时按词定位账号走的就是这一列。
      // 与 mnemonic 包裹同在 prepare 阶段完成 —— 落盘前先验过，失败不动现有数据。
      if (newRestoreHash) tmpConn.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').run(newRestoreHash, u.id)
      tmpConn.pragma('wal_checkpoint(TRUNCATE)')
    } finally {
      tmpConn.close()
    }

    // 加密导出的文件容器也在这里解：口令错 / tag 被改 → 落盘前就失败。
    let filesRoot = tmpDir
    if (meta.filesMode === 'encrypted') {
      const container = path.join(tmpDir, base, 'files.bin')
      if (!fs.existsSync(container)) throw new Error(`备份包缺少照片加密容器：${slug}`)
      filesRoot = path.join(tmpDir, `.files-${slug}`)
      await extractFilesContainer(container, body.password, filesRoot)
    }

    const dirs = []
    for (const it of dirPlanOf(slug, base)) {
      const src = path.join(filesRoot, it.prefix)
      let has = false
      try { has = fs.statSync(src).isDirectory() && fs.readdirSync(src).length > 0 } catch (_) { has = false }
      if (has) dirs.push({ prefix: it.prefix, dest: it.dest, src })
    }
    // 落盘要占多少字节（INCR-11 磁盘预检的输入）：库 + 每个目录里的文件。
    // 只统计本次要写进去的新内容；同卷 rename 不额外占空间，但这些字节数是保守上界
    // （跨卷退化成复制时的实际用量）。
    let sizeBytes = 0
    try { sizeBytes += fs.statSync(srcPath).size } catch (_) { sizeBytes = 0 }
    for (const d of dirs) sizeBytes += dirSizeBytes(d.src)
    prepared.push({
      slug, username, encrypted, dbKey, srcPath,
      srcWal: path.join(dbDir, `${dbFile}-wal`),
      registryRow, protect, dirs, sizeBytes,
      memory: (() => {
        const p = path.join(tmpDir, base, 'memory.md')
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
      })(),
    })
  }

  // ---------- 阶段② commit：全部验证通过后才动现有数据 ----------
  // 动现有数据之前先问一次「盘够不够」（INCR-11）。以前只在写到一半时以 ENOSPC 暴露，
  // 那时旧目录已改名 .bak、旧库已 evict，用户看到的是「恢复失败 + 照片全没了」。
  assertEnoughSpace(dbManager.dataDir, requiredBytes(prepared.map((p) => p.sizeBytes)))
  const stamp = Date.now()
  const done = []
  try {
    for (const p of prepared) {
      const dbResult = await dbManager.restoreBundle({
        slug: p.slug, username: p.username,
        srcPath: p.srcPath, srcWal: p.srcWal,
        dbKey: p.dbKey, encrypted: p.encrypted, registryRow: p.registryRow,
      })
      aiHelpers.clearTableColumnsCache()

      const replaced = []
      for (const it of p.dirs) replaced.push({ dir: it.prefix, backup: replaceDir(it.src, it.dest, stamp) })
      if (p.memory !== null) dbManager.writeMemory(p.slug, p.memory)

      done.push({ slug: p.slug, className: p.registryRow.class_name, protect: !!p.protect, dbResult, dirs: replaced })
    }

    // 账号凭证最后写：库都落位后才建 accounts 行，中途失败由上面的反向回滚兜底。
    // 直接写真哈希 —— 新密码已在临时库写好，账号立即可用，没有「待设密」中间态。
    dbManager.accountImportRow({ username, password_hash: needsNewPassword ? newHash : '', role: String(account.role || 'teacher') })
    const accountId = dbManager.linkAccount(username, needsNewPassword ? newHash : '')
    dbManager.backfillPasswordHash(accountId, newHash)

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

module.exports = { receiveAndVerify, applyVerifiedAccountBundle, dropTmp, dirPlanOf, rollbackDbAfterFailedRestore, buildRegistryRow, checkRestoreOwnership, rewrapMnemonicForRestore }
