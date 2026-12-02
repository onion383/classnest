// 「关闭窗口时」的行为偏好：单一来源。
// 两处写入同一个 key，必须共用这里的常量和读写函数，否则改了一边另一边不生效：
//   · 关闭菜单里的「下次不再提示，直接按本次选择处理」勾选框（ShutdownMenuDialog → App.vue）
//   · 系统设置 → 工具设置 → 其他工具 → 「关闭窗口时」下拉（SettingsView）
// 没有这个模块之前，勾选是单向操作：记住之后菜单不再弹出，也就没有任何入口能取消记住。
export const CLOSE_REMEMBER_KEY = 'shutdown-remember'

// 四个可记住的动作，与 electron/main/main.tray.js 的 closeMainWith 一一对应。
// 不在这个白名单里的值一律当作「没记住」，避免旧版本残留的脏值让关闭行为变得不可预期。
export const CLOSE_ACTIONS = ['main', 'toolbox', 'desktop', 'all']

/** 读取记住的动作；没记住 / 存储不可用 / 值非法时返回 ''（= 每次询问）。 */
export function readCloseAction() {
  try {
    const raw = localStorage.getItem(CLOSE_REMEMBER_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    const action = parsed && typeof parsed.action === 'string' ? parsed.action : ''
    return CLOSE_ACTIONS.includes(action) ? action : ''
  } catch (_) {
    // 存储被禁或内容损坏：按「每次询问」处理，这是最安全的一侧（不会静默关掉窗口）
    return ''
  }
}

/** 记住动作。返回是否真的写成功（存储被禁时调用方无需回滚，只是本次不记住）。 */
export function writeCloseAction(action) {
  if (!CLOSE_ACTIONS.includes(action)) return false
  try {
    localStorage.setItem(CLOSE_REMEMBER_KEY, JSON.stringify({ action }))
    return true
  } catch (_) {
    return false
  }
}

/** 清掉记忆，回到「每次询问」。 */
export function clearCloseAction() {
  try {
    localStorage.removeItem(CLOSE_REMEMBER_KEY)
    return true
  } catch (_) {
    return false
  }
}
