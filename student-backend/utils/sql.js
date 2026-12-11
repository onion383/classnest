// =========================================================================
// utils/sql.js —— 路由公共 SQL 小工具
//
// 各业务路由大量重复「时间戳 / 字段白名单清洗 / INSERT·UPDATE 拼装 / 取最大 position」
// 这些样板逻辑，统一收敛到这里，行为与原先各文件内的本地实现完全一致。
// =========================================================================

const { db, getFields } = require('../db');
const { sanitizeField } = require('../services/sanitize');
const { validateRow, ValidationError } = require('../services/businessRules');

// 业务时间（给人看、可编辑的那种，如「加分时间」的默认值）：本地时间 YYYY-MM-DD HH:mm。
// 这类值不是时间戳，不参与跨时区换算，保持用户看到的本地口径。
function now() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 时间戳（created_at / updated_at / saved_at 这类内部记录）：ISO 8601 UTC，带 Z。
//
// 全库时间戳只认这一种形状（用户 2026-12-11 定）。原因：
//   · 带 Z 才是「自描述」的 —— 读的人不用猜这是哪个时区；
//   · 展示层 `new Date(t)` 会自动转成本地时间，导出层再统一格式化；
//   · 此前本地串（无后缀）和 CURRENT_TIMESTAMP（UTC 无后缀）混存，
//     东八区会把 UTC 那批显示成早 8 小时。
// ⚠️ 不要用它填业务时间列（加分时间、请假起止、快照日期）—— 那些是「日历日」语义。
function nowIso() {
  return new Date().toISOString();
}

// 列名 → 类型（取自 table_meta；没有 table_meta 的表默认「文字」）
function typeMapOf(table) {
  const map = {};
  if (!table) return map;
  try {
    for (const f of getFields(table)) map[f.name] = f.type || '文字';
  } catch (_) { /* best-effort: 表无 table_meta 时按「文字」处理 */ }
  return map;
}

// 按白名单从请求体中挑出可写字段，并做清洗与业务校验（文本/类型/枚举/数值范围/日期/路径/JSON 形状；空串 → null）
function cleanUp(data, editable, table) {
  try {
    const typeMap = typeMapOf(table);
    const row = {};
    editable.forEach(k => {
      if (data[k] !== undefined) row[k] = sanitizeField(data[k], table, k, typeMap[k]);
    });
    // 依赖既有数据的跨列校验（如请假「结束时间」必须晚于「开始时间」）
    validateRow(table, row, null);
    return row;
  } catch (err) {
    // 根因收敛（V10-SE 家族）：sanitizeField 抛普通 Error、validateRow 抛 ValidationError，
    // 两种业务校验错误形态不一，路由 catch 只能一律 400 裸抛 err.message，连带把原生
    // 异常细节也回给客户端。这里把所有校验失败统一成带 status=400 的 ValidationError，
    // 路由侧就能统一走 sendError：4xx 保留可读文案，5xx 只回通用文案 + 日志。
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(err.message);
  }
}

// 取某表当前最大 position（空表返回 0）
function maxPosition(table) {
  return db.prepare(`SELECT MAX(position) AS maxPos FROM ${table}`).get().maxPos || 0;
}

// 以 data 的键构造并执行 INSERT，返回 better-sqlite3 的 run 结果
function buildInsert(table, data) {
  const cols = Object.keys(data).map(c => `"${c}"`).join(',');
  const ph = Object.keys(data).map(() => '?').join(',');
  return db.prepare(`INSERT INTO ${table} (${cols}) VALUES (${ph})`).run(...Object.values(data));
}

// 以 data 的键构造并执行 UPDATE ... WHERE id = ?
function buildUpdate(table, data, id) {
  const setClause = Object.keys(data).map(k => `"${k}" = ?`).join(', ');
  return db.prepare(`UPDATE ${table} SET ${setClause} WHERE id = ?`).run(...Object.values(data), Number(id));
}

// YYYY-MM-DD 且是真实存在的日期。
// 快照接口此前只校验「非空」，任意字符串都能入库，mondayOf/parseDateStr 会把它
// 解析成 NaN 日期（'NaN-NaN-NaN'），历史列表出现无法删除的幽灵周。
// 除了格式，还要拒绝 2026-02-30 这类「格式对但日期不存在」的输入。
function isDateStr(value) {
  const s = String(value === undefined || value === null ? '' : value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00`);
  if (isNaN(d.getTime())) return false;
  return d.getFullYear() === Number(s.slice(0, 4))
    && d.getMonth() + 1 === Number(s.slice(5, 7))
    && d.getDate() === Number(s.slice(8, 10));
}

module.exports = { now, nowIso, isDateStr, cleanUp, maxPosition, buildInsert, buildUpdate };