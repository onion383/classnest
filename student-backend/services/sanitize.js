// 入库前的数据清洗与业务校验层：所有写库路径（动态表写入 / AI 整块写入）共用同一套规则，
// 避免 AI 或外部传入了未规范化、含控制字符、超长、类型不符或不符合业务约束的值直接落库。
//
// 三层处理顺序（sanitizeField 统一入口）：
//   1) 列级业务规则 COLUMN_RULES（枚举白名单 / 数值范围 / 日期严格校验 / 路径 / JSON 形状 / 布尔等）；
//   2) 命中不到规则时，退回按列类型（table_meta 的 data_type）做归一；
//   3) 类型也未声明（默认「文字」）时，只做文本清洗。
//
// 设计原则：
//   - 文本一律 trim、去控制字符与零宽字符、换行归一（保留 \n），并设长度上限；
//   - 空串与 null/undefined 统一为 null（枚举等必填规则除外）；
//   - 日期：显式声明的日期列走严格校验（非法直接拒绝）；仅按「日期类型」识别的列保持宽松（不拒绝，避免误伤）。

// 单个文本字段长度上限（超长截断，防止 AI 塞入巨量文本）
const MAX_TEXT_LEN = 10000;
// 单个 JSON 列序列化后的长度上限（整块写入用）
const MAX_JSON_LEN = 200000;
// 常用软件图标（dataURL）长度上限：与 routes/widgetSettings.js 的 MAX_ICON_LEN 同口径。
// 图标是 256px PNG 的 dataURL，正常 5～30KB，按文本长度上限截会直接截坏，所以单独给一档。
const MAX_APP_ICON_LEN = 512 * 1024;
// 零宽字符与行/段分隔符
const ZERO_WIDTH_RE = /[\u200b-\u200f\u2028\u2029\ufeff]/g;
// 控制字符（刻意保留 \t \n \r，见下方位移）
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// 路径合法性：允许 Windows 盘符前缀（如 C:\ / C:/），其余部分禁止空字节、控制字符与非法字符，总长限 260
const PATH_RE = /^(?:[A-Za-z]:[\\/])?[^<>:"|?*\u0000-\u001f]{0,255}$/;
// 宽松日期（仅归一，不拒绝）：YYYY-M-D，可选带时间
const LOOSE_DATE_RE = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
// 电话号码允许的字符集：数字 + 国际冠码 + / 座机分隔 - 、空格、括号。
// 刻意【不】用 ^1[3-9]\d{9}$ 严格手机号：AI 数据保护清单 §5 统计发现库里存在
// 「家长联系电话='1'」这类历史脏数据，严格校验会把它们拒在写库门外（连带历史编辑也失败）。
// 这里只拦「绝不可能的电话」——字母 / 汉字 / emoji / 其它符号 / 超长；纯数字无论长短都放行。
const PHONE_ALLOWED_RE = /^[0-9+\-()\s]+$/;
const PHONE_MAX_LEN = 25;
// 年份合理区间：显式声明的日期列超出该区间视为不合理日期（拒 1900 / 2099 这类离谱年份）
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

// 校验失败是用户输入问题，不是服务器故障：统一带 status=400。
// 这样所有 catch 走 sendError 时，业务文案原样保留、原生异常才被换成通用 500。
const { clientError } = require('../utils/sendError');

// ============================ 基础清洗函数 ============================

// 文本清洗：统一换行 → 去零宽/控制字符 → trim → 长度截断
function cleanText(value) {
  let s = String(value);
  s = s.replace(/\r\n?/g, '\n'); // 统一换行（\r\n / \r → \n）
  s = s.replace(ZERO_WIDTH_RE, ''); // 去零宽字符
  s = s.replace(CONTROL_RE, ''); // 去控制字符（保留 \t \n）
  s = s.trim(); // 去首尾空白（含换行）
  if (s.length > MAX_TEXT_LEN) s = s.slice(0, MAX_TEXT_LEN);
  return s;
}

// 布尔归一：接受 true/false、1/0、'true'/'false'/'1'/'0'（含大小写与空白），统一为 1/0
function normBool(value, name) {
  if (value == null || value === '') return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value ? 1 : 0;
  const s = cleanText(value).toLowerCase();
  // 纯空白串 trim 后是 ''，此前和 'true' 一起落到 return 1 —— 一个空格就把开关打开了
  // （widget_settings.toolbox_enabled 这类 bool 列尤其明显，审查 v4 · B04-01）。
  // 空就是空：与上面 `value == null || value === ''` 的口径保持一致。
  if (s === '') return 0;
  if (s === 'true' || s === '1') return 1;
  if (s === 'false' || s === '0') return 0;
  throw clientError(`字段「${name}」需要是布尔值（true/false 或 1/0），收到：${value}`);
}

// 数字归一：空 → null；能转为有限数字则转，否则报错
function normNumber(value, name) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw clientError(`字段「${name}」需要数字，收到：${value}`);
  return n;
}

// 整数归一：在 normNumber 之上强制整数。
// 曾经的写法 `Number.isInteger(v) ? v : normNumber(v)` 只是「转换」，1.5 会原样落进 INTEGER 列，
// SQLite 的类型亲和会把 REAL 值存进整数列（读出来还是 1.5），等于声明的「整数」形同虚设。
function normInt(value, name) {
  if (value === '' || value == null) return null;
  const n = normNumber(value, name);
  if (!Number.isInteger(n)) throw clientError(`字段「${name}」需要整数，收到：${value}`);
  return n;
}

// 四舍五入到指定小数位（金额等最多两位小数）。
// 不能用 Math.round(n * 10^d) / 10^d：二进制浮点会放大误差
//（1.005 * 100 = 100.49999999999999 → 舍成 1.00，金额/分值出现「分」级偏差）。
// 这里先把数字按十进制「移位」（`1.005e2` 会被解析成精确的 100.5），
// 再用 Math.round 舍入、最后移回，得到符合十进制直觉的结果。
// 极端值（如 1e21 的字符串形式本身带指数）解析失败时保持原值：
// 这类数没有有意义的「分」，强行乘 10^d 再除反而丢精度。
// 注：负数沿用 Math.round 的语义（-1.005 → -1），本项目的金额/分值均为非负。
function roundTo(n, digits) {
  const d = Math.max(0, Math.min(20, Number(digits) || 0));
  if (d === 0) return Math.round(n);
  const shifted = Number(`${n}e${d}`);
  if (!Number.isFinite(shifted)) return n;
  return Number(`${Math.round(shifted)}e-${d}`);
}

// 解析日期文本（宽松）：返回 { y, m, d, time } 或 null（识别不出）
function parseDateParts(s) {
  const m = s.match(LOOSE_DATE_RE);
  if (!m) return null;
  return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), time: m[4] ? { h: Number(m[4]), mi: Number(m[5]), s: m[6] ? Number(m[6]) : null } : null };
}

// 校验年月日/时分秒范围（用 Date 回环校验真实存在的日期，如 2 月 30 日不合法）
function assertDateValid(p, name, raw) {
  if (p.y < MIN_YEAR || p.y > MAX_YEAR) {
    throw clientError(`字段「${name}」的年份需在 ${MIN_YEAR}~${MAX_YEAR} 之间（收到：${raw}）`);
  }
  const dt = new Date(p.y, p.mo - 1, p.d);
  if (p.mo < 1 || p.mo > 12 || p.d < 1 || dt.getFullYear() !== p.y || dt.getMonth() !== p.mo - 1 || dt.getDate() !== p.d) {
    throw clientError(`字段「${name}」不是合法日期（收到：${raw}）`);
  }
  if (p.time && (p.time.h > 23 || p.time.mi > 59 || (p.time.s != null && p.time.s > 59))) {
    throw clientError(`字段「${name}」不是合法时间（收到：${raw}）`);
  }
}

// 拼装归一后的日期文本：YYYY-MM-DD（带时间则补 HH:mm(:ss)）
function formatDate(p) {
  const p2 = (n) => String(n).padStart(2, '0');
  let out = `${p.y}-${p2(p.mo)}-${p2(p.d)}`;
  if (p.time) out += ` ${p2(p.time.h)}:${p2(p.time.mi)}${p.time.s != null ? ':' + p2(p.time.s) : ''}`;
  return out;
}

// 宽松日期（按「日期类型」识别的列）：能解析就归一，解析不出则原样保留（不拒绝，避免误伤）
function normDate(value) {
  const s = cleanText(value);
  if (!s) return null;
  const p = parseDateParts(s);
  if (!p) return s;
  try {
    assertDateValid(p, '', s);
  } catch (_) {
    return s; // 宽松模式：范围不合法也原样保留
  }
  return formatDate(p);
}

// 严格日期（显式声明的日期列）：必须能解析为真实存在的日期，否则拒绝
function strictDate(value, name) {
  const s = cleanText(value);
  if (!s) return null;
  const p = parseDateParts(s);
  if (!p) throw clientError(`字段「${name}」需要日期（如 2026-10-17），收到：${value}`);
  assertDateValid(p, name, value);
  return formatDate(p);
}

// 按列类型清洗单个标量值（列类型来自 table_meta，默认「文字」）
// 整数/小数列无论入参是字符串还是数字，都走同一套归一，避免「字符串被归一、数字被放过」，
// 也避免小数落进 INTEGER 列（SQLite 类型亲和只保证存储类，不做整数约束）。
function cleanByType(value, type, name) {
  if (value == null) return null;
  if (type === '整数') return normInt(value, name);
  if (type === '小数') return normNumber(value, name);
  if (typeof value === 'string') {
    if (type === '日期') return normDate(value);
    const s = cleanText(value);
    return s === '' ? null : s;
  }
  // 非字符串且非数值列：保持原样，不改动既有存储行为
  return value;
}

// 整块写入的通用列值清洗：字符串走文本清洗；对象/数组校验可序列化并限长后原样返回（由写库处序列化）
function cleanDocValue(value, name) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const s = cleanText(value);
    return s === '' ? null : s;
  }
  if (typeof value === 'object') {
    let s;
    try {
      s = JSON.stringify(value);
    } catch (_) {
      throw clientError(`字段「${name}」无法序列化为 JSON`);
    }
    if (s.length > MAX_JSON_LEN) throw clientError(`字段「${name}」内容过大（超过 ${MAX_JSON_LEN} 字符）`);
    return value;
  }
  return value;
}

// 电话宽松校验：空 → null；纯数字/座机符号放行（含历史短串 '1'、座机、11 位手机）；
// 含字母/汉字/emoji/其它符号或超长 → 拒绝。只做字符白名单，不强制位数。
function cleanPhone(value, name) {
  // null/undefined 必须先归一为 null：cleanText 会把 undefined 变成字符串 'undefined'，
  // 那样会被当成「含字母的非法电话」拒掉，误伤所有「没填电话」的请假/学生写入。
  if (value == null) return null;
  const s = cleanText(value);
  if (!s) return null;
  if (s.length > PHONE_MAX_LEN) throw clientError(`字段「${name}」电话号码过长（最多 ${PHONE_MAX_LEN} 字符）`);
  if (!PHONE_ALLOWED_RE.test(s)) {
    throw clientError(`字段「${name}」不是合法电话号码（只能含数字、空格、+、-、括号，收到：${s}）`);
  }
  return s;
}

// 路径清洗：文本清洗 → 拒绝「..」上跳 → 校验路径字符合法与长度
function cleanPath(value, name) {
  const s = cleanText(value);
  if (!s) return null;
  if (s.split(/[\\/]/).some((seg) => seg === '..')) {
    throw clientError(`字段「${name}」不能包含「..」路径上跳（收到：${value}）`);
  }
  if (!PATH_RE.test(s)) throw clientError(`字段「${name}」不是合法的路径`);
  return s;
}

// ============================ 列级业务规则 ============================
// 结构：COLUMN_RULES[表名][列名] = 规则对象
//   kind: 'enum'     枚举白名单          { values: [...] }
//         'number'   数值范围            { min?, max?, integer? }
//         'date'     严格日期校验        {}
//         'bool'     布尔（落库 0/1）    {}
//         'path'     路径（禁 .. 与非法字符）
//         'phone'    电话宽松校验（放行一切纯数字含历史短串，只拦字母/符号/超长）
//         'json'     JSON 列形状         { shape: 'array' | 'object', each?: 'slot' | 'int' | 'path' }
//         'apps'     软件列表数组        {}
//         'classinfo' 班级信息对象       {}
// 未命中的列退回按列类型清洗（见 sanitizeField）。
const COLUMN_RULES = {
  // —— 班干部职务树（v11 · T-02/T-03）——
  // 原来这两列没有任何规则：AI 整块写路径只过 sanitizeField，负数 / 'abc' / 小数
  // 都能落进 INTEGER 列。父级的存在性与成环由 businessRules.validateRow 管（要读库）。
  cadres: {
    parent_id: { kind: 'number', min: 0, integer: true },
    max_count: { kind: 'number', min: 0, integer: true },
  },
  // —— 学生 ——
  // 临时学生标记：0=正式 1=临时。它是「成员状态」，不是第二套身份（id 仍是 students.id）。
  students: {
    is_provisional: { kind: 'number', min: 0, max: 1, integer: true },
    // 年龄：语义上就是整数（DDL 也是 INTEGER），但过去只靠 table_meta 的类型回退兜着，
    // 而种子把 年龄 写成了「文字」→ 任何字符串都能存进 INTEGER 列（SQLite 亲和只保证
    // 存储类，不做约束）。这里显式声明，不再依赖元数据播得对不对。
    年龄: { kind: 'number', min: 0, max: 150, integer: true },
    家长联系电话: { kind: 'phone' },
    学生联系电话: { kind: 'phone' },
  },
  // —— 班费记录 ——
  fee_records: {
    收支类型: { kind: 'enum', values: ['收入', '支出'] },
    收支金额: { kind: 'number', min: 0, max: 100000000, decimals: 2 },
    收支时间: { kind: 'date' },
    // 收据是**多张图**的路径数组（前端一次最多传 10 张，存成 JSON 数组文本）。
    // 曾经写成单路径 'path'：前端 JSON.stringify 数组后整串提交，必然 400，
    // 多图收据一张也存不进去。列模型就该是「路径数组」，别退回去当单值处理。
    收据: { kind: 'json', shape: 'array', each: 'path' },
  },
  // —— 请假记录 ——
  leave_records: {
    类型: { kind: 'enum', values: ['病假', '事假', '其他'] },
    状态: { kind: 'enum', values: ['请假中', '已返校', '已取消'] },
    开始时间: { kind: 'date' },
    结束时间: { kind: 'date' },
    // 销假时间是 now() 写的「YYYY-MM-DD HH:mm」；严格日期规则保留时间部分，
    // 只拒绝「2026-13-45」「abc」这类解析不出来的串（原先按类型宽松归一，原样落库）。
    返校时间: { kind: 'date' },
    家长联系电话: { kind: 'phone' },
    学生联系电话: { kind: 'phone' },
  },
  // —— 加分/扣分记录（分值恒为正，加扣由「类型」区分）——
  score_records: {
    类型: { kind: 'enum', values: ['加分', '扣分'] },
    分值: { kind: 'number', min: 0, max: 100000 },
    // 成员数只允许非负整数：业务路由有 normNumber 兜底，但 AI/MCP 通用写路径
    // 只过 sanitizeField，规则不声明时 'abc'/'3.7' 会被原样交给 better-sqlite3。
    成员数: { kind: 'number', min: 0, integer: true },
    // POST 的默认值是 now()（带时分），严格规则照样接受；它同时拒绝非法日期，
    // 否则「2026-13-45」会原样落库，导出排序时才炸。
    加分时间: { kind: 'date' },
  },
  // —— 活动 ——
  // 只声明时间：其它列都是自由文本。（导入 Excel 的 '2026年11月5日'、'2026/11/5'
  // 这类写法由 LOOSE_DATE_RE 归一，不会因为收紧而整批导不进去。）
  activities: {
    时间: { kind: 'date' },
  },
  // —— 倒计时 ——
  countdowns: {
    截止日: { kind: 'date' },
    包含这一天: { kind: 'bool' },
  },
  // —— 系统设置 ——
  widget_settings: {
    toolbox_enabled: { kind: 'bool' },
    rollcall_exclude_absent: { kind: 'bool' },
    rollcall_include_provisional: { kind: 'bool' },
    note_save_path: { kind: 'path' },
    screenshot_save_path: { kind: 'path' },
    desktop_apps: { kind: 'apps' },
    class_info: { kind: 'classinfo' },
  },
  // —— 课表（cells 必须是「元素合法」的数组，settings 必须是对象）——
  schedule: { cells: { kind: 'json', shape: 'array', each: 'slot' }, settings: { kind: 'json', shape: 'object' } },
  master_schedule: { cells: { kind: 'json', shape: 'array', each: 'slot' }, settings: { kind: 'json', shape: 'object' } },
  // —— 座位表 ——（seats 规范结构为二维数组：行 → 格；也兼容扁平对象数组，写入时规范化）
  seat_layout: {
    seats: { kind: 'seatgrid' },
    aisle_cols: { kind: 'json', shape: 'array', each: 'int' },
    groups_config: { kind: 'json', shape: 'array' },
    settings: { kind: 'json', shape: 'object' },
  },
  seat_template: {
    seats: { kind: 'seatgrid' },
    aisle_cols: { kind: 'json', shape: 'array', each: 'int' },
    groups_config: { kind: 'json', shape: 'array' },
    settings: { kind: 'json', shape: 'object' },
  },
  seat_weight: { weights: { kind: 'json', shape: 'array' }, settings: { kind: 'json', shape: 'object' } },
  // —— 值日表（cells 为 {项目:{星期:[人名]}} 对象，兼容 daily/big 打包）——
  duty_layout: { cells: { kind: 'dutycells' }, settings: { kind: 'json', shape: 'object' } },
  duty_template: { cells: { kind: 'dutycells' }, settings: { kind: 'json', shape: 'object' } },
  duty_weight: { weights: { kind: 'json', shape: 'object' }, settings: { kind: 'json', shape: 'object' } },
  // 值日设置：days = {daily:[列名...],big:[列名...]}（列名按模式分键），
  // items = {daily:[项目...],big:[项目...]}（按模式分键），
  // settings = {daily:{},big:{cycle,weekday,dimensionId}}（模式配置）
  duty_settings: {
    days: { kind: 'dutymap' },
    items: { kind: 'dutymap' },
    settings: { kind: 'dutymap' },
  },
};

// 元素级校验（数组类 JSON 列，如课表 cells）：
// 应用里 cells 是「行 → 日」的二维数组，元素为 {course} 对象或历史遗留的字符串。
// 这里只做「元素类型」这一层校验——允许 空值 / 字符串 / 对象 / 数组，拒绝 数字 / 布尔 这类原始值。
// 目的：挡住 [1,2,3] 这种「是数组但元素类型不对」的载荷（渲染取 .course 时会出错），
//       同时不强制要求元素必须是对象，避免误伤存量的纯字符串元素。
// depth 只下探两层（行 → 日），更深层按对象处理，不再递归。
function assertSlotElements(arr, name, depth) {
  if (depth > 2) return;
  arr.forEach((el) => {
    if (el == null || typeof el === 'string' || typeof el === 'object') {
      if (Array.isArray(el)) assertSlotElements(el, name, depth + 1);
      return;
    }
    throw clientError(`字段「${name}」的元素只能是空值/文本/对象（不能是数字或布尔），收到：${JSON.stringify(el)}`);
  });
}

// 座位表 seats 校验。应用内的规范结构是「行 → 格」的二维数组
// （前端 useSeatGrid 与后端 seats.js 全按 seats[行][列] 处理），每格只能是
//   空值 / 数字（学生 id）/ 文本（未解析到 id 的姓名，长度 ≤ 20）。
//
// 为兼容历史/外部（如 AI）写入，若传入的是「扁平对象数组」
// （形如 [{row,col,student_id,name}, ...]），会先规范化为二维数组再落库，
// 保证库中数据始终是前端可渲染的二维形态。规范化过程中逐条校验，不合法则带
// 「位置 + 实际值」报错拒绝：row/col 为 ≥1 整数且坐标唯一、student_id 为正整数或空、
// name 为 ≤20 文本、每个元素至少有 student_id 或 name。
// 注意：越界（超 rows/cols）与 id 是否真实存在属于依赖既有数据的校验，由 businessRules 负责。
const SEAT_NAME_MAX = 20;
// 座位矩阵上限：本模块是这几个常量的**唯一来源**，routes/seats.js 与
// routes/undo/undo.executors.js 都从这里导入，不要再在别处写死 50/30/60。
// 扁平数组若按 row/col 直接分配矩阵，必须在此处设上限，否则超大坐标可造成 OOM。
const SEAT_MAX_ROWS = 50;
// 「座位列数」上限：设置里填的数量，不含走廊列。
const SEAT_MAX_COLS = 30;
// 「网格列数」上限：数据坐标里的实际列数，**含走廊列**。
// 走廊从「渲染期虚拟插入」变成「矩阵里的真实列」之后，这两个数不再相等：
// 单人桌布局下 30 个座位列会展开成 59 个网格列。共用一个常量必然错一边 ——
// 用 30 卡数据列会把合法布局判成越界；用 60 卡用户输入又会放过
// 「填 60 个座位列，展开后必然被截断」这种输入。
const SEAT_MAX_GRID_COLS = 60;

function assertSeatCell(cell, name, r, c) {
  if (cell == null) return;
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) throw clientError(`字段「${name}」第 ${r + 1} 行第 ${c + 1} 列不是合法数字：${JSON.stringify(cell)}`);
    return;
  }
  if (typeof cell === 'string') {
    if (cell.length > SEAT_NAME_MAX) throw clientError(`字段「${name}」第 ${r + 1} 行第 ${c + 1} 列的姓名过长（${cell.length} > ${SEAT_NAME_MAX}）`);
    return;
  }
  throw clientError(`字段「${name}」第 ${r + 1} 行第 ${c + 1} 列只能是空值 / 学生id / 姓名，收到：${JSON.stringify(cell)}`);
}

// 把「扁平对象数组」规范化成二维数组，并在此过程中完成元素级校验
function flatSeatsToMatrix(arr, name) {
  const seen = new Set();
  const items = [];
  arr.forEach((el, i) => {
    if (!el || typeof el !== 'object' || Array.isArray(el)) {
      throw clientError(`字段「${name}」第 ${i + 1} 个元素应为 {row,col,student_id,name} 对象，收到：${JSON.stringify(el)}`);
    }
    const r = el.row, c = el.col;
    if (!Number.isInteger(r) || r < 1) throw clientError(`字段「${name}」第 ${i + 1} 个元素的 row 应为 ≥1 的整数，收到：${JSON.stringify(r)}`);
    if (!Number.isInteger(c) || c < 1) throw clientError(`字段「${name}」第 ${i + 1} 个元素的 col 应为 ≥1 的整数，收到：${JSON.stringify(c)}`);
    const key = `${r},${c}`;
    if (seen.has(key)) throw clientError(`字段「${name}」坐标重复：第 ${i + 1} 个元素 (row=${r},col=${c}) 与前面的元素重复`);
    seen.add(key);
    const sid = el.student_id;
    if (sid != null && !(Number.isInteger(sid) && sid > 0)) {
      throw clientError(`字段「${name}」第 ${i + 1} 个元素的 student_id 应为正整数或空，收到：${JSON.stringify(sid)}`);
    }
    const nm = el.name;
    if (nm != null && typeof nm !== 'string') throw clientError(`字段「${name}」第 ${i + 1} 个元素的 name 应为文本，收到：${JSON.stringify(nm)}`);
    if (typeof nm === 'string') {
      if (nm.length > SEAT_NAME_MAX) throw clientError(`字段「${name}」第 ${i + 1} 个元素的 name 过长（${nm.length} > ${SEAT_NAME_MAX}）`);
    }
    const val = sid != null ? sid : (nm && nm.trim() ? nm : null);
    if (val == null) throw clientError(`字段「${name}」第 ${i + 1} 个元素缺少 student_id 与 name`);
    items.push({ r, c, val });
  });
  const maxR = Math.max(...items.map((it) => it.r));
  const maxC = Math.max(...items.map((it) => it.c));
  if (maxR > SEAT_MAX_ROWS || maxC > SEAT_MAX_GRID_COLS) {
    throw clientError(`字段「${name}」座位坐标超出上限（最多 ${SEAT_MAX_ROWS} 行 × ${SEAT_MAX_GRID_COLS} 列），收到 row=${maxR}, col=${maxC}`);
  }
  const matrix = Array.from({ length: maxR }, () => Array(maxC).fill(null));
  items.forEach((it) => { matrix[it.r - 1][it.c - 1] = it.val; });
  return matrix;
}

// 座位校验入口：接受「二维数组」或「扁平对象数组」，统一返回校验后的二维数组
function cleanSeatGrid(value, name) {
  const arr = parseJsonShape(value, 'array', name);
  if (arr.length === 0) return arr;
  const allMatrix = arr.every((el) => Array.isArray(el));
  const allFlat = arr.every((el) => el && typeof el === 'object' && !Array.isArray(el));
  if (allFlat) return flatSeatsToMatrix(arr, name);
  if (allMatrix) {
    if (arr.length > SEAT_MAX_ROWS) throw clientError(`字段「${name}」行数超出上限（最多 ${SEAT_MAX_ROWS} 行），收到 ${arr.length} 行`);
    arr.forEach((row, r) => {
      if (row.length > SEAT_MAX_GRID_COLS) throw clientError(`字段「${name}」第 ${r + 1} 行列数超出上限（最多 ${SEAT_MAX_GRID_COLS} 列），收到 ${row.length} 列`);
      row.forEach((cell, c) => assertSeatCell(cell, name, r, c));
    });
    return arr;
  }
  const badIdx = arr.findIndex((el) => !Array.isArray(el) && !(el && typeof el === 'object'));
  throw clientError(`字段「${name}」只能是「行×列」二维数组（或 {row,col,student_id,name} 对象数组），第 ${badIdx + 1} 个元素非法：${JSON.stringify(arr[badIdx])}`);
}
// 供写库入口（seats.js）在裁剪前先规范化
function normalizeSeats(value, name = 'seats') { return cleanSeatGrid(value, name); }

// ======================== 座位格子类型矩阵（types） ========================
// 与 seats 同尺寸：0 = 座位，1 = 走廊，2 = 空位。
//
// 为什么是满矩阵而不是稀疏的 holes: [[0,4],[2,1]]：
//   · 稀疏数组只能表达「空位」一种，走廊没地方放；
//   · 它和 rows/cols 是两份数据，裁行裁列时要额外校验，容易不同步。
//   满矩阵和 seats 同构，切、裁、复制、撤销都能复用同一套代码。
//
// 缺省值与 null 一律当 0（座位）—— 绝不能当走廊：一次读库失败就会把整张表渲染成一堵灰墙。
const SEAT_CELL = { SEAT: 0, AISLE: 1, HOLE: 2 };
const SEAT_CELL_NAME = { 0: '座位', 1: '走廊', 2: '空位' };

// 规范化 types：尺寸必须与 rows×cols 严格一致，值域校验。
//
// 为什么不学 seats 那样「超出截断、不足补 null」：
//   seats 补 null 的语义是「空座位」，补了不改变任何判断；而 types 补 0（座位）
//   会把一条合法的整列走廊变成「半截走廊」—— 补出来的那几行是座位、上面几行是走廊，
//   结构校验随即报「走廊只能整行或整列」，错误信息指向的位置用户根本没碰过。
//   前端本来传的就是完整矩阵，尺寸不符只说明有 bug，直接说不一致比静默修正有用。
function normalizeCellTypes(value, rows, cols, name = 'types') {
  const arr = parseJsonShape(value, 'array', name);
  if (arr.length !== rows) {
    throw clientError(`字段「${name}」有 ${arr.length} 行，应与座位行数 ${rows} 一致`);
  }
  const out = [];
  for (let r = 0; r < rows; r++) {
    const src = arr[r];
    if (!Array.isArray(src)) throw clientError(`字段「${name}」第 ${r + 1} 行应为数组`);
    if (src.length !== cols) {
      throw clientError(`字段「${name}」第 ${r + 1} 行有 ${src.length} 格，应与座位列数 ${cols} 一致`);
    }
    const line = [];
    for (let c = 0; c < cols; c++) {
      const raw = src[c];
      if (raw == null) { line.push(SEAT_CELL.SEAT); continue; }
      const v = Number(raw);
      if (!Number.isInteger(v) || !Object.prototype.hasOwnProperty.call(SEAT_CELL_NAME, v)) {
        throw clientError(`字段「${name}」第 ${r + 1} 行第 ${c + 1} 列应为 0/1/2（座位/走廊/空位），收到：${JSON.stringify(raw)}`);
      }
      line.push(v);
    }
    out.push(line);
  }
  return out;
}

// 整数数组元素校验（如 aisle_cols）
function assertIntElements(arr, name) {
  arr.forEach((el, i) => {
    if (!Number.isInteger(el)) throw clientError(`字段「${name}」第 ${i + 1} 个元素应为整数，收到：${JSON.stringify(el)}`);
  });
}

// 收据数组元素校验：每个元素按**单列路径同一套规则**清洗。
// 两种形状都要认：
//   · 旧数据是纯路径文本（['/uploads/a.jpg']）
//   · 新结构带原始文件名与大小（{ path, name, size, kind }）—— 列表要显示「运动会发票.pdf」，
//     而磁盘上的文件名是「时间戳-随机.pdf」，只有存下原名才认得出来
// 空元素直接剔除（前端传 [''] 等价于没有收据）。
// 返回清洗后的新数组：调用方用它序列化落库，不能原地改传入值。
function sanitizePathElements(arr, name) {
  const out = [];
  arr.forEach((el, i) => {
    if (el == null || el === '') return;
    if (typeof el === 'string') {
      const p = cleanPath(el, name);
      if (p) out.push(p);
      return;
    }
    if (typeof el === 'object' && !Array.isArray(el) && typeof el.path === 'string') {
      const p = cleanPath(el.path, name);
      if (!p) return;
      out.push({
        path: p,
        // name / kind 只用于展示，不参与路径解析；截断防超长文本撑爆列表
        name: typeof el.name === 'string' ? el.name.slice(0, 255) : '',
        size: Number.isFinite(Number(el.size)) ? Math.max(0, Math.floor(Number(el.size))) : 0,
        kind: typeof el.kind === 'string' ? el.kind.slice(0, 16) : '',
      });
      return;
    }
    throw clientError(`字段「${name}」第 ${i + 1} 个收据应为路径文本或 {path,name,size,kind}，收到：${JSON.stringify(el)}`);
  });
  return out;
}

// 值日设置列的形状校验：{ daily: ..., big: ... } 按模式分键。
// 与 dutycells 同一套约定（键只能是 daily/big），否则 AI 整块写入一个扁平数组会静默写坏：
// unpackMode 认不出分键 → 读到空 → 用户看到「设置全没了」。
function cleanDutyModeMap(value, name) {
  const obj = parseJsonShape(value, 'object', name);
  const keys = Object.keys(obj);
  if (keys.length && !keys.every((k) => k === 'daily' || k === 'big')) {
    throw clientError(`字段「${name}」需要是 { daily: ..., big: ... } 结构（按模式分键）`);
  }
  return obj;
}

// 值日名单结构校验：{ 项目名: { 星期: [成员,...] } }
// 项目值必须是对象、星期值必须是数组、数组元素必须是「姓名文本」或「学生 id」。
//
// 两种元素形态（P2-2）：
//   · 正整数 —— 学生 id，表格里从候选选中学生时写入。改名不用再动值日表，删学生也能精确到人；
//   · 字符串 —— 姓名，老数据，以及手输但名册里认不出是谁的人。
// null / 对象 / 小数 / 0 仍然拒绝：它们既不是 id 也不是姓名，放进去只会在读取时变成空格。
function assertDutyCellShape(cells, name) {
  if (!cells || typeof cells !== 'object' || Array.isArray(cells)) {
    throw clientError(`字段「${name}」必须是「项目 → 星期 → 名单」的对象`);
  }
  Object.keys(cells).forEach((item) => {
    const days = cells[item];
    if (!days || typeof days !== 'object' || Array.isArray(days)) {
      throw clientError(`字段「${name}」的项目「${item}」需要是「星期 → 名单」的对象`);
    }
    Object.keys(days).forEach((day) => {
      const list = days[day];
      if (!Array.isArray(list)) {
        throw clientError(`字段「${name}」的项目「${item}」的「${day}」需要是名单数组`);
      }
      list.forEach((el) => {
        const isStudentId = typeof el === 'number' && Number.isInteger(el) && el > 0;
        if (!isStudentId && typeof el !== 'string') {
          throw clientError(`字段「${name}」的项目「${item}」的「${day}」名单里只能放姓名或学生 id，收到：${JSON.stringify(el)}`);
        }
      });
    });
  });
}

// 值日 cells 校验：统一存「按模式分键」结构 { daily: {...}, big: {...} }，逐模式校验。
// 单模式内容（{ 项目: { 星期: [...] } }）不再接受——读取侧只认打包结构，收下也读不回来。
function cleanDutyCells(value, name) {
  const obj = parseJsonShape(value, 'object', name);
  const keys = Object.keys(obj);
  if (keys.length && !keys.every((k) => k === 'daily' || k === 'big')) {
    throw clientError(`字段「${name}」需要是 { daily: {...}, big: {...} } 结构（按模式分键）`);
  }
  ['daily', 'big'].forEach((m) => { if (obj[m] !== undefined) assertDutyCellShape(obj[m], name); });
  return obj;
}

// JSON 列形状校验：字符串先按 JSON 解析；必须是指定形状；返回解析后的值（由写库处序列化）
function parseJsonShape(value, shape, name) {
  let v = value;
  if (typeof v === 'string') {
    const s = cleanText(v);
    if (!s) return shape === 'array' ? [] : {};
    try {
      v = JSON.parse(s);
    } catch (_) {
      throw clientError(`字段「${name}」需要是合法 JSON（${shape === 'array' ? '数组' : '对象'}）`);
    }
  }
  if (shape === 'array' && !Array.isArray(v)) throw clientError(`字段「${name}」必须是数组`);
  if (shape === 'object' && (!v || typeof v !== 'object' || Array.isArray(v))) throw clientError(`字段「${name}」必须是对象`);
  return cleanDocValue(v, name);
}

// 软件列表（desktop_apps）：必须是数组，元素为 {id,name,path,icon} 或 null（空槽）。
// null 是桌面 8 槽布局的一部分，导入/导出时不能当成坏数据拒绝，也不能压掉位置。
function cleanDesktopApps(value, name) {
  const arr = parseJsonShape(value, 'array', name);
  return arr.map((it) => {
    if (it === null) return null;
    if (!it || typeof it !== 'object') throw clientError(`字段「${name}」的元素需要是对象`);
    const rawPath = cleanText(it.path ?? '').slice(0, 260);
    // 软件路径同样禁止「..」上跳并校验字符，避免写入后被 IPC 直接启动异常路径
    const appPath = rawPath ? cleanPath(rawPath, `${name}.path`) : '';
    // 空路径、以及「不是绝对路径」的伪值（历史数据里出现过 path='undefined'，由 String(undefined) 落库）
    // 都按空槽写回 null：它们启动不了（主进程 statSync 必失败），桌面上只会是一个点不动的假条目，
    // 还会把「＋ 添加」入口顶掉。与前端 isLaunchablePath 是同一个判据。
    if (!appPath || !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(appPath)) return null;
    // 名字缺失（整列写入时只给了 path）用文件名兜底：前端只认 name，
    // 少了它就是一个既没名字也没图标的白方块，用户既认不出也删不掉。
    const fileName = (String(appPath).split(/[\\/]/).pop() || '').replace(/\.(exe|lnk|bat|cmd)$/i, '');
    // icon 是主进程 getFileIcon 生成的 256px PNG dataURL（正常 5～30KB），**不能过 cleanText**：
    // 它按文本 10KB 截断，会把 base64 砍成非法串，<img> 必定加载失败，
    // 结果每个软件都退化成「名字首字」占位（桌面出现白方块的直接原因之一）。
    // 这里按图片 dataURL 的口径处理：只放行 data:image/ 前缀 + 与 routes/widgetSettings.js 同口径的长度上限；
    // 非图片串（历史遗留的裸路径等）一律清空，退回名字首字占位。
    const rawIcon = typeof it.icon === 'string' ? it.icon.replace(/[\u0000-\u001f\u007f]/g, '') : '';
    const icon = rawIcon.startsWith('data:image/') && rawIcon.length <= MAX_APP_ICON_LEN ? rawIcon : '';
    return {
      id: cleanText(it.id ?? '').slice(0, 40),
      name: cleanText(it.name ?? '').slice(0, 30) || fileName.slice(0, 30) || '未命名',
      path: appPath,
      icon,
    };
  });
}

// 班级信息（class_info）：必须是对象，仅保留约定字段
function cleanClassInfo(value, name) {
  const obj = parseJsonShape(value, 'object', name);
  const out = {};
  ['name', 'motto', 'mottoStyle', 'xuefeng'].forEach((k) => {
    if (obj[k] !== undefined) out[k] = cleanText(obj[k]);
  });
  return out;
}

// 套用单条列级规则
function applyRule(value, rule, name) {
  switch (rule.kind) {
    case 'enum': {
      const s = value == null ? '' : cleanText(value);
      if (!rule.values.includes(s)) {
        throw clientError(`字段「${name}」只能是：${rule.values.join(' / ')}（收到：${value == null ? '' : value}）`);
      }
      return s;
    }
    case 'number': {
      const n = normNumber(value, name);
      if (n == null) return null;
      if (rule.min != null && n < rule.min) throw clientError(`字段「${name}」不能小于 ${rule.min}（收到：${n}）`);
      if (rule.max != null && n > rule.max) throw clientError(`字段「${name}」不能大于 ${rule.max}（收到：${n}）`);
      if (rule.integer && !Number.isInteger(n)) throw clientError(`字段「${name}」需要整数（收到：${n}）`);
      return rule.decimals != null ? roundTo(n, rule.decimals) : n;
    }
    case 'date':
      return strictDate(value, name);
    case 'bool':
      return normBool(value, name);
    case 'path':
      return cleanPath(value, name);
    case 'phone':
      return cleanPhone(value, name);
    case 'json': {
      let v = parseJsonShape(value, rule.shape, name);
      if (Array.isArray(v)) {
        if (rule.each === 'slot') assertSlotElements(v, name, 1);
        else if (rule.each === 'int') assertIntElements(v, name);
        else if (rule.each === 'path') v = sanitizePathElements(v, name);
      }
      return v;
    }
    case 'seatgrid':
      return cleanSeatGrid(value, name);
    case 'dutycells':
      return cleanDutyCells(value, name);
    case 'dutymap':
      return cleanDutyModeMap(value, name);
    case 'apps':
      return cleanDesktopApps(value, name);
    case 'classinfo':
      return cleanClassInfo(value, name);
    default:
      return cleanByType(value, '文字', name);
  }
}

// 统一入口：清洗「某表某列」的值。
// 优先套用列级业务规则；没有规则时按列类型（type，缺省「文字」）归一。
function sanitizeField(value, table, column, type) {
  const rule = (COLUMN_RULES[table] || {})[column];
  if (rule) return applyRule(value, rule, column);
  return cleanByType(value, type || '文字', column);
}

module.exports = {
  MAX_TEXT_LEN,
  MAX_JSON_LEN,
  SEAT_MAX_ROWS,
  SEAT_MAX_COLS,
  SEAT_MAX_GRID_COLS,
  COLUMN_RULES,
  cleanText,
  cleanByType,
  cleanDocValue,
  cleanPath,
  cleanPhone,
  normBool,
  normNumber,
  normInt,
  normDate,
  strictDate,
  roundTo,
  normalizeSeats,
  normalizeCellTypes,
  SEAT_CELL,
  SEAT_CELL_NAME,
  assertSeatCell,
  sanitizeField,
};
