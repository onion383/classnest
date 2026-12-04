// 值日网格预览的纯还原逻辑：把「按模式分键」的 cells/settings 还原成 GridView 的行与列头。
// 抽出来是为了真跑测试（含嵌套 JSON 文本 / 逗号分隔姓名），组件里只负责取数与套样式。
import { cleanColumns, unpackDutyModeField } from './dutyColumns.js'

export const DUTY_DEFAULT_DAYS = ['周一', '周二', '周三', '周四', '周五']

function parseMaybeJson(v) {
  if (typeof v !== 'string') return v
  try { return JSON.parse(v) } catch (e) { return v }
}

// AI 可能写数组，也可能写「张三、李四」这类分隔文本；统一成数组再拆行。
function namesOf(v) {
  const raw = parseMaybeJson(v)
  if (Array.isArray(raw)) return raw.map((x) => (x == null ? '' : String(x))).filter(Boolean)
  if (raw == null) return []
  const s = String(raw).trim()
  if (!s) return []
  return s.split(/[、,，;；\n]+/).map((x) => x.trim()).filter(Boolean)
}

/**
 * @param {any} cellsField 原始 cells 列（可能是 JSON 文本、模式 map）
 * @param {any} settingsField 原始 settings 列
 * @param {'daily'|'big'} mode 预览模式
 * @returns {{colHeaders:string[], rows:any[], mode:string}|null} GridView 数据；无项目时 null
 */
export function buildDutyGrid(cellsField, settingsField, mode) {
  const cells = unpackDutyModeField(cellsField, mode)
  const settings = unpackDutyModeField(settingsField, mode)
  const items = Object.keys(cells)
  if (!items.length) return null
  let days = cleanColumns(settings.days || [])
  if (!days.length) {
    const seen = []
    items.forEach((it) => Object.keys(cells[it] || {}).forEach((d) => { if (!seen.includes(d)) seen.push(d) }))
    days = seen.length ? seen : DUTY_DEFAULT_DAYS
  }
  const rows = []
  items.forEach((name) => {
    const perDay = cells[name] || {}
    // 同一天多人时拆成多行，首行跨行合并显示项目名（与值日页一致）
    let n = 1
    days.forEach((d) => { n = Math.max(n, namesOf(perDay[d]).length) })
    for (let k = 0; k < n; k++) {
      rows.push({
        _rowKey: `${name}_${k}`,
        label: name,
        _isReadonly: true,
        _rowHeaderRowSpan: k === 0 ? n : 0,
        cells: days.map((d) => ({ course: namesOf(perDay[d])[k] || '' })),
      })
    }
  })
  return { colHeaders: days, rows, mode }
}
