// =========================================================================
// undo.executors.js —— 撤销系统·命令执行器
// （原 routes/undo.js 按职责拆分而来，纯代码搬运，行为不变）
//   指令描述存库，执行逻辑在此注册。重启后读记录仍可执行。
// =========================================================================

const undoStore = require('../../services/undoStore')
const dbManager = require('../../dbManager/dbManager')
const { moveToTrash, restoreToOriginal, originalFileExists, deleteThumb } = require('../../albumOps')
const { SEAT_MAX_ROWS, SEAT_MAX_GRID_COLS } = require('../../services/sanitize')
const { renameStudentRefs } = require('../../services/studentRename')
const {
  restoreSeatCells, clearSeatCells, restoreDutySlots, clearDutySlots,
} = require('../../services/studentRelations')
const {
  readGridArray, writeGridArray, currentSeatGeometry, geometryOfSnapshot, warnGeometryDrift, cellText,
  insertRow, deleteRowById, updateRowById, writeDocCols, rowName,
  applyAlbumOrder, applyGroupSnapshot,
} = require('./undo.helpers')
const { UNDO_WRITE_TABLES, UNDO_DOC_TABLES } = require('../../schema/tableRegistry')
const { unpackMode, packMode, normalizeMode } = require('../../services/dutyMode')
const store = require('../../services/slotStore')
const dutyConfig = require('../../services/dutyConfig')

// 文件补偿失败的统一信号：消息给用户看，leftover=true 让路由在 400 响应里带标记，
// 前端据此提示「文件还在原位置」，不会让用户以为照片丢了。
// compensation 描述「还差哪一步才收敛」（op + 动作自身需要的参数），由 flip 落成
// undo_file_pending 待办：没有它，这次不一致只活在这一条 HTTP 响应的生命周期里，
// 用户关掉窗口就再也无人知晓（V9-I-30）。执行器只声明「差什么」，不碰队列。
function fileLeftover(message, compensation) {
  const err = new Error(message)
  err.leftover = true
  if (compensation) err.compensation = compensation
  return err
}

// 允许记录的动态表名（防注入）。含 cadre_members：跨表批量写入（propose_batch）可能写入职务成员，需可撤销。
// 名单在 schema/tableRegistry.js —— 白名单散在多处时，新增可撤销表必然漏一处。
const ALLOWED_TABLES = UNDO_WRITE_TABLES

// 学生改名在写入时会把值日/座位/成绩/请假/小组/班干部里的旧姓名一起改掉
// （见 services/studentRename.js）。撤销/重做必须同步反向改名，否则「撤销改名」会让
// students 回到旧名、关联却停在新名上 —— 关联与人对不上，比不同步还乱。
// 参数顺序：fromRow 是「当前关联里的姓名」，toRow 是「要改回/改成」的姓名。
function renameRefsIfStudent(table, fromRow, toRow) {
  if (table !== 'students' || !fromRow || !toRow) return
  const a = fromRow['姓名']
  const b = toRow['姓名']
  if (a == null || b == null || a === b) return
  // 带上 id：撤销改名同样按 id 精确反向改，同名两人各撤各的。
  // 两个快照指向同一行，id 取哪个都一样（都缺就退回按姓名，由服务层判同名保护）。
  const sid = fromRow.id != null ? fromRow.id : toRow.id
  renameStudentRefs(a, b, sid == null ? null : Number(sid))
}

// 职务/成员的前后态回写与行槽位回写都在 undoStore：
// 只更新已存在的行，不插入不删除；id 已消失时 UPDATE 影响 0 行直接跳过，
// position 为 null 的异常行也跳过（否则整表排序会漂到表头）。

// 「整块 JSON 列」表：数据以整块 JSON 存于单列（座位 seats / 权重 weights / 课表 cells…），
// 撤销时按「整块列值」整体还原。表名固定，杜绝注入；名单在 registry 统一维护。
const DOC_TABLES = UNDO_DOC_TABLES

// 网格型数据：整块 JSON 存于单列，撤销按单格或整块处理。
// 表名固定，杜绝注入。列名到具体网格列一一对应。
const GRID_SOURCES = {
  seat_layout: 'seats',
  seat_template: 'seats',
  seat_weight: 'weights',
  // 值日权重与座位权重同构（weights 列，按模式分键），过去漏登记 →
  // 「编辑权重 / 生成中心权重」登记的 grid_snapshot 永远回放失败（Q2-03）。
  duty_weight: 'weights',
  schedule: 'cells',
  master_schedule: 'cells',
  duty_layout: 'cells',
  duty_template: 'cells'
}

// 值日格撤销的目标键是否仍然「活着」：项目从设置里删掉、星期列改掉之后，
// 按路径重建出来的 cells[item][day] 不会被渲染 —— 撤销显示成功，数据却成了
// 不可见的脏键（Q2-12）。设置里确实配过这两项才允许重建。
// 设置整份为空时不做判断（可能是老库/测试夹具没配 items，不能因此误拒）。
function dutyCellKeysAlive(mode, item, day) {
  const m = normalizeMode(mode)
  const days = dutyConfig.readDays(m)
  if (Array.isArray(days) && days.length && !days.includes(day)) return false
  const doc = store.getDoc('duty_settings')
  const items = doc ? unpackMode(doc.items, m, []) : []
  const names = (Array.isArray(items) ? items : [])
    .map((x) => (typeof x === 'string' ? x : x && x.name))
    .filter(Boolean)
  return !(names.length && !names.includes(item))
}

// ===================== 命令执行器 =====================
// 指令描述存库，执行逻辑在此注册。重启后读记录仍可执行。
// payload 各动作字段在下方 executors 定义。
// 成员姓名是快照、student_id 才是引用：单独回写姓名之后必须把引用拉回一致，
// 否则撤销一次「分组页改名」会留下「姓名旧、id 指着新名那个人」的分叉。
//
// refId 是撤销 payload 里记下的「当时这一行绑的是谁」：
//   · undefined → 老 payload 没有这个信息，只能按姓名重新认人（历史上就是这么做的）；
//   · null      → 当时确实没绑定，撤销就该回到未绑定；
//   · 数字      → 直接写回这个 ID。
// 不能一律走「按姓名重认」：同名学生存在时 resolveOne 会歧义返回 null，
// 撤销就把一个本来有主的成员改成未绑定（v7 §5-4 / #57）。
function setCellValueKeepingRef(table, field, value, rowId, refId) {
  undoStore.setCellValue(table, field, value, rowId)
  if (table !== 'group_members' || field !== 'member_name') return
  if (refId === undefined) {
    undoStore.resyncGroupMemberRef(rowId)
    return
  }
  // payload 来自库里的 JSON，别假设它一定是整数：非数字一律按「未绑定」写，不往列里塞脏值
  const ref = refId === null ? null : Number(refId)
  undoStore.setCellValue(table, 'student_id', Number.isFinite(ref) ? ref : null, rowId)
}

const executors = {
  // 单元格编辑：payload { table, rowId, field, oldValue, newValue }
  cell_update: {
    validate({ table, rowId, field }) {
      if (!ALLOWED_TABLES.includes(table) || !Number.isInteger(rowId)) return '参数不完整'
      const cols = undoStore.tableCols(table)
      if (!cols.includes(field)) return '字段无效'
      return null
    },
    undo({ table, rowId, field, oldValue, oldRef }) { setCellValueKeepingRef(table, field, oldValue, rowId, oldRef) },
    redo({ table, rowId, field, newValue, newRef }) { setCellValueKeepingRef(table, field, newValue, rowId, newRef) },
    // 生成展示文案：撤销时反向（new→old），重做时正向（old→new）
    describe({ field, oldValue, newValue }, mode) {
      const old = oldValue == null ? '' : oldValue
      const new_ = newValue == null ? '' : newValue
      return mode === 'undo' ? `${field}：「${new_}」→「${old}」` : `${field}：「${old}」→「${new_}」`
    },
    change(p, mode) {
      return { type: 'cell_update', table: p.table, rowId: p.rowId, field: p.field, value: mode === 'undo' ? p.oldValue : p.newValue }
    },
    // 「只撤这一条」的冲突判据：这个字段当前是否仍是它写入后的值
    currentValue({ table, rowId, field }) {
      const row = undoStore.findRowById(table, rowId)
      return row ? row[field] : undefined
    }
  },

  // 添加一条动态表记录：payload { table, row }（row 为添加后的完整记录，须含 id）
  row_insert: {
    validate({ table, row }) {
      if (!ALLOWED_TABLES.includes(table)) return '表无效'
      if (!row || !Number.isInteger(row.id)) return '参数不完整'
      return null
    },
    undo({ table, row }) { deleteRowById(table, row.id) },
    redo({ table, row }) { insertRow(table, row) },
    describe(p, mode) {
      const name = rowName(p.row)
      return mode === 'undo' ? `撤销添加：${name}` : `重新添加：${name}`
    },
    change(p, mode) {
      return mode === 'undo'
        ? { type: 'row_remove', table: p.table, rowId: p.row.id }
        : { type: 'row_upsert', table: p.table, row: p.row }
    }
  },

  // 编辑动态表记录：payload { table, rowId, oldRow, newRow }
  row_update: {
    validate({ table, rowId }) {
      if (!ALLOWED_TABLES.includes(table) || !Number.isInteger(rowId)) return '参数不完整'
      return null
    },
    undo({ table, rowId, oldRow, newRow }) {
      updateRowById(table, rowId, oldRow)
      renameRefsIfStudent(table, newRow, oldRow)
    },
    redo({ table, rowId, oldRow, newRow }) {
      updateRowById(table, rowId, newRow)
      renameRefsIfStudent(table, oldRow, newRow)
    },
    describe(p, mode) {
      const name = rowName(p.newRow || p.oldRow, p.rowId)
      return mode === 'undo' ? `撤销编辑：${name}` : `重新编辑：${name}`
    },
    change(p, mode) {
      return { type: 'row_upsert', table: p.table, row: mode === 'undo' ? p.oldRow : p.newRow }
    }
  },

  // 删除动态表记录：payload { table, row }（row 为删除前的完整记录）
  row_delete: {
    validate({ table, row }) {
      if (!ALLOWED_TABLES.includes(table)) return '表无效'
      if (!row || !Number.isInteger(row.id)) return '参数不完整'
      return null
    },
    undo({ table, row }) { insertRow(table, row) },
    redo({ table, row }) { deleteRowById(table, row.id) },
    describe(p, mode) {
      const name = rowName(p.row)
      return mode === 'undo' ? `恢复记录：${name}` : `删除记录：${name}`
    },
    change(p, mode) {
      return mode === 'undo'
        ? { type: 'row_upsert', table: p.table, row: p.row }
        : { type: 'row_remove', table: p.table, rowId: p.row.id }
    }
  },

  // 行顺序调整（拖拽排序 / 上移下移 / 粘贴 / 表头排序落库）：
  // payload { table, before, after }，before/after = [{ id, position }]（参与本次排序的行）。
  // 为什么记「每行 position」而不是「ids 顺序」：撤销要恢复的是**这几行当时的槽位**。
  // 按 ids 重排会连带把之后新插入的行挤到别的槽位；按 position 回写只动参与过的行，
  // 后插入的行原样保留（它们的位置本来就是排在这几行之后算出来的）。
  row_reorder: {
    validate({ table, before, after }) {
      if (!ALLOWED_TABLES.includes(table)) return '表无效'
      if (!Array.isArray(before) || !Array.isArray(after)) return '参数不完整'
      const bad = [...before, ...after].some((r) => !r || !Number.isInteger(r.id))
      if (bad) return '参数不完整'
      return null
    },
    undo({ table, before }) { undoStore.applyRowPositions(table, before) },
    redo({ table, after }) { undoStore.applyRowPositions(table, after) },
    describe(p, mode) {
      return mode === 'undo' ? '恢复行顺序' : '重做行顺序调整'
    },
    change() { return { type: 'full_reload' } }
  },

  // 批量新增行（Excel 导入）：payload { table, rows }，rows 为本次真正新建的完整行。
  // 逐行 row_insert 会被每 key 50 条上限截断（导入几百行时前面几十条根本撤不回来），
  // 也会让一次导入变成几十次 Ctrl+Z；整批记一条，撤销即整批删除。
  rows_batch_insert: {
    validate({ table, rows }) {
      if (!ALLOWED_TABLES.includes(table)) return '表无效'
      if (!Array.isArray(rows) || rows.length === 0) return '参数不完整'
      if (!rows.every((r) => r && Number.isInteger(r.id))) return '参数不完整'
      return null
    },
    // 逆序删：自引用/父先行的情况下也不会在事务中途留下悬空引用
    undo({ table, rows }) { undoStore.batchDelete(table, rows, { reverse: true }) },
    redo({ table, rows }) { undoStore.batchInsert(table, rows) },
    describe(p, mode) {
      return mode === 'undo' ? `撤销导入：${p.rows.length} 条记录` : `重新导入：${p.rows.length} 条记录`
    },
    change() { return { type: 'full_reload' } }
  },

  // 批量删除行（勾选删除 / 重复项清理）：payload { table, rows }，rows 为删除前的完整行。
  // 与 rows_batch_insert 互为反操作，理由同上：一次选择删除是一步操作，就该一步撤销。
  rows_batch_delete: {
    validate({ table, rows }) {
      if (!ALLOWED_TABLES.includes(table)) return '表无效'
      if (!Array.isArray(rows) || rows.length === 0) return '参数不完整'
      if (!rows.every((r) => r && Number.isInteger(r.id))) return '参数不完整'
      return null
    },
    undo({ table, rows }) { undoStore.batchInsert(table, rows) },
    redo({ table, rows }) { undoStore.batchDelete(table, rows, { reverse: true }) },
    describe(p, mode) {
      return mode === 'undo' ? `恢复记录：${p.rows.length} 条` : `删除记录：${p.rows.length} 条`
    },
    change() { return { type: 'full_reload' } }
  },

  // 整块写入「非行式」表（座位/权重/课表/值日/模板等）：
  // payload { table, id, before, after, label }，before/after 为「列名 → 整块列值」。
  // 覆盖一列或多列；对象/数组列按 JSON 文本落库。undo 写回 before，redo 写回 after。
  doc_update: {
    validate({ table, id, before }) {
      if (!DOC_TABLES.includes(table) || !Number.isInteger(id)) return '参数不完整'
      if (!before || typeof before !== 'object') return '参数不完整'
      return null
    },
    undo({ table, id, before }) { writeDocCols(table, id, before) },
    redo({ table, id, after }) { writeDocCols(table, id, after) },
    describe(p, mode) {
      if (p.label) return p.label
      const cols = Object.keys(p.before || {}).join('、')
      return mode === 'undo' ? `整块还原：${cols}` : `整块写入：${cols}`
    },
    change() { return { type: 'full_reload' } }
  },

  // 单格编辑（网格 JSON 列）：payload { table, row, col, oldValue, newValue }
  grid_cell: {
    validate({ table, row, col }) {
      if (!(table in GRID_SOURCES)) return '网格表无效'
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return '参数不完整'
      // 与 /api/seats 的 50×60 上限保持一致，避免撤销记录把越界坐标写回 JSON 网格。
      // 列上限是**网格列数**（含走廊列），不是设置里的「座位列数」。
      if (row >= SEAT_MAX_ROWS || col >= SEAT_MAX_GRID_COLS) return `坐标超出范围（最多 ${SEAT_MAX_ROWS} 行 × ${SEAT_MAX_GRID_COLS} 列）`
      // 光卡全局上限不够：撤的是**很久以前**记下的一格，那次操作之后布局可能已经变小。
      // 越界行照样能写进 seats（JSON 是自由形状），但下一次整表 PUT 会按 rows 裁剪
      // （slice(0, rows)）把它静默丢掉 —— 用户看到「撤销成功」，数据其实没了。
      // 所以按当前布局卡：宁可拒绝并说清原因，也不写一条注定被裁掉的行。
      const geom = currentSeatGeometry(table)
      if (geom && geom.rows != null && row >= geom.rows) {
        return `该布局已变更，无法撤销：这条记录在第 ${row + 1} 行，当前座位表只有 ${geom.rows} 行`
      }
      if (geom && geom.cols != null && col >= geom.cols) {
        return `该布局已变更，无法撤销：这条记录在第 ${col + 1} 列，当前座位表只有 ${geom.cols} 列`
      }
      return null
    },
    apply({ table, row, col, value }) {
      const arr = readGridArray(table, GRID_SOURCES[table])
      if (!arr[row]) arr[row] = []
      arr[row][col] = value == null ? null : value
      writeGridArray(table, GRID_SOURCES[table], arr)
    },
    undo(p) { this.apply({ ...p, value: p.oldValue }) },
    redo(p) { this.apply({ ...p, value: p.newValue }) },
    describe(p, mode) {
      if (p.label) return p.label
      const old = cellText(p.oldValue)
      const new_ = cellText(p.newValue)
      return mode === 'undo' ? `格子(${p.row + 1},${p.col + 1})：「${new_}」→「${old}」` : `格子(${p.row + 1},${p.col + 1})：「${old}」→「${new_}」`
    },
    change(p, mode) {
      return { type: 'grid_cell', table: p.table, row: p.row, col: p.col, value: mode === 'undo' ? p.oldValue : p.newValue }
    },
    // 「只撤这一条」的冲突判据：这一格当前是否仍是它写入后的值
    currentValue({ table, row, col }) {
      const arr = readGridArray(table, GRID_SOURCES[table])
      return arr[row] ? arr[row][col] : undefined
    }
  },

  // 键路径单值（值日表：cells = {项目: {星期: [值]}}）：
  // payload { table, item, day, index, oldValue, newValue }
  // 为什么不复用 grid_cell：那条按 [row][col] 写二维数组，而值日的 cells 是两层对象，
  // 硬套会写成 {"0": {...}} 这种结构 —— 撤销「成功」但数据错位，且不会报错。
  // 记到「格」的粒度是为了能单独退一格（见 undoCellOnly 的冲突判定）。
  duty_cell: {
    validate({ table, mode, item, day, index }) {
      if (table !== 'duty_layout' && table !== 'duty_template') return '表无效'
      if (mode != null && mode !== 'daily' && mode !== 'big') return '模式无效'
      if (typeof item !== 'string' || !item) return '参数不完整'
      if (typeof day !== 'string' || !day) return '参数不完整'
      if (!Number.isInteger(index) || index < 0 || index > 60) return '参数不完整'
      // 项目/星期已从设置里删除时拒绝重建（否则写进去的键不渲染，用户看不见）
      if (!dutyCellKeysAlive(mode, item, day)) return '该值日项目或星期已被删除，无法撤销这一格'
      return null
    },
    apply({ table, mode, item, day, index, value }) {
      const packed = readGridArray(table, 'cells')
      const m = normalizeMode(mode)
      // cells 列存的是「按模式分键」的结构 { daily: {...}, big: {...} }（见 services/dutyMode）。
      // 直接当 cells 用会在顶层多出一个「扫地」键：撤销「成功」但数据写错层，且读页面看不见。
      const cells = unpackMode(packed, m)
      // 项目/星期可能已被设置改掉：这里按路径重建，撤销的意图是「把这一格恢复」，
      // 重建出来的键若不再渲染就不会显示，不构成脏数据。
      if (!cells[item] || typeof cells[item] !== 'object') cells[item] = {}
      const arr = Array.isArray(cells[item][day]) ? cells[item][day].slice() : []
      while (arr.length < index) arr.push('')
      arr[index] = value == null ? '' : value
      cells[item][day] = arr
      writeGridArray(table, 'cells', packMode(packed, m, cells))
    },
    undo(p) { this.apply({ ...p, value: p.oldValue }) },
    redo(p) { this.apply({ ...p, value: p.newValue }) },
    describe(p, mode) {
      if (p.label) return p.label
      const a = cellText(p.oldValue)
      const b = cellText(p.newValue)
      return mode === 'undo' ? `${p.item}·${p.day}：「${b}」→「${a}」` : `${p.item}·${p.day}：「${a}」→「${b}」`
    },
    change() { return { type: 'full_reload' } },
    // 「只撤这一条」的冲突判据：这一格当前是否仍是它写入后的值。
    // 同样要先解包 —— 直接读打包结构取到的是 undefined，会让每条记录都被判成「后来又被改过」。
    currentValue({ table, mode, item, day, index }) {
      const cells = unpackMode(readGridArray(table, 'cells'), normalizeMode(mode))
      const arr = (cells[item] && cells[item][day]) || []
      return arr[index]
    }
  },

  // 整块覆盖（网络 JSON 列，用于整行/列换位等批量操作）：
  // payload { table, oldValue, newValue }（oldValue/newValue 为整个 JSON 数组）
  // 座位表「插入/删除走廊行、走廊列」会改变行数/列数，几何必须与 seats/types 同一笔回写，
  // 否则撤完就是「types 宽 8 列、cols 还写着 7」——读库按 cols 裁，座位图错列且不报错。
  //
  // 几何从哪来：**只看快照自带的 types 形状**（geometryOfSnapshot），前端另传的
  // oldRows/oldCols 不再采信 —— 同一事实抄两遍必然漏一项，历史事故就是只传了 rows、漏了 cols。
  // 传了但和 types 不一致时会打一条 warn（这是前后端口径漂移的早期信号），不影响撤销本身。
  // 没有 types 的老记录（换位 / 设置空位）照旧只回写 JSON 列，行数列数一格不动。
  grid_snapshot: {
    validate({ table }) {
      if (!(table in GRID_SOURCES)) return '网格表无效'
      return null
    },
    undo({ table, oldValue, oldRows, oldCols }) {
      const geom = geometryOfSnapshot(oldValue)
      if (geom) warnGeometryDrift(table, 'undo', geom, oldRows, oldCols)
      // 列与几何同一笔（store 内一个事务）：只写 seats 不写 rows/cols，读库会按旧几何裁矩阵
      undoStore.writeGridSnapshot(table, GRID_SOURCES[table], oldValue, geom)
    },
    redo({ table, newValue, newRows, newCols }) {
      const geom = geometryOfSnapshot(newValue)
      if (geom) warnGeometryDrift(table, 'redo', geom, newRows, newCols)
      undoStore.writeGridSnapshot(table, GRID_SOURCES[table], newValue, geom)
    },
    describe(p, mode) {
      if (p.label) return p.label
      const dim = (b) => Array.isArray(b) ? `${b.length} 行` : (b && typeof b === 'object' ? `${Object.keys(b).length} 项` : '')
      const old = dim(p.oldValue), new_ = dim(p.newValue)
      return mode === 'undo' ? `整块：${new_} → ${old}` : `整块：${old} → ${new_}`
    },
    change(p, mode) {
      return { type: 'grid_snapshot', table: p.table, value: mode === 'undo' ? p.oldValue : p.newValue }
    }
  },

  // 相册排序整块覆盖：payload { oldOrder, newOrder }，均为相册 id 的有序数组。
  album_order: {
    validate({ oldOrder, newOrder }) {
      if (!Array.isArray(oldOrder) || !Array.isArray(newOrder)) return '参数不完整'
      return null
    },
    undo({ oldOrder }) { applyAlbumOrder(oldOrder) },
    redo({ newOrder }) { applyAlbumOrder(newOrder) },
    describe(p, mode) {
      const order = (mode === 'undo' ? p.oldOrder : p.newOrder) || []
      const names = order.map((id) => undoStore.albumName(id))
      return mode === 'undo' ? `相册排序恢复：${names.join('、')}` : `相册排序：${names.join('、')}`
    },
    change(p, mode) {
      return { type: 'album_order', order: mode === 'undo' ? p.oldOrder : p.newOrder }
    }
  },

  // 分组结构整块重建：payload { dimId, oldValue, newValue }，两值均为该维度的组+成员快照数组。
  // 覆盖增删小组、增删成员、成员拖拽排序、智能分组、小组数量增减等结构性操作。
  group_snapshot: {
    validate({ dimId, oldValue }) {
      if (!Number.isInteger(dimId) || !Array.isArray(oldValue)) return '参数不完整'
      return null
    },
    undo({ dimId, oldValue }) { applyGroupSnapshot(dimId, oldValue) },
    redo({ dimId, newValue }) { applyGroupSnapshot(dimId, newValue) },
    describe(p, mode) {
      const count = (s) => (s || []).length + '/' + (s || []).reduce((n, g) => n + ((g.members || []).length), 0)
      const old = count(p.oldValue), new_ = count(p.newValue)
      return mode === 'undo' ? `分组结构：${new_} → ${old}` : `分组结构：${old} → ${new_}`
    },
    change(p, mode) {
      return { type: 'group_snapshot', dimId: p.dimId, snapshot: mode === 'undo' ? p.oldValue : p.newValue }
    }
  },

  // 删除分组维度（级联）：payload { dimension, groups, members, sortOrders }
  //   dimension  = 被删维度整行（group_dimensions）
  //   groups     = 该维度下的小组整行（groups）
  //   members    = 这些小组的成员整行（group_members）
  //   sortOrders = 删除前所有维度的排序 [{ id, sort_order }]
  // 后端删维度是三件事：删成员、删小组、删维度，再把剩余维度重排成 1..n。
  // 撤销必须连**排序**一起回滚，否则维度回来了、顺序却和删除前不一样。
  group_dimension_delete: {
    validate({ dimension }) {
      if (!dimension || !Number.isInteger(dimension.id)) return '参数不完整'
      return null
    },
    // 外键顺序（维度 → 小组 → 成员）与「剩余维度重排 1..n」都在 store 内同一事务
    undo(payload) { undoStore.restoreDimension(payload) },
    redo(payload) { undoStore.removeDimension(payload) },
    describe(p, mode) {
      const name = (p.dimension && p.dimension.name) || `#${p.dimension && p.dimension.id}`
      const g = (p.groups || []).length
      const m = (p.members || []).length
      return mode === 'undo'
        ? `恢复分组维度：${name}（${g} 个小组 / ${m} 名成员）`
        : `删除分组维度：${name}（${g} 个小组 / ${m} 名成员）`
    },
    change() { return { type: 'full_reload' } }
  },

  // 合并相册（虚拟相册）：payload { newAlbum, newPhotos, sources: [{ album, photos }] }
  // 后端合并 = 建新相册 + 复制照片索引 + 删掉源相册及其索引。
  // 撤销要反着来：删新相册 → 把每个源相册（整行 + 照片整行）原样插回。
  // ⚠️ 合并时源相册的缩略图文件已被物理删除，恢复索引时把 thumb_path 清空，
  //    让前端按需重新生成 —— 否则列表会指向一批已经不存在的文件。
  album_merge: {
    validate({ newAlbum }) {
      if (!newAlbum || !Number.isInteger(newAlbum.id)) return '参数不完整'
      return null
    },
    undo(payload) { undoStore.restoreMergedAlbum(payload) },
    redo(payload) { undoStore.reapplyMergedAlbum(payload) },
    describe(p, mode) {
      const name = (p.newAlbum && p.newAlbum.name) || ''
      return mode === 'undo' ? `恢复相册：${name}` : `合并相册：${name}`
    },
    change() { return { type: 'full_reload' } }
  },

  // 删除职务（级联）：payload { node, members, children }
  //   node     = 被删职务的整行（cadres）
  //   members  = 该职务当时的担任学生整行（cadre_members，含 sort_order）
  //   children = 直接下级 [{ id, parent_id }]，parent_id 为删除前的上级
  // 后端删职务是三件事：删成员、下级上移到 node.parent_id、删职务行。
  // 撤销必须三件事一起回滚 —— 分开记会让用户按三次 Ctrl+Z 才回到原状。
  cadre_delete: {
    validate({ node, members }) {
      if (!node || !Number.isInteger(node.id)) return '参数不完整'
      if (!Array.isArray(members)) return '参数不完整'
      return null
    },
    undo(payload) { undoStore.restoreCadreDelete(payload) },
    redo(payload) { undoStore.reapplyCadreDelete(payload) },
    describe(p, mode) {
      const name = (p.node && p.node.name) || `#${p.node && p.node.id}`
      const n = (p.members || []).length
      return mode === 'undo' ? `恢复职务：${name}（含 ${n} 名担任学生）` : `删除职务：${name}（含 ${n} 名担任学生）`
    },
    change() { return { type: 'full_reload' } }
  },

  // 职务 / 担任学生拖拽排序：payload { before, after, label }
  //   before/after = { cadres: [{ id, parent_id, sort_order }], members: [{ id, cadre_id, sort_order }] }
  // 一次拖拽会改动同一父级下多个兄弟的 sort_order（成员还会改 cadre_id），
  // 逐行 row_update 会把一步操作拆成好几条撤销记录，故按「受影响行的前后态」整批记一条。
  cadre_order: {
    validate({ before, after }) {
      if (!before || !after) return '参数不完整'
      if (!Array.isArray(before.cadres) || !Array.isArray(before.members)) return '参数不完整'
      if (!Array.isArray(after.cadres) || !Array.isArray(after.members)) return '参数不完整'
      return null
    },
    undo({ before }) { undoStore.applyCadreState(before) },
    redo({ after }) { undoStore.applyCadreState(after) },
    describe(p, mode) {
      if (p.label) return p.label
      return mode === 'undo' ? '恢复职务排序' : '调整职务排序'
    },
    change() { return { type: 'full_reload' } }
  },

  // Excel 批量导入职务：payload { cadres, members }，均为本次导入真正新建的行
  // （同名职务/已有成员只复用、不修改，因此不需要快照，也不会动到导入前的数据）。
  // undo = 删掉本次新建的行；redo = 按原 id 重建。
  cadre_import: {
    validate({ cadres, members }) {
      if (!Array.isArray(cadres) || !Array.isArray(members)) return '参数不完整'
      return null
    },
    undo(payload) { undoStore.restoreCadreImport(payload) },
    redo(payload) { undoStore.reapplyCadreImport(payload) },
    describe(p, mode) {
      const c = (p.cadres || []).length
      const m = (p.members || []).length
      return mode === 'undo' ? `撤销导入：${c} 个职务、${m} 名担任学生` : `重新导入：${c} 个职务、${m} 名担任学生`
    },
    change() { return { type: 'full_reload' } }
  },

  // 删除学生（级联）：payload = 后端 delete-with-relations 返回的 removed 快照
  //   { student, leaveRows, scoreRows, groupRows, cadreRows, seatCells, dutySlots }
  // 一次删除同时动 students / 请假 / 加减分 / 小组 / 班干部 / 座位 / 值日 七处：
  // 拆成七条 row_delete/grid_cell 会让用户按七次 Ctrl+Z 才回到原状，中途失败还会留下半删状态。
  // 所以撤销 = 一个事务里把七处一起回滚；重做 = 一个事务里再删一遍。
  student_cascade_delete: {
    validate({ student }) {
      if (!student || !Number.isInteger(student.id)) return '参数不完整';
      return null;
    },
    undo(payload) {
      const { seatCells, dutySlots } = payload;
      // 主表与四类关联由 restoreStudentCascade 插（外键顺序在 store 内）；
      // 座位/值日走 studentRelations 的 JSON 网格，必须与行插入同一事务 → 事务留在执行器。
      undoStore.runInTransaction(() => {
        undoStore.restoreStudentCascade(payload);
        restoreSeatCells(seatCells);
        restoreDutySlots(dutySlots);
      });
    },
    redo(payload) {
      const { student, seatCells } = payload;
      // 与 undo 对称：先删四类关联、清座位/值日，最后删主表（顺序与原实现一致）
      undoStore.runInTransaction(() => {
        undoStore.deleteStudentLinks(payload);
        clearSeatCells(seatCells);
        clearDutySlots(student);
        undoStore.deleteStudentRow(student.id);
      });
    },
    describe(p, mode) {
      const name = rowName(p.student);
      const n = ['leaveRows', 'scoreRows', 'groupRows', 'cadreRows']
        .reduce((sum, k) => sum + ((p[k] || []).length), 0)
        + (p.seatCells || []).length + (p.dutySlots || []).length;
      return mode === 'undo'
        ? `恢复学生：${name}（含 ${n} 条关联记录）`
        : `删除学生：${name}（含 ${n} 条关联记录）`;
    },
    change() { return { type: 'full_reload' } }
  },

  // 删除照片（移入应用内回收站）：payload { photo }。undo=从回收站搬回+还原索引；redo=再次移入回收站+删索引。
  photo_trash: {
    validate({ photo }) {
      if (!photo || !Number.isInteger(photo.id) || !photo.file_path) return '参数不完整'
      return null
    },
    async undo({ photo }) {
      // 文件搬移与索引插入必须同生共死：
      //   · 先搬文件、后插索引 → 索引插入失败时文件已归位，但库里没这条记录
      //     → 照片躺在磁盘上，界面里看不到也清不掉（用户以为删了，其实还在）。
      //   · 先插索引、后搬文件 → 搬文件失败时索引已恢复，但文件还在回收站
      //     → 界面里能看到这张照片，点开却是坏的（文件打不开）。
      //
      // 文件操作是 async，进不了 SQLite 事务，所以只能「先做不可逆的那步 + 失败时回退」。
      // 这里选「先搬文件」：搬文件成功后再插索引，插索引失败就把文件搬回收站退回去。
      const restored = await restoreToOriginal(photo);
      // 文件不在回收站（已被手动删掉 / 回收站被清空）→ 恢复不了。
      // 这时插索引等于造一条指向不存在文件的记录（点开会坏），
      // 所以按「恢复失败」处理，抛错让 flip 把 dir 改回去（记录仍可重试）。
      if (!restored) {
        // 上次撤销的文件搬移成功、索引回插失败，补偿搬回回收站也失败 →
        // 现在文件已回到原位、索引却缺失。重试时直接补索引，让这一步自愈，
        // 否则每次都报「文件不在回收站」永远撤不动（V11-P-02）。
        // 文件既不在回收站也不在原位（被手动删/回收站清空）才真是恢复不了。
        if (originalFileExists(photo)) {
          undoStore.reconcilePhotoIndex(photo)
          return
        }
        throw new Error('照片文件不在回收站，无法恢复');
      }
      try {
        undoStore.insertPhotoIndex(photo)
      } catch (err) {
        // 索引没插进去 → 把已归位的文件搬回收站，退回「文件在回收站、索引没有」的原状态
        if (restored) {
          try { await moveToTrash(photo); } catch (rollbackErr) {
            // 补偿也失败时文件已经归位、索引却没写回：不能只打日志让用户以为撤销失败且文件没了。
            // leftover 标记随 400 回给前端，界面提示「文件仍在原位置，可稍后重试」（A-002）。
            console.error('[undo] 照片索引插入失败后回退文件失败:', rollbackErr.message);
            // 收敛方向：文件已回原位 → 补索引就够了（与 redo 侧失败同一个归宿，
            // 所以 op 只有 restore_index 一种）；待办带上 photo，重启后能独立重试。
            throw fileLeftover('照片已恢复，但索引写入失败；文件仍在原位置，可稍后重试',
              { op: 'restore_index', payload: { photo } })
          }
        }
        throw err;
      }
    },
    async redo({ photo }) {
      // 同理：先删索引（DB），再搬文件；搬文件失败时把索引插回去。
      // 顺序与 undo 相反但同样要求「要么都做、要么都不做」。
      undoStore.deletePhotoIndex(photo.id);
      try {
        await moveToTrash(photo);
      } catch (err) {
        try {
          undoStore.insertPhotoIndex(photo)
        } catch (rollbackErr) {
          // 两次写都失败：文件没进回收站，索引在第一步已删。标 leftover 让界面说清文件还在原位置，
          // 否则用户以为照片丢了（A-002）。
          console.error('[undo] 照片移入回收站失败后回退索引失败:', rollbackErr.message);
          throw fileLeftover('照片未移入回收站，索引已清除；文件仍在原位置，可稍后重试',
            { op: 'restore_index', payload: { photo } })
        }
        throw err;
      }
      await deleteThumb(photo, dbManager.currentSlug()).catch(() => {}) // best-effort: 索引已删，缩略图清理失败可忽略
    },
    describe(p, mode) {
      const name = p.photo ? (p.photo.file_name || `#${p.photo.id}`) : ''
      return mode === 'undo' ? `恢复照片：${name}` : `删除照片：${name}`
    },
    change() { return { type: 'full_reload' } }
  },

  // 删除相册（仅删索引+缩略图，源文件留在磁盘）：payload { album, photos }。
  // undo=还原相册+照片索引（缩略图由 /thumb 按需重建）；redo=再次删除缩略图+索引。
  album_delete: {
    validate({ album, photos }) {
      if (!album || !Number.isInteger(album.id) || !Array.isArray(photos)) return '参数不完整'
      return null
    },
    async undo({ album, photos }) {
      // 相册 + 全部照片索引一起恢复（store 内一个事务，不留「相册已回、照片只回一半」）
      undoStore.insertAlbumWithPhotos(album, photos)
    },
    async redo({ album, photos }) {
      const slug = dbManager.currentSlug();
      // 缩略图先删（FS 副作用留在这里）；索引与相册行一起删（store 内一个事务）
      for (const ph of photos || []) await deleteThumb(ph, slug).catch(() => {}) // best-effort: 索引与相册行已删，缩略图清理失败可忽略
      undoStore.deleteAlbumWithPhotos(album.id)
    },
    describe(p, mode) {
      const name = p.album ? (p.album.name || `#${p.album.id}`) : ''
      const c = (p.photos || []).length
      return mode === 'undo' ? `恢复相册：${name}（${c} 项）` : `删除相册：${name}（${c} 项）`
    },
    change() { return { type: 'full_reload' } }
  },

  // 添加相册（触发后台扫描建索引）：payload { album }。undo=撤销添加（删索引+缩略图+停扫描）；redo=重新添加相册。
  // redo 不自动重扫（照片已被 undo 清掉，缩略图按需重建），用户可点「刷新」重扫。
  album_add: {
    validate({ album }) {
      if (!album || !Number.isInteger(album.id)) return '参数不完整'
      return null
    },
    async undo({ album }) {
      const photos = undoStore.albumPhotosBrief(album.id)
      const slug = dbManager.currentSlug();
      for (const ph of photos) await deleteThumb(ph, slug).catch(() => {}) // best-effort: 索引与相册行已删，缩略图清理失败可忽略
      // 撤销「添加相册」：照片索引与相册行一起删，避免只删了一半导致孤儿索引。
      undoStore.deleteAlbumWithPhotos(album.id)
      const albumRouter = require('../album')
      if (albumRouter && albumRouter.cancelScan) albumRouter.cancelScan(album.id)
    },
    redo({ album }) {
      // kind 必须一起还原：虚拟相册没有文件夹，重做时不能去扫路径（会白跑一轮扫描）
      const kind = undoStore.insertAlbumRow(album)
      if (kind === 'virtual') return
      // 重做=重新加入文件夹，触发该相册的增量扫描（由前端轮询逐步显示）
      const albumRouter = require('../album')
      if (albumRouter && albumRouter.startScan) albumRouter.startScan(album.id)
    },
    describe(p, mode) {
      const name = p.album ? (p.album.name || `#${p.album.id}`) : ''
      return mode === 'undo' ? `撤销添加相册：${name}` : `重新添加相册：${name}`
    },
    change() { return { type: 'full_reload' } }
  },

  // 移动照片索引到另一个相册：payload { target_album_id, target_album_name, records }。
  // records 每项记录来源行与本次动作（inserted=目标侧新增；source_removed=来源是虚拟相册、索引已被搬走）。
  // undo=删掉目标侧新增的索引 + 还原被搬走的来源索引；redo=再做一遍。全程只动 album_photos，不碰文件。
  album_photo_move: {
    validate({ target_album_id, records }) {
      if (!Number.isInteger(target_album_id) || !Array.isArray(records)) return '参数不完整'
      return null
    },
    // 目标侧删除与来源侧还原同一事务（store 内），半途失败不会出现「两边都没有」。
    // redo 的 thumb_path 恒为空：插回目标侧的是新行，缩略图由 /thumb 按需生成。
    async undo({ target_album_id, records }) { undoStore.restoreAlbumPhotoMove(target_album_id, records) },
    async redo({ target_album_id, records }) { undoStore.reapplyAlbumPhotoMove(target_album_id, records) },
    describe(p, mode) {
      const name = p.target_album_name ? `「${p.target_album_name}」` : ''
      const count = (p.records || []).length
      return mode === 'undo' ? `撤销移动照片索引${name}（${count} 张）` : `移动照片索引${name}（${count} 张）`
    },
    change() { return { type: 'full_reload' } }
  }
}

module.exports = { executors, ALLOWED_TABLES, DOC_TABLES, GRID_SOURCES }
