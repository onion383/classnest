// 表头列筛选的纯判定逻辑（供 DynamicTable.vue 与判据共用，真跑行为而非正则扫描）
//
// 每列有两个独立且叠加的约束，全部满足才算命中：
//   1. 勾选集 columnFilters.get(field)：允许出现的值集合（没有该键 = 不按勾选过滤）
//   2. 搜索关键字 columnKeywords.get(field)：该列正在搜的关键字（子串匹配，大小写不敏感）
//
// 「搜索即筛选」：在筛选面板搜索框输入「陈」，表格立刻只留姓名命中「陈」的行，
// 而不是只缩窄值列表、表格纹丝不动。关键字与勾选集叠加，二者都满足才显示。
// 两者都按列存 Map（同生命周期）：关掉筛选面板不清空，重开仍保留；清除筛选才清。

// 单元格值统一成字符串比较：null / undefined 视为空白（空串）
export function cellFilterValue(row, field) {
  const v = row ? row[field] : undefined
  return v == null ? '' : String(v)
}

// 关键字子串匹配：大小写不敏感，空关键字视为不筛（恒真）
export function matchFilterKeyword(value, keyword) {
  const kw = String(keyword || '').trim().toLowerCase()
  if (!kw) return true
  return String(value == null ? '' : value).toLowerCase().includes(kw)
}

// 单行是否命中某一列的筛选（勾选集 + 关键字）
export function matchColumnFilter(row, field, sel, keyword) {
  const v = cellFilterValue(row, field)
  if (sel && !sel.has(v)) return false
  if (!matchFilterKeyword(v, keyword)) return false
  return true
}

// 一行是否命中所有列的筛选（勾选集 + 关键字逐列 AND）
export function matchAllColumnFilters(row, columnFilters, columnKeywords) {
  const cols = new Set([...columnFilters.keys(), ...columnKeywords.keys()])
  for (const f of cols) {
    if (!matchColumnFilter(row, f, columnFilters.get(f), columnKeywords.get(f) || '')) return false
  }
  return true
}

// 统计某一列的候选值及其出现次数；只统计通过「其它列筛选」的行。
// 本列关键字也让值列表跟着收窄，使值列表与表格一致（搜「陈」则值列表只剩陈嘉豪/陈嘉禾）。
export function buildFilterOptions(rows, field, columnFilters, columnKeywords, compareFilterValue) {
  const others = [...new Set([...columnFilters.keys(), ...columnKeywords.keys()])].filter(f => f !== field)
  const kw = columnKeywords.get(field) || ''
  const counts = new Map()
  for (const r of rows || []) {
    if (r._isSeparator || r._isNew) continue
    if (!others.every(f => matchColumnFilter(r, f, columnFilters.get(f), columnKeywords.get(f) || ''))) continue
    const v = cellFilterValue(r, field)
    if (!matchFilterKeyword(v, kw)) continue
    counts.set(v, (counts.get(v) || 0) + 1)
  }
  const sel = columnFilters.get(field)
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count, selected: !sel || sel.has(value) }))
    .sort((a, b) => compareFilterValue(a.value, b.value))
}

// 不受本列关键字影响的完整列选项：作为勾选取反起点、「全勾 == 不筛选」判定，
// 以及面板底部「已选 X/Y」的分母。关键字只参与显示与表格过滤，不参与取反集合。
export function buildFullFilterOptions(rows, field, columnFilters, columnKeywords, compareFilterValue) {
  const kw = new Map(columnKeywords)
  kw.delete(field)
  return buildFilterOptions(rows, field, columnFilters, kw, compareFilterValue)
}
