// ===== 学生候选浮层统一定位 =====
// 五处候选下拉（座位表 / 班干部 / 小组管理 / 请假登记 / 加分登记）过去各写一份
// getBoundingClientRect + 越界处理，算法微妙不同：座位表下方放不下是「贴底」，
// 班干部/小组是「上翻」；宽度有固定 210 / 跟随输入框两种。抽成一个纯函数：
//   · 真跑可测（注入 rect / 布局尺寸 / 视口，不需要 DOM），判据不再靠正则看图；
//   · 缩放补偿统一：宽度取 offsetWidth（布局尺寸，不受 dialogCardIn 的 scale 影响），
//     位置用中心 ± 布局尺寸反推「动画结束后」的边缘，避免弹窗回弹期间候选框跳动。

export const CANDIDATE_POPUP_HEIGHT = 200
export const CANDIDATE_POPUP_GAP = 2
export const CANDIDATE_POPUP_MARGIN = 8

/**
 * 由锚点的视口矩形算浮层位置。
 * @param {object} rect  锚点 getBoundingClientRect() 的结果（left/top/right/bottom/width/height）
 * @param {number} layoutW 锚点 offsetWidth（布局宽，不受 transform 缩放影响）
 * @param {number} layoutH 锚点 offsetHeight（布局高，同上）
 * @param {object} opts
 *   widthMode   'fixed' 用 fixedWidth | 'anchor' 跟随锚点（默认）
 *   fixedWidth  固定模式下宽度（座位表 210）
 *   minWidth    跟随模式下的最小宽（班干部 180 / 小组、请假、加分 160）
 *   justify     'start' 左边缘对齐锚点 | 'center' 以锚点中心对齐（班干部弹窗输入框）
 *   overflowY   'flip' 下方放不下翻到锚点上方 | 'clamp' 贴视口底（座位表）
 *   viewport    注入 { innerWidth, innerHeight }，便于单测；默认取 window
 * @returns {{left:number, top:number, width:number}}
 */
export function computeCandidatePopupPos(rect, layoutW, layoutH, opts = {}) {
  const {
    widthMode = 'anchor',
    fixedWidth = 210,
    minWidth = 160,
    justify = 'start',
    overflowY = 'flip',
    gap = CANDIDATE_POPUP_GAP,
    margin = CANDIDATE_POPUP_MARGIN,
    maxHeight = CANDIDATE_POPUP_HEIGHT,
    viewport,
  } = opts
  const vp = viewport || (typeof window !== 'undefined'
    ? window
    : { innerWidth: 1200, innerHeight: 800 })
  const w = widthMode === 'fixed' ? fixedWidth : Math.max(minWidth, layoutW || rect.width)
  const h = maxHeight
  // 缩放以中心为原点，中心在动画全程稳定；用中心 ± 布局宽高反推动画结束后的边缘。
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  const anchorTop = cy - layoutH / 2
  const anchorBottom = cy + layoutH / 2
  let x = justify === 'center' ? cx - w / 2 : cx - layoutW / 2
  let y = anchorBottom + gap
  if (x + w > vp.innerWidth) x = Math.max(0, vp.innerWidth - w - margin)
  if (x < 0) x = 0
  if (y + h > vp.innerHeight) {
    y = overflowY === 'flip'
      ? Math.max(0, anchorTop - h - gap)
      : Math.max(0, vp.innerHeight - h - margin)
  }
  return { left: Math.round(x), top: Math.round(y), width: Math.round(w) }
}

/** 从 DOM 元素取布局尺寸后定位；anchor 为空时返回 null */
export function positionCandidatePopup(el, opts = {}) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null
  const rect = el.getBoundingClientRect()
  const layoutW = el.offsetWidth || rect.width
  const layoutH = el.offsetHeight || rect.height
  return computeCandidatePopupPos(rect, layoutW, layoutH, opts)
}

/**
 * 等祖先弹窗的回弹动画跑完再定位：dialogCardIn 期间 getBoundingClientRect 返回
 * transform 后的坐标/尺寸，此刻定位会偏。返回 Promise，取消条件由调用方的序号守卫负责。
 */
export async function afterDialogAnimations(el) {
  const card = el && el.closest ? el.closest('.dialog-card') : null
  const running = card && card.getAnimations
    ? card.getAnimations().filter((a) => a.playState === 'running')
    : []
  if (!running.length) return
  await Promise.all(running.map((a) => (a.finished || Promise.resolve()).catch(() => {}))) // best-effort: 动画被取消时 finished reject，不影响定位继续
}
