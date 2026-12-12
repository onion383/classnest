// schema 拆分子文件：核心表（学生 / 用户 / 表元数据）+ 默认列与索引。
// 「待处理请求」曾在这里建 pending_requests，已被 mcp_proposals 取代（见 schema.mcp.js）。
function migrateCore(conn) {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      position INTEGER DEFAULT 1,
      学号 TEXT,
      年级 TEXT,
      班级 TEXT,
      姓名 TEXT NOT NULL,
      年龄 INTEGER,
      家长联系电话 TEXT,
      学生联系电话 TEXT,
      备注 TEXT,
      is_provisional INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS table_meta (
      table_name TEXT NOT NULL,
      column_name TEXT NOT NULL,
      data_type TEXT DEFAULT '文字',
      sort_order INTEGER DEFAULT 0,
      PRIMARY KEY (table_name, column_name)
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'teacher',
      db_slug TEXT DEFAULT '',
      recovery_hash TEXT DEFAULT ''
    );
  `);

  // ======================== 元数据默认列 ========================
  //
  // data_type 必须显式写，且要与 DDL 的列亲和一致。
  // 此前这里省略了 data_type（全落默认「文字」），于是「年龄」出现三层口径漂移：
  //   DDL `年龄 INTEGER` / table_meta「文字」/ 前端 DEFAULT_FIELDS「整数」。
  // 而真正决定「入库校验口径」的是 table_meta —— sanitize 的类型回退、AI 的表结构描述、
  // Excel 导入的类型映射都读它。元数据说「文字」，年龄就永远不做整数校验。
  const initMeta = conn.prepare(`INSERT OR IGNORE INTO table_meta (table_name, column_name, data_type, sort_order) VALUES (?, ?, ?, ?)`);
  const STUDENT_COLUMNS = [
    ['学号', '文字'], ['年级', '文字'], ['班级', '文字'], ['姓名', '文字'],
    ['年龄', '整数'],
    ['家长联系电话', '文字'], ['学生联系电话', '文字'], ['备注', '文字'],
  ];
  STUDENT_COLUMNS.forEach(([c, t], i) => initMeta.run('students', c, t, i + 1));
  // 收据列在 table_meta 里登记为「文字」：它对外展示/导入导出的单位仍是一条记录，
  // 不是可编辑的结构化字段；但 services/sanitize.js 对该列有专门的 JSON 数组/路径清洗规则
  // （kind='json'/shape='array'/each='path'）。两者不是矛盾：data_type 决定表格列的编辑类型，
  // 清洗规则决定落库前的字段形态（审查 v5 · V5-037）。
  const FEE_COLUMNS = [
    ['收支编码', '文字'], ['收支类型', '文字'],
    ['收支金额', '小数'],
    ['收支时间', '日期'], ['备注', '文字'], ['收据', '文字'],
  ];
  FEE_COLUMNS.forEach(([c, t], i) => initMeta.run('fee_records', c, t, i + 1));

  // 加分/扣分、活动、倒计时的 DDL 在 schema.score.js / schema.activity.js，元数据统一在这里播。
  // 此前这三张表在 table_meta 里一行都没有：AI 的表结构描述只剩裸表名与裸列名，
  // 列类型一律按「文字」兜底（分值不当小数、成员数不当整数、日期列也不做归一）。
  // data_type 与 DDL 亲和对齐（REAL → 小数、INTEGER → 整数）；日期列在库里是 TEXT，
  // 但登记为「日期」才能让导入/编辑走日期归一，与 fee_records.收支时间 同口径。
  // 包含这一天是 0/1 布尔，按整数登记 —— table_meta 的取值只有文字/整数/小数/日期。
  const SCORE_COLUMNS = [
    ['姓名', '文字'], ['学号', '文字'], ['类型', '文字'], ['项目', '文字'],
    ['分值', '小数'], ['原因', '文字'], ['加分时间', '日期'], ['成员数', '整数'],
  ];
  SCORE_COLUMNS.forEach(([c, t], i) => initMeta.run('score_records', c, t, i + 1));
  const ACTIVITY_COLUMNS = [
    ['时间', '日期'], ['主题', '文字'], ['地点', '文字'], ['简介', '文字'], ['参与人员', '文字'],
  ];
  ACTIVITY_COLUMNS.forEach(([c, t], i) => initMeta.run('activities', c, t, i + 1));
  const COUNTDOWN_COLUMNS = [
    ['名称', '文字'], ['截止日', '日期'], ['包含这一天', '整数'],
  ];
  COUNTDOWN_COLUMNS.forEach(([c, t], i) => initMeta.run('countdowns', c, t, i + 1));

  // ======================== 临时学生 ========================
  // is_provisional 是「成员状态」，不是第二套身份：临时学生与正式学生共用 students.id，
  // 转正只是把这一位从 1 改成 0，所有引用（座位/值日/小组…）都不需要重指。
  // 刻意不写进 table_meta：普通学生表格不展示、也不允许直接改它，入口只在「数据管理」。
  // 临时学生按姓名唯一：同一个名字反复输入只建一条，不会越积越多；
  // 正式学生允许重名，所以只对 is_provisional = 1 建部分唯一索引。
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_students_provisional_name
             ON students (姓名) WHERE is_provisional = 1;`);

  // 优化：学生按姓名搜索（搜索栏/下拉候选）
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_students_name ON students (姓名);`);
}

module.exports = { migrateCore };
