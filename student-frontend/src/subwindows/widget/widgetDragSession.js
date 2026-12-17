// =========================================================================
// widgetDragSession.js —— 悬浮工具箱「一次拖拽」的状态机（唯一实现）
//
// 为什么单独抽一层：
//   悬浮工具箱靠 document 的 mouseup 收尾拖拽，并把 draggingWidget 标记为
//   「拖拽中」，期间冻结鼠标穿透判定（WidgetApp.vue 的 onHoverMove）。
//   微信截图会开全屏置顶窗口抢走鼠标，浮窗收不到那个 mouseup ——
//   结果 draggingWidget 永久卡 true、document 监听不摘、穿透判定被冻结，
//   表现就是「点不开也移不动」。
//   桌面小组件不受影响：它用 pointercancel + lostpointercapture 兜底收尾。
//
// 本模块的约定：
//   1. 收尾幂等：一次拖拽只有第一次结算生效，重复调用直接返回 false。
//   2. 多入口结算：mouseup / pointercancel / blur / 下一次 mousedown（自愈）
//      任一到达都能结算，且都会摘掉本次的监听。
//   3. 状态与业务收尾分离：这里只管「是否已结算 + 摘监听」，业务收尾交
//      调用方的 onSettle(reason)。reason 区分正常松手（mouseup）与外部打断
//      （pointercancel / blur / supersede），避免打断被误当成一次点击。
// =========================================================================

/**
 * 创建一次拖拽会话的状态机。
 * 一个悬浮工具箱实例只建一个，所有拖拽共用它 —— 同时只会有一场活动拖拽。
 */
export function createWidgetDragSession() {
  // 当前活动的收尾函数；null 表示没有进行中的拖拽。
  let finishCurrent = null
  // 是否处于拖拽中。WidgetApp 的 onHoverMove 读它来冻结/恢复穿透判定。
  let dragging = false

  /**
   * 开始一次拖拽。
   * @param {(finish: (reason?: string) => boolean) => (() => void)} setup
   *        挂本次 document 监听，返回摘监听的 cleanup
   * @param {(reason: string) => void} onSettle 本次真正结算时的业务收尾（幂等，只调一次）
   * @returns {(reason?: string) => boolean} 本次的收尾函数（幂等）
   */
  function begin(setup, onSettle = () => {}) {
    // 自愈入口：若上一场拖拽因外部抢鼠标没收尾，在这里强制结算。
    // reason='supersede' 让调用方知道这是被打断的旧拖拽，不能当成正常点击。
    settle('supersede')

    let done = false
    let cleanup = () => {}
    const finish = (reason = 'settle') => {
      if (done) return false
      done = true
      dragging = false
      if (finishCurrent === finish) finishCurrent = null
      // 先摘监听再回调业务收尾：回调里可能立刻开下一场拖拽，
      // 若旧监听还挂着，其 handler 会与新的抢窗口位置。
      cleanup()
      onSettle(reason)
      return true
    }

    finishCurrent = finish
    const maybeCleanup = setup(finish)
    if (typeof maybeCleanup === 'function') cleanup = maybeCleanup
    dragging = true
    return finish
  }

  /**
   * 强制结算当前拖拽（blur / pointercancel / 下一次 mousedown 走这里）。
   * 幂等：没有活动拖拽或已结算时返回 false。
   */
  function settle(reason = 'settle') {
    return finishCurrent ? finishCurrent(reason) : false
  }

  return {
    begin,
    settle,
    get dragging() { return dragging },
    get active() { return !!finishCurrent },
  }
}
