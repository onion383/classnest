// =========================================================================
// noteTiming.js —— 打开注释工具的分段耗时探针（仅开发模式）
//
// 用途：定位「点注释到画面出现」慢在哪一段（菜单淡出 / 抓屏 / 解码 / 全屏回执 / 绘制 / 淡入）。
// 记录各节点相对上一节点的间隔与相对起点的累计值，收尾时打一行：
//   [note-timing] 总 520ms | 切换工具态 +52ms(52) | Note挂载 +3ms(55) | ...
// 工具箱渲染进程的 console 默认不落到终端：主进程 dev 下会把 [note-timing] 转发到终端
// 与 desktop-layer.log（见 main.widget.js 的 console-message）。
// 仅 DEV 生效，打包版里所有调用都是空操作（常量折叠后会被摇掉）。
// =========================================================================

const enabled = import.meta.env.DEV
let t0 = 0
let last = 0
const pts = []

/** 在用户点下「注释」的那一刻调用，重置计时并从零开始记录 */
export function noteTimingStart() {
  if (!enabled) return
  t0 = performance.now()
  last = t0
  pts.length = 0
}

/** 打一个节点；括号里是相对起点累计耗时 */
export function noteTiming(label) {
  if (!enabled || !t0) return
  const now = performance.now()
  pts.push(label + ' +' + Math.round(now - last) + 'ms(' + Math.round(now - t0) + ')')
  last = now
}

/** 收尾输出一行完整分段；之后本次计时失效，等待下一次 start */
export function noteTimingFlush(extra) {
  if (!enabled || !t0) return
  const total = Math.round(performance.now() - t0)
  console.info('[note-timing] 总 ' + total + 'ms | ' + pts.join(' | ') + (extra ? ' | ' + extra : ''))
  t0 = 0
  pts.length = 0
}
