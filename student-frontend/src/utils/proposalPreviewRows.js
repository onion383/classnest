// doc 类写入提案（settings/cells/items 等整块 JSON）的预览行：把嵌套对象展开成
// 「字段 → 模式 → 项 → 旧值/新值」，避免把整个 values 对象 JSON.stringify 成一坨文本。
// 纯函数，真跑判据见 testjs/units/ai/doc-proposal-preview.test.js。

const MODE_LABEL = { daily: '日常值日', big: '大扫除' }
// 提案展示层把「库里 0/1、模型可能给 true/false」的布尔字段翻成「是/否」。
// 只改展示，不改 proposal.payload，确认后落库的仍是原值。
const BOOL_FIELDS = new Set(['包含这一天'])

export function displayProposalField(field, value) {
  if (!BOOL_FIELDS.has(field)) return value
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (value === 1 || value === '1' || String(value).toLowerCase() === 'true') return '是'
  if (value === 0 || value === '0' || String(value).toLowerCase() === 'false') return '否'
  return value
}

function parseMaybeJson(v) {
  if (typeof v !== 'string') return v
  try { return JSON.parse(v) } catch (e) { return v }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// propose_batch 的整块写入 op 里，只有网格家族（duty_layout / schedule / seat_* …）
// 需要改交给 AiGridPreview；设置表仍按字段逐项 diff。gridTables 由调用方传入，
// 真源是 AiGridPreview 导出的 GRID_TABLES，避免在这里抄第二份清单。
export function selectBatchGridDocOps(ops, gridTables) {
  const set = new Set(Array.isArray(gridTables) ? gridTables : [])
  return (Array.isArray(ops) ? ops : []).filter((op) =>
    !!op && op.action === 'doc' && set.has(op.table)
    && !!op.values && typeof op.values === 'object' && !Array.isArray(op.values))
}

// propose_batch 的跨表 ops → 按表分组的行式表格数据。
// 隐藏字段由调用方传入真源 isHiddenProposalField（这里不 import，保持纯函数可单独真跑）。
export function buildBatchOpTables(ops, isHidden = () => false) {
  const hidden = typeof isHidden === 'function' ? isHidden : () => false
  const order = []
  const groups = new Map()
  const addKey = (keys, name) => {
    const k = String(name || '')
    if (k && !keys.includes(k)) keys.push(k)
  }
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== 'object') continue
    const table = String(op.table || '')
    if (!groups.has(table)) {
      const group = { table, keys: [], rows: [] }
      groups.set(table, group)
      order.push(table)
    }
    const group = groups.get(table)
    const action = String(op.action || '')
    const row = { 操作: { add: '新增', update: '修改', delete: '删除', doc: '整块写入' }[action] || action || '操作' }
    const id = op.id != null ? op.id : (op.data && op.data.id)
    if (id != null) { row['记录'] = `#${id}`; addKey(group.keys, '记录') }
    const before = isPlainObject(op.before) ? op.before : {}
    const changes = action === 'update' ? (op.changes || (op.data && op.data.changes) || {}) : {}
    let values = {}
    if (action === 'add') values = op.data || {}
    else if (action === 'update') values = changes
    else if (action === 'delete') values = before
    else if (action === 'doc') values = op.values || {}
    // 列取「旧行 + 新值」的并集，按旧行原始顺序优先——删除/修改也能看到完整一行。
    for (const source of [before, values]) {
      if (!isPlainObject(source)) continue
      for (const key of Object.keys(source)) {
        if (hidden(key) || key === 'id') continue
        addKey(group.keys, key)
      }
    }
    const diffs = new Map()
    for (const d of Array.isArray(op.diff) ? op.diff : []) if (d && d.field) diffs.set(d.field, d)
    for (const name of group.keys) {
      if (name === '记录') continue
      const d = diffs.get(name)
      if (d) {
        const from = previewCellText(displayProposalField(name, d.from))
        const to = previewCellText(displayProposalField(name, d.to))
        row[name] = { from, to, changed: from !== to }
      } else if (Object.prototype.hasOwnProperty.call(before, name)) {
        row[name] = displayProposalField(name, before[name])
      } else if (isPlainObject(values)) {
        row[name] = displayProposalField(name, values[name])
      }
    }
    group.rows.push(row)
  }
  return order.map((table) => {
    const group = groups.get(table)
    return {
      table,
      fields: [{ name: '操作' }, ...group.keys.map((name) => ({ name, slot: 'batchDiffCell' }))],
      rows: group.rows,
    }
  })
}

// propose_update_many 的 diffs:[{id, diff:[{field,from,to}]}] → 行式表格数据。
// 列取所有变更字段的并集（保持首次出现顺序），行按记录；只保留有变更的单元格。
export function buildBatchUpdateTable(diffs) {
  const columns = []
  const rows = []
  for (const u of Array.isArray(diffs) ? diffs : []) {
    const cells = {}
    for (const d of Array.isArray(u && u.diff) ? u.diff : []) {
      if (!d || !d.field) continue
      if (!columns.includes(d.field)) columns.push(d.field)
      const from = previewCellText(displayProposalField(d.field, d.from))
      const to = previewCellText(displayProposalField(d.field, d.to))
      cells[d.field] = { from, to, changed: from !== to }
    }
    rows.push({ id: (u && u.id) != null ? u.id : '', cells })
  }
  return { columns, rows }
}

export function previewCellText(v) {
  if (v == null || v === '') return '空'
  const raw = parseMaybeJson(v)
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw.map((x) => (x == null ? '' : String(x))).filter(Boolean).join('、') || '空'
  if (isPlainObject(raw)) {
    try { return JSON.stringify(raw) } catch (e) { return String(raw) }
  }
  return String(raw)
}

function atPath(obj, path) {
  if (!isPlainObject(obj) || !path) return undefined
  return obj[path]
}

/**
 * @param {object} values 提案的新值（已由调用方过滤内部字段）
 * @param {object} before 改动前的值，可空
 * @returns {{field:string, mode:string, item:string, from:string, to:string}[]}
 */
export function buildDocPreviewRows(values, before) {
  const out = []
  const next = parseMaybeJson(values)
  const prev = parseMaybeJson(before)
  if (!isPlainObject(next)) return out
  for (const [field, raw] of Object.entries(next)) {
    const v = parseMaybeJson(raw)
    const b = isPlainObject(prev) ? parseMaybeJson(prev[field]) : undefined
    if (isPlainObject(v) && (v.daily != null || v.big != null)) {
      // 按模式分键的字段：每个模式再按第一层项展开，如 weekday / groupCount
      for (const mode of ['daily', 'big']) {
        const data = parseMaybeJson(v[mode])
        const oldData = isPlainObject(b) ? parseMaybeJson(b[mode]) : undefined
        if (isPlainObject(data)) {
          for (const [item, val] of Object.entries(data)) {
            out.push({
              field, mode: MODE_LABEL[mode] || mode, item,
              from: previewCellText(atPath(oldData, item)), to: previewCellText(val),
            })
          }
        } else if (data != null) {
          out.push({
            field, mode: MODE_LABEL[mode] || mode, item: '',
            from: previewCellText(oldData), to: previewCellText(data),
          })
        }
      }
    } else if (isPlainObject(v) || Array.isArray(v)) {
      for (const [item, val] of Object.entries(v)) {
        out.push({
          field, mode: '', item,
          from: previewCellText(isPlainObject(b) ? b[item] : undefined), to: previewCellText(val),
        })
      }
    } else {
      out.push({ field, mode: '', item: '', from: previewCellText(b), to: previewCellText(v) })
    }
  }
  return out
}
