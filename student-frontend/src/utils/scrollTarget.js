// =========================================================================
// scrollTarget.js —— 自绘滚动条写位置 / 拖动映射的唯一口径
//
// 为什么要单独一个模块：2026-12-02 用户反馈「关于页的依赖列表拖动滑块跟不上鼠标」。
// 根因是 `el.scrollTop = x` 会被容器的 `scroll-behavior: smooth` 接管成一段平滑动画：
// Electron 45 实测「赋值 300 后立即读仍是 0」，连续拖动 10 步也只走 0（累计滞后 9900px）。
// 而拖动时每一帧都在重启动画，滑块与内容直接脱节（端到端探针：拖 80px，旧写法内容只走 4px，
// 新写法 856px）。`scrollTo({ behavior: 'instant' })` 不受 CSS 影响，是唯一能压过它的写法。
//
// 抽成纯函数还有个原因：这些算术（位移 → 滑块位置 → 滚动位置）能被单测真跑，
// 不必再靠读源码正则断言。
// =========================================================================

/* 写滚动位置。任何调用点都不要用 `el.scrollTop = x`（见文件头）。 */
export function setScrollTop(el, top) {
  if (!el || typeof el.scrollTo !== 'function') return
  el.scrollTo({ top, behavior: 'instant' })
}

/* 横向滚动条版本：同理，直接赋 scrollLeft 会被 scroll-behavior: smooth 接管成动画。 */
export function setScrollLeft(el, left) {
  if (!el || typeof el.scrollTo !== 'function') return
  el.scrollTo({ left, behavior: 'instant' })
}

/* 把滑块位置夹进 [inset, inset + maxTop]。inset 是有上下箭头时留给按钮的高度。 */
export function clampThumbTop(top, inset, maxTop) {
  return Math.min(inset + maxTop, Math.max(inset, top))
}

/* 拖动滑块：鼠标位移直接映射成滑块位移（1:1），不是按比例缩放。
   用累计位移而不是逐帧增量，是因为拖动起点存在 dragState 里，中途被 clamp 也不会漂移。 */
export function thumbTopFromPointer({ startTop, startY, clientY, inset, maxTop }) {
  return clampThumbTop(startTop + (clientY - startY), inset, maxTop)
}

/* 滑块位置 → 内容滚动位置。maxTop 为 0（内容不足一屏或轨道被箭头占满）时不动。 */
export function scrollTopFromThumb({ thumbTop, inset, maxTop, maxScroll }) {
  if (maxTop <= 0) return 0
  return ((thumbTop - inset) / maxTop) * maxScroll
}
