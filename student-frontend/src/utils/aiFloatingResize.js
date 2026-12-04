// AI 助手悬浮窗的边缘缩放纯函数：输入起手几何 + 鼠标位移 + 视口尺寸，输出新几何。
// 抽出来是为了真跑测试（含边界变异反证），组件里只负责把结果写回 DOM / 响应式状态。
export const PANEL_MIN_W = 320
export const PANEL_MIN_H = 240
export const PANEL_EDGE_GAP = 12
// 与面板 CSS 的 maxWidth:calc(100vw - 2rem) / maxHeight:calc(100vh - 6rem) 保持一致，
// 否则 JS 钳出的尺寸会被 CSS 再截一次，拖动时读到的值和实际显示不一致。
export const PANEL_MAX_W_RESERVE = 32
export const PANEL_MAX_H_RESERVE = 96

function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi) }

/**
 * @param {{dir:string,left:number,top:number,width:number,height:number}} start 起手时的面板几何
 * @param {number} dx 鼠标横向位移
 * @param {number} dy 鼠标纵向位移
 * @param {{width:number,height:number}} viewport 视口尺寸
 * @returns {{left:number,top:number,width:number,height:number}} 缩放后的面板几何（整数像素）
 */
export function resizePanelRect(start, dx, dy, viewport) {
  const vw = viewport.width
  const vh = viewport.height
  const { dir, left, top, width, height } = start
  const right = left + width
  const bottom = top + height
  // 视口特别小时下界跟着降，保证手柄仍能拖；正常情况下就是 320×240。
  const minW = Math.min(PANEL_MIN_W, Math.max(160, vw - PANEL_MAX_W_RESERVE))
  const minH = Math.min(PANEL_MIN_H, Math.max(120, vh - PANEL_MAX_H_RESERVE))
  const maxW = Math.max(minW, Math.min(vw - PANEL_MAX_W_RESERVE, vw - PANEL_EDGE_GAP - left))
  const maxH = Math.max(minH, Math.min(vh - PANEL_MAX_H_RESERVE, vh - PANEL_EDGE_GAP - top))
  let w = width
  let h = height
  let l = left
  let t = top
  if (dir.includes('e')) w = clamp(width + dx, minW, maxW)
  // 左/上边拖动：右/下边缘保持不动，所以先算新宽高再反推新左上角。
  if (dir.includes('w')) {
    w = clamp(width - dx, minW, Math.max(minW, Math.min(maxW, right - PANEL_EDGE_GAP)))
    l = right - w
  }
  if (dir.includes('s')) h = clamp(height + dy, minH, maxH)
  if (dir.includes('n')) {
    h = clamp(height - dy, minH, Math.max(minH, Math.min(maxH, bottom - PANEL_EDGE_GAP)))
    t = bottom - h
  }
  return { left: Math.round(l), top: Math.round(t), width: Math.round(w), height: Math.round(h) }
}

/** 各手柄的 DOM 类名与位置；dir 用 n/s/e/w 组合，供 resizePanelRect 直接 includes 判断。 */
export const AI_PANEL_HANDLES = [
  { dir: 'n', style: { left: '10px', right: '10px', top: '0', height: '6px' }, cursor: 'ns-resize' },
  { dir: 's', style: { left: '10px', right: '10px', bottom: '0', height: '6px' }, cursor: 'ns-resize' },
  { dir: 'w', style: { top: '10px', bottom: '10px', left: '0', width: '6px' }, cursor: 'ew-resize' },
  { dir: 'e', style: { top: '10px', bottom: '10px', right: '0', width: '6px' }, cursor: 'ew-resize' },
  { dir: 'nw', style: { left: '0', top: '0', width: '14px', height: '14px' }, cursor: 'nwse-resize' },
  { dir: 'ne', style: { right: '0', top: '0', width: '14px', height: '14px' }, cursor: 'nesw-resize' },
  { dir: 'sw', style: { left: '0', bottom: '0', width: '14px', height: '14px' }, cursor: 'nesw-resize' },
  { dir: 'se', style: { right: '0', bottom: '0', width: '14px', height: '14px' }, cursor: 'nwse-resize' },
]
