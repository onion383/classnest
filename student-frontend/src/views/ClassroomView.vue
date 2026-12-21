<template>
  <div class="min-w-0">
    <div class="w-full bg-surface shadow-md rounded-xl mb-6 px-5 py-3 border border-border min-h-[4.5rem] flex items-center">
      <h1 class="text-2xl font-bold text-text flex items-center gap-2"><IconGlyph name="students" /> 学生管理</h1>
    </div>

    <!-- 学生信息 / 班干部管理 Tab 切换 -->
    <Tabs :tabs="tabsList" v-model="activeTab" class="mb-4" @hover="onTabHover" />

    <!-- 班干部管理：v-show 保活，来回切 tab 不卸载 →
         不再重新挂载、不重复拉接口，也不闪「还没有任何职务」空态，选中/折叠/滚动状态保留。
         （Vapor 下 KeepAlive 包 v-if 异步组件会编译崩溃，故用 v-show） -->
    <CadreManage v-show="activeTab === 'cadres'" ref="cadreRef" />

    <!-- 学生信息：v-show 与班干部分支共存、互不卸载（切回不重建表格） -->
    <div v-show="activeTab !== 'cadres'">
    <!-- 工具栏按钮 -->
    <div class="mb-4 flex flex-wrap items-center gap-3 opbar">
      <button @click="openAddDialog" @mouseenter="prefetch(loadAddStudentDialog)" class="bg-primary hover:bg-primary-hover text-text-inverse px-5 py-2 rounded transition-theme">
        ＋ 添加学生
      </button>
      <button @click="searchPanelOpen = !searchPanelOpen" class="btn-search px-4 py-2 rounded flex items-center gap-1.5" title="搜索">
        <IconGlyph name="search" :size="14" tint="current" /> 搜索
      </button>
      <button @click="refreshStudents" class="bg-text-muted hover:bg-text-secondary text-text-inverse px-4 py-2 rounded flex items-center gap-1 btn-refresh transition-theme" title="刷新表格">
        <IconGlyph name="refresh" :size="14" tint="current" /> 刷新
      </button>
      <button @click="importDialogVisible = true" @mouseenter="prefetch(loadImportExcel)" class="bg-warning hover:bg-warning-hover text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 transition-theme">
        <IconGlyph name="download" :size="14" tint="current" /> 从表格批量导入
      </button>
      <button
        @click="openExport"
        @mouseenter="prefetch(loadExportExcel)"
        class="bg-warning hover:bg-warning-hover text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 transition-theme"
      >
        <IconGlyph name="download" :size="14" tint="current" /> 导出 Excel
      </button>
      <!-- 临时学生：值日/座位/分组里直接填名字自动建的档，从这里统一转正 -->
      <button @click="provisionalOpen = true" class="btn-search px-4 py-2 rounded flex items-center gap-1.5" title="管理临时学生">
        <IconGlyph name="students" :size="14" tint="current" /> 临时学生
      </button>
      <!-- 低频/危险操作收进「更多」：批量删除、去除重复数据 -->
      <MoreMenu :items="moreItems" @select="onMoreSelect" @hover="onMoreHover" />
    </div>

    <SearchBar
      :fields="searchableFields"
      :visible="searchPanelOpen"
      :searchField="searchField"
      :keyword="searchKeyword"
      @update:keyword="searchKeyword = $event"
      @update:searchField="onPickSearchField"
      @close="onCloseSearch"
    />

    <ConfirmDialog
      v-if="dialogMounted"
      :visible="dialog.visible"
      :message="dialog.message"
      :type="dialog.type"
      :showCancel="dialog.showCancel"
      :extraText="dialog.extraText"
      v-model:columnName="columnForm.name"
      v-model:columnType="columnForm.dataType"
      :errorMsg="columnForm.error"
      @confirm="onDialogConfirm"
      @cancel="onDialogCancel"
      @extra="onDialogExtra"
    />

    <ContextMenu
      v-if="contextMenuMounted"
      :visible="contextMenu.visible"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :items="contextMenu.items"
      @close="hideContextMenu"
    />

    <!-- 临时学生转正：转完刷新名单（转正后他们才出现在这张表里） -->
    <ProvisionalStudentsDialog v-model:visible="provisionalOpen" :focus-id="provisionalFocusId" @converted="refreshStudents" @deleted="refreshStudents" />

    <DynamicTable
      ref="dynamicTable"
      :fields="visibleFields"
      :rows="displayRows"
      :displayIndexes="displayIndexes"
      :newRow="newRow"
      show-row-number
      :protectedColumns="PROTECTED_COLUMNS"
      :max-height="500"
      emptyLabel="学生"
      empty-import-text="从表格批量导入"
      :load-error="loadError"
      error-text="学生名单加载失败"
      @retry="fetchStudents"
      @scroll-end="loadMore"
      :sortField="sortField"
      :sortOrder="sortOrder"
      :editingCell="editingCell"
      :search-active="searchActive"
      :search-no-result="searchNoResult"
      @clear-search="onClearSearch"
      @contextmenu="openContextMenu"
      @search="onOpenStructuralSearch"
      @toggleSort="toggleSort"
      @saveNewRow="saveNewRow"
      @cancelNewRow="cancelNewRow"
      @startEdit="startEditCell"
      @saveCell="saveCell"
      @moveRow="moveRow"
      @deleteRow="deleteStudent"
      @addNewRowAtBottom="addNewRowAtBottom"
      @updateNewRow="onUpdateNewRow"
      @swapRows="onSwapRows"
      @swapColumns="onSwapColumns"
      @selectionChange="onSelectionChange"
      @moveSelectedRows="onMoveSelectedRows"
      @edit-row="openEditDialog"
      @empty-import="openImportDialog"
    />

    <ExportExcel
      v-if="exportMounted"
      :is-visible="exportDialogVisible"
      @update:is-visible="exportDialogVisible = $event"
      :rows="students"
      :fields="visibleFields"
      :selectedRowKeys="selectedRowKeys"
      :tableElement="tableElement"
      defaultFilename="学生信息"
      @export-finish="onExportFinish"
    />
    <ImportExcel
      v-if="importMounted"
      :visible="importDialogVisible"
      :existingFields="visibleFields"
      :requiredFields="['姓名']"
      :templateColumns="allBusinessFields"
      :templateName="'学生信息标准导入表'"
      @import-data="onImportData"
      @cancel="importDialogVisible = false"
    />
    <DeduplicateDialog
      v-if="dedupeMounted"
      :visible="dedupeDialogVisible"
      :rows="students"
      :fields="allBusinessFields"
      @delete-rows="onDeleteDuplicates"
      @cancel="dedupeDialogVisible = false"
    />
    <AddStudentDialog
      v-if="addMounted"
      :visible="addDialogVisible"
      :fields="visibleFields"
      :required-field="'姓名'"
      :title="editingRow ? '编辑学生' : '新建学生'"
      :initial-values="addInitialValues"
      @confirm="onSubmitStudent"
      @import="openBatchImportFromAdd"
      @cancel="addDialogVisible = false"
    />
    </div>
   </div>
</template>

<script setup vapor>
import { prefetch } from '../utils/dialogPrefetch.js'
import { reportError } from '../utils/reportError.js'
import { ref, computed, watch, onMounted, onActivated, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import axios from 'axios'
import SearchBar from '../components/base/SearchBar.vue'
import MoreMenu from '../components/base/MoreMenu.vue'
import ProvisionalStudentsDialog from '../components/dialogs/ProvisionalStudentsDialog.vue'
import DynamicTable from '../components/tables/DynamicTable/DynamicTable.vue'
import Tabs from '../components/base/Tabs.vue'
import { useTableCRUD } from '../composables/useTableCRUD.js'
import { useUndoShortcut, recordRowDelete, recordRowInsert, recordRowUpdate } from '../composables/useUndo.js'
import { undoById } from '../api/undo'
import { studentDeleteMessage } from '../utils/studentDeleteMessage.js'
import { useNotification } from '../composables/useNotification.js'
import { applyRouteRowFocus, createRowFocusHost } from '../composables/useRowFocus.js'
import { provisionalIntent } from '../utils/todoNavigation.js'

// 学生信息 / 班干部管理 Tab
const tabsList = [
  { value: 'students', label: '学生信息' },
  { value: 'cadres', label: '班干部管理' }
]
const activeTab = ref('students')
// 班干部子组件的实例（撤销/重做后要让它重拉职务树）
const cadreRef = ref(null)

// 弹窗类组件懒加载：打开时才加载对应 chunk
const ConfirmDialog = defineAsyncComponent(() => import('../components/base/ConfirmDialog.vue'))
const ContextMenu = defineAsyncComponent(() => import('../components/base/ContextMenu.vue'))
const loadExportExcel = () => import('../components/import-export/ExportExcel/ExportExcel.vue')
const ExportExcel = defineAsyncComponent(loadExportExcel)
const loadImportExcel = () => import('../components/import-export/ImportExcel.vue')
const ImportExcel = defineAsyncComponent(loadImportExcel)
const loadDeduplicateDialog = () => import('../components/dialogs/DeduplicateDialog.vue')
const DeduplicateDialog = defineAsyncComponent(loadDeduplicateDialog)
const loadAddStudentDialog = () => import('../components/dialogs/AddStudentDialog.vue')
const AddStudentDialog = defineAsyncComponent(loadAddStudentDialog)

// 班干部管理：切到该 Tab 时才下载其代码 chunk 并实例化（v-if 控制挂载）
const loadCadreManage = () => import('../components/CadreManage.vue')
const CadreManage = defineAsyncComponent(loadCadreManage)
// 悬停「班干部管理」标签即预取 chunk，首次切换不再等下载
function onTabHover(value) {
  if (value === 'cadres') prefetch(loadCadreManage)
}

const exportDialogVisible = ref(false)
const addDialogVisible = ref(false)

// 懒加载弹窗保活：首次打开后保持挂载，关闭只降 visible，
// 让组件内部 <Transition> 能播放关闭的缩小淡出动画（懒加载不砍动画）
const exportMounted = ref(false)
const importMounted = ref(false)
const dedupeMounted = ref(false)
const dialogMounted = ref(false)
const contextMenuMounted = ref(false)
const addMounted = ref(false)
// 临时学生弹窗：不常开，用 v-model 控制显隐，内部自己拉列表（打开即刷新）
const provisionalOpen = ref(false)
// 跨页定位到临时学生时的目标行 id（弹窗内滚动 + 高亮）
const provisionalFocusId = ref(null)
watch(provisionalOpen, (v) => { if (!v) provisionalFocusId.value = null })
// 临时学生查询单飞：正式名单没有目标 id 时再查，避免重复请求
let provisionalLookup = null
function lookupProvisionalStudent() {
  if (!provisionalLookup) {
    provisionalLookup = axios.get(`${API_BASE}/students/provisional`)
      .then(res => (res.data && res.data.data) || [])
      .finally(() => { provisionalLookup = null })
  }
  return provisionalLookup
}

const API_BASE = '/api'
// 内置列全保护：与后端 students 路由的 protectedColumns 同口径。电话两列被请假弹窗带出，
// 其余被导出固定列使用；删/改会让那些功能读不到值。只留自定义列给用户增删。
const PROTECTED_COLUMNS = ['学号', '年级', '班级', '姓名', '年龄', '家长联系电话', '学生联系电话', '备注']
const DEFAULT_FIELDS = [
  { name: 'id', type: '整数' },
  { name: 'position', type: '整数' },
  { name: '学号', type: '文字' },
  { name: '年级', type: '文字' },
  { name: '班级', type: '文字' },
  { name: '姓名', type: '文字' },
  { name: '年龄', type: '整数' },
  { name: '家长联系电话', type: '文字' },
  { name: '学生联系电话', type: '文字' },
  { name: '备注', type: '文字' }
]

const dynamicTable = ref(null)

const table = useTableCRUD(`${API_BASE}/students`, DEFAULT_FIELDS, {
  requiredField: '姓名',
  protectedColumns: PROTECTED_COLUMNS,
  enableRenameColumn: true,
  undoTableKey: 'students',
  // 只取正式学生：临时学生（在值日/座位/分组里直接填名字自动建档的）不进这张名单，
  // 否则看不出谁是临时、也会被算进人数和导出。它们走工具栏「临时学生」入口统一转正。
  query: { formal: 1 },
  // 首屏只拉第一页，滚到底再续（5-5）；导出/去重/跨页定位前由页面补拉全量。
  paging: { pageSize: 50 }
})

// 跨页定位：标题栏全局搜索点「学生」结果跳转 /students?focus=<id> 时，
// 先切回「学生信息」页签，再滚动到目标行并高亮闪动
const route = useRoute()
const router = useRouter()
// 行定位宿主：显式传路由对象（身份稳定供 useRowFocus 记签名；不再经实例代理）
const rowFocusHost = createRowFocusHost(route, router)
// 班干部结果（focus=cadre:<职务id>）：这里只切页签，定位交给 CadreManage 自己做。
// 不能在这里调 applyRouteRowFocus —— 它解析成功后会 router.replace 清掉 query，
// 而 CadreManage 是 v-if 懒加载、切页签后才挂载，清早了它就永远收不到 focus。
const applyFocus = async () => {
  const focusKey = String(route.query.focus || '')
  if (focusKey.startsWith('cadre:')) {
    activeTab.value = 'cadres'
    return
  }
  // 没有定位目标时别补量，否则每次进页面都把分页拉成全表，白做。
  if (!focusKey) return
  // 先切回「学生信息」页签再补量：补量耗时或失败都不能把页签切换挡住。
  activeTab.value = 'students'
  // 跨页定位时清掉页内搜索关键字，避免旧筛选把目标行挡在表格外
  clearSearchKeyword()
  // 目标行可能不在第一页：先补成全量再定位，否则 useRowFocus 重试到上限也找不到 DOM 行。
  await ensureFullRows()
  const formalHit = students.value.some((s) => String(s.id) === focusKey)
  if (!formalHit && /^\d+$/.test(focusKey)) {
    // 正式名单只显示 is_provisional=0 的学生；临时学生在「临时学生」弹窗里管理。
    // 搜到临时学生时打开弹窗并定位该行，避免落在学生表里找不到行。
    try {
      const list = await lookupProvisionalStudent()
      const hit = list.find((s) => String(s.id) === focusKey)
      if (hit) {
        if (route.query.focus) router.replace({ path: route.path })
        provisionalFocusId.value = hit.id
        provisionalOpen.value = true
        return
      }
    } catch (_) { /* best-effort: 临时学生查询失败，仍走常规定位（按找不到行处理） */ }
  }
  applyRouteRowFocus(rowFocusHost, {
    parse: (key) => { activeTab.value = 'students'; return key },
    // 限定在学生表格根节点内查找：班干部树也有数字 data-row-id（id 空间与学生重叠），
    // 用 document 查会命中隐藏在 DOM 里的班干部行，导致学生定位滚动/高亮失效。
    container: () => (dynamicTable.value && dynamicTable.value.rootEl) || document,
  })
}
onMounted(applyFocus)
onActivated(applyFocus)
watch(() => route.query.focus, applyFocus)
// 标题栏通知中心「临时学生提醒 → 去处理」：跳过来就直接开弹窗。
// 本页被 KeepAlive 缓存，复用实例时 onMounted 不会重跑，所以必须 watch query。
watch(() => route.query.provisional, (v) => {
  if (v === '1') provisionalOpen.value = true
}, { immediate: true })
// 同路由重复点「去处理」时 query 不变、上面的 watch 不触发；意图序号每次递增补上这一路。
watch(provisionalIntent, () => { provisionalOpen.value = true })

// 为了兼容原有模板，创建别名
const students = table.rows
const {
  newRow, editingCell, contextMenu, dialog, columnForm, loadError,
  sortField, sortOrder, searchField, searchKeyword,
  selectedCount, selectedRowKeys,
  importDialogVisible, dedupeDialogVisible,
  displayRows, displayIndexes, visibleFields, allBusinessFields,
  searchNoResult,
  fetchRows, loadMore, ensureFullRows, applyUndoChange, showAlert, showConfirm, onDialogConfirm, onDialogCancel, onDialogExtra,
  startEditCell, saveCell,
  addNewRowAtBottom, cancelNewRow, saveNewRow,
  moveRow,
  toggleSort, openSearch, closeSearch, clearSearchKeyword, openContextMenu, hideContextMenu,
  onUpdateNewRow, onBatchDelete,
  onMoveSelectedRows, onSwapRows, onSwapColumns,
  onSelectionChange, onImportData, onDeleteDuplicates
} = table

// 工具栏「更多」：两个低频/危险操作收进下拉。
// 批量删除沿用原来的禁用口径（没勾选就不给点）；去重弹窗的 chunk 预取从按钮
// @mouseenter 挪到菜单项 hover，别因为按钮换了位置就丢掉预热。
const moreItems = computed(() => [
  {
    key: 'batchDelete',
    label: `批量删除 (${selectedCount.value})`,
    icon: 'trash',
    danger: true,
    disabled: selectedCount.value === 0,
    hint: selectedCount.value === 0 ? '请先在表格中勾选学生' : ''
  },
  { key: 'dedupe', label: '去除重复数据', icon: 'search', danger: true }
])
async function onMoreSelect(key) {
  if (key === 'batchDelete') onBatchDelete()
  else if (key === 'dedupe') {
    // 去重要看全表，不能只扫第一页；补齐失败就别开弹窗让用户对着半张表操作
    if (await ensureFullRows()) dedupeDialogVisible.value = true
  }
}
function onMoreHover(key) {
  if (key === 'dedupe') prefetch(loadDeduplicateDialog)
}

// 弹窗首次打开时置 mounted=true（保活），此后保持挂载，关闭仅降 visible 以播放退出动画
watch(() => exportDialogVisible.value, v => { if (v) exportMounted.value = true })
watch(() => importDialogVisible.value, v => { if (v) importMounted.value = true })
watch(() => dedupeDialogVisible.value, v => { if (v) dedupeMounted.value = true })
watch(() => addDialogVisible.value, v => { if (v) addMounted.value = true })
watch(() => dialog.value.visible, v => { if (v) dialogMounted.value = true })
watch(() => contextMenu.value.visible, v => { if (v) contextMenuMounted.value = true })

const fetchStudents = fetchRows
const { success: notifySuccess, error: notifyError, undoable: notifyUndo } = useNotification()

// 搜索面板显隐（点工具「搜索」按钮弹出；表头🔍 触发的列搜索也用同一面板）
const searchPanelOpen = ref(false)
// 面板「取消」：关闭面板并清空搜索条件
const onCloseSearch = () => {
  searchPanelOpen.value = false
  closeSearch()
}
// 面板「下拉选列」/表头🔍 触发：切换搜索列并弹出面板
const onPickSearchField = name => {
  searchPanelOpen.value = true
  openSearch(name)
}
const onOpenStructuralSearch = onPickSearchField

// 表格空态里的「清除搜索」：清掉关键字、恢复全表。
// 保留搜索列的选择（不清 searchField），用户可以直接换个词再搜，不用重新选列。
const onClearSearch = () => {
  clearSearchKeyword()
}

// 工具栏搜索下拉的可选列：剔除 id / position 等结构性字段，仅保留业务字段
const searchableFields = computed(() =>
  visibleFields.value.filter(f => !['id', 'position'].includes(f.name))
)
// 搜索过滤进行中：表格行进入/离开采用上下级联动画。
// 用「已选搜索列」判断而非关键字非空：清空关键字/恢复全表时同样保持级联，避免回退成水平滑动
const searchActive = computed(() => !!searchField.value)

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y：撤销、重做「当前 Tab」的数据。
// key 必须跟着 Tab 走：班干部 Tab 用「班干部」，否则在这一页按 Ctrl+Z 会撤到学生表的记录上。
// 两边的撤销记录各自独立分组，互不影响。
function afterUndoRedo(action, label, change) {
  if (activeTab.value === 'cadres') {
    if (cadreRef.value) cadreRef.value.reload()
  } else if (!applyUndoChange(change)) {
    fetchRows()
  }
  notifySuccess(label ? `已${action}：${label}` : `已${action}`)
}
useUndoShortcut(() => (activeTab.value === 'cadres' ? '班干部' : 'students'), {
  domains: ['students', 'cadres'],
  onDataChanged: () => {
    if (activeTab.value === 'cadres') { if (cadreRef.value) cadreRef.value.reload() }
    else fetchRows()
  },
  onAfterUndo: (label, change) => afterUndoRedo('撤销', label, change),
  onAfterRedo: (label, change) => afterUndoRedo('重做', label, change)
})

async function refreshStudents() {
  // fetchRows 失败时不再抛错，而是返回 false：不按返回值判断就会「刷新失败也提示成功」
  const ok = await fetchStudents()
  if (ok) notifySuccess('已刷新学生数据')
  else notifyError('刷新失败，请稍后重试')
}

// 弹窗处于编辑模式时持有的那一行；null = 新增模式。
// 弹窗共用一套表单，差异全在这里：预填该行、标题改「修改学生」、提交走 PUT /:id。
const editingRow = ref(null)
const addInitialValues = computed(() => (editingRow.value ? { ...editingRow.value } : {}))

function openAddDialog() {
  // 打开弹窗前，若存在未保存的内联新行先取消，避免两套新增状态并存
  if (newRow.value) newRow.value = null
  editingRow.value = null
  addDialogVisible.value = true
}

// 添加学生弹窗右上角（标题行右端）的「从表格批量导入」：先关掉单条新增，再打开同一个导入弹窗
function openBatchImportFromAdd() {
  addDialogVisible.value = false
  importMounted.value = true
  importDialogVisible.value = true
}

// 操作列「修改」：打开同一个弹窗，只是预填 + 走更新分支
function openEditDialog(row) {
  if (newRow.value) newRow.value = null
  editingRow.value = row
  addDialogVisible.value = true
}

async function onSubmitStudent(data) {
  const isEdit = !!editingRow.value
  try {
    if (isEdit) {
      // 弹窗整行提交不走共享 CRUD 的 saveCell，撤销要在这里按完整行登记（Q2-07）。
      // oldRow/newRow 都取完整行：row_update 的 undo 按列回写，学生改名还要反向级联关联表里只存姓名的引用。
      const oldRow = { ...editingRow.value }
      // 撤销随 PUT 一起发（V9-I-13）：后端在同一事务里写数据 + 登记，响应带 undoId 时不再二次 POST。
      // newRow 用提交数据预构造，供登记时拿到完整新行；刷新后仍以 rowSnapshotById 取真实行做本地快照。
      const specRow = { ...oldRow, ...data, id: oldRow.id }
      const undoSpec = {
        key: 'students', type: 'row_update',
        label: specRow['姓名'] || `#${oldRow.id}`,
        payload: { table: 'students', rowId: oldRow.id, oldRow, newRow: specRow },
      }
      const res = await axios.put(`${API_BASE}/students/${oldRow.id}`, { ...data, _undoSpec: undoSpec })
      addDialogVisible.value = false
      await fetchStudents()
      recordRowUpdate('students', oldRow, table.rowSnapshotById(oldRow.id, { ...oldRow, ...data }), '', res.data && res.data.undoId)
      notifySuccess('已保存修改')
    } else {
      const res = await axios.post(`${API_BASE}/students`, data)
      addDialogVisible.value = false
      await fetchStudents()
      // POST 只回 id，redo 要靠完整行重建；共享层按 id 从刚刷新的全表快照里取。
      recordRowInsert('students', table.rowSnapshotById(res.data.id, data))
      notifySuccess('已添加学生')
    }
  } catch (err) {
    reportError(err, { action: isEdit ? '保存' : '添加' })
  }
}

// 表格空态里的「从表格批量导入」：先预取导入弹窗 chunk，再打开。
// 空表是首次使用最常见的入口，用户不必回工具栏再找一遍「从表格批量导入」。
function openImportDialog() {
  prefetch(loadImportExcel)
  importDialogVisible.value = true
}

const tableElement = computed(() => {
  return dynamicTable.value?.rootEl || null
})

async function deleteStudent(id) {
  if (selectedCount.value > 1) {
    onBatchDelete()
    return
  }
  // 删前先问后端：该生被哪些记录引用（请假/加分/座位/值日），据结果决定提示与处理方式
  let rel = { leave: 0, score: 0, seat: 0, duty: 0, total: 0 }
  try {
    const res = await axios.get(`${API_BASE}/students/${id}/relations`)
    rel = res.data || rel
  } catch (err) {
    // 预览失败 ≠ 无关联：不能拿全零默认值走直删分支，否则网络抖动时会跳过级联确认（F06-03）
    const msg = (err && err.response && err.response.data && err.response.data.error) || (err && err.message)
    notifyError(msg ? '关联信息读取失败：' + msg : '关联信息暂时无法读取，请稍后重试')
    return
  }

  const finish = async () => {
    await fetchStudents()
    selectedCount.value = 0
    selectedRowKeys.value = []
  }

  if (!rel.total) {
    // 无关联记录的学生：直接删 + 撤销条，不弹二次确认。删除可撤销（recordRowDelete 存整行，
    // 撤销走后端真恢复），比弹窗更顺；弹窗还会正好挡住用户要确认的那一行。
    // 有关联的那种情况（下面那段）仍然保留弹窗 —— 级联删除要讲清影响，撤销成本也高。
    const row = students.value.find(s => s.id === id)
    try {
      // 先开行动画窗：必须在数据变化之前，否则那一行已经从列表里消失、离场动画播不出来
      dynamicTable.value?.beginRowsAnimWindow()
      // 撤销随 DELETE 一起发（V9-I-13）：后端同事务删数据 + 登记，响应带 undoId 时不再二次 POST。
      const spec = row ? { key: 'students', type: 'row_delete', label: row['姓名'] || `#${id}`, payload: { table: 'students', row } } : null
      const res = await axios.delete(`${API_BASE}/students/${id}`, { data: spec ? { _undoSpec: spec } : {} })
      await finish()
      // 删完再登记撤销；拿到 id 后走 undoById，不依赖 performUndo 的「当前激活表」
      const undoId = row ? await recordRowDelete('students', row, res.data && res.data.undoId) : null
      if (undoId) {
        notifyUndo(`已删除学生「${row['姓名']}」`, async () => {
          dynamicTable.value?.beginRowsAnimWindow() // 恢复也是行数变化，同样给行出入动画
          await undoById(undoId)
          await finish()
        })
      } else {
        notifySuccess('已删除学生')
      }
    } catch (err) {
      showAlert(err.response?.data?.error || '删除失败')
    }
    return
  }

  const student = students.value.find(s => s.id === id)
  // 与临时学生弹窗共用同一份文案：逐行列影响 + 两个撤销途径
  const msg = studentDeleteMessage(student?.['姓名'], rel)

  showConfirm(msg, async () => {
    try {
      dynamicTable.value?.beginRowsAnimWindow() // 级联删除同样要行离场动画
      const res = await axios.post(`${API_BASE}/students/${id}/delete-with-relations`, {
        relations: { leave: true, score: true, seat: true, duty: true, group: true, cadre: true }
      })
      await finish()
      // 级联删除的撤销登记已由后端在业务事务内完成（Q2-01）：response 带 undoId。
      // 前端不再发第二次 POST /api/undo —— 那道窗口崩溃会留下「七处已删、无栈可撤」。
      const removed = res.data?.removed
      const undoId = res.data?.undoId
      const name = removed?.student?.['姓名'] || '该学生'
      if (undoId) {
        notifyUndo(`已删除学生「${name}」及关联记录`, async () => {
          dynamicTable.value?.beginRowsAnimWindow()
          await undoById(undoId)
          await finish()
        })
      } else {
        notifySuccess('已删除学生及关联记录')
      }
    } catch (err) {
      showAlert(err.response?.data?.error || '删除失败')
    }
  })
}

function onExportFinish() {
  // 保持与原有事件兼容
}

// 导出学生信息：无数据时直接提示，不弹导出选项弹窗
async function openExport() {
  if (students.value.length === 0) return useNotification().info('暂无学生数据可导出')
  // 导出要全表：第一页有数据不代表只有这些，补完再开弹窗（弹窗 :rows 绑定 students）
  if (await ensureFullRows()) exportDialogVisible.value = true
}
</script>

<style scoped>
/* 可根据需要添加样式 */
</style>
