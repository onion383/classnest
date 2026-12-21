<template>
  <div>
    <!-- 页面标题 -->
    <div class="w-full bg-surface shadow-md rounded-xl mb-6 px-5 py-3 border border-border min-h-[4.5rem] flex items-center">
      <h1 class="text-2xl font-bold text-text flex items-center gap-2"><IconGlyph name="leave" /> 请假管理</h1>
    </div>

    <!-- 切换栏 -->
    <Tabs :tabs="tabs" v-model="activeTab" @hover="onTabHover">
      <template #default>
      </template>
    </Tabs>

    <!-- 今日到班 / 请假记录：异步分块，hover 预取 -->
    <LeaveTodayTab v-if="activeTab === 'today'" :ctx="tabCtx" />
    <LeaveRecordsTab v-else-if="activeTab === 'records'" :ctx="tabCtx" />

    <!-- 添加请假弹窗 -->
    <AddLeaveDialog
      v-if="addDialogMounted"
      :visible="addDialogVisible"
      :students="students"
      :type-options="leaveTypeOptions"
      :editing-record="editingLeave"
      @confirm="submitAdd"
      @update="updateLeave"
      @delete="rec => deleteLeave(rec?.id)"
      @ask-save-phones="askSavePhones"
      @import="openBatchImportFromAdd"
      @cancel="addDialogVisible = false"
    />

    <!-- 导出弹窗 -->
    <ExportExcel
      v-if="exportMounted"
      :is-visible="exportVisible"
      :rows="exportRows"
      :fields="exportFields"
      :tableElement="todayTableEl"
      :defaultFilename="exportFilename"
      @export-finish="() => {}"
      @update:is-visible="exportVisible = $event"
    />

    <!-- 从表格导入弹窗 -->
    <ImportExcel
      v-if="importMounted"
      :visible="importDialogVisible"
      :existingFields="leaveFields"
      :requiredFields="['姓名', '开始时间', '结束时间']"
      :templateName="'请假记录标准导入表'"
      :students="students"
      @import-data="onImportData"
      @cancel="importDialogVisible = false"
    />

    <!-- 确认弹窗 -->
    <ConfirmDialog
      v-if="confirmMounted"
      :visible="confirm.visible"
      :message="confirm.message"
      type="confirm"
      :showCancel="true"
      @confirm="confirm.ok"
      @cancel="confirm.visible = false"
    />

    <!-- 假期已结束未销假提示弹窗 -->
    <OverdueLeaveDialog
      v-if="overdueDialogMounted"
      :visible="overdueDialogVisible"
      :records="overdueList"
      :busy="overdueBusy"
      @not="handleOverdueNot"
      @ret="handleOverdueReturn"
      @close="closeOverdueDialog"
      @retall="handleOverdueReturnAll"
    />
  </div>
</template>

<script setup vapor>
import { prefetch } from '../utils/dialogPrefetch.js'
import { isAddActionForRoute } from '../utils/addActionRoute.js'
import { ref, reactive, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { useDisposables } from '../utils/disposables.js'
import { useRoute, useRouter } from 'vue-router'
import { reportError } from '../utils/reportError.js'
import axios from 'axios'
import Tabs from '../components/base/Tabs.vue'
import { useNotification } from '../composables/useNotification.js'
import { recordCellUndo, recordRowDelete, recordRowInsert, recordRowUpdate, recordRowReorder, recordRowsBatchInsert, newUndoBatchId, flushUndoStatus, useUndoShortcut } from '../composables/useUndo.js'
import { formatDate, formatDateTime } from '../utils/dateTime.js'
import { nextHasMoreState, shouldLoadMore } from '../utils/tablePaging.js'
import { applyRouteRowFocus, createRowFocusHost } from '../composables/useRowFocus.js'
import { refreshOverdueLeaveBadge } from '../composables/useOverdueLeaveBadge.js'

// 弹窗类组件懒加载：打开时才加载对应 chunk
const loadAddLeaveDialog = () => import('../components/dialogs/AddLeaveDialog.vue')
const AddLeaveDialog = defineAsyncComponent(loadAddLeaveDialog)
const loadExportExcel = () => import('../components/import-export/ExportExcel/ExportExcel.vue')
const ExportExcel = defineAsyncComponent(loadExportExcel)
const loadImportExcel = () => import('../components/import-export/ImportExcel.vue')
const ImportExcel = defineAsyncComponent(loadImportExcel)

// 两个 tab 整块异步化：首次切过去才下载对应 chunk，悬停标签即预取
const loadTodayTab = () => import('./LeaveTodayTab.vue')
const LeaveTodayTab = defineAsyncComponent(loadTodayTab)
const loadRecordsTab = () => import('./LeaveRecordsTab.vue')
const LeaveRecordsTab = defineAsyncComponent(loadRecordsTab)
function onTabHover(value) {
  if (value === 'today') prefetch(loadTodayTab)
  else if (value === 'records') prefetch(loadRecordsTab)
}
const ConfirmDialog = defineAsyncComponent(() => import('../components/base/ConfirmDialog.vue'))
const OverdueLeaveDialog = defineAsyncComponent(() => import('../components/dialogs/OverdueLeaveDialog.vue'))

const API = '/api'

defineOptions({ name: 'LeaveManagement' })

const { success: notifySuccess, error: notifyError, info: notifyInfo } = useNotification()

const route = useRoute()
const router = useRouter()
// 行定位宿主：显式传路由对象（身份稳定供 useRowFocus 记签名；不再经实例代理）
const rowFocusHost = createRowFocusHost(route, router)

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 撤销、重做请假表
useUndoShortcut('leave_records', {
  domains: ['leaves'],
  onDataChanged: () => loadAll(),
  onAfterUndo: (label) => { loadAll(); notifySuccess(label ? `已撤销：${label}` : '已撤销') },
  onAfterRedo: (label) => { loadAll(); notifySuccess(label ? `已重做：${label}` : '已重做') }
})

const activeTab = ref('today')
// 请假记录页签的视图：表格 / 时间轴
const recordsView = ref('table')
// 跨页定位到时间轴节点时递增，清掉时间轴内部筛选避免目标节点被筛掉
const timelineResetToken = ref(0)
const recordsViewOptions = [
  { value: 'table', label: '表格' },
  { value: 'timeline', label: '时间轴' }
]
const students = ref([])
// leaves = 记录页的游标分页累积（首屏一页、滚到底追加），也是统计/时间轴/导出/撤销的源。
// todayLeaves = scope=today 单独拉的小集合（请假中 + 今日返校，散布全表），
//   给今日页 / 铃铛 / 逾期用 —— 这三处要的是全表范围，不能靠记录页第一页顺带。
// 与加分页同构：一页一页看，统计/导出/跨页定位等要整表的动作才 ensureFull 补成全量。
const leaves = ref([])
const todayLeaves = ref([])
const RECORDS_PAGE_SIZE = 50
const leavePage = reactive({ offset: 0, hasMore: false, loading: false, fullLoaded: false })
let fullInFlight = null
const addDialogVisible = ref(false)
const addDialogMounted = ref(false)
const editingLeave = ref(null)
const editingCell = ref(null)
const newRow = ref(null)
const exportVisible = ref(false)
const exportMounted = ref(false)
const importDialogVisible = ref(false)
const importMounted = ref(false)
// 导出内容来源：today 今日到班 / records 请假记录 / stats 请假统计
const exportKind = ref('records')
const confirm = ref({ visible: false, message: '', ok: null })
const confirmMounted = ref(false)
const leaveTypeOptions = ['病假', '事假', '其他']
// 假期已结束未销假的提示弹窗
const overdueDialogVisible = ref(false)
const overdueDialogMounted = ref(false)
const overdueList = ref([])
// 「全部销假」在途标志：禁用弹窗里的关闭入口与批量按钮，避免重复提交
const overdueBusy = ref(false)
// 本次会话内已提醒过（无论处理与否）的记录 id，避免重复弹窗
const promptedIds = new Set()
const todayExportFields = [
  { name: '姓名' },
  { name: '类型' },
  { name: '开始时间' },
  { name: '结束时间' },
  { name: '家长联系电话' },
  { name: '学生联系电话' },
  { name: '状态' },
  { name: '返校时间' }
]
// 请假统计导出列
const leaveStatExportFields = [
  { name: '姓名' },
  { name: '病假' },
  { name: '事假' },
  { name: '其他' },
  { name: '合计' }
]
const leaveFields = ref([
  { name: '姓名', type: '文字' },
  { name: '类型', type: '文字', control: 'select', options: ['病假', '事假', '其他'] },
  { name: '开始时间', type: '文字' },
  { name: '结束时间', type: '文字' },
  { name: '家长联系电话', type: '文字' },
  { name: '学生联系电话', type: '文字' },
  { name: '状态', type: '文字', control: 'select', options: ['请假中', '已返校', '已取消'] },
  { name: '备注', type: '文字' }
])
// 今日到班两张表的列定义（顺序可拖动并保存到后端；slot 指向模板里的自定义单元格）
const activeLeaveFields = ref([
  { name: '姓名' },
  { name: '类型', slot: 'cell-type' },
  { name: '请假时段', slot: 'cell-range' },
  { name: '家长联系电话', slot: 'cell-dash' },
  { name: '学生联系电话', slot: 'cell-dash' },
  { name: '备注', slot: 'cell-dash' }
])
const returnedLeaveFields = ref([
  { name: '姓名' },
  { name: '请假时段', slot: 'cell-range' },
  { name: '家长联系电话', slot: 'cell-dash' },
  { name: '学生联系电话', slot: 'cell-dash' },
  { name: '原因（类型）', slot: 'cell-type-info' },
  { name: '返校时间' }
])
const tabs = [
  { value: 'today', label: '今日到班' },
  { value: 'records', label: '请假记录' }
]

const totalStudents = computed(() => students.value.length)
// 今日页 / 铃铛 / 逾期走 todayLeaves（scope=today 的独立小集合，后端按范围取）。
// 原来从 leaves 全量过滤——分页后 leaves 只是一页，请假中的人可能排在后面会漏。
const activeLeaves = computed(() => todayLeaves.value.filter(l => l.状态 === '请假中'))
const todayReturned = computed(() => {
  const todayStr = formatDate(new Date())
  return todayLeaves.value.filter(l => l.状态 === '已返校' && l.返校时间 && l.返校时间.startsWith(todayStr))
})
// 只读表格行：补 DynamicTable 必需的 _rowKey/_displayIndex，并预算好请假时段文案
const activeLeaveRows = computed(() => activeLeaves.value.map((l, i) => ({ ...l, _rowKey: l.id, _displayIndex: i + 1, _range: rangeOf(l) })))
const returnedLeaveRows = computed(() => todayReturned.value.map((l, i) => ({ ...l, _rowKey: l.id, _displayIndex: i + 1, _range: rangeOf(l) })))
const inSchool = computed(() => totalStudents.value - activeLeaves.value.length)
const displayLeaves = computed(() => {
  const list = leaves.value.map((r, i) => ({ ...r, _isNew: false, _rowKey: r.id, _displayIndex: i + 1, position: i + 1 }))
  if (newRow.value) list.push(newRow.value)
  return list
})
const todayExportRows = computed(() => {
  const all = [...activeLeaves.value, ...todayReturned.value]
  return all.map(l => ({
    姓名: l.姓名 || '',
    类型: l.类型 || '',
    开始时间: l.开始时间 || '',
    结束时间: l.结束时间 || '',
    家长联系电话: l.家长联系电话 || '',
    学生联系电话: l.学生联系电话 || '',
    状态: l.状态 || '',
    返校时间: l.返校时间 || ''
  }))
})
const todayTableEl = computed(() => {
  return null
})
// 导出内容随来源切换：今日到班 / 请假记录（排除未保存的新增行）/ 请假统计
const exportRows = computed(() => {
  if (exportKind.value === 'today') return todayExportRows.value
  if (exportKind.value === 'stats') return leaveStatRows.value
  return displayLeaves.value.filter(r => !r._isNew)
})
const exportFields = computed(() => {
  if (exportKind.value === 'today') return todayExportFields
  if (exportKind.value === 'stats') return leaveStatExportFields
  return leaveFields.value
})
const exportFilename = computed(() => {
  if (exportKind.value === 'today') return '今日请假表'
  if (exportKind.value === 'stats') return '请假统计'
  return '请假记录'
})
// 请假统计 / 时间轴已下沉到 GET /api/leaves/stats：服务端按身份汇总后一次下发。
// 按姓名当 key 会把名册里两个同名学生的假合成一条（v7 §5-4 / #20），
// 口径在后端 services/leaveStats.js（与前端旧纯函数逐项对拍）。
// 声明必须在顶层 loadAll() 之前，别踩 TDZ。
const leaveStatRows = ref([])
const timelineNodes = ref([])
const leaveStatsLoaded = ref(false)
let leaveStatsInFlight = null
// 统计条长度基准：出现次数最多的学生
const maxLeaveStat = computed(() => leaveStatRows.value.reduce((m, r) => Math.max(m, r.合计), 0))

// 懒加载弹窗保活：首次打开后保持挂载，关闭只降 visible，保留退出动画
// 切到「请假记录」时才拉服务端统计聚合（首屏不付这个代价）。
watch(activeTab, (tab) => {
  if (tab === 'records') void loadStats()
})

watch(addDialogVisible, (n) => { if (n) addDialogMounted.value = true })
watch(exportVisible, (n) => { if (n) exportMounted.value = true })
watch(importDialogVisible, (n) => { if (n) importMounted.value = true })
watch(() => confirm.value.visible, (n) => { if (n) confirmMounted.value = true })
watch(overdueDialogVisible, (n) => { if (n) overdueDialogMounted.value = true })
// 异步 tab 子组件共享的 reactive 上下文：字段都是本组件的 ref / 函数，
// reactive 解包后子组件模板读写 ctx.xxx 等价于本组件 xxx.value。
// leaves 共享数据 / editingCell / 弹窗 / overdue / 列顺序 / undo / focus 全留父组件，这里只做透传。
const tabCtx = reactive({
  prefetch, loadAddLeaveDialog, loadImportExcel, loadExportExcel,
  openAddLeave, refresh, openExportToday, openEditLeave, startEdit, saveCell,
  saveRowOrder, saveColumnOrder, returnLeave, unreturnLeave,
  refreshStats, openStatsExport, openRecordsExport, deleteLeave,
  addNewRowAtBottom, onUpdateNewRow, saveNewRow, cancelNewRow, openImportDialog,
  importDialogVisible, editingCell, leaveTypeOptions,
  totalStudents, inSchool, activeLeaves, todayReturned, loadMoreRecords,
  activeLeaveFields, activeLeaveRows, returnedLeaveFields, returnedLeaveRows,
  leaveStatRows, statBarWidth, recordsView, recordsViewOptions, timelineResetToken,
  leaveFields, displayLeaves, newRow, timelineNodes,
})

// 跨页定位：标题栏全局搜索点「请假记录」结果跳转 /leaves?focus=<id>
watch(() => route.query.focus, () => { _applyRowFocus() })
// 标题栏铃铛点进来（页面已被 KeepAlive 缓存，不会重跑下面的 created）：
// 先清掉 query，避免刷新或重复点同一路径时值不变导致 watch 不触发；
// 再按当前库重拉一次数据并强制展开弹窗。
watch(() => route.query.overdue, async (v) => {
  if (!v) return
  router.replace({ path: route.path, query: { ...route.query, overdue: undefined } })
  if (await loadAll()) checkOverdue(true)
})
// 首页空态「去登记请假」：?action=add 直接打开新增弹窗，随后清 query 防重复触发（KeepAlive 缓存页）。
// 与铃铛的 overdue 是两套独立入口，互不干扰。
watch(() => route.query.action, () => {
  if (!isAddActionForRoute(route, 'leaves')) return
  router.replace({ path: route.path, query: { ...route.query, action: undefined } })
  openAddLeave()
}, { immediate: true })

// 非响应式实例状态
// 逾期检查的 interval：取消函数由 d.interval 返回，stop/卸载走同一条路径
const d = useDisposables()
let _cancelOverdue = null
// 请假时段展示的行对象缓存（WeakMap），行对象随每次加载重建，缓存自然失效
let _rangeCache = null

function _startOverdueTimer() {
  _stopOverdueTimer()
  _cancelOverdue = d.interval(() => checkOverdue(), 10 * 60 * 1000)
}
function _stopOverdueTimer() {
  if (_cancelOverdue) {
    _cancelOverdue()
    _cancelOverdue = null
  }
}
// 跨页定位：切到「请假记录」页签后滚动到目标并高亮闪动。
// 裸 id 定位请假记录表格的整行（表格视图）；`tl:<节点key>` 定位请假时间轴上的那一项（如 tl:12-leave）。
function _applyRowFocus() {
  if (String(route.query.focus || '').startsWith('tl:')) timelineResetToken.value++
  applyRouteRowFocus(rowFocusHost, {
    parse: (key) => {
      activeTab.value = 'records'
      const isTimeline = key.startsWith('tl:')
      // 时间轴与表格用 v-show 共存：必须先切到目标所在视图，否则会命中被隐藏的节点，
      // scrollIntoView 无效、闪动也看不见（搜索「请假记录」结果走的正是 tl:<key>）。
      recordsView.value = isTimeline ? 'timeline' : 'table'
      const id = isTimeline ? key.slice('tl:'.length) : key
      if (isTimeline) {
        // 时间轴节点来自 /leaves/stats：还没到位就触发/等待加载，下一轮重试再定位。
        if (!timelineNodes.value.some(n => String(n.key) === String(id))) {
          if (!leaveStatsLoaded.value) void loadStats()
          return null
        }
        return id
      }
      // 分页只加载了前若干条：目标不在已加载页里就补成全量，并让定位等下一轮重试。
      const rowId = String(id).split('-')[0]
      if (!leavePage.fullLoaded && !leaves.value.some(l => String(l.id) === rowId)) {
        ensureFullLeaves()
        return null
      }
      return id
    }
  })
}
// 时间段展示：同日显示 "M-D H:mm~H:mm"，跨天显示完整起止
function formatRange(s, e) {
  s = s || ''
  e = e || ''
  const short = (str) => {
    if (!str) return ''
    const [d, t] = str.split(' ')
    const ps = d ? d.split('-') : []
    return `${Number(ps[1])}-${Number(ps[2])} ${t}`
  }
  if (!s && !e) return '—'
  if (!s) return short(e)
  if (!e) return short(s)
  const d1 = s.split(' ')[0]
  const d2 = e.split(' ')[0]
  if (d1 === d2) {
    return `${short(s).split(' ')[0]} ${s.split(' ')[1]}~${e.split(' ')[1]}`
  }
  return `${short(s)} ~ ${short(e)}`
}
// 请假时段展示：按行对象缓存结果，避免每次重渲染都重做一遍字符串切分。
// 缓存挂在行对象上（WeakMap），行对象随每次加载重建，缓存自然失效；起止时间变了也会重算。
function rangeOf(item) {
  if (!_rangeCache) _rangeCache = new WeakMap()
  const s = item.开始时间 || ''
  const e = item.结束时间 || ''
  const hit = _rangeCache.get(item)
  if (hit && hit.s === s && hit.e === e) return hit.text
  const text = formatRange(s, e)
  _rangeCache.set(item, { s, e, text })
  return text
}
// 首屏 / 刷新：students 全量 + 今日 scoped + 记录页第一页（若已补过全量则仍拉全量）。
// fullLoaded 一旦为真就保持全量口径（同加分管理），不再缩回第一页——统计/导出已按全量算过。
async function loadAll() {
  try {
    const today = formatDate(new Date())
    const full = leavePage.fullLoaded
    const [stuRes, todayRes, leavesRes] = await Promise.all([
      axios.get(`${API}/students`),
      axios.get(`${API}/leaves`, { params: { scope: 'today', date: today } }),
      full
        ? axios.get(`${API}/leaves`)
        : axios.get(`${API}/leaves`, { params: { limit: RECORDS_PAGE_SIZE, offset: 0 } }),
    ])
    students.value = stuRes.data.data || []
    todayLeaves.value = todayRes.data.data || []
    // 首屏第一页请求与跨页定位触发的 ensureFullLeaves 并存：全量先到时保留全量，
    // 后到的第一页响应不能覆盖 leaves / 重置 fullLoaded（否则目标记录被挤掉、定位失败）。
    if (!full && leavePage.fullLoaded) {
      leaveStatsLoaded.value = false
      refreshOverdueLeaveBadge(todayLeaves.value)
      return true
    }
    const rows = leavesRes.data.data || []
    leaves.value = rows
    Object.assign(leavePage, full
      ? { offset: rows.length, hasMore: false, loading: false, fullLoaded: true }
      : nextHasMoreState({ mode: 'replace', loaded: rows.length, hasMore: leavesRes.data.hasMore }))
    // 数据变了：统计缓存失效，切到记录页/导出时重新拉服务端聚合
    leaveStatsLoaded.value = false
    // 铃铛吃今日 scoped（请假中 + 今日返校），与今日页同源、不额外发请求
    refreshOverdueLeaveBadge(todayLeaves.value)
    return true
  } catch (err) {
    notifyError('加载失败')
    return false
  }
}

// 滚到底追加下一页（DynamicTable 的 scroll-end）。单飞：loading 中或无更多直接跳过。
async function loadMoreRecords() {
  if (!shouldLoadMore(leavePage)) return false
  leavePage.loading = true
  try {
    const res = await axios.get(`${API}/leaves`, { params: { limit: RECORDS_PAGE_SIZE, offset: leavePage.offset } })
    const rows = res.data.data || []
    const known = new Set(leaves.value.map(r => r.id))
    leaves.value = leaves.value.concat(rows.filter(r => !known.has(r.id)))
    Object.assign(leavePage, nextHasMoreState({ mode: 'append', loaded: leaves.value.length, hasMore: res.data.hasMore }))
    return true
  } catch (err) {
    notifyError('加载失败')
    return false
  } finally {
    leavePage.loading = false
  }
}

// 撤销快照 / 跨页排序 / 跨页定位 / 导出整表记录——把 leaves 补成全量。
// 在途单飞：同一轮并发调用共享一个 Promise；补过后 fullLoaded 常驻，后续 loadAll 也走全量。
// 统计条/时间轴不依赖这里（走 /api/leaves/stats）。
function ensureFullLeaves() {
  if (leavePage.fullLoaded) return Promise.resolve(true)
  if (fullInFlight) return fullInFlight
  const task = (async () => {
    try {
      const res = await axios.get(`${API}/leaves`)
      const rows = res.data.data || []
      leaves.value = rows
      Object.assign(leavePage, { offset: rows.length, hasMore: false, loading: false, fullLoaded: true })
      return true
    } catch (err) {
      notifyError('加载失败')
      return false
    } finally {
      fullInFlight = null
    }
  })()
  fullInFlight = task
  return task
}

// 统计条 / 时间轴走服务端聚合，不再为这两份视图把整表拉到浏览器。
// 单飞：切页签、导出、刷新可能同轮并发，避免重复请求。
function loadStats(force = false) {
  if (!force && leaveStatsLoaded.value) return Promise.resolve(true)
  if (leaveStatsInFlight) return leaveStatsInFlight
  const task = (async () => {
    try {
      const { data } = await axios.get(`${API}/leaves/stats`)
      leaveStatRows.value = data.stats || []
      timelineNodes.value = data.timeline || []
      leaveStatsLoaded.value = true
      return true
    } catch (err) {
      notifyError('统计加载失败')
      return false
    } finally {
      leaveStatsInFlight = null
    }
  })()
  leaveStatsInFlight = task
  return task
}
async function refresh() {
  // 失败时 loadAll 已提示「加载失败」，不能再走成功分支
  if (!await loadAll()) return
  notifySuccess(activeTab.value === 'today' ? '已刷新 今日请假 数据' : '已刷新 请假记录 数据')
  checkOverdue()
}
// ---------- 撤销登记（Q2-05） ----------
// 请假的所有写路径原先只有「单元格编辑」有撤销；新增 / 编辑 / 删除 / 销假 /
// 撤销销假都没有 —— 用户填错一条记录只能手工恢复。这里统一走 useUndo 的通用行命令：
// 新增登记 row_insert、编辑与状态流转登记 row_update（完整前后态）、删除登记 row_delete。
function snapshotLeaveRow(id) {
  const row = leaves.value.find((l) => l.id === id)
  return row ? { ...row } : null
}
function recordLeaveInsert(id, registeredUndoId) {
  const row = snapshotLeaveRow(id)
  if (row) recordRowInsert('leave_records', row, registeredUndoId)
}
// 状态流转（销假 / 撤销销假）改的字段由后端决定（销假时间等），
// 所以「之后」的行必须重新读库后的真值，而不是前端拼一个近似对象。
function recordLeaveUpdate(before, id, origin = '', registeredUndoId) {
  if (!before) return
  const after = snapshotLeaveRow(id)
  if (after) recordRowUpdate('leave_records', before, after, origin, registeredUndoId)
}
async function onImportData({ fields, rows, studentIds }) {
  importDialogVisible.value = false
  try {
    const spec = { key: 'leave_records', type: 'rows_batch_insert', label: '批量导入请假记录', payload: {} }
    const res = await axios.post(`${API}/leaves/import`, { fields, rows, studentIds, _undoSpec: spec })
    notifySuccess(res.data.message || '导入成功')
    await loadAll()
    // 后端回传本次真正新建的行：一次导入只记一条撤销，不受每 key 50 条上限截断
    recordRowsBatchInsert('leave_records', res.data?.created, res.data?.undoId)
  } catch (err) {
    reportError(err, { action: '导入请假记录' })
  }
}
// 表格空态里的「从表格批量导入」：预取导入弹窗 chunk 后打开
function openImportDialog() {
  prefetch(loadImportExcel)
  importDialogVisible.value = true
}
// 当前时间字符串，格式与结束时间保持一致（YYYY-MM-DD HH:mm）
function nowStr() {
  return formatDateTime(new Date())
}
// 检测「假期已结束但尚未销假」的记录并弹出提示
// force=true：标题栏铃铛点进来时用，绕过「本次会话已提醒」再展开一次。
// 全局检测器只管计数、不写 promptedIds，所以这里不会被它挡住。
function checkOverdue(force = false) {
  const now = nowStr()
  // 状态为「请假中」且结束时间已到、且本会话未提醒过（强制时忽略后者）
  const overdue = activeLeaves.value.filter(
    (l) => l.结束时间 && l.结束时间 <= now && (force || !promptedIds.has(l.id))
  )
  if (overdue.length === 0) return
  // 本次会话记录已提醒，避免该同学反复弹出
  overdue.forEach((l) => promptedIds.add(l.id))
  overdueList.value = overdue.map((l) => ({
    ...l,
    _range: formatRange(l.开始时间, l.结束时间)
  }))
  overdueDialogVisible.value = true
}
// 「未返校」：保持请假中，仅从本次弹窗列表移除
function handleOverdueNot(rec) {
  removeOverdue(rec.id)
}
// 「已经返校并销假」：调用销假接口后从列表移除
async function handleOverdueReturn(rec) {
  const before = snapshotLeaveRow(rec.id) || { ...rec }
  try {
    await axios.post(`${API}/leaves/${rec.id}/return`)
    notifySuccess(`${rec.姓名} 已返校并销假`)
    removeOverdue(rec.id)
    await loadAll()
    recordLeaveUpdate(before, rec.id)
  } catch (err) {
    reportError(err, { action: '销假' })
  }
}
function removeOverdue(id) {
  overdueList.value = overdueList.value.filter((l) => l.id !== id)
  if (overdueList.value.length === 0) overdueDialogVisible.value = false
}
// 「关闭窗口 / 左上角 ✕」：只收起弹窗，不改任何记录，也不清列表。
// promptedIds 已在 checkOverdue 里记过，本次会话不会再弹这批人。
function closeOverdueDialog() {
  if (overdueBusy.value) return
  overdueDialogVisible.value = false
}
// 「全部销假」：只处理弹窗列表里剩下的记录 —— 点过「未返校」的已被移出列表，
// 那是用户明确做出的判断，不能被一键推翻。
function handleOverdueReturnAll() {
  if (overdueBusy.value) return
  const list = [...overdueList.value]
  if (!list.length) return
  confirm.value = {
    visible: true,
    message: `确认将这 ${list.length} 位同学全部标记为「已返校并销假」吗？`,
    ok: async () => {
      confirm.value.visible = false
      await runOverdueReturnAll(list)
    }
  }
}
// 「全部销假」：一次批量端点写完（P3-11），不再逐条串行 POST。
// 一条失败不影响其余：后端在同一事务里返回 updatedIds / missingIds，
// 成功项留在 done 里落撤销快照，缺失项按姓名提示并留在列表供重试。
// 整批撤销共用一个 origin，一次 Ctrl+Z 就能退完，不会变成按 N 次。
async function runOverdueReturnAll(list) {
  overdueBusy.value = true
  const origin = list.length > 1 ? newUndoBatchId() : ''
  const done = []
  const failedNames = []
  let lastErr = null
  // 撤销需要「改前快照」，必须在发请求前取
  const snapshots = new Map(list.map((rec) => [rec.id, snapshotLeaveRow(rec.id) || { ...rec }]))
  try {
    let updatedIds = null
    try {
      const res = await axios.post(`${API}/leaves/return-batch`, { ids: list.map((rec) => rec.id) })
      updatedIds = new Set((res.data && res.data.updatedIds) || [])
    } catch (err) {
      lastErr = err
    }
    for (const rec of list) {
      if (updatedIds && updatedIds.has(rec.id)) done.push({ id: rec.id, before: snapshots.get(rec.id) })
      else failedNames.push(rec.姓名)
    }
    if (done.length) {
      // 一次全表刷新后再取 after 快照，别逐条刷界面
      await loadAll()
      for (const { id, before } of done) {
        recordLeaveUpdate(before, id, origin)
        removeOverdue(id)
      }
      if (origin) flushUndoStatus()
      notifySuccess(`已为 ${done.length} 位同学销假`)
    }
    if (failedNames.length) {
      if (lastErr) reportError(lastErr, { action: '批量销假' })
      notifyError(`${failedNames.length} 位销假失败，已保留在列表：${failedNames.join('、')}`)
    }
    // 全部成功时 removeOverdue 已在列表清空后自动关窗
  } finally {
    overdueBusy.value = false
  }
}
async function submitAdd(payload) {
  try {
    // 与编辑/删除同口径（V12-19）：新增与撤销登记同事务，响应带 undoId 不再二次 POST
    const spec = { key: 'leave_records', type: 'row_insert', label: payload['姓名'] || '', payload: { table: 'leave_records', row: payload } }
    const res = await axios.post(`${API}/leaves`, { ...payload, _undoSpec: spec })
    addDialogVisible.value = false
    notifySuccess('已添加请假')
    await loadAll()
    recordLeaveInsert(res.data?.id, res.data?.undoId)
  } catch (err) {
    reportError(err, { action: '添加' })
  }
}
function openAddLeave() {
  editingLeave.value = null
  addDialogVisible.value = true
}
// 请假登记弹窗右上角（标题行右端）的「从表格批量导入」：先关掉单条新增，再打开同一个导入弹窗
function openBatchImportFromAdd() {
  addDialogVisible.value = false
  importMounted.value = true
  importDialogVisible.value = true
}
function openEditLeave(item) {
  editingLeave.value = item
  addDialogVisible.value = true
}
async function updateLeave(payload) {
  const { id, ...fields } = payload
  const before = snapshotLeaveRow(id)
  try {
    // 撤销随 PUT 一起发（V9-I-13）：整行 row_update，后端同事务登记带回 undoId。
    const spec = before ? { key: 'leave_records', type: 'row_update', label: before.姓名 || '', payload: { table: 'leave_records', rowId: id, oldRow: before, newRow: { ...before, ...fields, id } } } : null
    const res = await axios.put(`${API}/leaves/${id}`, { ...fields, ...(spec ? { _undoSpec: spec } : {}) })
    addDialogVisible.value = false
    notifySuccess('已保存')
    await loadAll()
    recordLeaveUpdate(before, id, '', res.data && res.data.undoId)
  } catch (err) {
    reportError(err, { action: '保存' })
  }
}
function unreturnLeave(item) {
  confirm.value = {
    visible: true,
    message: `确认撤销「${item.姓名}」的销假，恢复为请假中吗？`,
    ok: async () => {
      confirm.value.visible = false
      const before = snapshotLeaveRow(item.id) || { ...item }
      try {
        await axios.post(`${API}/leaves/${item.id}/unreturn`)
        notifySuccess('已撤销销假')
        await loadAll()
        recordLeaveUpdate(before, item.id)
      } catch (err) {
        notifyError('撤销失败')
      }
    }
  }
}
function returnLeave(item) {
  confirm.value = {
    visible: true,
    message: `确认 ${item.姓名} 已返校并销假吗？`,
    ok: async () => {
      confirm.value.visible = false
      const before = snapshotLeaveRow(item.id) || { ...item }
      try {
        await axios.post(`${API}/leaves/${item.id}/return`)
        notifySuccess('已销假')
        await loadAll()
        recordLeaveUpdate(before, item.id)
      } catch (err) {
        notifyError('销假失败')
      }
    }
  }
}
// 修改了联系方式后，询问是否同步保存到学生档案
function askSavePhones(phoneUpdate) {
  const keys = Object.keys(phoneUpdate).filter(k => k !== 'studentId')
  const names = keys.join('、')
  confirm.value = {
    visible: true,
    message: `检测到你修改了「${names}」，是否将联系方式保存到班级管理的学生档案，方便之后使用？`,
    ok: async () => {
      confirm.value.visible = false
      try {
        const { studentId, ...fields } = phoneUpdate
        await axios.put(`${API}/students/${studentId}`, fields)
        notifySuccess('联系方式已保存')
        students.value = (await axios.get(`${API}/students`)).data.data || students.value
      } catch (err) {
        notifyError('联系方式保存失败')
      }
    }
  }
}
function startEdit(row, field) {
  editingCell.value = { rowKey: row._rowKey, field: field.name }
}
// 行拖动：今日到班是筛选后的子集，先把被拖行按「目标位置相邻行」插回整表顺序，再整表保存
async function saveRowOrder(table, from, to) {
  const subset = table === 'active' ? activeLeaves.value : todayReturned.value
  if (from === to || !subset[from]) return
  // 整表顺序要先补齐：分页时 leaves 只有前几页，拿它算 ids 会把没加载的行丢掉
  if (!await ensureFullLeaves()) return notifyError('加载失败')
  // 动作前的整表顺序：排序落库后与动作后的顺序比对登记撤销
  const before = leaves.value.map(l => ({ ...l }))
  const moved = subset[from]
  const rest = subset.filter((_, i) => i !== from)
  const ids = leaves.value.map(l => l.id).filter(id => id !== moved.id)
  const neighbor = rest[to]
  let insertAt
  if (neighbor) insertAt = ids.indexOf(neighbor.id)
  else {
    const last = rest[rest.length - 1]
    insertAt = last ? ids.indexOf(last.id) + 1 : ids.length
  }
  if (insertAt < 0) insertAt = ids.length
  ids.splice(insertAt, 0, moved.id)
  try {
    await axios.post(`${API}/leaves/reorder`, { ids })
    await loadAll()
    recordRowReorder('leave_records', before, leaves.value)
  } catch (err) {
    notifyError('排序保存失败')
  }
}
// 列拖动：本地立即重排，并把列顺序保存到后端（下次进入按保存的顺序渲染）。
// 列顺序是**展示偏好**、不丢数据，也不进撤销栈：Ctrl+Z 是「撤数据」的语义，
// 让一次拖列占掉撤销位，用户下一次按 Ctrl+Z 会先把布局弹回去而不是撤回刚改的那条记录。
// 想还原直接再拖回来即可（Q2-05 口径）。
async function saveColumnOrder(table, from, to) {
  if (from === to) return
  const keys = { active: activeLeaveFields, returned: returnedLeaveFields, records: leaveFields }
  const key = keys[table]
  const before = [...key.value] // 失败要能退回改前列序，否则界面与库短暂不一致（F06-05）
  const arr = [...before]
  const [moved] = arr.splice(from, 1)
  if (!moved) return
  arr.splice(to, 0, moved)
  key.value = arr
  try {
    await axios.post(`${API}/leaves/today-columns`, { table, order: arr.map(f => f.name) })
  } catch (err) {
    key.value = before
    notifyError('列顺序保存失败')
  }
}
// 读取后端保存的列顺序；未登记过的列保持原有相对位置追加在末尾
async function loadColumnOrder() {
  try {
    const { data } = await axios.get(`${API}/leaves/today-columns`)
    const apply = (fields, order) => {
      if (!Array.isArray(order) || order.length === 0) return fields
      const map = new Map(fields.map(f => [f.name, f]))
      const out = order.map(n => map.get(n)).filter(Boolean)
      fields.forEach(f => { if (!order.includes(f.name)) out.push(f) })
      return out
    }
    activeLeaveFields.value = apply(activeLeaveFields.value, data.active)
    returnedLeaveFields.value = apply(returnedLeaveFields.value, data.returned)
    leaveFields.value = apply(leaveFields.value, data.records)
  } catch (_) { /* best-effort: 读取失败时保持默认列顺序 */ }
}
async function saveCell(row, field) {
  const val = row[field.name]
  // 旧值来源：编辑前的请假记录
  const oldLeave = leaves.value.find(l => l.id === row.id)
  const oldVal = oldLeave ? oldLeave[field.name] : undefined
  try {
    // 撤销随 PUT 一起发（V9-I-13）：cell_update 的 payload 写前已知，后端同事务登记带回 undoId。
    const body = { [field.name]: val }
    if (oldVal !== val) {
      body._undoSpec = { key: 'leave_records', type: 'cell_update', label: `${field.name}：「${oldVal ?? ''}」→「${val ?? ''}」`,
        payload: { table: 'leave_records', rowId: row.id, field: field.name, oldValue: oldVal, newValue: val } }
    }
    const res = await axios.put(`${API}/leaves/${row.id}`, body)
    if (oldVal !== val) recordCellUndo('leave_records', row.id, field.name, oldVal, val, res.data && res.data.undoId)
    notifySuccess('已保存')
  } catch (err) {
    notifyError('保存失败')
  }
  editingCell.value = null
  await loadAll()
}
// ---------- 行内新增一行 ----------
function addNewRowAtBottom() {
  if (newRow.value) return
  const empty = {}
  leaveFields.value.forEach(f => {
    if (f.name !== 'id' && f.name !== 'position') empty[f.name] = ''
  })
  newRow.value = { ...empty, _isNew: true, _rowKey: 'new' }
}
function onUpdateNewRow(fieldName, value) {
  if (newRow.value) newRow.value[fieldName] = value
}
function cancelNewRow() {
  newRow.value = null
}
async function saveNewRow() {
  if (!newRow.value) return
  const data = {}
  for (const f of leaveFields.value) {
    if (f.name === 'id' || f.name === 'position') continue
    data[f.name] = newRow.value[f.name] || ''
  }
  try {
    const spec = { key: 'leave_records', type: 'row_insert', label: data['姓名'] || '', payload: { table: 'leave_records', row: data } }
    const res = await axios.post(`${API}/leaves`, { ...data, _undoSpec: spec })
    newRow.value = null
    notifySuccess('已添加请假记录')
    await loadAll()
    recordLeaveInsert(res.data?.id, res.data?.undoId)
  } catch (err) {
    reportError(err, { action: '添加' })
  }
}
function deleteLeave(id) {
  confirm.value = {
    visible: true,
    message: '是否删除该条请假数据？',
    ok: async () => {
      confirm.value.visible = false
      addDialogVisible.value = false // 关闭编辑弹窗
        const before = snapshotLeaveRow(id)
        try {
          // 撤销随 DELETE 一起发（V9-I-13）：整行 row_delete，后端同事务登记带回 undoId。
          const spec = before ? { key: 'leave_records', type: 'row_delete', label: before.姓名 || '', payload: { table: 'leave_records', row: before } } : null
          const res = await axios.delete(`${API}/leaves/${id}`, { data: spec ? { _undoSpec: spec } : {} })
          notifySuccess('已删除')
          await loadAll()
          if (before) recordRowDelete('leave_records', before, res.data && res.data.undoId)
      } catch (err) {
        notifyError('删除失败')
      }
    }
  }
}
// 导出今日请假表：无数据时直接提示，不弹导出选项弹窗
function openExportToday() {
  if (todayExportRows.value.length === 0) return notifyInfo('暂无请假数据可导出')
  exportKind.value = 'today'
  exportVisible.value = true
}
// 导出请假记录：导出要整表，先补成全量再开弹窗（分页时 leaves 只有前几页）
async function openRecordsExport() {
  if (!await ensureFullLeaves()) return
  if (leaves.value.length === 0) return notifyInfo('暂无请假记录可导出')
  exportKind.value = 'records'
  exportVisible.value = true
}
// 统计条长度：按最大次数归一到百分之百，最小保留 4% 以便零头也可见
function statBarWidth(row) {
  if (!maxLeaveStat.value) return 0
  return Math.max(4, Math.round(row.合计 / maxLeaveStat.value * 100))
}
// 刷新请假统计：走服务端聚合，force 跳过本地缓存
// loadStats 自己吞错并提示，返回 false 表示失败，不能再套一层 try/catch 重复弹窗。
async function refreshStats() {
  if (await loadStats(true)) notifySuccess('已刷新 请假统计 数据')
}
// 导出请假统计：统计行已由服务端按全量算好，不需要把整表拉到浏览器
async function openStatsExport() {
  if (!await loadStats()) return notifyError('加载失败')
  if (leaveStatRows.value.length === 0) return notifyInfo('暂无请假统计可导出')
  exportKind.value = 'stats'
  exportVisible.value = true
}

// created 等价：数据加载与超时检测初始化（不阻塞渲染）
;(async () => {
  await loadAll()
  await loadColumnOrder()
  // 打开页面后检测一次超时未销假；带 ?overdue=1（标题栏铃铛点进来）时强制展开
  if (route.query.overdue) {
    router.replace({ path: route.path, query: { ...route.query, overdue: undefined } })
    checkOverdue(true)
  } else {
    checkOverdue()
  }
  // 每 10 分钟低频检测一次（纯前端比较时间，成本极低）
  _startOverdueTimer()
})()

onMounted(() => { _applyRowFocus() })
// 页面被 KeepAlive 缓存：切走时走 deactivated（不会 unmount），必须停表；
// 切回时重新启动，避免缓存页在后台每 10 分钟白跑一次。
onActivated(() => {
  _applyRowFocus()
  _startOverdueTimer()
})
onDeactivated(() => { _stopOverdueTimer() })
onBeforeUnmount(() => { _stopOverdueTimer() })
</script>

<style scoped>
/* 今日到班两张只读表：表头保持「纯蓝底 + 白字」，不跟随内置表格的浅蓝吸顶底。
   日间用主题蓝实底；深色沿用班干部一级行的低浓度蓝（40% 主题蓝 + 60% 深灰蓝）。 */
:root:not([data-mode="night"]) .leave-today-table :deep(.table-scroll-wrapper thead th.bg-primary) {
  background-color: var(--color-primary) !important;
  background-image: none !important;
  color: #fff !important;
  backdrop-filter: none;
}
:root[data-mode="night"] .leave-today-table :deep(.table-scroll-wrapper thead th.bg-primary) {
  background-color: color-mix(in srgb, var(--color-primary, #3b82f6) 40%, #475569) !important;
  background-image: none !important;
  color: #fff !important;
  backdrop-filter: none;
}
/* 「今日到班」两张表的空态压矮。表格默认空态是 min-height:240px + padding:24px + gap:16px，
   在这两张 fit-content 的窄卡片里显得空荡；这里缩到 160px、内边距与间距各收一档
   （内容自然高约 168px → 收完 padding/gap 约 160px，最终高度由 min-height 兜住，原 240px）。
   两张表都带 leave-empty-sm，保持上下两张卡片高度观感一致。 */
.leave-empty-sm :deep(.dt-empty) {
  min-height: 160px;
  padding: 16px 20px;
  gap: 10px;
}
/* 判定中的静默占位必须压到同一高度。它和空态是前后脚切换的
   （260ms 判定窗口结束后 emptyPending → emptyVisible），
   一个留 240px、一个 160px 就会看到 80px 的高度跳动。 */
.leave-empty-sm :deep(.dt-empty-pending) {
  min-height: 160px;
}
</style>