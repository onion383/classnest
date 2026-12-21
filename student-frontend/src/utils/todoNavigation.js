import { ref } from 'vue'

// 通知中心「去处理」的跳转意图：和 URL query 解耦的轻量信号。
//
// 为什么不能只靠 query：
//   用户在班级页点过一次「去处理」后，URL 已带 provisional=1；关掉弹窗再点一次，
//   router.push 到相同地址会被 Vue Router 判为 duplicated，query 值没变 →
//   ClassroomView 的 watch 不触发 → 弹窗出不来。
//   用模块级序号传意图，每次 go() 都递增，watch 一定看到变化。
//
// 销假走 /leaves 的 overdue query，那边没有同路由重复点问题。
const provisionalIntent = ref(0)

/** 发一次「打开临时学生弹窗」的意图 */
export function requestProvisionalPanel() {
  provisionalIntent.value++
}

// 座位不足：「去处理」要直接弹临时表（实行表）的设置弹窗，而不是只跳到座位页
// 让老师自己找按钮。同样用序号 —— 已在座位页时再点一次也要弹（router 判 duplicated 也不怕）。
// 序号只传「发生过几次」，不携带数据：弹窗几何由 SeatView 自己的 active 表状态给出。
const seatSettingsIntent = ref(0)
// 已消费到的序号：intent 是模块级、换号不清，用游标保证一次点击只弹一次，
// 且「组件挂载时 intent 已递增」（从别的页跳进来）那次也能补上。
let seatSettingsConsumed = 0

/** 发一次「打开临时表设置弹窗」的意图 */
export function requestSeatSettings() {
  seatSettingsIntent.value++
}

/** 取出待处理的座位设置意图；同一序号只返回一次 true */
export function takeSeatSettingsIntent() {
  if (seatSettingsIntent.value <= seatSettingsConsumed) return false
  seatSettingsConsumed = seatSettingsIntent.value
  return true
}

// 值日不足：「去处理」直接弹值日设置（项目人数 / 天数），同样带消费游标。
const dutySettingsIntent = ref(0)
let dutySettingsConsumed = 0

/** 发一次「打开值日设置弹窗」的意图 */
export function requestDutySettings() {
  dutySettingsIntent.value++
}

/** 取出待处理的值日设置意图；同一序号只返回一次 true */
export function takeDutySettingsIntent() {
  if (dutySettingsIntent.value <= dutySettingsConsumed) return false
  dutySettingsConsumed = dutySettingsIntent.value
  return true
}

// 分组不足：「去处理」直接弹当前维度的设置（组数 / 每组人数），同样带消费游标。
const groupSettingsIntent = ref(0)
let groupSettingsConsumed = 0

/** 发一次「打开分组维度设置弹窗」的意图 */
export function requestGroupSettings() {
  groupSettingsIntent.value++
}

/** 取出待处理的分组设置意图；同一序号只返回一次 true */
export function takeGroupSettingsIntent() {
  if (groupSettingsIntent.value <= groupSettingsConsumed) return false
  groupSettingsConsumed = groupSettingsIntent.value
  return true
}

// 新版本待办：「去处理」直接弹更新窗口（更新日志 / 下载 / 安装入口），而不是只跳到
// 关于页让老师自己再找按钮。同样带消费游标：已在关于页时再点一次也要弹。
const updateDialogIntent = ref(0)
let updateDialogConsumed = 0

/** 发一次「打开新版本更新窗口」的意图 */
export function requestUpdateDialog() {
  updateDialogIntent.value++
}

/** 取出待处理的更新窗口意图；同一序号只返回一次 true */
export function takeUpdateDialogIntent() {
  if (updateDialogIntent.value <= updateDialogConsumed) return false
  updateDialogConsumed = updateDialogIntent.value
  return true
}

export { provisionalIntent, seatSettingsIntent, dutySettingsIntent, groupSettingsIntent, updateDialogIntent }
