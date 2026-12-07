// 高危操作期间的关窗锁：置位后主窗口的 close 事件被吞掉（不弹关闭菜单）。
// 用计数而不是布尔：两个高危操作重叠时，先结束的那个不能把另一个的锁一起放掉。
import { SEND } from '../electronChannels.js'

let holds = 0

export function setCloseGuard(on) {
  const wasActive = holds > 0
  holds = Math.max(0, holds + (on ? 1 : -1))
  const active = holds > 0
  if (active === wasActive) return
  if (typeof window !== 'undefined') window.electron?.send(SEND.SET_CLOSE_GUARD, active)
}

export function releaseCloseGuard() {
  setCloseGuard(false)
}
