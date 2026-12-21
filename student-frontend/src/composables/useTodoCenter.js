// =========================================================================
// useTodoCenter.js —— 标题栏「N 项待处理」胶囊的数据来源
//
// 原来只有销假一个待办，直接在 App.vue 里写死一个铃铛。现在再加临时学生，
// 两类待办各自的数据源分散在不同 composable / 接口里，统一在这里汇成一个列表：
//   · 销假：复用 useOverdueLeaveBadge 的名单（同一份数据，不在通知中心里再算一遍口径）
//   · 临时学生：GET /api/students/provisional
//   · 座位不足：GET /api/seats/capacity（与保存校验同口径，持续提醒，不只靠一次性提示条）
//   · 值日不足：GET /api/duty/capacity（两种模式一次拿齐；与设置弹窗的槽位口径同源）
//   · 新版本：来自主进程 update-state 广播（前端状态，不查后端），App 检查到 available 时写入。
//     点「忽略此版本」后按版本记 localStorage，不再进待办；出新版仍会重新提醒。
//
// 没有待办时胶囊整个不渲染（不是显示「0 项」），有需要时点开才看详情。
// 定时与窗口回焦各刷一次，与销假铃铛同一节奏；换号/切库立刻清空，不串班。
// =========================================================================
import { computed, ref } from 'vue'
import axios from 'axios'
import { useOverdueLeaveBadge, refreshOverdueLeaveBadge } from './useOverdueLeaveBadge.js'
import { registerUserScopedReset, userScopedGeneration } from '../utils/userScopedCache.js'
import { createDisposables } from '../utils/disposables.js'
import { TODO_CHANGED_EVENT } from '../utils/todoInvalidator.js'
import { DATA_CHANGED_EVENT } from '../utils/dataChanged.js'

const CHECK_INTERVAL = 10 * 60 * 1000

const provisional = ref([])
// 座位容量：后端 GET /api/seats/capacity 现算，与保存时的 assertSeatCapacity 同源。
// 只报当前座位表（模板不绑本班人数）；缺座位时作为一条持续待办，不靠一次性提示条。
const seatCapacity = ref({ usable: 0, students: 0, shortage: 0 })
// 值日容量：daily / big 两份独立，任一模式缺人都算一条待办（通知中心没有「当前模式」）
const dutyCapacity = ref({
  daily: { usable: 0, students: 0, shortage: 0 },
  big: { usable: 0, students: 0, shortage: 0 },
})
// 分组容量：后端 GET /api/group-manage/capacity 一次给全部维度（通知中心没有「当前维度」），
// 任一维度缺位置都算一条待办；铃铛按 1 条问题算，不把缺多少人混进人数口径。
const groupCapacity = ref([])
// 新版本提醒：前端状态，由 App 收到 update-state(available) 时写入 { version, notes }。
// null = 当前没有待提醒的版本。与其余待办不同，它不随换号清空（更新是应用级提示，不跟账号走）。
const updateAvailable = ref(null)
let disposables = null
let inflight = null
let capacityInflight = null
let dutyCapacityInflight = null
let groupCapacityInflight = null
let revision = 0

// 已忽略的版本号（应用级，跨启动保留）。按版本记：忽略 v0.1.1 后那版不再提醒，
// 但出 v0.1.2 会重新提醒。用 try/catch 兜住隐私模式 / 存储被禁的情况。
const IGNORED_VERSION_KEY = 'ignoredUpdateVersion'
function readIgnoredVersion() {
  try { return localStorage.getItem(IGNORED_VERSION_KEY) || '' } catch (_) { return '' }
}
function writeIgnoredVersion(version) {
  try { localStorage.setItem(IGNORED_VERSION_KEY, version) } catch (_) { /* best-effort: 存储不可用，本次会话内仍生效（updateAvailable 已清空） */ }
}

/** App 检查到新版本时写入待办数据源；已忽略的版本直接丢弃 */
export function setUpdateAvailable(version, notes = '') {
  const v = String(version || '').trim()
  if (!v || v === readIgnoredVersion()) {
    updateAvailable.value = null
    return
  }
  updateAvailable.value = { version: v, notes: String(notes || '') }
}

/** 用户点「忽略此版本」：记下来并从待办移除 */
export function ignoreUpdateVersion() {
  const v = updateAvailable.value && updateAvailable.value.version
  if (v) writeIgnoredVersion(v)
  updateAvailable.value = null
}

registerUserScopedReset(() => {
  provisional.value = []
  seatCapacity.value = { usable: 0, students: 0, shortage: 0 }
  dutyCapacity.value = {
    daily: { usable: 0, students: 0, shortage: 0 },
    big: { usable: 0, students: 0, shortage: 0 },
  }
  groupCapacity.value = []
  inflight = null
  capacityInflight = null
  dutyCapacityInflight = null
  groupCapacityInflight = null
  revision++
  // 登出/换号要连资源句柄一起释放：interval 与 focus 监听不该跨账号存活（F04-09）。
  // 下次登录由 startTodoCenter 幂等重建。
  if (disposables) { disposables.dispose(); disposables = null }
})

/** 拉临时学生名单；在途请求复用，避免首屏与 focus 事件各发一次 */
export function refreshProvisionalStudents() {
  if (inflight) return inflight
  const gen = userScopedGeneration()
  const rev = revision
  inflight = axios.get('/api/students/provisional')
    .then((res) => {
      if (gen !== userScopedGeneration() || rev !== revision) return provisional.value.length
      const list = (res && res.data && res.data.data) || []
      provisional.value = Array.isArray(list) ? list : []
      return provisional.value.length
    })
    .catch(() => provisional.value.length) // 后端未就绪 / 网络抖动：保留上次，不闪成 0
    .finally(() => { inflight = null })
  return inflight
}

/** 拉座位容量；与临时学生一样在途复用，避免首屏与 focus 事件各发一次 */
export function refreshSeatCapacity() {
  if (capacityInflight) return capacityInflight
  const gen = userScopedGeneration()
  const rev = revision
  capacityInflight = axios.get('/api/seats/capacity')
    .then((res) => {
      if (gen !== userScopedGeneration() || rev !== revision) return seatCapacity.value.shortage
      const d = res && res.data
      seatCapacity.value = {
        usable: Number(d?.usable) || 0,
        students: Number(d?.students) || 0,
        shortage: Math.max(0, Number(d?.shortage) || 0),
      }
      return seatCapacity.value.shortage
    })
    .catch(() => seatCapacity.value.shortage) // 后端未就绪 / 网络抖动：保留上次，不闪成 0
    .finally(() => { capacityInflight = null })
  return capacityInflight
}

/** 拉值日两种模式的槽位容量；在途复用，与座位容量同一节奏 */
export function refreshDutyCapacity() {
  if (dutyCapacityInflight) return dutyCapacityInflight
  const gen = userScopedGeneration()
  const rev = revision
  dutyCapacityInflight = axios.get('/api/duty/capacity')
    .then((res) => {
      if (gen !== userScopedGeneration() || rev !== revision) return 0
      const d = res && res.data
      const norm = (v) => ({
        usable: Number(v?.usable) || 0,
        students: Number(v?.students) || 0,
        shortage: Math.max(0, Number(v?.shortage) || 0),
      })
      dutyCapacity.value = { daily: norm(d?.daily), big: norm(d?.big) }
      return Math.max(dutyCapacity.value.daily.shortage, dutyCapacity.value.big.shortage)
    })
    .catch(() => 0) // 后端未就绪 / 网络抖动：保留上次，不闪成 0
    .finally(() => { dutyCapacityInflight = null })
  return dutyCapacityInflight
}

/** 拉所有维度的分组容量；在途复用，与座位 / 值日容量同一节奏 */
export function refreshGroupCapacity() {
  if (groupCapacityInflight) return groupCapacityInflight
  const gen = userScopedGeneration()
  const rev = revision
  groupCapacityInflight = axios.get('/api/group-manage/capacity')
    .then((res) => {
      if (gen !== userScopedGeneration() || rev !== revision) return 0
      const list = res?.data?.dimensions
      groupCapacity.value = Array.isArray(list) ? list.map((d) => ({
        id: Number(d?.id) || 0,
        name: String(d?.name || ''),
        groups: Number(d?.groups) || 0,
        perGroup: Number(d?.perGroup) || 0,
        students: Number(d?.students) || 0,
        capacity: Number(d?.capacity) || 0,
        shortage: Math.max(0, Number(d?.shortage) || 0),
      })) : []
      return groupCapacity.value.reduce((n, d) => Math.max(n, d.shortage), 0)
    })
    .catch(() => 0) // 后端未就绪 / 网络抖动：保留上次，不闪成 0
    .finally(() => { groupCapacityInflight = null })
  return groupCapacityInflight
}

/**
 * 启动待办检测；幂等，首屏与登录成功各调一次也不会起两份定时器。
 *
 * 三条刷新路径：
 *   ① 写成功事件 → 200ms debounce 后立刻重拉两类（实时）
 *   ② 窗口回焦 → 补一次（后台被节流的定时器靠它兜住）
 *   ③ 10 分钟轮询 → 兜底，防事件丢失 / 别的窗口改了库
 *
 * debounce 用 disposables.defer() 的 schedule：它内部会 clearTimeout 上一次排期。
 * 不用 d.timeout()：它不是「可替换」的，要防抖得自己保存上一轮的取消函数，容易忘。
 */
export function startTodoCenter() {
  if (disposables) return
  disposables = createDisposables()
  refreshProvisionalStudents()
  refreshSeatCapacity()
  refreshDutyCapacity()
  refreshGroupCapacity()
  disposables.interval(() => { refreshProvisionalStudents(); refreshSeatCapacity(); refreshDutyCapacity(); refreshGroupCapacity() }, CHECK_INTERVAL)
  disposables.listen(window, 'focus', () => { refreshProvisionalStudents(); refreshSeatCapacity(); refreshDutyCapacity(); refreshGroupCapacity() })

  // defer() 返回的**就是**调度函数（带 .cancel()），没有 .schedule()
  const debounced = disposables.defer()
  const refreshAll = () => debounced(() => {
    refreshOverdueLeaveBadge()
    refreshProvisionalStudents()
    refreshSeatCapacity()
    refreshDutyCapacity()
    refreshGroupCapacity()
  }, 200)
  disposables.listen(window, TODO_CHANGED_EVENT, refreshAll)
  // AI 整块写座位也走 data-changed，不接这条的话待办会停在旧容量
  disposables.listen(window, DATA_CHANGED_EVENT, refreshAll)
}

/** 释放定时器与事件监听（测试用；主窗口生命周期内不会调） */
export function stopTodoCenter() {
  if (!disposables) return
  disposables.dispose()
  disposables = null
}

// 一位同学可能有多条逾期请假（或老库里同名临时学生），列名字时去重；
// 计数也按人数而不是记录数 —— 文案说的是「N 位同学」，列出 2 个名字却写 3 位会自相矛盾。
function namesOf(rows, field) {
  return [...new Set((Array.isArray(rows) ? rows : [])
    .map((r) => String(r && r[field] != null ? r[field] : '').trim())
    .filter(Boolean))]
}

export function useTodoCenter() {
  const { rows: overdueRows } = useOverdueLeaveBadge()

  const items = computed(() => {
    const out = []
    const leaveNames = namesOf(overdueRows.value, '姓名')
    if (leaveNames.length) {
      out.push({
        key: 'overdue', title: '销假提醒', count: leaveNames.length, names: leaveNames,
        description: `有 ${leaveNames.length} 位同学需要销假，分别是 ${leaveNames.join('、')}`,
      })
    }
    const provisionalNames = namesOf(provisional.value, '姓名')
    if (provisionalNames.length) {
      out.push({
        key: 'provisional', title: '临时学生提醒', count: provisionalNames.length, names: provisionalNames,
        description: `有 ${provisionalNames.length} 位同学需要处理，分别是 ${provisionalNames.join('、')}`,
      })
    }
    // 铃铛上的 count 是「待办条数」而不是人数：座位不足是 1 个问题，缺 48 座不该把数字撑成 48。
    const cap = seatCapacity.value
    if (cap.shortage > 0) {
      out.push({
        key: 'seat_shortage', title: '座位表位置不足', count: 1,
        description: `有 ${cap.shortage} 学生将会没有座位`,
      })
    }
    // 值日同理：日常 / 大扫除任一模式缺人都记一条，铃铛按 1 条问题算。
    const dc = dutyCapacity.value
    const worst = dc.big.shortage >= dc.daily.shortage ? 'big' : 'daily'
    if (dc[worst].shortage > 0) {
      out.push({
        key: 'duty_shortage', title: '值日表位置不足', count: 1,
        description: `${worst === 'big' ? '大扫除' : '日常值日'}：有 ${dc[worst].shortage} 学生将会没有值日`,
      })
    }
    // 分组同理：任一维度缺位置记一条，铃铛按 1 条问题算；正文点名缺得最多的那个维度。
    const shortDims = groupCapacity.value.filter((d) => d.shortage > 0)
    if (shortDims.length) {
      const worstDim = shortDims.reduce((a, b) => (b.shortage > a.shortage ? b : a))
      out.push({
        key: 'group_shortage', title: '分组容量不足', count: 1,
        description: `「${worstDim.name}」：有 ${worstDim.shortage} 名学生将会没有分组`,
      })
    }
    // 新版本：常驻待办，直到用户「去更新」或「忽略此版本」。
    // 被忽略的版本在 setUpdateAvailable 写入时就挡掉了，这里只需要看数据源有没有值。
    const upd = updateAvailable.value
    if (upd && upd.version !== readIgnoredVersion()) {
      out.push({
        key: 'update', title: '发现新版本', count: 1,
        description: `发现新版本 v${upd.version}，带来了新的功能和修复，建议更新`,
        // 该条带「忽略此版本」按钮，由 TodoCenterDialog 按 key 渲染（见 ignore 事件）
        dismissible: true,
      })
    }
    return out
  })

  const total = computed(() => items.value.reduce((n, item) => n + item.count, 0))

  return { items, total }
}
