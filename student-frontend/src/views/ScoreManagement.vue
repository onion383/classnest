<template>
  <div>
    <!-- 页面标题 + 加分对象下拉 -->
    <div class="w-full bg-surface shadow-md rounded-xl mb-6 px-5 py-3 border border-border min-h-[4.5rem] flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-bold text-text flex items-center gap-2"><IconGlyph name="score" /> 加分管理</h1>
      <div class="flex items-center gap-2">
        <span class="text-sm text-text-secondary">加分对象</span>
        <AppSelect v-model="scoreMode" aria-label="加分对象" :options="scoreModeOptions" class="w-32" />
      </div>
    </div>

    <!-- 切换栏 -->
    <Tabs :tabs="tabs" v-model="activeTab" @hover="onTabHover" />

    <!-- ==================== 今日加分（异步分块） ==================== -->
    <ScoreTodayTab v-if="activeTab === 'today'" :ctx="tabCtx" />

    <!-- ==================== 加分统计（异步分块） ==================== -->
    <ScoreStatsTab v-else-if="activeTab === 'stats'" :ctx="tabCtx" />

    <!-- 添加/编辑加分弹窗 -->
    <AddScoreDialog
      v-if="addDialogMounted"
      :visible="addDialogVisible"
      :students="students"
      :mode="scoreMode"
      :editing-record="editingRecord"
      @confirm="submitAdd"
      @update="updateScore"
      @delete="rec => rec && askDelete(rec)"
      @import="openBatchImportFromAdd"
      @cancel="addDialogVisible = false"
    />

    <!-- 确认删除弹窗 -->
    <ConfirmDialog
      v-if="confirmMounted"
      :visible="confirm.visible"
      :message="confirm.message"
      type="confirm"
      :showCancel="true"
      @confirm="confirm.ok"
      @cancel="confirm.visible = false"
    />

    <!-- 导出弹窗 -->
    <ExportExcel
      v-if="exportMounted"
      :is-visible="exportVisible"
      :rows="exportRows"
      :fields="exportFields"
      :selectedRowKeys="[]"
      :default-filename="exportFilename"
      @export-finish="() => {}"
      @update:is-visible="exportVisible = $event"
    />

    <!-- 从表格导入弹窗 -->
    <ImportExcel
      v-if="importMounted"
      :visible="importDialogVisible"
      :existingFields="importFields"
      :requiredFields="importRequiredFields"
      :templateName="'加分记录标准导入表'"
      :students="students"
      @import-data="onImportData"
      @cancel="importDialogVisible = false"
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
import AppSelect from '../components/base/AppSelect.vue'
import Tabs from '../components/base/Tabs.vue'
import { zhCollator } from '../utils/collator.js'
import { countDistinctPeople } from '../utils/scoreAggregate.js'
import { useNotification } from '../composables/useNotification.js'
import { recordCellUndo, recordRowInsert, recordRowDelete, recordRowUpdate, recordRowsBatchInsert, useUndoShortcut } from '../composables/useUndo.js'
import { formatDate } from '../utils/dateTime.js'
import { applyRouteRowFocus, createRowFocusHost } from '../composables/useRowFocus.js'

defineOptions({ name: 'ScoreManagement' })

// 弹窗类组件懒加载：打开时才加载对应 chunk
const loadAddScoreDialog = () => import('../components/dialogs/AddScoreDialog.vue')
const AddScoreDialog = defineAsyncComponent(loadAddScoreDialog)
const ConfirmDialog = defineAsyncComponent(() => import('../components/base/ConfirmDialog.vue'))
const loadExportExcel = () => import('../components/import-export/ExportExcel/ExportExcel.vue')
const ExportExcel = defineAsyncComponent(loadExportExcel)
const loadImportExcel = () => import('../components/import-export/ImportExcel.vue')
const ImportExcel = defineAsyncComponent(loadImportExcel)

// 两个 tab 整块异步化：首次切过去才下载对应 chunk，悬停标签即预取
const loadTodayTab = () => import('./ScoreTodayTab.vue')
const ScoreTodayTab = defineAsyncComponent(loadTodayTab)
const loadStatsTab = () => import('./ScoreStatsTab.vue')
const ScoreStatsTab = defineAsyncComponent(loadStatsTab)
function onTabHover(value) {
  if (value === 'today') prefetch(loadTodayTab)
  else if (value === 'stats') prefetch(loadStatsTab)
}

const API = '/api'

const route = useRoute()
const router = useRouter()
// 行定位宿主：显式传路由对象（身份稳定供 useRowFocus 记签名；不再经实例代理）
const rowFocusHost = createRowFocusHost(route, router)

const activeTab = ref('today')
const loading = ref(false)
const students = ref([])
// 加分对象：personal 个人加分 / group 小组加分（完全独立，各自有记录与统计）
const scoreMode = ref('personal')
const scores = ref([])       // 个人加分记录（source !== 'group'），已加载部分
const groupScores = ref([])  // 小组加分记录（source === 'group'），已加载部分
// 今日记录单独拉（?date=today）：列表默认只加载第一页，今天的记录不一定在里面，
// 而「今日时间轴」和「今日人数/项目数」要的是今天全部，不能靠列表顺带（v6 · 2-23）。
const todayAll = ref([])
// 分页游标：两个加分对象各自独立 —— 共用一个 offset 会在切换时错位
const PAGE_SIZE = 50
const pageState = reactive({
  personal: { offset: 0, hasMore: true, loading: false },
  group: { offset: 0, hasMore: true, loading: false },
})
// 统计全量是否已加载：避免来回切页签反复拉整表；增删改后由 resetPaging 归零。
// 声明必须在这里（loadAll 在模块顶层就会被调用），放到函数旁边会踩 TDZ ——
// 「Cannot access 'fullLoaded' before initialization」会被 catch 吞成「加载失败」。
const fullLoaded = reactive({ personal: false, group: false })
// 全量拉取的在途单飞：fullLoaded 只在响应回来后才置 true，而跨页定位 / 切加分对象 /
// 切统计页签三处可能在同一轮里并发触发同一个 mode —— 没有这张表就会重复发整表请求。
// 存的是 Promise（非响应式），谁先发谁入表，后来者直接 await 同一个 Promise。
const fullInFlight = { personal: null, group: null }
const statMode = ref('add')
const addDialogVisible = ref(false)
const addDialogMounted = ref(false)
const editingRecord = ref(null)
const exportVisible = ref(false)
const exportMounted = ref(false)
const importDialogVisible = ref(false)
const importMounted = ref(false)
const exportKind = ref('today')   // today 今日加分记录 / stats 加分统计
const confirm = ref({ visible: false, message: '', ok: null })
const confirmMounted = ref(false)
// 「今天」的日期串（YYYY-MM-DD）：定时器每分钟对一次，跨午夜后触发「今日加分」重算
const todayKey = ref(formatDate(new Date()))
// 加分记录表（DynamicTable）：行数据 / 列顺序 / 当前编辑单元格
const scoreRows = ref([])
const scoreCols = ref([])
const editingCell = ref(null)
// 临时状态（原挂在实例上）：跨天定时器句柄 / 列顺序所属模式
let _dayTimer = null
let _colsMode = null

// 加分对象下拉选项
const scoreModeOptions = computed(() => [
  { value: 'personal', label: '个人加分' },
  { value: 'group', label: '小组加分' }
])
const statModeOptions = computed(() => [
  { value: 'add', label: '按加分' },
  { value: 'sub', label: '按扣分' },
  { value: 'net', label: '净分（加-扣）' }
])
const isGroup = computed(() => scoreMode.value === 'group')
const activeData = computed(() => isGroup.value ? groupScores.value : scores.value)
const tabs = computed(() => [
  { label: '今日加分', value: 'today' },
  { label: '加分统计', value: 'stats' }
])
// 依赖 todayKey（由定时器推进），否则无响应式依赖的 computed 会被永久缓存，
// KeepAlive 缓存期间跨午夜后「今日加分」仍按昨天的日期过滤
const todayStart = computed(() => todayKey.value)
const timelineNodeTypes = computed(() => [
  { value: 'add', label: '加分', colorKey: 'success', color: '#16a34a' },
  { value: 'sub', label: '扣分', colorKey: 'danger', color: '#dc2626' }
])
const timelineNodes = computed(() => todayRecords.value.map(r => {
  const isSub = r.类型 === '扣分'
  const person = r.姓名 || r.group_name || '—'
  return {
    key: r.id,
    type: isSub ? 'sub' : 'add',
    time: r.加分时间,
    category: isSub ? '扣分' : '加分',
    text: `${person} 因为 ${r.原因 || r.项目 || '—'} ${isSub ? '扣' : '加'} ${r.分值} 分`,
    person,
    reason: r.原因 || r.项目 || '—',
    sign: `${isSub ? '扣' : '加'} ${r.分值} 分`,
    isSub
  }
}))
const recordMap = computed(() => {
  const m = {}
  todayRecords.value.forEach(r => { m[r.id] = r })
  return m
})
// 今日记录来自独立请求（?date=today，后端已按日过滤），这里只按加分对象分流。
// 不再从 activeData（列表已加载部分）里 filter —— 列表只有第一页时那样会漏数据。
const todayRecords = computed(() => todayAll.value.filter(r => isGroup.value ? r.source === 'group' : r.source !== 'group'))
const todayAddRecords = computed(() => todayRecords.value.filter(r => r.类型 !== '扣分'))
const todaySubRecords = computed(() => todayRecords.value.filter(r => r.类型 === '扣分'))
const todayAddItems = computed(() => new Set(todayAddRecords.value.map(r => r.项目).filter(Boolean)).size)
const todaySubItems = computed(() => new Set(todaySubRecords.value.map(r => r.项目).filter(Boolean)).size)
const todayAddPeople = computed(() => isGroup.value
  ? new Set(todayAddRecords.value.map(r => r.group_name)).size
  : countDistinctPeople(todayAddRecords.value))
const todaySubPeople = computed(() => isGroup.value
  ? new Set(todaySubRecords.value.map(r => r.group_name)).size
  : countDistinctPeople(todaySubRecords.value))
const addPeopleLabel = computed(() => isGroup.value ? '加分小组' : '加分人数')
const subPeopleLabel = computed(() => isGroup.value ? '扣分小组' : '扣分人数')
const allRecords = computed(() => activeData.value.slice().sort((a, b) => zhCollator.compare(String(b.加分时间), String(a.加分时间))))
// 统计聚合已下沉到 GET /api/scores/stats：add/sub/net 三种口径一次下发，
// 这里只按当前统计方式取结果 —— 切统计方式零请求、零前端计算。
// 口径（id 优先、同名补学号/#id、降序、_max）在后端 services/scoreStats.js，
// 声明位置必须在模块顶层 loadAll() 之前（与 fullLoaded 同理，别踩 TDZ）。
const statsData = ref({ add: [], sub: [], net: [] })
const statsLoaded = ref(false)
let statsInFlight = null
const statRows = computed(() => statsData.value[statMode.value] || [])
const exportRows = computed(() => {
  if (exportKind.value === 'stats') {
    const col = statMode.value === 'add' ? '加分' : statMode.value === 'sub' ? '扣分' : '净分'
    return statRows.value.map(r => ({ [isGroup.value ? '小组' : '姓名']: r.name, [col]: r.value }))
  }
  // today 今日记录 / records 加分记录（当前加分对象的全部记录）
  const src = exportKind.value === 'records' ? allRecords.value : todayRecords.value
  const base = r => ({ id: r.id, 项目: r.项目, 分值: r.分值, 加分时间: r.加分时间, 原因: r.原因 })
  if (isGroup.value) return src.map(r => ({ 小组: r.group_name, 成员数: r.成员数 ?? '', 类型: r.类型, ...base(r) }))
  return src.map(r => ({ 姓名: r.姓名, 学号: r.学号, 类型: r.类型, ...base(r) }))
})
const exportFields = computed(() => {
  if (exportKind.value === 'stats') {
    const col = statMode.value === 'add' ? '加分' : statMode.value === 'sub' ? '扣分' : '净分'
    return [{ name: isGroup.value ? '小组' : '姓名' }, { name: col }]
  }
  // 记录导出与导入模板同列，方便导出后再导入
  if (exportKind.value === 'records') return importFields.value
  if (isGroup.value) return [{ name: '小组' }, { name: '成员数' }, { name: '类型' }, { name: '项目' }, { name: '分值' }, { name: '加分时间' }, { name: '原因' }]
  return [{ name: '姓名' }, { name: '学号' }, { name: '类型' }, { name: '项目' }, { name: '分值' }, { name: '加分时间' }, { name: '原因' }]
})
const exportFilename = computed(() => {
  if (exportKind.value === 'stats') return isGroup.value ? '小组加分统计' : '个人加分统计'
  if (exportKind.value === 'records') return isGroup.value ? '小组加分记录' : '个人加分记录'
  return isGroup.value ? '今日小组加分' : '今日个人加分'
})
// 加分记录表的列定义（列顺序可从表头拖拽调整）
const scoreFields = computed(() => scoreCols.value.map(name => ({
  name,
  control: name === '类型' ? 'select' : undefined,
  options: name === '类型' ? ['加分', '扣分'] : undefined
})))

// 从表格导入：表头与页面导出的列保持一致；个人/小组由当前「加分对象」决定
const importFields = computed(() => isGroup.value
  ? [{ name: '小组' }, { name: '成员数' }, { name: '类型' }, { name: '项目' }, { name: '分值' }, { name: '加分时间' }, { name: '原因' }]
  : [{ name: '姓名' }, { name: '学号' }, { name: '类型' }, { name: '项目' }, { name: '分值' }, { name: '加分时间' }, { name: '原因' }])
const importRequiredFields = computed(() => isGroup.value ? ['小组'] : ['姓名'])

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 撤销、重做加分表
const { success: n } = useNotification()
useUndoShortcut('score_records', {
  domains: ['scores'],
  onDataChanged: () => loadAll(),
  onAfterUndo: (label) => { loadAll(); n(label ? `已撤销：${label}` : '已撤销') },
  onAfterRedo: (label) => { loadAll(); n(label ? `已重做：${label}` : '已重做') }
})

// 懒加载弹窗保活：首次打开后保持挂载，关闭只降 visible，保留退出动画
watch(addDialogVisible, (v) => { if (v) addDialogMounted.value = true })
watch(exportVisible, (v) => { if (v) exportMounted.value = true })
watch(importDialogVisible, (v) => { if (v) importMounted.value = true })
watch(() => confirm.value.visible, (v) => { if (v) confirmMounted.value = true })
// 跨页定位：标题栏全局搜索点「加扣分记录」结果跳转 /scores?focus=<id>
watch(() => route.query.focus, () => { _applyRowFocus() })
// 首页空态「去登记加分」：?action=add 直接打开新增弹窗，随后清 query 防重复触发（KeepAlive 缓存页）
watch(() => route.query.action, () => {
  if (!isAddActionForRoute(route, 'scoreManage')) return
  router.replace({ path: route.path, query: { ...route.query, action: undefined } })
  openAdd()
}, { immediate: true })

// 与原 created() 等价：发起加载但不阻塞渲染（Vue 本就不等待 async created）
loadAll()

onMounted(() => { _applyRowFocus(); _startDayWatch() })
onActivated(() => { _applyRowFocus(); _startDayWatch() })
onDeactivated(() => { _stopDayWatch() })
onBeforeUnmount(() => { _stopDayWatch() })

// 「今日」口径的跨天刷新：每分钟对一次日期即可（不必精确卡 00:00），
// 组件被 KeepAlive 缓存时 deactivated 停掉定时器，回到页面再启动。
// 取消函数由 d.interval 返回 —— 卸载时即使漏了 _stopDayWatch 也不会留下在跑的定时器。
const d = useDisposables()
let _cancelDay = null
function _startDayWatch() {
  if (_cancelDay) return
  todayKey.value = formatDate(new Date())
  _cancelDay = d.interval(() => { todayKey.value = formatDate(new Date()) }, 60000)
}
function _stopDayWatch() {
  if (_cancelDay) { _cancelDay(); _cancelDay = null }
}
// 跨页定位：命中记录在个人/小组哪一份数据里，就切到对应加分对象与「加分统计」页签，
// 再滚动到目标行并高亮闪动。数据尚未加载时返回 null，由 helper 安排重试。
function _applyRowFocus() {
  applyRouteRowFocus(rowFocusHost, {
    parse: (key) => {
      // 先切页签，再找目标行：
      // 加分记录在「加分统计」页签下的「加分记录」表里，不能等数据命中后才切页签 ——
      // 目标行可能还在补拉的全量数据里（或旧记录被分页挡在后面），等不到重试超时就一直停在
      // 默认的「今日加分」页签，表现就是「搜加分记录却跳到今日加分」。
      // 先切过去，定位交给 focusRowWhenReady 在行渲染出来后继续重试。
      const tabChanged = activeTab.value !== 'stats'
      activeTab.value = 'stats'
      const id = Number(key)
      if (!Number.isFinite(id)) return null
      const mode = scores.value.some(r => r.id === id) ? 'personal'
        : groupScores.value.some(r => r.id === id) ? 'group' : null
      if (!mode) {
        // 列表默认只有第一页，目标可能还在后面：两个加分对象各补一次全量，
        // helper 会在下一轮重试时命中（返回 null 就是「还没准备好」，不是失败）
        if (!fullLoaded.personal) void loadFullOf('personal')
        if (!fullLoaded.group) void loadFullOf('group')
        return null
      }
      if (scoreMode.value !== mode) {
        scoreMode.value = mode
        buildScoreRows()
      }
      // 切页签当轮旧「今日加分」时间轴 DOM 还没卸载（节点 key 也是记录 id、会撞号），
      // 先返回空值，下一轮重试时再在新页签的表格里定位。
      if (tabChanged) return null
      return key
    }
  })
}
// ---------- 成绩数据加载（v6 · 2-23：列表分页 + 今日单拉 + 统计按需全量）----------
// 三种需求各不相同，不能共用一次「全量拉取」：
//   · 列表：默认只拿第一页，滚到底再续（GET /scores?source=&limit=&offset=）
//   · 今日时间轴：要今天全部，单独按日拉（GET /scores?date=）
//   · 加分统计：要全量汇总，只在切到统计页签时拉一次（GET /scores?source= 不带 limit）

// 统计全量是否已加载的声明已上移到 pageState 旁边（顶层 loadAll 会先用到它，见那里的注释）

function resetPaging() {
  for (const k of ['personal', 'group']) {
    Object.assign(pageState[k], { offset: 0, hasMore: true, loading: false })
    fullInFlight[k] = null
  }
  fullLoaded.personal = false
  fullLoaded.group = false
  // 统计改走服务端聚合：标记失效但不清空旧结果，刷新期间统计条不闪空。
  statsLoaded.value = false
}

// 拉某一页并追加/替换到对应加分对象的数组
async function fetchPage(mode, offset, { replace = false } = {}) {
  const st = pageState[mode]
  if (st.loading) return false
  st.loading = true
  try {
    const res = await axios.get(`${API}/scores`, { params: { source: mode, limit: PAGE_SIZE, offset } })
    const rows = (res.data && res.data.data) || []
    // 全量数据已经先到（跨页定位并发触发的 loadFullOf）：第一页响应后到时不能把全量结果覆盖成
    // 仅第一页，否则目标记录（在后面的页）会从数组里消失，跨页定位永远找不到行。
    if (replace && fullLoaded[mode]) return true
    const target = mode === 'group' ? groupScores : scores
    target.value = replace ? rows : target.value.concat(rows)
    st.offset = offset + rows.length
    st.hasMore = !!(res.data && res.data.hasMore)
    buildScoreRows()
    return true
  } catch (err) {
    console.error('[score] 加载失败:', err)
    useNotification().error('加载失败')
    return false
  } finally {
    st.loading = false
  }
}

// 滚到底时续下一页（DynamicTable 的 scroll-end 触发）
async function loadMore() {
  const mode = scoreMode.value
  const st = pageState[mode]
  if (st.loading || !st.hasMore) return
  await fetchPage(mode, st.offset)
}

// 今日记录：按日整拉一次（含个人与小组，前端按加分对象分流）
async function loadToday() {
  try {
    const res = await axios.get(`${API}/scores`, { params: { date: todayStart.value } })
    todayAll.value = (res.data && res.data.data) || []
  } catch (_) { // 今日卡片属次要信息，失败不清空也不打断主列表，但必须让用户看见（V12-24）
    useNotification().error('今日记录加载失败')
  }
}

// 把某个加分对象补成全量（列表分页只加载了第一页，统计/跨页定位需要完整数据）
// 在途单飞：同一 mode 并发调用共享同一个 Promise；失败后清掉单飞槽，允许下次重试。
function loadFullOf(mode) {
  if (fullLoaded[mode]) return Promise.resolve(true)
  if (fullInFlight[mode]) return fullInFlight[mode]
  const task = (async () => {
    try {
      const res = await axios.get(`${API}/scores`, { params: { source: mode } })
      const rows = (res.data && res.data.data) || []
      if (mode === 'group') groupScores.value = rows
      else scores.value = rows
      Object.assign(pageState[mode], { offset: rows.length, hasMore: false })
      fullLoaded[mode] = true
      buildScoreRows()
      return true
    } catch (err) {
      console.error('[score] 加载失败:', err)
      useNotification().error('加载失败')
      return false
    } finally {
      fullInFlight[mode] = null
    }
  })()
  fullInFlight[mode] = task
  return task
}
// 统计页聚合：单飞、按加分对象区分。loadFullOf 仍保留给导出/跨页定位，
// 但统计本身不再为此把整表拉到浏览器（那是那 6 条长任务的来源）。
function loadStats(force = false) {
  if (!force && statsLoaded.value) return Promise.resolve(true)
  if (statsInFlight) return statsInFlight
  const task = (async () => {
    try {
      const { data } = await axios.get(`${API}/scores/stats`, { params: { source: scoreMode.value } })
      statsData.value = { add: data.add || [], sub: data.sub || [], net: data.net || [] }
      statsLoaded.value = true
      return true
    } catch (err) {
      console.error('[score] 统计加载失败:', err)
      useNotification().error('统计加载失败')
      return false
    } finally {
      statsInFlight = null
    }
  })()
  statsInFlight = task
  return task
}

async function loadAll() {
  loading.value = true
  try {
    resetPaging()
    const mode = scoreMode.value
    const [stuRes] = await Promise.all([
      axios.get(`${API}/students`),
      fetchPage(mode, 0, { replace: true }),
      loadToday(),
    ])
    students.value = stuRes.data.data || []
    // 统计页签开着：重新拉服务端聚合（列表第一页不够算汇总）
    if (activeTab.value === 'stats') await loadStats(true)
    return true
  } catch (err) {
    console.error('[score] 加载失败:', err)
    useNotification().error('加载失败')
    return false
  } finally {
    loading.value = false
  }
}
async function refresh() {
  // 失败时 loadAll 已弹「加载失败」，这里不再重复提示，更不会误报「已刷新」
  if (await loadAll()) useNotification().success('已刷新 加分管理 数据')
}
// 切换加分对象：该对象还没加载过就先拿第一页（否则列表空着像没数据）；
// 统计页签开着时重拉服务端聚合，否则统计仍停在上一对象。
watch(scoreMode, async (mode) => {
  if (!pageState[mode].offset) await fetchPage(mode, 0, { replace: true })
  if (activeTab.value === 'stats') await loadStats(true)
})
// 切到「加分统计」才拉聚合：进页面只看列表的话，没必要为汇总读整表。
watch(activeTab, async (tab) => {
  if (tab === 'stats' && !statsLoaded.value) await loadStats()
})

// 异步 tab 子组件共享的 reactive 上下文：字段都是本组件的 ref / 函数，
// reactive 解包后子组件模板读写 ctx.xxx 等价于本组件 xxx.value。
// 数据加载 / focus / undo / 在途单飞全部留在父组件，这里只做透传。
const tabCtx = reactive({
  prefetch, loadAddScoreDialog, loadImportExcel, loadExportExcel,
  openAdd, openImportDialog, refresh, refreshStats, openExport, openStatsExport,
  refreshRecords, openRecordsExport,
  openEdit, askDelete, recordByKey, startEdit, saveCell, onDeleteRow,
  onSwapRows, onSwapColumns, loadMore, openEditRow,
  barWidth, barColor, valueColor, valueText,
  isGroup, loading, importDialogVisible,
  addPeopleLabel, subPeopleLabel, todayAddPeople, todayAddItems, todaySubPeople, todaySubItems,
  timelineNodes, timelineNodeTypes,
  statMode, statModeOptions, statRows, scoreFields, scoreRows, editingCell,
})
// 跨天：今日卡片的日期变了，要重拉今日那份（列表不受影响）
watch(todayStart, () => { void loadToday() })
async function refreshStats() {
  if (await loadStats(true)) useNotification().success('已刷新 加分统计 数据')
}
async function onImportData({ fields, rows, studentIds }, force = false) {
  importDialogVisible.value = false
  // 撤销规格随请求发，payload 由后端同事务用新建行生成（V10-K03-01）
  const spec = { key: 'score_records', type: 'rows_batch_insert', label: '批量导入加分记录', payload: {} }
  const payload = { fields, rows, studentIds, mode: scoreMode.value, force, _undoSpec: spec }
  try {
    const res = await axios.post(`${API}/scores/import`, payload)
    const notify = useNotification()
    if (res.data?.alreadyImported) {
      // 同一份表导过：不新建、不登记撤销（那会撤掉上次的数据），只给再导一次的出口。
      notify.show({
        type: 'info',
        message: `这份表已导入过 ${res.data.count} 条，未重复新建`,
        duration: 8000,
        action: { label: '仍然新建', onClick: () => onImportData({ fields, rows, studentIds }, true) },
      })
      return
    }
    notify.success(res.data.message || '导入成功')
    await loadAll()
    // 后端回传本次真正新建的行：一次导入只记一条撤销
    recordRowsBatchInsert('score_records', res.data?.created, res.data?.undoId)
  } catch (err) {
    reportError(err, { action: '导入加分记录' })
  }
}
// 表格空态里的「从表格批量导入」：预取导入弹窗 chunk 后打开
function openImportDialog() {
  prefetch(loadImportExcel)
  importDialogVisible.value = true
}
function openAdd() {
  editingRecord.value = null
  addDialogVisible.value = true
}
// 加分弹窗右上角（标题行右端）的「从表格批量导入」：先关掉单条新增，再打开同一个导入弹窗
function openBatchImportFromAdd() {
  addDialogVisible.value = false
  importMounted.value = true
  importDialogVisible.value = true
}
// 导出今日加分：无数据时直接提示，不弹导出选项弹窗
function openExport() {
  exportKind.value = 'today'
  if (exportRows.value.length === 0) return useNotification().info('暂无数据可导出')
  exportVisible.value = true
}
// 导出加分统计（当前统计范围）
function openStatsExport() {
  exportKind.value = 'stats'
  if (exportRows.value.length === 0) return useNotification().info('暂无加分统计可导出')
  exportVisible.value = true
}
// 刷新加分记录：与统计共用一次全量加载，提示文案按记录口径
async function refreshRecords() {
  if (await loadAll()) useNotification().success(`已刷新${isGroup.value ? '小组' : '个人'}加分记录`)
}
// 导出加分记录（当前加分对象的全部记录，列与导入模板一致）
async function openRecordsExport() {
  exportKind.value = 'records'
  // 列表分页只加载首屏（PAGE_SIZE=50），导出整表必须先补全量。
  // 补拉失败就别导出截断文件（V12-25）：loadFullOf 失败返回 false 并已提示。
  if (await loadFullOf(scoreMode.value) === false) return
  if (exportRows.value.length === 0) return useNotification().info('暂无加分记录可导出')
  exportVisible.value = true
}
// 记录行编辑：从原始记录中取完整对象交给弹窗
function openEditRow(row) {
  const rec = activeData.value.find(r => r.id === row.id)
  if (rec) openEdit(rec)
}
function recordByKey(key) {
  return recordMap.value[key]
}
// ==================== 加分记录表（DynamicTable）====================
// 由当前模式的记录构建行数据（含 _rowKey / id，供拖拽与删除）
function buildScoreRows() {
  const group = isGroup.value
  // 列顺序只在切换个人/小组时重置，保留用户拖拽后的顺序
  if (_colsMode !== scoreMode.value || scoreCols.value.length === 0) {
    scoreCols.value = group
      ? ['小组', '成员数', '类型', '项目', '分值', '加分时间', '原因']
      : ['姓名', '学号', '类型', '项目', '分值', '加分时间', '原因']
    _colsMode = scoreMode.value
  }
  scoreRows.value = allRecords.value.map(r => ({
    id: r.id,
    _rowKey: 'sr' + r.id,
    ...(group ? { 小组: r.group_name || '-', 成员数: r.成员数 ?? 0 } : { 姓名: r.姓名, 学号: r.学号 || '' }),
    类型: r.类型,
    项目: r.项目 || '',
    分值: r.分值,
    加分时间: r.加分时间 || '',
    原因: r.原因 || ''
  }))
}
// 双击单元格开始编辑
function startEdit(row, field) {
  editingCell.value = { rowKey: row._rowKey, field: field.name }
}
// 行内编辑完成：整条写回（后端更新），成功后重建行
async function saveCell(row) {
  const group = isGroup.value
  const orig = activeData.value.find(s => s.id === row.id)
  const payload = {
    类型: row.类型,
    项目: row.项目,
    分值: row.分值,
    加分时间: row.加分时间,
    原因: row.原因,
    ...(group ? { group_name: row.小组, 成员数: Number(row.成员数) || 0 } : { 姓名: row.姓名, 学号: row.学号 })
  }
  // 撤销记录等 PUT 成功后再登记（见下方 try 内）：
  // 提前登记时，一旦保存失败、界面被 buildScoreRows 回滚，撤销栈里就留下一条
  // 「点了撤销也看不出变化」的孤儿记录。
    try {
      // 撤销随 PUT 一起发（V9-I-13）：逐字段 cell_update 的 payload 写前已知，后端同事务登记带回 undoId。
      const specs = orig ? Object.keys(payload)
        .filter((f) => String(orig[f] ?? '') !== String(payload[f] ?? ''))
        .map((f) => ({ key: 'score_records', type: 'cell_update', label: `${f}：「${orig[f] ?? ''}」→「${payload[f] ?? ''}」`,
          payload: { table: 'score_records', rowId: row.id, field: f, oldValue: orig[f], newValue: payload[f] } })) : []
      const res = await axios.put(`${API}/scores/${row.id}`, { ...payload, ...(specs.length ? { _undoSpec: specs } : {}) })
      if (orig) {
        // 旧值来源仍是 activeData 的原始记录（必须在 Object.assign 之前取）
        for (const f of Object.keys(payload)) {
          const ov = orig[f], nv = payload[f]
          if (String(ov ?? '') !== String(nv ?? '')) {
            const idx = specs.findIndex((s) => s.payload.field === f)
            recordCellUndo('score_records', row.id, f, ov, nv, idx >= 0 ? (res.data?.undoIds?.[idx] ?? res.data?.undoId) : undefined)
          }
        }
        Object.assign(orig, payload)
      }
    editingCell.value = null
    useNotification().success('已保存')
    buildScoreRows()
  } catch (err) {
    reportError(err, { action: '保存' })
    buildScoreRows() // 失败回滚
  }
}
// 行拖拽排序（仅调整展示顺序）
function onSwapRows(from, to) {
  scoreRows.value.splice(to, 0, scoreRows.value.splice(from, 1)[0])
}
// 列拖拽排序
function onSwapColumns(from, to) {
  const moved = scoreCols.value.splice(from, 1)[0]
  scoreCols.value.splice(to, 0, moved)
}
function onDeleteRow(id) {
  const r = scoreRows.value.find(x => x.id === id)
  if (r) askDelete(r)
}
function openEdit(item) {
  editingRecord.value = item
  addDialogVisible.value = true
}
async function submitAdd(payload) {
  try {
    const res = await axios.post(`${API}/scores`, payload)
    addDialogVisible.value = false
    if (payload.source === 'group') {
      useNotification().success(`已给「${payload.group_name}」添加${payload.类型 === '扣分' ? '扣分' : '加分'}`)
    } else {
      useNotification().success('已保存加分')
    }
    await loadAll()
    // 记录撤销：新增后取回完整记录，撤销即删除该行
    const added = activeData.value.find(s => s.id === res.data.id)
    if (added) recordRowInsert('score_records', added)
  } catch (err) {
    reportError(err, { action: '保存' })
  }
}
async function updateScore(payload) {
  const { id, ...fields } = payload
  try {
    const oldRow = activeData.value.find(s => s.id === id)
    // 撤销随 PUT 一起发（V9-I-13）：整行 row_update，后端同事务登记带回 undoId。
    const spec = oldRow ? { key: 'score_records', type: 'row_update', label: oldRow.姓名 || oldRow.小组 || '', payload: { table: 'score_records', rowId: id, oldRow, newRow: { ...oldRow, ...fields, id } } } : null
    const res = await axios.put(`${API}/scores/${id}`, { ...fields, ...(spec ? { _undoSpec: spec } : {}) })
    addDialogVisible.value = false
    useNotification().success('已保存')
    await loadAll()
    const newRow = activeData.value.find(s => s.id === id)
    if (oldRow && newRow) recordRowUpdate('score_records', oldRow, newRow, '', res.data && res.data.undoId)
  } catch (err) {
    reportError(err, { action: '保存' })
  }
}
function askDelete(item) {
  // 统计表行用「小组」字段，records 用 group_name：两种来源都要兼容，避免文案退化成「该小组」
  const groupName = item.group_name || item.小组
  const name = isGroup.value ? (groupName || '该小组') : (item.姓名 || '该记录')
  confirm.value = {
    visible: true,
    message: `确定删除「${name}」的这条${item.类型 || ''}记录吗？`,
    ok: () => deleteScore(item.id)
  }
}
async function deleteScore(id) {
  try {
    const row = activeData.value.find(s => s.id === id)
    const spec = row ? { key: 'score_records', type: 'row_delete', label: row.姓名 || row.小组 || '', payload: { table: 'score_records', row } } : null
    const res = await axios.delete(`${API}/scores/${id}`, { data: spec ? { _undoSpec: spec } : {} })
    confirm.value.visible = false
    useNotification().success('已删除')
    await loadAll()
    // 记录撤销：删除前保存完整记录，撤销即恢复该行
    if (row) recordRowDelete('score_records', row, res.data && res.data.undoId)
  } catch (err) {
    reportError(err, { action: '删除' })
  }
}
function barWidth(row) {
  return Math.round((Math.abs(row.value) / row._max) * 100)
}
function barColor(row) {
  if (statMode.value === 'net') return row.value >= 0 ? 'bg-success' : 'bg-danger'
  return statMode.value === 'sub' ? 'bg-danger' : 'bg-success'
}
function valueColor(row) {
  if (statMode.value === 'net') return row.value >= 0 ? 'text-success' : 'text-danger'
  return statMode.value === 'sub' ? 'text-danger' : 'text-success'
}
function valueText(row) {
  const sign = row.value > 0 ? '+' : (row.value < 0 ? '-' : '')
  return `${sign}${row.value} 分`
}
</script>
