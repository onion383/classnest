// =========================================================================
// accountPrefs.js —— 随账号备份走的偏好白名单（前端侧）
//
// 这些键本来存在 localStorage 里，但语义上属于「这个账号的使用习惯」：
// 导出账号备份时一起带走，恢复时按白名单写回。
// 主题/背景/透明度/动画、快速启动、桌面组件、U盘、窗口位置等**设备级**设置
// 刻意不进包（换机同步它们只会把另一台电脑的布局盖过来）。
//
// 后端同名单在 student-backend/services/accountPrefs.js，两边必须一致。
// =========================================================================

export const ACCOUNT_PREF_KEYS = [
  'mergeNotifications',
  'class-duty-mode',
  'class-duty-weight-dim-daily',
  'class-duty-weight-dim-big',
  'dashboard-fee-visible',
  'app-sidebar-collapsed',
  'ai_permission_mode',
  'ai_web_search_enabled',
]

/** 导出时收集当前浏览器的偏好快照；只收确实存在的键，不写默认值。 */
export function collectAccountPrefs() {
  const out = {}
  for (const key of ACCOUNT_PREF_KEYS) {
    try {
      const value = localStorage.getItem(key)
      if (value !== null) out[key] = value
    } catch (_) { /* best-effort: 存储不可用时少带几项偏好，不影响备份本身 */ }
  }
  return out
}

/** 恢复后写回偏好；返回实际写入的项数。白名单之外的键一律不碰。 */
export function applyAccountPrefs(prefs) {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return 0
  let written = 0
  for (const key of ACCOUNT_PREF_KEYS) {
    if (typeof prefs[key] !== 'string') continue
    try {
      localStorage.setItem(key, prefs[key])
      written += 1
    } catch (_) { /* best-effort: 存储不可用时偏好不落地，不影响恢复成功 */ }
  }
  return written
}
