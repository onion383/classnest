'use strict';

// 表名的唯一名单（v6 · 6-2）。
//
// 单独成文件的理由：物理表名此前只存在于 schema/*.js 的 DDL 文本里，业务层要
// 用「某类表」时各自抄一份数组（通用 CRUD 白名单、撤销白名单、AI 检索枚举、
// 座位当前表），四处之间没有任何约束。抄漏一处不会报错：撤销悄悄不记录、
// AI 少查一张表、座位写到 draft 上，全都要靠用户撞见。
//
// 本文件只放**名字与分组**，不 require 任何模块：业务代码、路由、单元测试与
// ESLint 配置都会引用它，带一个 require 就会把 db / electron 拖进纯计算场景。
//
// 两类名字必须分开存，混用会写错表：
//   物理表：CREATE TABLE 真建出来的表（由 architecture-guard 测试与 DDL 双向锁定）
//   逻辑表：slotStore 的 key —— 多行表里按 kind 区分的一类槽位，物理上共用一张表
//           （例如 seat_layout / seat_template 都落在 seat_slots）

// 按 schema 文件分组，分组名与文件名一致，便于对账。
// pending_requests 已移除（P3-1）：功能被 mcp_proposals 取代后它只剩余 DDL，业务引用为 0。
// 老库里那张表**不主动 DROP** —— 保留无害，删它就成了一次不可逆操作。
const PHYSICAL = {
  core: ['students', 'table_meta', 'users'],
  fee: ['fee_records'],
  leave: ['leave_records'],
  score: ['score_records', 'import_batches'],
  cadre: ['cadres', 'cadre_members'],
  group: ['group_dimensions', 'groups', 'group_members'],
  duty: ['duty_slots'],
  seat: ['seat_slots'],
  schedule: ['semesters', 'schedule_slots'],
  history: ['domain_history'],
  activity: ['activities', 'countdowns'],
  album: ['albums', 'album_photos', 'album_scan_tasks'],
  ai: ['ai_settings', 'ai_models', 'ai_conversations', 'ai_messages'],
  undo: ['undo_history', 'undo_file_pending'],
  widget: ['widget_settings'],
  // 方向 B：外部 MCP 客户端提交的待确认写提案（schema.mcp.js）
  // mcp_tokens 是令牌明文副本（班级库加密，主密钥保护），漏登记过一次 ——
  // 漏登记不会报错，只会让 architecture-guard 的「DDL ↔ registry 双向一致」挂掉。
  mcp: ['mcp_proposals', 'mcp_tokens'],
  // 数据访问记录（schema.log.js）：AI / MCP 的读操作，只存元信息
  log: ['access_log'],
};

const ALL_PHYSICAL = Object.freeze(Object.values(PHYSICAL).flat());

// 逻辑表 → 物理表。与 services/slotStore.js 的 SPEC 保持一致（由架构测试锁）。
const LOGICAL = Object.freeze({
  schedule: 'schedule_slots',
  master_schedule: 'schedule_slots',
  duty_settings: 'duty_slots',
  duty_layout: 'duty_slots',
  duty_template: 'duty_slots',
  duty_weight: 'duty_slots',
  duty_draft: 'duty_slots',
  seat_layout: 'seat_slots',
  seat_template: 'seat_slots',
  seat_weight: 'seat_slots',
  seat_draft: 'seat_slots',
  seat_draft_master: 'seat_slots',
});

const ALL_LOGICAL = Object.freeze(Object.keys(LOGICAL))

// 三张历史只读视图（schema.history.js 基于 domain_history 建）：
// 名字不是物理表也不是逻辑槽位，但 AI 可读名单里有它们，isKnownName 必须认得（X3-20）。
const HISTORY_VIEWS = Object.freeze(['schedule_history', 'duty_history', 'seat_history']);

// ---- 业务白名单：引用方只 import，不许再抄一份 ----

// services/tableService.js：通用行列增删改能碰的表。
const GENERIC_CRUD_TABLES = Object.freeze(['students', 'fee_records', 'leave_records']);

// routes/undo/undo.executors.js：允许记录撤销的动态表名（防注入）。
// 含 cadre_members：跨表批量写入（propose_batch）会写职务成员，必须可撤。
const UNDO_WRITE_TABLES = Object.freeze([
  'students',
  'fee_records',
  'leave_records',
  'score_records',
  'group_members',
  'groups',
  'group_dimensions',
  'activities',
  'countdowns',
  'cadres',
  'cadre_members',
]);

// routes/ai/ai.tools/tools.schema.js：search_all 允许检索的表。
// 座位 / 值日在这里是**逻辑表**：AI 面向用户描述的是「座位表」「值日表」。
const AI_SEARCH_TABLES = Object.freeze([
  'students',
  'score_records',
  'leave_records',
  'cadre_members',
  'group_members',
  'seat_layout',
  'duty_layout',
]);

// services/seatWrite.js：只有这两张有「当前座位」语义，写错表必须当场失败。
const SEAT_CURRENT_SLOTS = Object.freeze(['seat_layout', 'seat_template']);

// services/undoStore.js：以二维 `cells` 矩阵存几何的表（课表两份）。
// 撤销/重做越界格前要用「当前矩阵形状」校验——形状来自数据本身，不是写死的行列数。
const MATRIX_GEOMETRY_TABLES = Object.freeze(['schedule', 'master_schedule']);

// routes/undo/undo.executors.js：以「整块 JSON 列」存数据、撤销时整列还原的表。
// 除 widget_settings 外都是逻辑表；混在一张清单里是因为撤销只认「表名 + 列名」。
const UNDO_DOC_TABLES = Object.freeze([
  'schedule',
  'master_schedule',
  'seat_layout',
  'seat_template',
  'seat_weight',
  'duty_settings',
  'duty_layout',
  'duty_template',
  'duty_weight',
  'widget_settings',
]);

// 值日有两张存学生引用的表：当前表 + 模板。删学生的关联统计/清理/撤销、
// 「应用模板」都要同时覆盖两张（模板引用会在当前表为空时被读出来）。
const DUTY_TABLES = Object.freeze(['duty_layout', 'duty_template']);

// routes/ai/ai.tools/tools.executors/executors.checks.js：每条体检 / 冲突规则实际会读的表。
// AI 的「完全禁止」读闸门直接消费这份声明；规则实现里不许再手抄表名数组，
// 新增规则必须在这里登记，否则执行器的 fail-closed 判定会拒绝它。
const AI_CHECK_RULE_TABLES = Object.freeze({
  cadre_dangling: Object.freeze(['cadre_members', 'students']),
  group_dangling: Object.freeze(['group_members', 'students']),
  score_dangling: Object.freeze(['score_records', 'students']),
  leave_dangling: Object.freeze(['leave_records', 'students']),
  seat_dangling: Object.freeze(['seat_layout', 'students']),
  duty_dangling: Object.freeze(['duty_layout', 'students']),
  leave_reversed: Object.freeze(['leave_records']),
  fee_negative: Object.freeze(['fee_records']),
  sno_duplicate: Object.freeze(['students']),
  seat_duplicate: Object.freeze(['seat_layout', 'students']),
  duty_duplicate: Object.freeze(['duty_layout']),
  countdown_passed: Object.freeze(['countdowns']),
  schedule_conflict: Object.freeze(['schedule']),
});

// score_weights 的两组依赖：座位指数要权重 + 历史 + 学生姓名映射，值日指数只要权重 + 历史。
const AI_SCORE_TABLES = Object.freeze({
  seat: Object.freeze(['seat_weight', 'seat_history', 'students']),
  duty: Object.freeze(['duty_weight', 'duty_history']),
});

// 物理表名与逻辑表名都算「已知表名」；白名单 / 配置里出现别的名字即视为手抄。
function isKnownName(name) {
  return ALL_PHYSICAL.includes(name) || ALL_LOGICAL.includes(name) || HISTORY_VIEWS.includes(name);
}

// ---- 已发布契约快照（0.1.0 起） ----
//
// 为什么需要它：发布之后用户磁盘上就有数据了。删一张表、把 `加分时间` 改个名字、
// 换掉一个 MCP 工具名，老库的数据就读不出来 / 外部客户端写好的调用脚本会静默失效 ——
// 而在此之前**没有任何机制拦这件事**，全靠人记得。这份清单 + 一条测试就是那道闸。
//
// 三条纪律（改动前先读）：
//   1. **只允许加，不允许减**。测试断言「清单里每一项在当前结构里都还在」，
//      所以加表/加列/加视图/加工具都不会红；删或改名必红。
//   2. **每一项都是逐字写死的字面量**，不许写成 `[...ALL_PHYSICAL]`。
//      那等于拿自己校验自己：删表时 PHYSICAL 同步变少，清单也跟着少，测试永远绿。
//   3. **每次发版更新 version / frozenAt**，清单本身是「当前版本的完整快照」，
//      不是「相对上一版的增量」。所以不存在 FROZEN_V1 / FROZEN_V2 两份并存。
//
// 唯一真源：tables / views / chineseColumns 与 migrations/snapshot.js 的 EXPECTED 对齐
// （那边由 `npm run check:schema` 对真实建库结果双向核对），mcpTools 与
// routes/ai/mcp/mcp.server.js 的 registerTool 调用对齐（由 contract.test.js 静态扫描）。
// 规则、常见场景（加表/加列/加工具）与报红含义：doc/development/backend/contract.md
const CONTRACT = Object.freeze({
  version: '0.1.0',
  frozenAt: '2026-12-12',

  // 32 张物理表
  tables: Object.freeze([
    'access_log',
    'activities',
    'ai_conversations',
    'ai_messages',
    'ai_models',
    'ai_settings',
    'album_photos',
    'album_scan_tasks',
    'albums',
    'cadre_members',
    'cadres',
    'countdowns',
    'domain_history',
    'duty_slots',
    'fee_records',
    'group_dimensions',
    'group_members',
    'groups',
    'import_batches',
    'leave_records',
    'mcp_proposals',
    'mcp_tokens',
    'schedule_slots',
    'score_records',
    'seat_slots',
    'semesters',
    'students',
    'table_meta',
    'undo_file_pending',
    'undo_history',
    'users',
    'widget_settings',
  ]),

  // 15 个视图（真源是 migrations/snapshot.js 的 EXPECTED.views；
  // 注意不是 HISTORY_VIEWS —— 那只有 3 张历史视图）
  views: Object.freeze([
    'duty_draft',
    'duty_history',
    'duty_layout',
    'duty_settings',
    'duty_template',
    'duty_weight',
    'master_schedule',
    'schedule',
    'schedule_history',
    'seat_draft',
    'seat_draft_master',
    'seat_history',
    'seat_layout',
    'seat_template',
    'seat_weight',
  ]),

  // 39 个中文列名，写作 `表.列`。改列名 = 老库读不出数据，必须红。
  chineseColumns: Object.freeze([
    'activities.主题',
    'activities.参与人员',
    'activities.地点',
    'activities.时间',
    'activities.简介',
    'countdowns.名称',
    'countdowns.包含这一天',
    'countdowns.截止日',
    'fee_records.备注',
    'fee_records.收支金额',
    'fee_records.收支编码',
    'fee_records.收支时间',
    'fee_records.收支类型',
    'fee_records.收据',
    'leave_records.姓名',
    'leave_records.开始时间',
    'leave_records.备注',
    'leave_records.家长联系电话',
    'leave_records.学生联系电话',
    'leave_records.返校时间',
    'leave_records.结束时间',
    'leave_records.类型',
    'leave_records.状态',
    'score_records.分值',
    'score_records.加分时间',
    'score_records.姓名',
    'score_records.学号',
    'score_records.原因',
    'score_records.成员数',
    'score_records.类型',
    'score_records.项目',
    'students.备注',
    'students.姓名',
    'students.学号',
    'students.学生联系电话',
    'students.家长联系电话',
    'students.年级',
    'students.年龄',
    'students.班级',
  ]),

  // 7 个 MCP 工具名：外部客户端按名字调用，改名等于让别人的脚本静默失效
  mcpTools: Object.freeze([
    'get_proposal_result',
    'list_tables',
    'propose_batch',
    'propose_write',
    'read_doc',
    'read_table',
    'search',
  ]),

  // 备份包格式版本：只认 bundle.json 的 version；manifest.json 不带版本号，
  // 其字段布局由 verifyManifest 逐项校验，没有可冻结的数字。
  backup: Object.freeze({ bundle: 1 }),
});

module.exports = {
  PHYSICAL,
  ALL_PHYSICAL,
  CONTRACT,
  LOGICAL,
  ALL_LOGICAL,
  HISTORY_VIEWS,
  GENERIC_CRUD_TABLES,
  UNDO_WRITE_TABLES,
  UNDO_DOC_TABLES,
  AI_SEARCH_TABLES,
  AI_CHECK_RULE_TABLES,
  AI_SCORE_TABLES,
  SEAT_CURRENT_SLOTS,
  MATRIX_GEOMETRY_TABLES,
  DUTY_TABLES,
  isKnownName,
};
