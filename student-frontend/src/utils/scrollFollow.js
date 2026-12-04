// =========================================================================
// scrollFollow.js —— 「内容在长，视口要不要跟着走」的纯判定
//
// 消息列表（AiAssistant.vue 的 _stickOn）与限高小窗（v-follow-scroll）共用同一套口径：
//   · 跟随只在「用户本来就贴底」时成立；
//   · 用户一往上滑就停，绝不把人拽回底部；
//   · 滑回底部自动恢复跟随。
//
// ★ 判定必须区分「谁引起的」——这是全部逻辑的重点：
//   内容长高本身会撑大 scrollHeight，若此刻拿「距底多远」实时判定，第一帧就会被
//   误判成「用户翻上去了」，跟随当场断掉（消息列表踩过同一个坑，注释留在
//   AiAssistant.onMsgScroll）。所以只有 scroll 事件才改跟随状态；长高阶段沿用意图。
// =========================================================================

// 距底多少像素以内算「用户想跟随」。
// 整页列表用 48；限高小窗只有 10rem 高，放宽到 16 就等于「滚到一半也算贴底」。
export const FOLLOW_EPS = 16

/** 视口是否已经贴到底部 */
export function isNearBottom({ scrollTop, scrollHeight, clientHeight }, eps = FOLLOW_EPS) {
  return scrollHeight - scrollTop - clientHeight <= eps
}

/**
 * 重算「是否继续跟随」。
 * @param {boolean} live 本轮是否仍在流式输出（历史会话 / 已结束一律不跟）
 * @param {boolean} stick 上一次的跟随意图
 * @param {{scrollTop:number,scrollHeight:number,clientHeight:number}} metrics 当前滚动尺寸
 * @param {'scroll'|'grow'} source 触发原因：只有滚动才重新判定位置，长高只沿用意图
 */
export function resolveStick({ live, stick, metrics, source }) {
  if (!live) return false
  if (source === 'scroll') return isNearBottom(metrics)
  return stick
}
