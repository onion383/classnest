// =========================================================================
// dataChanged.js —— AI 写入后「数据已变」的全局失效信号
//
// 事故：AI 提案落库走自己的执行器（aiExec.js），成功后只记撤销 + 发反馈；
// 各数据页被 KeepAlive 缓存，既不会重新 onMounted，也没人通知它们重拉。
// 结果就是用户亲眼看着 AI 写了课表，界面还是旧的，必须手动点刷新。
//
// 这里只定义「表 → 数据域」的映射与一个 window 事件；不碰 axios、不碰路由。
// 谁写入谁广播（aiExec 成功/部分成功时调用），谁显示谁订阅（useUndoShortcut
// 在页面挂载时登记监听，KeepAlive 取消激活也不摘，所以后台页也会更新）。
// =========================================================================

export const DATA_CHANGED_EVENT = 'classnest:data-changed'
export const ALL_DOMAINS = '*'

// AI 表 key → 页面数据域。只列有对应业务页的表；前端设置/技能/相册等
// 要么立即生效、要么不在 AI 写入范围内，不需要发数据失效事件。
export const AI_TABLE_DOMAINS = Object.freeze({
  students: 'students',
  cadres: 'cadres',
  cadre_members: 'cadres',
  leave_records: 'leaves',
  score_records: 'scores',
  fee_records: 'fee',
  activities: 'activities',
  countdowns: 'activities',
  groups: 'groups',
  group_members: 'groups',
  group_dimensions: 'groups',
  schedule: 'schedule',
  master_schedule: 'schedule',
  schedule_history: 'schedule',
  seat_layout: 'seats',
  seat_template: 'seats',
  seat_weight: 'seats',
  seat_history: 'seats',
  duty_settings: 'duty',
  duty_layout: 'duty',
  duty_template: 'duty',
  duty_weight: 'duty',
})

export function domainForAiTable(table) {
  return AI_TABLE_DOMAINS[String(table || '')] || null
}

/**
 * 一次提案执行影响到哪些数据域。
 * 整库还原无法逐表推断，直接广播全量；批量提案按每条 op 的表去重。
 */
export function domainsForProposal(proposal) {
  if (!proposal) return []
  if (proposal.kind === 'snapshot_restore') return [ALL_DOMAINS]
  if (proposal.kind === 'batch_ops') {
    const set = new Set()
    for (const op of (Array.isArray(proposal.ops) ? proposal.ops : [])) {
      const d = domainForAiTable(op && op.table)
      if (d) set.add(d)
    }
    return [...set]
  }
  // 单表批量修改（operation === 'update' && batch）也带 table，走下面同一条。
  const d = domainForAiTable(proposal.table)
  return d ? [d] : []
}

/** 本次变化是否需要刷新这个页面。'*' 命中所有页；空 accepted 表示不订阅。 */
export function shouldRefresh(domains, accepted) {
  const changed = Array.isArray(domains) ? domains : (domains ? [domains] : [])
  if (changed.includes(ALL_DOMAINS)) return true
  const want = Array.isArray(accepted) ? accepted : (accepted ? [accepted] : [])
  return want.some((d) => changed.includes(d))
}

/**
 * 广播失效事件。payload 用 CustomEvent.detail 传，避免把域塞进事件名。
 * 返回 detail 供测试/调用方确认；没有 window（node 单测）时静默返回 null。
 */
export function dispatchDataChanged(domains) {
  const changed = Array.isArray(domains) ? domains : (domains ? [domains] : [])
  if (!changed.length || typeof window === 'undefined') return null
  const detail = { domains: changed }
  window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT, { detail }))
  return detail
}
