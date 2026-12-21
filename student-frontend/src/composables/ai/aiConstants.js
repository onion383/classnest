// AI 提问里内置「其他」补充项的哨兵值与标签：选中它即展开输入框，
// 用户填写的自由文本随答案一起回传给 AI（单选/多选均支持）
export const ASK_OTHER_KEY = '__other__'
export const ASK_OTHER_LABEL = '其他'

// 可写表的执行端点（与后端 propose_write 白名单保持一致）
export const EXEC = {
  students: { url: '/api/students', undoKey: 'students' },
  fee_records: { url: '/api/fee-records', undoKey: 'fee_records' },
  activities: { url: '/api/activities', undoKey: 'activities' },
  countdowns: { url: '/api/countdowns', undoKey: 'countdowns' },
  leave_records: { url: '/api/leaves', undoKey: 'leave_records' },
  score_records: { url: '/api/scores', undoKey: 'score_records' },
  cadres: { url: '/api/cadres', undoKey: 'cadres' },
}
// 提案展示层屏蔽的内部字段（后端真源 routes/ai/ai.constants.js#AI_HIDDEN_FIELDS）。
// 关联外键 / 排序 / 时间戳 / 技术标记不出现在 AI 提案表与 MCP 确认卡里，
// 业务列照常显示。只影响展示，不影响提案生成与落库。
// 两端由 front-back-constant-parity.test.js 真跑双向对账，加字段只改两处。
export const AI_HIDDEN_FIELDS = [
  'id', 'position', 'sort_order', 'student_id', 'parent_id',
  'cadre_id', 'group_id', 'dimension_id', 'album_id',
  'is_provisional', 'created_at', 'source', '__v',
]
export function isHiddenProposalField(name) {
  return AI_HIDDEN_FIELDS.includes(String(name == null ? '' : name))
}

// 表中文名：与后端 READ_TABLE_SPECS.label（AI/MCP 权限面板真源）逐字对齐，
// 由 front-back-constant-parity.test.js 真跑对账钉死。曾手抄另一套（学生/班费记录/加分扣分记录），
// 同一张表在权限面板和提案里两种叫法——要改名先改后端规格，这里只做镜像。
export const LABELS = {
  students: '学生名单', fee_records: '班费收支', activities: '班级活动', countdowns: '倒计时',
  leave_records: '请假记录', score_records: '加分扣分', cadres: '班干部职务',
  groups: '分组名单', group_members: '小组成员', group_dimensions: '分组维度', cadre_members: '班干部任职',
  semesters: '学期列表',
  schedule: '当前课表', master_schedule: '主课表模板', schedule_history: '历史课表',
  seat_layout: '当前座位表', seat_template: '座位模板', seat_draft: '座位草稿', seat_draft_master: '模板表草稿',
  seat_weight: '座位权重', seat_history: '座位历史',
  duty_settings: '值日设置', duty_layout: '当前值日表', duty_template: '值日模板',
  duty_weight: '值日权重', duty_draft: '值日草稿', duty_history: '值日历史',
  albums: '班级相册', album_photos: '相册照片', undo_history: '撤销历史',
  widget_settings: '系统设置',
}
// 整块写入（非行式表）对应的撤销分组 key，与各业务页 Ctrl+Z 的分组保持一致
export const DOC_UNDO_KEY = {
  schedule: '课程表', master_schedule: '课程表',
  seat_layout: '座位表', seat_template: '座位表', seat_weight: '座位表',
  duty_settings: '值日表', duty_layout: '值日表', duty_template: '值日表', duty_weight: '值日表',
  widget_settings: '系统设置',
}
// 前端设置项的展示名（AI 的 propose_frontend_setting 提案用，供预览与提示文案）
export const FRONT_LABELS = {
  theme: '主题', mode: '日夜模式', iconStyle: '图标样式',
  animations: '动画效果', bgMaskOpacity: '背景遮罩不透明度', glassOpacity: '毛玻璃不透明度',
  mergeNotifications: '提示合并',
}

// 设置项枚举值的中文说明（提案预览里把 base/glass2 等原始值翻成可读中文）。
// 与后端 tools.schema.js 的 FRONT_SETTINGS[key].values 共用同一份真值来源的显示面：
// 新增/删除枚举值时改这里 + schema.values，测试会做双向集合相等校验（V9-I-31）。
export const FRONT_VALUE_LABELS = {
  base: '彩色色块', glass: '毛玻璃', glass2: '新毛玻璃',
  day: '日间', night: '夜间',
  color: '彩色图标', emoji: 'Emoji',
}

// AI 表 key → 业务页路由（与后端 routes/search.js 的 route 保持一致），
// 供「改动明细 → 跳转到该表」使用。只有目标页实现了 useRowFocus（[data-row-id] + ?focus=）
// 的行状表才带 focus: true；网格表（课表/座位/值日）的格子定位由改动明细的 focus 参数单独传入。
// focusPrefix：把行 id 拼成目标页 useRowFocus 需要的 focus 值（如倒计时页要 'countdown:<id>'）。
export const TABLE_ROUTE = {
  students: { path: '/students', focus: true },
  leave_records: { path: '/leaves', focus: true },
  score_records: { path: '/scores', focus: true },
  fee_records: { path: '/fee', focus: true },
  activities: { path: '/activities', focus: true },
  countdowns: { path: '/activities', focus: true, focusPrefix: 'countdown:' },
  cadres: { path: '/students', focus: true, focusPrefix: 'cadre:' },
  schedule: { path: '/schedule' },
  master_schedule: { path: '/schedule' },
  seat_layout: { path: '/seats' }, seat_template: { path: '/seats' }, seat_weight: { path: '/seats' },
  duty_settings: { path: '/duty' }, duty_layout: { path: '/duty' }, duty_template: { path: '/duty' }, duty_weight: { path: '/duty' },
}

// 生成「跳转到该表」的路由目标：{ path, query }；表无对应页面时返回 null。
// id 为空或该表不支持行级定位时只返回 { path }（跳到页面、不定位到行）。
export function tableJumpTarget(table, id) {
  const r = TABLE_ROUTE[table]
  if (!r) return null
  if (r.focus && id != null && id !== '') {
    return { path: r.path, query: { focus: (r.focusPrefix || '') + id } }
  }
  return { path: r.path }
}

// AI 写入权限挡位（localStorage 持久化的用户偏好）：
// 'approve' 全部审批（默认）：每次写入提案都要用户点确认才执行；
// 'full'    完全权限：写入提案不再弹确认，流结束后直接执行。
export const AI_PERMISSION_KEY = 'ai_permission_mode'
export const AI_PERMISSION_FULL = 'full'

// 联网搜索开关（localStorage 持久化）：仅 DeepSeek 模式下可用，默认开启。
// 存 '0' 表示关闭，其它值（含未设置）均视为开启。
export const AI_WEB_SEARCH_KEY = 'ai_web_search_enabled'

// 截屏方式（隐藏 / 不隐藏主窗口）故意不做持久化：每次点截图都在小窗里当场选一次，
// 所以这里没有对应的 localStorage 键。旧的 'ai_shot_hide_main' 已废弃，读到也不必管。
