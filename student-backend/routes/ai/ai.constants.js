// 可「读」的表：**一张表一条记录**，模型说明与人读标签放在同一处。
// 曾经是 READ_TABLES / READ_TABLE_LABELS 两份并列手抄（键集靠人工对齐），
// 新增可读表只补一处就会出现「AI 读得到但设置面板里看不见」或反之，且没有测试拦得住
// （v11 · V9-I-75）。现在键只有一个来源，两个导出都是从这份规格派生的视图。
// 两段文字故意不同：model 是给模型读的字段说明（要写全字段名），
// label/hint 是给老师看的中文名与一句解释（界面上不出现英文表名/列名）。
const READ_TABLE_SPECS = {
  students: { model: '学生列表（学号/姓名/年级/班级/年龄/家长联系电话/学生联系电话/备注/is_provisional 是否临时学生：1=在值日/座位里填名字自动建的临时学生，0=正式名单学生。统计人数或点名如需只算正式学生，用 where:{is_provisional:0} 过滤）',
    label: '学生名单', hint: '学号、姓名、班级、家长电话、备注' },
  leave_records: { model: '请假记录（姓名/类型/开始时间/结束时间/状态/返校时间/家长联系电话/备注）',
    label: '请假记录', hint: '请假类型、起止时间、状态、返校时间' },
  fee_records: { model: '班费收支（收支编码/收支类型/收支金额/收支时间/备注/收据）',
    label: '班费收支', hint: '收支类型、金额、日期、备注、收据' },
  score_records: { model: '加分扣分记录（姓名/类型/项目/分值/原因/加分时间/group_name/成员数）',
    label: '加分扣分', hint: '类型、项目、分值、原因、时间' },
  activities: { model: '班级活动（时间/主题/地点/简介/参与人员）',
    label: '班级活动', hint: '时间、主题、地点、简介、参与人员' },
  countdowns: { model: '倒计时（名称/截止日/包含这一天）',
    label: '倒计时', hint: '名称、截止日' },
  groups: { model: '分组（dimension_id/name/gender）',
    label: '分组名单', hint: '各分组里都有谁' },
  group_members: { model: '组成员（group_id/member_name/remark）',
    label: '小组成员', hint: '组别、姓名、备注' },
  group_dimensions: { model: '分组维度（name/组长称呼/每组人数/小组组数）',
    label: '分组维度', hint: '组长称呼、每组人数、小组数' },
  cadres: { model: '班干部职务（name 职务名/parent_id 上级职务id（0=顶级）/max_count 可任职人数/sort_order 排序）',
    label: '班干部职务', hint: '职务名、上级职务、可任职人数' },
  cadre_members: { model: '班干部任职（cadre_id 职务id/student_id 学生id/student_name 姓名/sort_order 排序）',
    label: '班干部任职', hint: '职务、学生姓名、排序' },
  semesters: { model: '学期列表（name 学期名/start_date 开始日/end_date 结束日/is_current 是否当前学期（1 是））',
    label: '学期列表', hint: '学期名、起止日期、当前学期' },
  widget_settings: { model: '系统设置（toolbox_enabled 是否启用桌面悬浮小组件（1 启用/0 关闭）/rollcall_exclude_absent 点名器是否排除今天不在校的学生（1 排除/0 全员）/rollcall_include_provisional 点名器是否包含临时学生（1 包含/0 只点正式学生）/note_save_path 随手记保存目录/screenshot_save_path 截图保存目录/desktop_apps JSON 数组：桌面软件列表，元素形如 {id,name,path,icon}/class_info JSON 对象：首页班级信息 {name 班名,motto 班级口号,mottoStyle 班风,xuefeng 学风}）',
    label: '系统设置', hint: '小组件、点名器、保存目录、班级信息' },
  master_schedule: { model: '主课表模板（cells 为 JSON 课程数据、settings 为 JSON 配置）',
    label: '主课表模板', hint: '课程数据与配置' },
  schedule: { model: '当前课表（cells 为 JSON 课程数据、settings 为 JSON 配置）',
    label: '当前课表', hint: '每周的课程数据与配置' },
  schedule_history: { model: '历史课表快照（week_start 周一起始日/cells JSON 课程数据/settings JSON/created_at 时间）',
    label: '历史课表', hint: '周起始日、课程数据、快照时间' },
  seat_layout: { model: '当前座位表（mode 排布模式/rows 排数/cols 列数/seats JSON 座位数据/settings JSON 配置）',
    label: '当前座位表', hint: '排布模式、行列数、座位与配置' },
  seat_template: { model: '座位模板（mode/rows/cols/seats JSON/settings JSON）',
    label: '座位模板', hint: '排布模式、行列数、座位数据' },
  seat_draft: { model: '座位排表草稿（mode/rows/cols/seats JSON/conditions JSON 本次排表条件/saved_at 保存时间）',
    label: '座位草稿', hint: '本次排表条件与未保存的座位' },
  seat_draft_master: { model: '座位排表草稿 · 模板表（mode/rows/cols/seats JSON/conditions JSON 本次排表条件/saved_at 保存时间）',
    label: '模板表草稿', hint: '模板表本次排表条件与未保存的座位' },
  seat_weight: { model: '座位权重表（mode/rows/cols/weights JSON 权重矩阵/settings JSON）',
    label: '座位权重', hint: '权重矩阵与配置' },
  seat_history: { model: '座位历史快照（week_start 周一起始日/snap_date 快照日期/mode/rows/cols/seats JSON 座位数据）',
    label: '座位历史', hint: '周起始日、快照日期、座位数据' },
  duty_settings: { model: '值日设置（days JSON 按模式分键 {daily:[列名...],big:[列名...]}：日常值日=星期几，大扫除=分组名+全部；items JSON 按模式分键 {daily:[项目...],big:[项目...]}：名称+辛苦度+需要人数；settings JSON 按模式分键 {daily:{},big:{cycle 周期 week/biweek/month、weekday 星期几、dimensionId 分组维度}}）',
    label: '值日设置', hint: '值日项目、辛苦度、需要人数、周期' },
  duty_layout: { model: '当前值日表（cells JSON 按模式分键 {daily:值日项目→列→值日学生名单, big:同}，settings JSON）',
    label: '当前值日表', hint: '每天各项由谁值日' },
  duty_template: { model: '值日模板（cells/settings JSON，结构同当前值日表，按模式分键）',
    label: '值日模板', hint: '值日表的结构模板' },
  duty_weight: { model: '值日权重表（weights JSON 按模式分键 {daily:值日项目→星期→权重, big:同}/settings JSON）',
    label: '值日权重', hint: '各项目在各天的权重' },
  duty_draft: { model: '值日排表草稿（cells/settings/conditions JSON，cells 按模式分键/saved_at 保存时间）',
    label: '值日草稿', hint: '排表条件与未保存的值日表' },
  duty_history: { model: '值日历史快照（week_start 周一起始日/snap_date 快照日期/mode daily 或 big/cells JSON 值日数据）',
    label: '值日历史', hint: '周起始日、快照日期、值日数据' },
  albums: { model: '班级相册（name 相册名/folder_path 文件夹路径/sort_order 排序）',
    label: '班级相册', hint: '相册名、文件夹路径、排序' },
  album_photos: { model: '相册照片（album_id 所属相册/file_name 文件名/photo_date 拍摄日期/file_size 大小）',
    label: '相册照片', hint: '所属相册、文件名、拍摄日期、大小' },
  undo_history: { model: '操作撤销历史（key 资源标识/type 类型/label 描述/dir 1=可撤销 0=已撤销/ts 时间）',
    label: '撤销历史', hint: '操作类型、描述、时间' },
};

// 派生视图：键集与顺序都随 READ_TABLE_SPECS，不再单独维护
const READ_TABLES = Object.fromEntries(
  Object.entries(READ_TABLE_SPECS).map(([key, spec]) => [key, spec.model])
);
const READ_TABLE_LABELS = Object.fromEntries(
  Object.entries(READ_TABLE_SPECS).map(([key, spec]) => [key, { label: spec.label, hint: spec.hint }])
);

// 可「写」（需用户确认）的表
// 仅收录：既有 REST 接口支持「按 id 增/改/删」、且撤销白名单（undo.js ALLOWED_TABLES）已放行的行式表
// 中文名一律从 READ_TABLE_SPECS.label 派生（与 AI/MCP 数据权限面板同一份真源）。
// 曾经这里手抄另一套短名（学生/班费记录/加分扣分记录），同一张表在权限面板写「学生名单」、
// 在提案里写「学生」，老师看成两种东西。要改名只改上面的规格，不许在这里另写一份。
const WRITE_TABLES = {
  students: READ_TABLE_SPECS.students.label,
  fee_records: READ_TABLE_SPECS.fee_records.label,
  activities: READ_TABLE_SPECS.activities.label,
  countdowns: READ_TABLE_SPECS.countdowns.label,
  leave_records: READ_TABLE_SPECS.leave_records.label,
  score_records: READ_TABLE_SPECS.score_records.label,
  cadres: READ_TABLE_SPECS.cadres.label,
};

// 可「整块写入」（需用户确认）的「非行式」表：
// 这些表的数据是「整块 JSON 存在单列里」（座位 seats / 权重 weights / 课表 cells…），
// 既不是按 id 的一行条记录，也没有行式增删改接口，只能按 id 覆盖指定列。
// 仅放开这几张表，且写入时只允许真实列（不含 id）。中文名同样派生自规格（勿手抄）。
const JSON_WRITE_TABLES = {
  schedule: READ_TABLE_SPECS.schedule.label,
  master_schedule: READ_TABLE_SPECS.master_schedule.label,
  seat_layout: READ_TABLE_SPECS.seat_layout.label,
  seat_template: READ_TABLE_SPECS.seat_template.label,
  seat_weight: READ_TABLE_SPECS.seat_weight.label,
  duty_settings: READ_TABLE_SPECS.duty_settings.label,
  duty_layout: READ_TABLE_SPECS.duty_layout.label,
  duty_template: READ_TABLE_SPECS.duty_template.label,
  duty_weight: READ_TABLE_SPECS.duty_weight.label,
  widget_settings: READ_TABLE_SPECS.widget_settings.label,
};

// 整块写入对应的撤销分组 key（与各业务页 Ctrl+Z 的分组保持一致，便于在该页撤销）
const DOC_UNDO_KEY = {
  schedule: '课程表', master_schedule: '课程表',
  seat_layout: '座位表', seat_template: '座位表', seat_weight: '座位表',
  duty_settings: '值日表', duty_layout: '值日表', duty_template: '值日表', duty_weight: '值日表',
  widget_settings: '系统设置',
};

// AI 数据保护 §4：在 READ_TABLES 之上加一层「有效集」过滤，原常量不动（其它地方仍在用）。
// 纯函数：closedTables 为被用户显式关闭的表名数组；返回仍可读的表（键→说明）。
// 放在这里（纯数据模块）而不是读取 DB 的 service，便于单测直接加载、零 DB 依赖。
function filterReadTables(allTables, closedTables) {
  const closed = new Set(Array.isArray(closedTables) ? closedTables.map(String) : []);
  const out = {};
  for (const [key, desc] of Object.entries(allTables || {})) {
    if (!closed.has(key)) out[key] = desc;
  }
  return out;
}

// AI 可写列的字段级黑名单（报告 §9 P0-1）：表级白名单放开 widget_settings 是为了
// class_info / toolbox_enabled / rollcall_* 这些业务字段；但保存目录与桌面软件路径
// 是「字符串 → 宿主机文件写入 / 进程启动」的唯一入口，不该由模型提议改写。
// 用户在设置页手动改不受影响（走 /api/widget-settings）。新增禁写列只改这里。
const AI_DENIED_COLUMNS = {
  widget_settings: ['note_save_path', 'screenshot_save_path', 'desktop_apps'],
};
function aiDeniedColumns(table) {
  return AI_DENIED_COLUMNS[String(table || '')] || [];
}

// 提案「展示层」屏蔽的内部字段：关联外键 / 排序 / 时间戳 / 技术标记。
// 老师确认提案时只需看业务列；student_id、position、is_provisional 这些是库的内部结构，
// 出现在确认页只会让人以为 AI 在乱改数据。前端镜像在 aiConstants.AI_HIDDEN_FIELDS，
// 由 front-back-constant-parity.test.js 双向对账钉死（不许一处加一处漏）。
// 注意：这里只管「不显示」，不影响提案生成与落库——写入校验仍按真实列走。
const AI_HIDDEN_FIELDS = [
  'id', 'position', 'sort_order', 'student_id', 'parent_id',
  'cadre_id', 'group_id', 'dimension_id', 'album_id',
  'is_provisional', 'created_at', 'source', '__v',
];
function isAiHiddenField(name) {
  return AI_HIDDEN_FIELDS.includes(String(name == null ? '' : name));
}

module.exports = { READ_TABLE_SPECS, READ_TABLES, READ_TABLE_LABELS, WRITE_TABLES, JSON_WRITE_TABLES, DOC_UNDO_KEY, filterReadTables, AI_DENIED_COLUMNS, aiDeniedColumns, AI_HIDDEN_FIELDS, isAiHiddenField };

