import { reportError } from '../utils/reportError.js'
import { ref, computed, reactive, watch, onMounted } from 'vue'
import { useDisposables } from '../utils/disposables.js'
import axios from 'axios'
import { recordUndo as recordUndoSpec, rowSnapshot } from '../utils/undoRecorder.js'
import {
  recordRowInsert, recordRowDelete, recordRowReorder,
  recordRowsBatchInsert, recordRowsBatchDelete,
} from './useUndo.js'
import { useNotification } from './useNotification'
import { createRowReuseCache } from '../utils/rowReuse.js'
import { filterRowsByKeyword, isSearchNoResult } from '../utils/tableSearch.js'
import { zhCollator } from '../utils/collator.js'
import { createLatest } from '../utils/latestOnly.js'
import { moveRowByAnchor, moveRowsByAnchor } from '../utils/rowReorder.js'
import { readRenameOutcome } from '../utils/renameOutcome.js'
import { buildListParams as buildPagingParams, nextPageState } from '../utils/tablePaging.js'

export function useTableCRUD(apiBase, defaultFields, options = {}) {
  const { error: notifyError, success: notifySuccess, warning: notifyWarning } = useNotification()
  const {
    requiredField = null,
    protectedColumns = [],
    enableRenameColumn = false,
    customValidate = null,
    undoTableKey = null,
    // 附加查询参数（对象，或返回对象的函数——参数依赖响应式状态时用函数）。
    // 学生管理用它传 { formal: 1 } 只取正式学生，其它使用方不传即保持全量。
    query = null,
    // 首屏分页（opt-in）：只学生管理页传。首屏 GET 带 limit=PAGE_SIZE，
    // 滚到底再逐页追加。需要全量的动作（导出/去重/跨页定位/改名级联等）走 ensureFullRows()。
    // 不传的调用方（如缴费页）行为完全不变：一次拉全表。
    paging = null
  } = options

  // ==================== 状态 ====================
  const PAGE_SIZE = paging?.pageSize || 50
  // 分页游标：offset 已加载行数（分页响应体带 total，前端据此算 hasMore）。
  // fullLoaded 表示 rows 已被补成全量（此时 hasMore 恒 false）。
  const pageState = reactive({ offset: 0, total: 0, hasMore: false, loading: false })
  const fullLoaded = ref(!paging)
  const fullInFlight = { current: null }
  const rows = ref([])
  // 加载失败标志：原来只在「表里还没有任何行」时弹一次 alert，关掉之后表格就显示
  // 「还没有 XX 数据」——用户分不清是自己没数据还是加载挂了。交给表格组件显示告警 + 重试。
  const loadError = ref(false)
  const fields = ref([...defaultFields])
  // 撤销专用：最近一次加载的全表快照，作为单元格"旧值"来源
  const rowsSnapshot = ref([])
  // 全量刷新时按行内容复用行对象：内容没变的行沿用旧引用，
  // 让 Vue 只重渲染真正变化的行（普通表格无 cells 字段，比对退化到浅比较字段）
  const reuseRows = createRowReuseCache()
  // 「只认最后一次」的守卫：连续刷新时，先发的请求后回来会把整表覆盖成旧数据
  const fetchGuard = createLatest()
  // 供页面级弹窗（Q2-07）复用：新增/编辑成功后按 id 从全表快照取完整行再登记 inverse。
  // 抽成共享方法是因为两个页面各有自研弹窗提交，各写一份必然漏列。
  const rowSnapshotById = (id, fallback) => rowSnapshot(rows.value, id, fallback)
  const newRow = ref(null)
  const editingCell = ref(null)
  const contextMenu = ref({ visible: false, x: 0, y: 0, items: [] })
  const dialog = ref({ visible: false, message: '', type: 'alert', showCancel: false })
  const columnForm = ref({ name: '', dataType: '文字', after: '', error: '' })
  const renameOldName = ref('')
  const sortField = ref('')
  const sortOrder = ref('asc')
  const searchField = ref(null)
  const searchKeyword = ref('')
  // 防抖后的搜索词：避免每敲一个键就触发全表 filter+sort+重建数组造成卡顿
  const searchKeywordDebounced = ref('')
  // 搜索防抖 + 文档级点击监听都登记进 disposables：这个 composable 在组件 setup 里调用，
  // 作用域结束（卸载）时统一释放，不用再手写 onBeforeUnmount 清单。
  const d = useDisposables()
  const scheduleSearch = d.defer()
  watch(searchKeyword, (v) => {
    if (v === '') { scheduleSearch.cancel(); searchKeywordDebounced.value = ''; return }
    // 分页模式：搜索只加载了第一页会漏人。先把全量补齐（非分页调用方此处是 no-op）。
    if (paging) void ensureFullRows()
    scheduleSearch(() => { searchKeywordDebounced.value = v }, 150)
  })
  const dialogCallback = ref(null)
  const selectedCount = ref(0)
  const clipboard = ref(null)
  const selectedRowKeys = ref([])
  const importDialogVisible = ref(false)
  const dedupeDialogVisible = ref(false)

  // ==================== Computed ====================
  // 性能探针：displayRows 的求值包含「过滤+排序+为每行新建对象」，是大表格筛选/排序的核心成本。
  // 用 performance.mark/measure 记录，配合 perf/probe.js 按交互时间窗归因（原生 API，开销可忽略；
  // 不支持时静默跳过，不影响功能）。
  const perfMark = (name) => {
    if (typeof performance === 'undefined' || !performance.mark) return
    try { performance.mark(name) } catch (_) { /* best-effort: 不支持 performance.mark 时跳过 */ }
  }
  const perfMeasure = (name, startMark) => {
    if (typeof performance === 'undefined' || !performance.measure) return
    try { performance.measure(name, startMark) } catch (_) { /* best-effort: 不支持 performance.measure 时跳过 */ }
  }

  // 关键字过滤后的行（不含排序、不含新增行插入）。
  // 单独抽出来是因为「搜索无结果」这个判定要基于它：
  // 表格组件拿到的是已过滤的 rows，光看 rows.length === 0 分不清
  // 「本来就没数据」和「有数据但被关键字筛光了」——这两者要给用户不同的提示。
  const searchFilteredRows = computed(() =>
    filterRowsByKeyword(rows.value, searchField.value, searchKeywordDebounced.value)
  )

  // 展示列表：过滤 + 排序 +（可选）插入新增行。
  // 关键：**复用行对象引用**，不再逐行 {...} 拷贝。原来每次派生都为每行造新对象，
  // 任何数据变化都会让所有行的 vnode 属性全变，触发整表重画（实测 ~29ms）；
  // 复用引用后键控 diff 只更新真正变化的那一行。
  const displayList = computed(() => {
    perfMark('perf:displayRows:start')
    let filtered = searchFilteredRows.value
    if (sortField.value) {
      const field = sortField.value
      filtered = [...filtered].sort((a, b) => {
        let va = a[field], vb = b[field]
        if (va == null) va = ''
        if (vb == null) vb = ''
        if (!isNaN(va) && !isNaN(vb) && String(va) !== '' && String(vb) !== '') {
          return (Number(va) - Number(vb)) * (sortOrder.value === 'asc' ? 1 : -1)
        }
        return zhCollator.compare(String(va), String(vb)) * (sortOrder.value === 'asc' ? 1 : -1)
      })
    }
    // 序号列沿用旧口径：按「插入新增行之前」的顺序赋 1..n（新增行本身显示 '-'，占位 0）
    const indexes = filtered.map((_, idx) => idx + 1)
    const finish = (rowsOut, idxOut) => {
      perfMark('perf:displayRows:end')
      perfMeasure('displayRows', 'perf:displayRows:start', 'perf:displayRows:end')
      return { rows: rowsOut, indexes: idxOut }
    }
    if (!newRow.value) return finish(filtered, indexes)
    const insertAt = newRow.value.atPosition
    let insertIdx
    if (insertAt === null || insertAt === undefined) {
      insertIdx = filtered.length
    } else {
      insertIdx = filtered.findIndex(s => s.position >= insertAt)
      if (insertIdx === -1) insertIdx = filtered.length
    }
    const rowsOut = filtered.slice()
    rowsOut.splice(insertIdx, 0, newRow.value)
    const idxOut = indexes.slice()
    idxOut.splice(insertIdx, 0, 0)
    return finish(rowsOut, idxOut)
  })

  const displayRows = computed(() => displayList.value.rows)
  // 与 displayRows 对齐的序号数组：DynamicTable 用它渲染 position 列，避免把序号写回行对象
  const displayIndexes = computed(() => displayList.value.indexes)

  // 搜索无结果：有关键字在搜、但搜出来的行是 0 条。
  // 用于让表格区分两种「空」：本来就没数据 vs 数据在但没匹配上关键字。
  // 注意排除「本来就没数据」的情况（rows 为空）：那种情况该说「还没有 XX 数据」，
  // 提示用户去添加，而不是说「暂无搜索结果」让用户去清搜索（清了也还是空）。
  const searchNoResult = computed(() =>
    isSearchNoResult(rows.value, searchFilteredRows.value, searchField.value, searchKeywordDebounced.value)
  )

  const visibleFields = computed(() => {
    return fields.value.filter(f => f.name !== 'id' && f.name !== 'position')
  })

  const allBusinessFields = computed(() => {
    return fields.value.filter(f => f.name !== 'id' && f.name !== 'position')
  })

  // ==================== 弹窗 ====================
  function showAlert(msg, cb) {
    dialog.value = { visible: true, message: msg, type: 'alert', showCancel: false }
    dialogCallback.value = cb
  }

  // opts.extraText / opts.onExtra：可选的第三个动作按钮（如删学生时「仅删学生、保留关联记录」）
  function showConfirm(msg, onConfirm, onCancel, opts = {}) {
    dialog.value = { visible: true, message: msg, type: 'confirm', showCancel: true, extraText: opts.extraText || '' }
    dialogCallback.value = { confirm: onConfirm, cancel: onCancel, extra: opts.onExtra }
  }

  function onDialogConfirm() {
    dialog.value.visible = false
    if (dialog.value.type === 'columnAdd') confirmAddColumn()
    else if (dialog.value.type === 'columnRename') confirmRenameColumn()
    else if (typeof dialogCallback.value === 'function') dialogCallback.value()
    else if (dialogCallback.value?.confirm) dialogCallback.value.confirm()
  }

  function onDialogCancel() {
    dialog.value.visible = false
    if (dialogCallback.value?.cancel) dialogCallback.value.cancel()
  }

  // 第三个动作按钮（extraText 非空时显示，如「仅删学生」）
  function onDialogExtra() {
    dialog.value.visible = false
    if (dialogCallback.value?.extra) dialogCallback.value.extra()
  }

  // ==================== 数据加载 ====================
  // 返回 boolean：调用方（尤其是「刷新」按钮）据此判断是否该提示成功。
  // 原实现失败时只置 loadError，调用方拿不到结果，于是刷新失败也弹「已刷新」。
  // 组装 GET 参数。append 时带 limit/offset 取下一页；非分页或显式全量时不带 limit。
  function buildListParams({ full = false, offset = 0 } = {}) {
    const extra = typeof query === 'function' ? query() : query
    const params = buildPagingParams({
      extra,
      pageSize: paging ? PAGE_SIZE : 0,
      offset,
      full,
      fullLoaded: fullLoaded.value
    })
    params.set('_t', String(Date.now()))
    return params
  }

  // 把一次响应应用到行/字段状态。mode: 'replace' 整表替换 / 'append' 追加下一页 / 'full' 全量替换。
  function applyRows(result, mode) {
    if (!Array.isArray(result.data)) return false
    const decorated = result.data.map(r => ({ ...r, _rowKey: r.id, _isNew: false }))
    if (mode === 'append') {
      // 追加：已加载行 + 新页。reuseRows 让已展示行沿用旧对象引用，避免滚一次重画整表。
      rows.value = reuseRows([...rows.value, ...decorated])
      rowsSnapshot.value = [...rowsSnapshot.value, ...result.data.map(r => ({ ...r }))]
    } else {
      rows.value = reuseRows(decorated)
      rowsSnapshot.value = result.data.map(r => ({ ...r }))
    }
    if (result.fields && result.fields.length > 0) {
      fields.value = result.fields.map(f => {
        const defaultField = defaultFields.find(df => df.name === f.name)
        return { ...f, ...defaultField }
      })
    }
    if (!fields.value || fields.value.length === 0) fields.value = [...defaultFields]
    if (paging) {
      const next = nextPageState({ mode, loaded: rows.value.length, total: result.total })
      fullLoaded.value = next.fullLoaded
      pageState.offset = next.offset
      pageState.total = next.total
      pageState.hasMore = next.hasMore
    }
    return true
  }

  // 全量刷新（默认入口）：分页模式下拉首屏一页，其余调用方一次拉全表。
  // 返回 boolean：调用方（尤其是「刷新」按钮）据此判断是否该提示成功。
  async function fetchRows() {
    const token = fetchGuard.begin()
    try {
      const params = buildListParams()
      const res = await axios.get(`${apiBase}?${params}`)
      const result = res.data
      // 已被更新的请求取代 → 丢弃本次结果（否则旧表会覆盖新表）。
      // 返回 true 而非 false：这次刷新动作已由更新的一次接管，调用方不该弹「刷新失败」。
      if (!fetchGuard.isCurrent(token)) return true
      applyRows(result, (paging && !fullLoaded.value) ? 'replace' : 'full')
      loadError.value = false
      return true
    } catch (err) {
      // 旧请求失败也不能把 loadError 打成 true（新请求可能已经成功）
      if (!fetchGuard.isCurrent(token)) return true
      console.error(err)
      // 不再弹 alert：表格内会显示「加载失败 + 重试」，比一次性弹窗更持久、也更明确
      loadError.value = true
      return false
    }
  }

  // 滚到底加载下一页。单飞：loading 中或已无更多时直接返回。
  async function loadMore() {
    if (!paging || fullLoaded.value || !pageState.hasMore || pageState.loading) return false
    const token = fetchGuard.begin()
    pageState.loading = true
    try {
      const params = buildListParams({ offset: pageState.offset })
      const res = await axios.get(`${apiBase}?${params}`)
      const result = res.data
      if (!fetchGuard.isCurrent(token)) return false
      const ok = applyRows(result, 'append')
      if (!ok) return false
      loadError.value = false
      return true
    } catch (err) {
      if (!fetchGuard.isCurrent(token)) return false
      console.error(err)
      loadError.value = true
      return false
    } finally {
      pageState.loading = false
    }
  }

  // 需要全量的动作（导出/去重/跨页定位/批量重排）先调这个把 rows 补成全表。
  // 单飞：并发调用共享同一个 Promise；失败后清掉在途槽，允许下次重试。
  async function ensureFullRows() {
    if (!paging || fullLoaded.value) return true
    if (fullInFlight.current) return fullInFlight.current
    const token = fetchGuard.begin()
    const task = (async () => {
      try {
        const params = buildListParams({ full: true })
        const res = await axios.get(`${apiBase}?${params}`)
        const result = res.data
        if (!fetchGuard.isCurrent(token)) return false
        applyRows(result, 'full')
        loadError.value = false
        return true
      } catch (err) {
        if (!fetchGuard.isCurrent(token)) return false
        console.error(err)
        loadError.value = true
        return false
      } finally {
        fullInFlight.current = null
      }
    })()
    fullInFlight.current = task
    return task
  }

  // 撤销/重做后按后端返回的结构化变更做本地增量应用，避免整表重拉与重建。
  // 返回 true 表示已本地应用；返回 false 表示无法本地处理，调用方应回退全量 fetchRows()。
  function applyUndoChange(change) {
    if (!undoTableKey || !change || change.table !== undoTableKey) return false
    const list = rows.value
    const snap = rowsSnapshot.value
    if (change.type === 'cell_update') {
      const row = list.find(r => r.id === change.rowId)
      if (!row) return false
      row[change.field] = change.value
      const s = snap.find(r => r.id === change.rowId)
      if (s) s[change.field] = change.value
      return true
    }
    if (change.type === 'row_upsert') {
      // 渲染列表的行必须带 _rowKey/_isNew（DynamicTable 用它做 key 与选择态）；
      // 撤销/重做返回的是后端原始行，这里统一补齐，snap 仍保持原始快照。
      const row = { ...change.row }
      if (row._rowKey === undefined) row._rowKey = row.id
      if (row._isNew === undefined) row._isNew = false
      const idx = list.findIndex(r => r.id === change.row.id)
      if (idx === -1) list.push(row)
      else list[idx] = row
      const sidx = snap.findIndex(r => r.id === change.row.id)
      if (sidx === -1) snap.push({ ...change.row })
      else snap[sidx] = { ...change.row }
      return true
    }
    if (change.type === 'row_remove') {
      const idx = list.findIndex(r => r.id === change.rowId)
      if (idx === -1) return false
      list.splice(idx, 1)
      rowsSnapshot.value = snap.filter(r => r.id !== change.rowId)
      return true
    }
    return false
  }

  function startEditCell(row, field) {
    editingCell.value = { rowKey: row._rowKey, field: field.name }
  }

  async function saveCell(row, field) {
    if (!editingCell.value) return
    const val = row[field.name]
    if (customValidate && !customValidate(val, field)) {
      showAlert('输入格式错误')
      return
    }
    if (!validateValue(val, field.type)) {
      showAlert('输入格式错误')
      return
    }
    // 旧值来源：编辑前的行快照
    const snap = rowsSnapshot.value.find(r => r.id === row.id)
    const oldVal = snap ? snap[field.name] : undefined
    try {
      // 撤销登记随写请求一起发（V9-I-13）：后端在同事务里写数据 + 登记，
      // 响应带回 undoId 时不再二次 POST，崩溃/登记失败都不会留「有数据无栈」。
      const undoSpec = undoTableKey && oldVal !== val ? {
        key: undoTableKey,
        type: 'cell_update',
        label: `${field.name}：「${oldVal == null ? '' : oldVal}」→「${val == null ? '' : val}」`,
        payload: { table: undoTableKey, rowId: row.id, field: field.name, oldValue: oldVal, newValue: val },
      } : null
      const res = await axios.put(`${apiBase}/${row.id}`, {
        [field.name]: val,
        ...(undoSpec ? { _undoSpec: undoSpec } : {}),
      })
      // 学生改名时后端会一并级联「只存姓名」的关联表；旧名有同名学生时会跳过级联
      // （宁可不同步也不能改错人）。此前这里完全不看响应 → 用户以为改名全部生效，
      // 实际值日表/座位表还挂着旧名，历史值日指数从此归不到他名下，且界面不报错。
      const outcome = readRenameOutcome(res)
      if (outcome.skipped) {
        notifyWarning(outcome.message)
      }
      // 单格保存成功后只就地更新这一行 + 同步快照，不再整表重拉：
      // 全量重拉会为所有行重建对象、触发整表重画，而这次写入只影响本行本字段。
      const live = rows.value.find(r => r.id === row.id)
      if (live) live[field.name] = val
      const s = rowsSnapshot.value.find(r => r.id === row.id)
      if (s) s[field.name] = val
      // 值确实发生变化才记录撤销；后端已同事务登记时只传 undoId，不二次 POST。
      if (undoSpec) {
        recordUndo(row.id, field.name, oldVal, val, res.data && res.data.undoId)
      }
    } catch {
      // 失败要把本地值回滚到旧值：v-model 已经把新值写进了行对象，
      // 不回滚的话界面显示的是没存上的值，用户以为改好了（刷新才变回去）。
      const live = rows.value.find(r => r.id === row.id)
      if (live) {
        // 旧值来自快照的浅拷贝；快照里没这个字段时 oldVal 为 undefined，
        // 直接写 undefined 会让「本来没这个字段」变成「有字段但值为 undefined」，
        // 导出/比较时是两种结果 → 这种情况删掉字段更贴近原状。
        if (oldVal === undefined) delete live[field.name]
        else live[field.name] = oldVal
      }
      notifyError('修改失败')
    }
    editingCell.value = null
  }

  // 记录一条持久化撤销（单元格编辑）
  // 走统一登记入口：原先这里的 .catch(() => {}) 会静默吞掉登记失败，
  // 单元格已经改了、撤销栈里却没有这条，用户按 Ctrl+Z 才发现撤不回来（Q2-10）。
  function recordUndo(rowId, fieldName, oldVal, newVal, registeredUndoId) {
    return recordUndoSpec({
      key: undoTableKey,
      type: 'cell_update',
      label: `${fieldName}：「${oldVal == null ? '' : oldVal}」→「${newVal == null ? '' : newVal}」`,
      payload: { table: undoTableKey, rowId, field: fieldName, oldValue: oldVal, newValue: newVal }
    }, registeredUndoId)
  }

  function validateValue(val, type) {
    if (val === null || val === undefined || val === '') return true
    if (type === '整数') return /^-?\d+$/.test(String(val))
    if (type === '小数') return /^-?\d+(\.\d+)?$/.test(String(val))
    if (type === '日期') return !isNaN(Date.parse(val))
    return true
  }

  // ==================== 行操作 ====================
  // 排序类操作的「动作前」快照：成功后与动作后的全表顺序比对，一致就不登记，
  // 避免把「拖回原位 / 点表头排序但顺序没变」记成一条空撤销。
  function orderSnapshot() {
    return rows.value.filter(r => !r._isNew).map(r => ({ ...r }))
  }
  // 排序登记：key 未配置（页面未接撤销）时直接跳过，由 useUndo 内部兜底。
  function recordOrderChange(before) {
    return recordRowReorder(undoTableKey, before, rows.value.filter(r => !r._isNew))
  }

  function addNewRowAtBottom() {
    if (!newRow.value) createNewRow(null)
  }

  function insertRowAbove(target) {
    if (!newRow.value) createNewRow(target.position)
  }

  function insertRowBelow(target) {
    if (!newRow.value) createNewRow(target.position + 1)
  }

  function createNewRow(atPosition) {
    if (newRow.value) return
    const empty = {}
    fields.value.forEach(f => { if (f.name !== 'id' && f.name !== 'position') empty[f.name] = '' })
    newRow.value = { ...empty, atPosition, _isNew: true, _rowKey: 'new' }
  }

  function cancelNewRow() {
    newRow.value = null
  }

  async function saveNewRow() {
    if (!newRow.value) return
    if (requiredField && !newRow.value[requiredField]?.trim()) {
      notifyError(`${requiredField}不能为空`)
      return
    }
    const data = {}
    for (const f of fields.value) {
      if (f.name === 'id' || f.name === 'position') continue
      data[f.name] = newRow.value[f.name] || ''
    }
    if (newRow.value.atPosition != null) data.atPosition = newRow.value.atPosition
    try {
      const res = await axios.post(apiBase, data)
      newRow.value = null
      // 新行插在末尾：分页首屏只有第一页，不补量就看不到刚加的那行（还以为没加上）。
      if (paging) await ensureFullRows()
      else await fetchRows()
      // POST 只回 id，撤销需要完整行：按 id 从刚拉到的全表快照里取（取不到用提交数据兜底）
      if (undoTableKey && Number.isInteger(res.data?.id)) {
        recordRowInsert(undoTableKey, rowSnapshot(rows.value, res.data.id, data))
      }
    } catch (err) {
      showAlert('添加失败：' + (err.response?.data?.error || err.message))
    }
  }

  async function moveRow(row, direction) {
    const before = orderSnapshot()
    try {
      await axios.post(`${apiBase}/move-row`, { id: row.id, direction })
      await fetchRows()
      recordOrderChange(before)
    } catch (err) {
      reportError(err, { action: '移动' })
    }
  }

  // ==================== 列操作 ====================
  // 列结构（增/删/改名/移动）不进撤销体系：它改的是表结构而不是行数据，
  // 撤销一条结构命令要连 DDL 与 table_meta 一起回滚，风险远大于收益（Q2-04 已定口径）。
  // 但「删列」会丢整列数据，用户手工恢复不回来 —— 确认文案必须明示不可撤销；
  // 增列/改名/移动都不丢数据，用户自己能改回去，不额外打扰。
  function deleteColumn(field) {
    if (field.name === 'id' || field.name === 'position') return showAlert('不能删除保留字段')
    if (protectedColumns.includes(field.name)) return showAlert('该字段受保护，无法删除')
    showConfirm(`确定删除字段"${field.name}"吗？该列的整列数据会一并删除，且无法撤销。`, async () => {
      try {
        await axios.delete(`${apiBase}/columns/${field.name}`)
        await fetchRows()
      } catch (err) {
        showAlert(err.response?.data?.error || '删除失败')
      }
    })
  }

  function startAddColumn(position, field) {
    columnForm.value = { name: '', dataType: '文字', after: '', error: '' }
    const idx = fields.value.findIndex(f => f.name === field.name)
    if (position === 'left') {
      if (idx === 0) columnForm.value.after = 'first'
      else columnForm.value.after = fields.value[idx - 1].name
    } else {
      columnForm.value.after = field.name
    }
    dialog.value = { visible: true, type: 'columnAdd', showCancel: true, message: '' }
  }

  async function confirmAddColumn() {
    if (!columnForm.value.name || !/^[a-zA-Z0-9_\u4e00-\u9fa5]+$/.test(columnForm.value.name)) {
      columnForm.value.error = '列名不合法'
      return
    }
    try {
      await axios.post(`${apiBase}/add-column`, {
        columnName: columnForm.value.name,
        dataType: columnForm.value.dataType,
        after: columnForm.value.after
      })
      dialog.value.visible = false
      await fetchRows()
    } catch (err) {
      columnForm.value.error = err.response?.data?.error || '添加失败'
    }
  }

  function startRenameColumn(field) {
    if (protectedColumns.includes(field.name)) return showAlert(`"${field.name}"是核心字段，禁止改名。`)
    renameOldName.value = field.name
    columnForm.value = { name: field.name, dataType: '', after: '', error: '' }
    dialog.value = { visible: true, type: 'columnRename', showCancel: true, message: '修改列名' }
  }

  async function confirmRenameColumn() {
    const newName = columnForm.value.name.trim()
    if (!newName || !/^[a-zA-Z0-9_\u4e00-\u9fa5]+$/.test(newName)) {
      showAlert('列名不合法')
      return
    }
    try {
      await axios.post(`${apiBase}/rename-column`, {
        oldName: renameOldName.value,
        newName
      })
      showAlert(`列名已改为"${newName}"`)
      await fetchRows()
    } catch (err) {
      showAlert(err.response?.data?.error || '重命名失败')
    } finally {
      renameOldName.value = ''
    }
  }

  // ==================== 排序 / 搜索 ====================
  // order 可显式传 'asc' / 'desc'（表头筛选面板的升序、降序按钮直接指定方向）；
  // 不传时沿用「点一次翻转一次」的旧语义。
  function toggleSort(field, order) {
    if (order === 'asc' || order === 'desc') {
      if (sortField.value === field && sortOrder.value === order) return
      sortField.value = field
      sortOrder.value = order
    } else if (sortField.value === field) sortOrder.value = sortOrder.value === 'asc' ? 'desc' : 'asc'
    else { sortField.value = field; sortOrder.value = 'asc' }
    saveCurrentOrder()
  }

  function openSearch(field) {
    searchField.value = field
    searchKeyword.value = ''
  }

  function closeSearch() {
    searchField.value = null
    searchKeyword.value = ''
  }

  // 只清关键字、保留搜索列：表格空态里的「清除搜索」用。
  // 不像 closeSearch 那样把搜索列也置空 —— 列还留着，用户可以直接换个词再搜，
  // 不用重新点表头 🔍 选列。
  function clearSearchKeyword() {
    searchKeyword.value = ''
  }

  // ==================== 右键菜单 ====================
  function openContextMenu(event, type, payload) {
    event.preventDefault()
    contextMenu.value = { visible: false, x: 0, y: 0, items: [] }
    const items = []
    if (type === 'header') {
      const field = payload
      if (field.name !== 'id' && field.name !== 'position') {
        if (enableRenameColumn) {
          if (protectedColumns.includes(field.name)) {
            items.push({ label: '修改列名（受保护）', action: () => showAlert(`"${field.name}"是核心字段，禁止改名。`) })
          } else {
            items.push({ label: '修改列名', action: () => startRenameColumn(field) })
          }
        }
        items.push({ label: '在左侧插入列', action: () => startAddColumn('left', field) })
        items.push({ label: '在右侧插入列', action: () => startAddColumn('right', field) })
        if (protectedColumns.includes(field.name)) {
          items.push({ label: '删除本列（受保护）', action: () => showAlert(`"${field.name}"是核心字段，禁止删除。`) })
        } else {
          items.push({ label: '删除本列', action: () => deleteColumn(field) })
        }
      }
    } else if (type === 'row') {
      items.push({ label: '上移', action: () => moveRow(payload, 'up') })
      items.push({ label: '下移', action: () => moveRow(payload, 'down') })

      if (clipboard.value && clipboard.value.ids.length > 0) {
        const pasteCount = clipboard.value.ids.length
        items.push({ label: `粘贴到上方 (${pasteCount})`, action: () => pasteRows('above', payload) })
        items.push({ label: `粘贴到下方 (${pasteCount})`, action: () => pasteRows('below', payload) })
      }

      items.push({ label: '在上面插入行', action: () => insertRowAbove(payload) })
      items.push({ label: '在下面插入行', action: () => insertRowBelow(payload) })

      const cutCount = selectedCount.value > 1 ? selectedCount.value : 1
      items.push({ label: `剪切 (${cutCount})`, action: () => cutRows(payload) })

      const delCount = selectedCount.value > 1 ? selectedCount.value : 1
      items.push({ label: `删除 (${delCount})`, action: () => deleteRows(payload) })
    } else if (type === 'newRow') {
      items.push({ label: '取消新行', action: () => { newRow.value = null } })
    }
    if (items.length) {
      contextMenu.value = { visible: true, x: event.clientX, y: event.clientY, items }
    }
  }

  function onUpdateNewRow(fieldName, value) {
    if (newRow.value) newRow.value[fieldName] = value
  }

  // ==================== 剪切 / 粘贴 / 删除 ====================
  function cutRows(targetRow) {
    if (selectedCount.value > 1) {
      cutSelectedRows()
    } else {
      const row = targetRow
      if (!row || row._isNew) return
      clipboard.value = { rows: [row], ids: [row.id] }
      rows.value = rows.value.filter(s => s.id !== row.id)
      selectedCount.value = 0
      selectedRowKeys.value = []
    }
  }

  function cutSelectedRows() {
    const keys = selectedRowKeys.value
    if (!keys || keys.length === 0) return
    const cutRowsData = rows.value.filter(s => keys.includes(s.id))
    clipboard.value = { rows: cutRowsData, ids: cutRowsData.map(s => s.id) }
    rows.value = rows.value.filter(s => !keys.includes(s.id))
    selectedCount.value = 0
    selectedRowKeys.value = []
  }

  function deleteRows(targetRow) {
    if (selectedCount.value > 1) {
      onBatchDelete()
    } else {
      const row = targetRow
      if (!row || row._isNew) return
      showConfirm('确定删除该记录吗？', async () => {
        // 删除前存整行：后端 DELETE 不回数据，删完就再也取不到 inverse 需要的列
        const snapshot = rowSnapshotById(row.id)
        try {
          const spec = snapshot ? { key: undoTableKey, type: 'row_delete', label: snapshot.姓名 || snapshot.名称 || `#${row.id}`, payload: { table: undoTableKey, row: snapshot } } : null
          const res = await axios.delete(`${apiBase}/${row.id}`, { data: spec ? { _undoSpec: spec } : {} })
          await fetchRows()
          if (snapshot) recordRowDelete(undoTableKey, snapshot, res.data && res.data.undoId)
          selectedCount.value = 0
          selectedRowKeys.value = []
        } catch (err) {
          showAlert('删除失败')
        }
      })
    }
  }

  async function onBatchDelete() {
    const keys = selectedRowKeys.value
    if (!keys || keys.length === 0) return
    const selectedIds = rows.value.filter(s => keys.includes(s.id)).map(s => s.id)
    showConfirm(`确定删除选中的 ${selectedIds.length} 条记录吗？`, async () => {
      try {
        // 删除前先留整行快照：一次勾选删除是一步操作，撤销也应一步回来
        const removed = rows.value.filter(s => selectedIds.includes(s.id)).map(s => ({ ...s }))
        // 一次请求删整批：原来逐条 DELETE 要来回 N 次；后端整批一个事务，任一 id 失败整批回滚，
        // 因此不再有「部分成功」的半截状态，撤销只需登记整批。
        const spec = removed.length ? { key: undoTableKey, type: 'rows_batch_delete', label: `批量删除 ${removed.length} 条记录`, payload: { table: undoTableKey, rows: removed.map(s => ({ ...s })) } } : null
        const res = await axios.post(`${apiBase}/batch-delete`, { ids: selectedIds, ...(spec ? { _undoSpec: spec } : {}) })
        await fetchRows()
        if (removed.length) recordRowsBatchDelete(undoTableKey, removed, res.data && res.data.undoId)
        selectedCount.value = 0
        selectedRowKeys.value = []
      } catch (err) {
        notifyError(err.response?.data?.error || '删除失败')
        await fetchRows()
      }
    })
  }

  async function pasteRows(position, targetRow) {
    if (!clipboard.value || clipboard.value.ids.length === 0) return
    const { rows: clipRows } = clipboard.value
    const targetId = targetRow.id
    // 分页下先补齐全量：只提交已加载行会把未加载行的 position 挤乱。
    // targetIndex 必须在补量后按 id 重算——补量改变了 rows，补量前的下标会指错行。
    await ensureFullRows()
    const targetIndex = rows.value.findIndex(r => r.id === targetId)
    if (targetIndex === -1) return
    const before = orderSnapshot()
    const insertIdx = position === 'above' ? targetIndex : targetIndex + 1
    rows.value.splice(insertIdx, 0, ...clipRows)
    const newIds = rows.value.map(r => r.id)
    clipboard.value = null
    try {
      await axios.post(`${apiBase}/reorder`, { ids: newIds })
      recordOrderChange(before)
    } catch (err) {
      notifyError('粘贴失败')
      await fetchRows()
    }
  }

  async function onMoveSelectedRows({ selectedKeys, newIndex, isDownward }) {
    // newIndex 是补量前**可见列表**下标：先抓住落点行对象，补量后按引用重算下标。
    // （reuseRows 保证补量后旧行对象引用不变；分页下不补量会把未加载行 position 挤乱）
    const anchorRow = displayRows.value[newIndex]
    await ensureFullRows()
    const newIndexFull = anchorRow ? displayRows.value.indexOf(anchorRow) : -1
    const before = orderSnapshot()
    // newIndex 是可见列表下标（过滤+排序后），不能直接当完整数组下标用（v7 §5-6 / #37）
    const otherRows = moveRowsByAnchor(rows.value, displayRows.value, selectedKeys, newIndexFull, isDownward)
    if (!otherRows) return
    rows.value = otherRows
    const ids = otherRows.map(r => r.id)
    try {
      await axios.post(`${apiBase}/reorder`, { ids })
      recordOrderChange(before)
    } catch (err) {
      notifyError('移动失败')
      await fetchRows()
    }
  }

  // ==================== 导入 / 导出 / 去重 ====================
  async function onImportData({ fields, rows: importRows }) {
    importDialogVisible.value = false
    try {
      // 撤销规格随请求发，payload 由后端用新建行在同事务里生成（V10-K03-01）：
      // 两次请求中间崩了也不会「有导入数据、无撤销栈」。
      const spec = { key: undoTableKey, type: 'rows_batch_insert', label: '批量导入', payload: {} }
      const res = await axios.post(`${apiBase}/import`, { fields, rows: importRows, _undoSpec: spec })
      notifySuccess(res.data.message)
      // 同新增：导入行落在末尾，分页首屏看不到，补成全量再展示
      if (paging) await ensureFullRows()
      else await fetchRows()
      // 后端回传「本次真正新建的行」：导入几百行也只记一条撤销，且不受每 key 50 条上限截断
      recordRowsBatchInsert(undoTableKey, res.data?.created, res.data?.undoId)
    } catch (err) {
      reportError(err, { action: '导入' })
    }
  }

  async function onDeleteDuplicates(ids) {
    if (!ids || ids.length === 0) return
    showConfirm(`确定删除选中的 ${ids.length} 条重复记录吗？`, async () => {
      try {
        // 删前留整行：一次清理是一步操作，撤销一步回来
        const removed = rows.value.filter(s => ids.includes(s.id)).map(s => ({ ...s }))
        // 一次 POST 删整批（原来逐条 await DELETE，N 条要 N 次往返）
        await axios.post(`${apiBase}/batch-delete`, { ids })
        await fetchRows()
        if (removed.length) recordRowsBatchDelete(undoTableKey, removed)
        dedupeDialogVisible.value = false
        showAlert('已成功删除所选重复数据')
      } catch (err) {
        showAlert(err.response?.data?.error || '删除重复数据失败')
      }
    })
  }

  // ==================== 行/列拖拽（移动语义：插入到目标位置，中间项顺移） ====================
  async function onSwapRows(fromIndex, toIndex) {
    if (fromIndex === toIndex) return
    // from/to 是补量前**可见列表**下标：先抓住被拖行与落点行的对象引用，
    // 补量后按引用重算下标（reuseRows 保证引用不变）。分页下不补量只提交已加载行，
    // 会把未加载行的 position 挤乱。按行对象定位后再动完整数组，
    // 直接用下标 splice 会挪错行、还会改动用户看不见的行（v7 §5-6 / #37）。
    const movedRow = displayRows.value[fromIndex]
    const anchorRow = displayRows.value[toIndex]
    await ensureFullRows()
    const fromFull = movedRow ? displayRows.value.indexOf(movedRow) : -1
    const toFull = anchorRow ? displayRows.value.indexOf(anchorRow) : -1
    if (fromFull < 0 || toFull < 0) return
    const records = moveRowByAnchor(rows.value, displayRows.value, fromFull, toFull)
    if (!records) return
    const before = orderSnapshot()
    rows.value = records
    const ids = records.map(r => r.id)
    try {
      await axios.post(`${apiBase}/reorder`, { ids })
      recordOrderChange(before)
    } catch (err) {
      notifyError('排序更新失败')
      await fetchRows()
    }
  }

  async function onSwapColumns(fromIndex, toIndex) {
    if (fromIndex === toIndex) return
    const vFields = visibleFields.value
    const moved = vFields[fromIndex]
    if (!moved) return
    const reordered = [...vFields]
    reordered.splice(fromIndex, 1)
    reordered.splice(toIndex, 0, moved)
    let targetName = null, position = 'first'
    if (toIndex > 0) {
      targetName = reordered[toIndex - 1]?.name
      position = 'after'
    }
    if (position === 'after' && targetName === moved.name) return
    const originalFields = [...fields.value]
    fields.value = reordered
    try {
      await axios.post(`${apiBase}/move-column`, {
        columnName: moved.name,
        targetColumnName: position === 'first' ? null : targetName,
        position
      })
      // 移动列不改变行数据，不需要重新拉取
    } catch (err) {
      fields.value = originalFields
      notifyError('列移动失败')
    }
  }

  function onSelectionChange({ count, keys }) {
    selectedCount.value = count
    selectedRowKeys.value = keys
  }

  function deleteRowById(id) {
    if (selectedCount.value > 1) {
      onBatchDelete()
    } else {
      showConfirm('确定删除该记录吗？', async () => {
        const snapshot = rowSnapshotById(id)
        try {
          const spec = snapshot ? { key: undoTableKey, type: 'row_delete', label: snapshot.姓名 || snapshot.名称 || `#${id}`, payload: { table: undoTableKey, row: snapshot } } : null
          const res = await axios.delete(`${apiBase}/${id}`, { data: spec ? { _undoSpec: spec } : {} })
          await fetchRows()
          if (snapshot) recordRowDelete(undoTableKey, snapshot, res.data && res.data.undoId)
          selectedCount.value = 0
          selectedRowKeys.value = []
        } catch (err) {
          showAlert('删除失败')
        }
      })
    }
  }

  function saveCurrentOrder() {
    // 分页下 rows 只有已加载的几页，直接提交会把未加载行的 position 挤乱（顺序全乱）。
    // 搜索/过滤态下 displayRows 只是可见子集，直接拿它当全量 ids 提交会把库里的
    // position 按子集重排 —— 看不见的行与可见行交错，退出搜索后顺序全乱（审查 v4 · B10-06）。
    // 两者同解：先把 rows 补成全量（非分页表是 no-op），再算顺序；补满后重入不再触发。
    if (paging && !fullLoaded.value) { void ensureFullRows().then(() => saveCurrentOrder()); return }
    const before = orderSnapshot()
    const all = rows.value.filter(r => !r._isNew)
    const display = displayRows.value.filter(r => !r._isNew)
    const byId = new Map(all.map(r => [r.id, r]))
    const visibleIds = display.map(r => r.id).filter(id => byId.has(id))
    const visibleSet = new Set(visibleIds)
    let ordered = all
    if (visibleSet.size && visibleSet.size < all.length) {
      // 把可见行按新顺序逐个填回「原本属于可见行的位置」
      const slots = []
      all.forEach((r, i) => { if (visibleSet.has(r.id)) slots.push(i) })
      ordered = [...all]
      slots.forEach((slotIdx, k) => { ordered[slotIdx] = byId.get(visibleIds[k]) })
    } else {
      // 没有过滤时 displayRows 就是全量顺序，直接用
      ordered = visibleIds.map(id => byId.get(id))
    }
    const ids = ordered.map(r => r.id)
    if (ids.length > 0) {
      // 排序保存失败必须可感知：界面已按新顺序显示，库里没改，静默会让用户以为已保存
      axios.post(`${apiBase}/reorder`, { ids }).then(() => {
        recordRowReorder(undoTableKey, before, ordered)
      }).catch((e) => {
        console.error(e)
        notifyError('排序保存失败，改动未保存')
      })
    }
  }

  // ==================== 事件监听（修复内存泄漏） ====================
  const hideContextMenu = () => {
    contextMenu.value.visible = false
  }

  onMounted(() => {
    fetchRows()
    d.listen(document, 'click', hideContextMenu)
  })

  return {
    rows, fields, newRow, editingCell, loadError,
    contextMenu, dialog, columnForm, renameOldName,
    sortField, sortOrder, searchField, searchKeyword, searchKeywordDebounced,
    dialogCallback, selectedCount, clipboard, selectedRowKeys,
    importDialogVisible, dedupeDialogVisible,
    displayRows, displayIndexes, visibleFields, allBusinessFields,
    searchNoResult, pageState, fullLoaded,
    fetchRows, loadMore, ensureFullRows, applyUndoChange, showAlert, showConfirm, onDialogConfirm, onDialogCancel, onDialogExtra,
    startEditCell, saveCell, validateValue,
    addNewRowAtBottom, insertRowAbove, insertRowBelow, createNewRow, cancelNewRow, saveNewRow,
    moveRow, deleteColumn, startAddColumn, confirmAddColumn,
    startRenameColumn, confirmRenameColumn,
    toggleSort, openSearch, closeSearch, clearSearchKeyword, openContextMenu, hideContextMenu,
    onUpdateNewRow, cutRows, cutSelectedRows, deleteRows, onBatchDelete,
    pasteRows, onMoveSelectedRows, onSwapRows, onSwapColumns,
    onSelectionChange, onImportData, onDeleteDuplicates,
    saveCurrentOrder, deleteRowById, rowSnapshotById
  }
}
