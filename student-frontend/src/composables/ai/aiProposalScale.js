// =========================================================================
// aiProposalScale.js —— 「这次改动有多大」的唯一口径 + 大批量确认闸门
//
// 为什么需要：
//   「完全权限」档位下，写提案在流一结束就自动执行（aiChat.js），删 1 行和
//   删 50 行待遇一模一样，界面上一个字都不问。单次提问能删的上限是 50 条
//   （propose_delete_many），一轮里还能调 12 次工具 —— 多问几轮就能把整个班清空。
//   撤销栈虽然有 30 天，但「当场发现」这个前提对自动执行不成立：没人盯着。
//
// 闸门只拦「量级」，不拦能力：
//   超过阈值的提案不自动执行，退回成待确认状态（与「全部审批」档同一张确认卡），
//   老师点一下照常执行，不多一步额外的弹窗。整库还原不在量级判断内 —— 它不可撤销，
//   永远要确认（原代码注释也写着「须老师已确认」，但全权限下会被自动执行，是漏洞）。
//
// 统计口径只认「记录条数」：
//   行级表（students / leaves / scores…）的 add / update / delete 各算 1 条；
//   整块表（json / doc）是按 id 覆盖某一列，一次只换一行里的几列，条数没有意义，
//   卡片里的表格预览才是判断依据，因此不计入量级。
// =========================================================================

// 超过这么多条记录，即使完全权限也强制确认一次。
// 取 20：整组（6 人）、一个班的值日格（30 格）这类常见批量里，20 条以内多是
// 常规增删；到 20 条以上基本是「清空 / 重置 / 全班改一遍」级别的动作，值得停一下。
export const BULK_CONFIRM_ROWS = 20

// 一条提案会动多少条记录 → { rows, deletes, kind }
//   rows=受影响记录数（整库还原为 Infinity，因为「多少条」已不适用）
//   deletes=其中的删除条数，用于提示文案区分「删了 N 条」与「改了 N 条」
export function proposalScale(p) {
  if (!p || typeof p !== 'object') return { rows: 0, deletes: 0, kind: '' }

  // 整库还原：覆盖当前全部数据且不可撤销，不看条数，一律要确认
  if (p.kind === 'snapshot_restore') return { rows: Infinity, deletes: Infinity, kind: 'restore' }

  // 跨表批量：ops 里每条 add / update / delete / doc 都算一次改动
  if (p.kind === 'batch_ops') {
    const ops = Array.isArray(p.ops) ? p.ops : []
    let deletes = 0
    for (const op of ops) { if (op && op.action === 'delete') deletes++ }
    return { rows: ops.length, deletes, kind: 'batch' }
  }

  // 单表批量：propose_add_many / propose_update_many / propose_delete_many
  if (p.batch) {
    const d = p.data && typeof p.data === 'object' ? p.data : {}
    if (p.operation === 'delete') {
      const n = Array.isArray(d.ids) ? d.ids.length : 0
      return { rows: n, deletes: n, kind: 'delete' }
    }
    if (p.operation === 'update') {
      const n = Array.isArray(d.updates) ? d.updates.length : (Array.isArray(p.diffs) ? p.diffs.length : 0)
      return { rows: n, deletes: 0, kind: 'update' }
    }
    if (p.operation === 'add') {
      return { rows: Array.isArray(d.rows) ? d.rows.length : 0, deletes: 0, kind: 'add' }
    }
  }

  // 整块写：按 id 覆盖列，条数无意义（见文件头）
  if (p.kind === 'json' || p.kind === 'doc') return { rows: 1, deletes: 0, kind: 'doc' }

  // 单条写入（含单条删除）
  return { rows: 1, deletes: p.operation === 'delete' ? 1 : 0, kind: p.operation || '' }
}

// 是否该停下来问一次（完全权限下也问）
export function needsManualConfirm(p, threshold = BULK_CONFIRM_ROWS) {
  return proposalScale(p).rows > threshold
}

// 确认卡 / 提示条上的一句话：只说「动多少、为什么停下」，不解释机制。
// 未触发闸门时返回空串，调用方直接隐藏。
export function bulkConfirmNote(p) {
  const s = proposalScale(p)
  if (s.kind === 'restore') return '整库还原会覆盖当前全部数据且无法撤销，需你确认'
  if (!(s.rows > BULK_CONFIRM_ROWS)) return ''
  const head = s.deletes > 0 && s.deletes === s.rows
    ? `本次将删除 ${s.rows} 条记录`
    : `本次将改动 ${s.rows} 条记录${s.deletes > 0 ? `（含删除 ${s.deletes} 条）` : ''}`
  return `${head}，超过完全权限的自动执行上限（${BULK_CONFIRM_ROWS} 条），已暂停等你确认`
}
