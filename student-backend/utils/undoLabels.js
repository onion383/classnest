// =========================================================================
// undoLabels.js —— 撤销面板的「页面级 key → 中文名」补充映射
//
// 撤销 key 有两套命名空间：
//   · 数据表 key（students / seat_layout / widget_settings …）—— 由 ai.constants 的
//     READ_TABLE_SPECS 派生，与「AI/MCP 数据权限」面板同源；
//   · 页面级 key —— 整块操作按页面登记（group_manage 分组结构、album 相册增删），
//     以及更早直接拿中文当 key 的历史记录（班干部 / 座位表 / 系统设置 / 值日表 / 课程表）。
// 后者不属于数据表，塞进 READ_TABLE_SPECS 会污染权限面板，所以只在这一层补标题。
//
// 本文件刻意不 require 任何东西（纯常量）：undo.js 顶层会初始化数据库，测试没法直接
// require 它；映射单独成文件才能被判据直接校验。判据见
// testjs/units/backend/undo-table-labels.test.js。
// =========================================================================

const EXTRA_UNDO_LABELS = {
  group_manage: '分组管理',
  album: '班级相册',
  班干部: '班干部职务',
  座位表: '座位表',
  值日表: '值日表',
  课程表: '课程表',
}

// 「系统设置」曾经也在这里（映射到自己，因为 key 本身就是中文）。
// 2026-12-13 已把库里的 key='系统设置' 统一成 'widget_settings' —— 那些记录的
// payload.table 本来就是 widget_settings，只是早期代码拿页面中文名当 key 用。
// 统一后它由 READ_TABLE_SPECS 提供中文名（widget_settings → 系统设置），
// 所以这里不再保留，否则是一条永远命中不到的死映射。
// 0.1.0 尚未发版，所以没走 migrations 的版本链（基线仍是 v1），只在本地库上一次性迁移；
// 万一将来从旧快照恢复出残留 key，前端原样显示「系统设置」仍是中文，不会露英文。

module.exports = { EXTRA_UNDO_LABELS }
