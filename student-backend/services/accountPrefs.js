// =========================================================================
// accountPrefs.js —— 随账号备份走的偏好白名单
//
// 只收「显示/行为偏好」：换机后应该跟着账号走，但不属于班级业务数据。
// 主题、背景、透明度、动画、快速启动、桌面组件、U盘、窗口位置等**设备级**
// 设置刻意不在这里 —— 它们的正确作用域是这台电脑，不是账号。
//
// 前端同名单在 student-frontend/src/utils/accountPrefs.js，两边必须一致；
// testjs/units/account/account-prefs-parity.test.js 会逐字比对。
// =========================================================================

const PREF_KEYS = [
  'mergeNotifications',
  'class-duty-mode',
  'class-duty-weight-dim-daily',
  'class-duty-weight-dim-big',
  'dashboard-fee-visible',
  'app-sidebar-collapsed',
  'ai_permission_mode',
  'ai_web_search_enabled',
]

// 只接受字符串值，长度封顶。包是用户手里的普通 ZIP，prefs.json 能被改；
// 这里不解析成对象/数组，避免把「偏好」变成注入面。
function pickPrefs(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const key of PREF_KEYS) {
    const value = raw[key]
    if (typeof value === 'string') out[key] = value.slice(0, 200)
  }
  return out
}

module.exports = { PREF_KEYS, pickPrefs }
