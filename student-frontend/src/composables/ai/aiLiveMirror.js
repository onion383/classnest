import { shallowRef } from 'vue'

// AI 助手悬浮窗与主页面的「进行中任务」镜像。
//
// 背景：用户消息在 send() 时立即落库，但助手答复要等流式结束才 persistMessage。
// 悬浮窗 v-if 挂载时只从后端 REST 拉最近消息，于是只能看到用户那句、看不到正在生成
// 的答复和步骤。两个 AiAssistant 实例各有自己的 messages ref，直接共享整份流状态
// 会让「谁写库 / 谁滚动」变成竞态，所以这里只发布一份**只读镜像**：
//   · 主页面（floating=false）在流式期间持续发布当前 messages 与 conversationId；
//   · 悬浮窗（floating=true）挂载/切换会话时读镜像，命中则用它替换从后端加载的列表；
//   · 悬浮窗只读不写，所有写入仍只在主页面那一个实例发生。
//
// 镜像对象里 messages 是主页面 ref 里的同一个数组引用 —— 流式 delta 直接改对象属性，
// 悬浮窗的 computed/cell 能读到最新内容；但数组本身（push/splice）需要重新发布一次。
// shallowRef：不做深度 reactive 包装，messages 数组与元素对象保持原引用 ——
// 流式 delta 直接改元素属性时，悬浮窗持有的镜像还能读到同一份对象。
const live = shallowRef(null)

/** 发布/更新镜像（只有主页面调） */
export function publishAiLive(conversationId, messages) {
  live.value = { conversationId, messages }
}

/** 主页面流结束：保留镜像一小段时间，等悬浮窗挂载读取；超时后清空 */
let clearTimer = null
export function retireAiLive(delayMs = 3000) {
  if (clearTimer) clearTimeout(clearTimer)
  clearTimer = setTimeout(() => {
    clearTimer = null
    live.value = null
  }, delayMs)
}

/** 悬浮窗读镜像：conversationId 匹配才返回，避免把别的会话消息串进来 */
export function readAiLive(conversationId) {
  const cur = live.value
  if (!cur || !conversationId || cur.conversationId !== conversationId) return null
  return cur.messages
}

/** 测试用：直接清空（不做延迟） */
export function clearAiLive() {
  if (clearTimer) { clearTimeout(clearTimer); clearTimer = null }
  live.value = null
}
