// =========================================================================
// zipPeek.js —— 只读备份包开头的 `bundle.json`，判断「这个包要不要口令」
//
// v5 是账号包：meta.classes[] 里每个班各有一把钥匙，只要有一个班需要口令，
// 登录页就得把对应输入框摆出来。明文库 / 钥匙明文随包都不用输。
//
// 代价很小：`writeBundle` 把 `bundle.json` 放在**第一个条目**且 store 不压缩，
// 所以读开头 64KB 就能拿到完整 meta，不必把几百 MB 的包读进来。
// 解析不出来一律降级为「显示输入框」—— 宁可多问一句，不能藏了该填的框。
// =========================================================================

const META_NAME = 'bundle.json'
const LOCAL_SIG = 0x04034b50 // PK\x03\x04
const CONTAINER_MAGIC = 'CNFC' // 明文库整包加密容器（后端 filesContainer.js 同源）
const DESC_SIG = [0x50, 0x4b, 0x07, 0x08] // PK\x07\x08（数据描述符）
const DEFAULT_PEEK = 64 * 1024

// 与后端 `services/bundleRestore.js` 的 isEncryptedClass **必须逐字一致**。
// 两边不一致的后果：前端以为不用密码（隐藏输入框）→ 后端解不出钥匙 → 用户卡在恢复失败。
export function isEncryptedClass(c) {
  return !(c.encrypted === false || c.encrypted === 0 || c.encrypted === '0')
}

// 兼容旧调用：单班 meta 或账号包的「有没有加密班」。
export function isEncryptedMeta(meta) {
  if (meta && meta.version === 5 && Array.isArray(meta.classes)) {
    return meta.classes.some((c) => c && isEncryptedClass(c))
  }
  return isEncryptedClass(meta || {})
}

/** 这个包要显示哪些口令框。解析不出来时两个都显示。 */
export function bundleSecretFields(meta) {
  if (!meta || typeof meta !== 'object') return { password: true, mnemonic: true }
  // 整包加密的明文库：头部带账号和档位，但只有导出密码，没有库钥匙/助记词。
  if (meta.packageEncrypted) return { password: true, mnemonic: false }
  if (meta.version === 5 && Array.isArray(meta.classes)) {
    const classes = meta.classes.filter(Boolean)
    if (!classes.length) return { password: true, mnemonic: true }
    const encrypted = classes.filter(isEncryptedClass)
    if (!encrypted.length || encrypted.every((c) => c.key)) return { password: false, mnemonic: false }
    const byPwd = encrypted.some((c) => !!c.wrappedByPassword)
    const byMnem = encrypted.some((c) => !!c.wrappedByMnemonic)
    return { password: byPwd || !byMnem, mnemonic: byMnem || !byPwd }
  }
  // v3/v4 单班包：恢复入口已拒绝，这里只保留解析口径，不再影响新界面。
  if (!isEncryptedMeta(meta) || meta.key) return { password: false, mnemonic: false }
  const byPwd = !!meta.wrappedByPassword
  const byMnem = !!meta.wrappedByMnemonic
  return { password: byPwd || !byMnem, mnemonic: byMnem || !byPwd }
}

/** 这个包恢复时需不需要用户提供口令。 */
export function bundleNeedsSecret(meta) {
  const f = bundleSecretFields(meta)
  return f.password || f.mnemonic
}

/**
 * 恢复后要不要设新登录密码。明文/免密档本来就没有登录密码，强制设一个
 * 等于把账号偷偷升级成密码模式。读不到档位时按「要设」处理（与 bundleSecretFields
 * 的降级口径一致：宁可多问一句，不能把一个有密码的账号恢复成免密）。
 */
export function bundleNeedsNewPassword(meta) {
  const level = meta && meta.account && meta.account.level
  return !(level === 'plain' || level === 'nopass')
}

/**
 * 从 File/Blob 里读出 `bundle.json`。
 * @param {Blob} blob 用户选中的 .zip
 * @returns {Promise<object|null>} 不是我们的包 / 格式不符 / 解析失败 → null
 */
export async function peekBundleMeta(blob, opts = {}) {
  if (!blob || typeof blob.slice !== 'function') return null
  const maxBytes = opts.maxBytes || DEFAULT_PEEK
  let buf
  try {
    buf = new Uint8Array(await blob.slice(0, maxBytes).arrayBuffer())
  } catch (_) {
    return null
  }
  if (buf.length < 30) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  // 明文库整包加密后外层不是 zip，bundle.json 读不到；容器头明文带账号/档位，
  // 前端靠它决定「显示导出密码框 + 不设新登录密码」，读不出就返回 null 走降级。
  if (new TextDecoder('utf-8').decode(buf.subarray(0, 4)) === CONTAINER_MAGIC) {
    try {
      const len = dv.getUint32(4, false) // 后端用 writeUInt32BE 写头部长度
      if (len <= 0 || 8 + len > buf.length) return null
      const header = JSON.parse(new TextDecoder('utf-8').decode(buf.subarray(8, 8 + len)))
      if (header.version !== 1 || header.kind !== 'bundle' || !header.account) return null
      return { version: 5, packageEncrypted: true, account: header.account, classes: [] }
    } catch (_) {
      return null
    }
  }
  if (dv.getUint32(0, true) !== LOCAL_SIG) return null

  const method = dv.getUint16(8, true)
  if (method !== 0) return null // 将来改成 deflate 就不猜了，交给降级

  const nameLen = dv.getUint16(26, true)
  const extraLen = dv.getUint16(28, true)
  const dataStart = 30 + nameLen + extraLen
  if (dataStart > buf.length) return null

  let name
  try {
    name = new TextDecoder('utf-8').decode(buf.subarray(30, 30 + nameLen))
  } catch (_) {
    return null
  }
  if (name !== META_NAME) return null

  // 条目用了数据描述符（bit 3），头部 size 是 0，只能扫到 PK\x07\x08 为止。
  let end = -1
  for (let i = dataStart; i + 3 < buf.length; i++) {
    if (buf[i] === DESC_SIG[0] && buf[i + 1] === DESC_SIG[1] && buf[i + 2] === DESC_SIG[2] && buf[i + 3] === DESC_SIG[3]) {
      end = i
      break
    }
  }
  if (end < 0) return null

  try {
    const text = new TextDecoder('utf-8').decode(buf.subarray(dataStart, end))
    const meta = JSON.parse(text)
    return meta && typeof meta === 'object' ? meta : null
  } catch (_) {
    return null
  }
}
