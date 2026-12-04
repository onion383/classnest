import { shallowRef } from 'vue'

// =========================================================================
// AI 需要人工处理（提问 ask / 写提案 proposal）时的跨组件信号。
// 场景：用户在浮窗派发任务后关窗，任务继续在后台跑；跑到需要人工决策时，
// AI 实例发布请求 → App 自动打开浮窗 + 弹提示条。用户这次关窗 = 拒绝，
// App 发 reject 信号 → AI 实例执行 dismissAsk / dismissProposal。
// 模块级而非组件内：浮窗是 v-show 常驻，但请求可能来自主页面实例。
// shallowRef：保留 request 对象原引用，避免 reactive 包装后 token 比较失真。
// =========================================================================
const request = shallowRef(null)   // { token, conversationId, kind, msgId, owner }
let rejectSeq = 0
const reject = shallowRef(0)       // 递增表示「用户拒绝当前请求」

export function publishAiHumanRequest({ conversationId, kind, msgId, owner }) {
  if (!conversationId || !kind) return
  const cur = request.value
  // 同一条消息的同一种请求不重复发布（watch 可能因内部字段变化多次触发）
  if (cur && cur.msgId === msgId && cur.kind === kind) return
  request.value = { token: `${conversationId}:${kind}:${msgId}`, conversationId, kind, msgId, owner }
}

export function clearAiHumanRequest(token) {
  if (request.value && request.value.token === token) request.value = null
}

export function readAiHumanRequest() {
  return request.value
}

export function requestAiHumanReject() {
  if (!request.value) return false
  rejectSeq += 1
  reject.value = rejectSeq
  return true
}

export function readAiHumanReject() {
  return reject.value
}

// 测试用：清空全部状态（模块级单例，测试间必须复位）
export function resetAiHumanRequest() {
  request.value = null
  reject.value = 0
  rejectSeq = 0
}
