// =========================================================================
// composerHeight.js —— AI 输入框「1 行起步、最多 4 行、再多内部滚动」的高度口径
//
// 高度必须写成具体像素才能走 .anim-height 的过渡（auto 之间没有插值），
// 所以每次输入都按内容算一次目标高度。这条公式单独放这里，是为了能真跑测试：
// 组件里的量法（镜像 textarea）依赖 DOM，规则本身不依赖。
//
// 单位一律是 CSS 像素；lineHeight / paddingV / borderV 从 getComputedStyle 现读，
// 不写死字号与行高 —— 主题换字号时这里跟着变。
// =========================================================================

// 最多显示 4 行，再多就固定高度、内部滚动
export const INPUT_MAX_ROWS = 4

/** 四行高度（border-box）：行高 × 行数 + 上下内边距 + 上下边框 */
export function composerMaxHeight({ lineHeight, paddingV, borderV }, maxRows = INPUT_MAX_ROWS) {
  const lh = Number(lineHeight) || 0
  const pad = Number(paddingV) || 0
  const bd = Number(borderV) || 0
  return Math.round(lh * maxRows + pad + bd)
}

/**
 * 按内容需要的高度算出输入框该多高、以及要不要内部滚动。
 * @param {number} contentHeight 内容实际高度（含内边距，不含边框）
 * @param {number} maxHeight 四行高度（见 composerMaxHeight）
 * @returns {{ height: number, overflow: boolean }}
 */
export function fitComposerHeight(contentHeight, maxHeight) {
  const need = Number(contentHeight) || 0
  const max = Number(maxHeight) || 0
  // 内容撑不到一行（空输入框 / 量失败）时按一行算，别把输入框压没
  if (need <= 0) return { height: max, overflow: false }
  if (need > max) return { height: max, overflow: true }
  return { height: Math.round(need), overflow: false }
}
