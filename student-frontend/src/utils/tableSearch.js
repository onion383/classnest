// ===== 表格关键字搜索：过滤与「搜索无结果」判定 =====
// 抽成独立纯函数的原因：useTableCRUD 依赖 Vue 生命周期 + 后端接口，Node 下无法直接 import；
// 而「搜不到东西时该显示什么」是分支最多的判定（本来就空 vs 被筛空），必须有单测兜住。

// 搜索文本归一：NFKC 折叠全半角、去掉所有空白、转小写。
// 与后端 services/searchQuery.js 的 normSearchText 同口径（Q1-03）：
// 「张 三」能搜到「张三」，「S１００１」能搜到「S1001」。
import { pinyinHit } from './pinyinSearch.js'

export function normSearchText(v) {
  if (v == null) return ''
  return String(v).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

// 学生候选下拉的统一匹配口径（V9-I-11/12）：归一化子串 + 拼音（全拼/首字母）。
// 过去六处下拉各写一份：有的只 toLowerCase.includes，有的 normSearchText 但不带拼音，
// 同一批输入在不同弹窗得到不同候选。所有学生候选项都走这里，改口径只改一处。
export function studentCandidateHit(name, keyword) {
  const kw = normSearchText(keyword)
  if (!kw) return true
  const raw = String(name == null ? '' : name)
  return normSearchText(raw).includes(kw) || pinyinHit(raw, kw)
}

// 按行对象缓存「字段值的归一化形式」。
//
// 为什么需要：过滤要对**每一行**做一次归一 + substring。
//   substring 本身不要钱，归一化要 —— 大表（几千行）每次过滤都重新分配一遍
//   字符串，纯浪费。
//   而表格的行对象是**引用复用**的（见 useTableCRUD 的 displayList：不再逐行 {...} 拷贝），
//   所以同一行在多次过滤之间是**同一个对象** → 缓存能命中。
//
// 失效策略：缓存里同时存原值，下次比对 —— 原值变了就重算。
//   （只按对象引用缓存会踩坑：行对象引用不变但字段值被改，缓存就 stale 了，
//     搜索结果会停留在旧值上 —— 那比不做缓存更糟。）
const lowerCache = new WeakMap()

/** 取某行某字段的归一化形式（带缓存；值变了自动失效） */
function lowerOf(row, field) {
  const raw = row[field]
  if (raw == null) return ''
  let byField = lowerCache.get(row)
  if (!byField) { byField = new Map(); lowerCache.set(row, byField) }
  const hit = byField.get(field)
  if (hit && hit.raw === raw) return hit.lower
  const lower = normSearchText(raw)
  byField.set(field, { raw, lower })
  return lower
}

// 按关键字过滤行：不区分大小写的子串匹配（含拼音）；单元格值为 null/undefined 视为不匹配。
// 关键字为空 → 原样返回（不过滤）。
//
// 没选搜索列时**搜所有列**（排除内部主键 `id`），而不是原样返回：
// 旧实现 `if (!field || !keyword) return rows` 会把用户已经输入的关键字静默丢掉，
// 界面上看起来「搜了但没反应」，也不给任何提示（C-027）。全列搜与全局搜索、
// 候选下拉的口径一致，用户不必先去选列再搜。
export function filterRowsByKeyword(rows, field, keyword) {
  const kw = normSearchText(keyword)
  if (!kw) return rows
  return rows.filter((s) => {
    if (!s) return false
    const fields = field ? [field] : Object.keys(s).filter((k) => k !== 'id')
    return fields.some((f) => {
      const val = s[f]
      if (val == null) return false
      // 与全局搜索同口径：文字子串 + 拼音（全拼/首字母）都算命中（Q1-01）
      return lowerOf(s, f).includes(kw) || pinyinHit(val, kw)
    })
  })
}

// 「搜索无结果」：有关键字在搜、搜出来 0 行、且表里本来是有数据的。
//
// 关键：表里本来就没数据时**不算**搜索无结果。那种情况该说「还没有 XX 数据」（提示去添加），
// 而不是「暂无搜索结果」（让用户去清搜索，清了也还是空，等于给了个没用的按钮）。
//
// field/keyword 必须与 filterRowsByKeyword 用的是同一份，否则会出现
// 「提示无结果但表里其实有行」的矛盾（过滤口径和判定口径不一致）。
// 未选列也算「在搜」：filterRowsByKeyword 此时按全列匹配，两边口径保持一致。
export function isSearchNoResult(rows, filtered, field, keyword) {
  if (!keyword) return false
  if (!rows || rows.length === 0) return false
  return !filtered || filtered.length === 0
}
