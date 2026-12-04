// 请求入口的单值/列表规则（v11 · F 类）
//
// 这些规则过去散在各路由里手写：小组名不设长、reorder 的 ids 不过滤、日期参数
// 非法时静默退化成「今天」、导出 zip 条目数不设上限。收在一处后新增入口只需调
// 同一函数，列级规则继续留在 services/sanitize.js 的 COLUMN_RULES。
//
// 校验失败一律 clientError（status=400）：用户填错数据与服务器故障要分开。
const { clientError } = require('./sendError')
const { cleanText } = require('../services/sanitize')

const MAX_SHORT_NAME = 50
const MAX_ID_LIST = 2000
const MAX_ZIP_ENTRIES = 2000

/** 自由文本短名：清洗 + 长度上限，空值回 fallback。 */
function shortName(value, label, fallback = '') {
  const s = cleanText(value == null ? '' : value).slice(0, MAX_SHORT_NAME)
  return s || fallback
}

/** 严格短名：清洗后超长抛 400（不静默截断），空值回 fallback。
 *  V11.2-06/07：同一字段的多条写入入口必须同一口径 —— 有的截断到 50、有的 400 拒绝、
 *  有的不设上限，导致超长名字在单条入口被悄悄砍短、换条入口却能原样入库。统一为
 *  「>50 一律 400 拒绝并提示」，用户能看见失败并改短，不产生静默数据变化。 */
function strictShortName(value, label, fallback = '') {
  const raw = cleanText(value == null ? '' : value)
  if (raw.length > MAX_SHORT_NAME) throw clientError(`${label}不能超过 ${MAX_SHORT_NAME} 个字`)
  return raw || fallback
}

/** 整表排序用的 id 列表：正整数、去重、条数上限。 */
function positiveIds(ids, label = 'ids', max = MAX_ID_LIST) {
  if (!Array.isArray(ids) || ids.length === 0) throw clientError(`${label} 不能为空`)
  if (ids.length > max) throw clientError(`${label} 不能超过 ${max} 项`)
  const out = ids.map(Number)
  if (out.some((n) => !Number.isInteger(n) || n <= 0)) throw clientError(`${label} 必须是正整数`)
  if (new Set(out).size !== out.length) throw clientError(`${label} 不能重复`)
  return out
}

/** 查询参数里的日期：严格 YYYY-MM-DD，空串表示「不指定」，非法直接拒绝。 */
function dayParam(value, label = '日期') {
  if (value == null || value === '') return ''
  const s = String(value).trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw clientError(`${label} 格式应为 YYYY-MM-DD`)
  const utc = new Date(`${s}T00:00:00Z`)
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 10) !== s) {
    throw clientError(`${label} 不是有效日期`)
  }
  return s
}

/** 导出 zip 的条目数上限：base64 逐条解码进内存，不设上限可被大包打爆。 */
function assertEntryLimit(entries) {
  const n = Array.isArray(entries) ? entries.length : 0
  if (n > MAX_ZIP_ENTRIES) throw clientError(`导出条目不能超过 ${MAX_ZIP_ENTRIES} 项`)
  return n
}

module.exports = { MAX_SHORT_NAME, MAX_ID_LIST, MAX_ZIP_ENTRIES, shortName, strictShortName, positiveIds, dayParam, assertEntryLimit }
