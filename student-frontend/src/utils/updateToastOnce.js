// =========================================================================
// updateToastOnce.js —— 「发现新版本」提示条按版本只弹一次（唯一实现）
//
// 为什么单独抽一层：
//   启动后主进程会检查更新，检查到 available 就广播 update-state。
//   如果不去重，每次启动 / 每次回焦都会弹一条「发现新版本」提示条，
//   用户没更新也会天天被打扰。这里按版本号记忆：同一版本只弹一次，
//   出了新版本才再弹。与「忽略此版本」（useTodoCenter）是两件事：
//   忽略是用户主动选的、连待办一起移除；这里是提示条的自动去重。
//
// 存储用 localStorage，应用级（不跟账号走），跨启动保留。
// 存储被禁 / 隐私模式时降级为「本次会话内记一次」，不抛错。
// =========================================================================

const SHOWN_KEY = 'updateToastShownVersion'

// 存储不可用时的会话内兜底（同一进程里仍不重复弹）
let sessionShown = ''

function read(storage) {
  try { return (storage || localStorage).getItem(SHOWN_KEY) || '' } catch (_) { return sessionShown }
}

/** 这个版本是否已经弹过提示条 */
export function isUpdateToastShown(version, storage) {
  const v = String(version || '').trim()
  if (!v) return false
  return read(storage) === v
}

/** 标记这个版本已弹过（下次启动 / 回焦不再弹） */
export function markUpdateToastShown(version, storage) {
  const v = String(version || '').trim()
  if (!v) return
  sessionShown = v
  try {
    const target = storage || localStorage
    target.setItem(SHOWN_KEY, v)
  } catch (_) { /* best-effort: 存储不可用，sessionShown 已覆盖本次会话 */ }
}
