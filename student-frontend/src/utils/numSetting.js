// =========================================================================
// utils/numSetting.js —— 数值型 localStorage 设置的唯一解析规则
//
// 为什么不能用 `parseFloat(x) || 默认值`：
//   不透明度滑块的 min 是 0，「完全透明」是合法取值，而 0 在 JS 里是 falsy，
//   会被 `||` 当成"没读到"→ 重载后变回默认值
//   （表现为「明明关掉了遮罩，重启又回来了」）。
//
// 为什么抽成纯函数：
//   入口（main.js）与主题 store（stores/theme.js）用的是同一套规则，
//   回归探针（testjs/smoke/theme-setting-probe.mjs）也需要在没有 DOM 的
//   Node 环境里引用它。任何一处各写一份副本，规则一变就会悄悄漂移，
//   探针也会跟着假绿。
// =========================================================================

// 纯解析：raw 可能是 null（未设置）、undefined（没有这个 key）或写坏的字符串
export const parseNumSetting = (raw, fallback) => {
  const v = parseFloat(raw)
  return Number.isFinite(v) ? v : fallback
}

// 数值型设置的唯一 clamp 规则：有限数夹到 [min,max]，非数值回落 fallback。
// 不透明度滑块是 0~1（0 = 完全透明是合法值），但 AI 提案可以传任意字符串：
// 1.5 会让背景全遮、-0.2 会被 CSS 丢弃、"abc" 会写进 localStorage —— 三处
// （启动读取、主题 store setter、AI 执行入口）必须共用这一个函数，规则才不漂移。
export const clampNumSetting = (value, fallback, min = 0, max = 1) => {
  const v = parseFloat(value)
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
}

// 便捷包装：从 localStorage 读取；存储被禁用时 readStorage 给 null，照常回落默认值
import { readStorage } from './safeStorage.js'
export const readNumSetting = (key, fallback) => parseNumSetting(readStorage(key, null), fallback)
