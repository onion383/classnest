// =========================================================================
// rollcallCandidates.js —— 点名候选名单：后端一次算好「全班 - 今天不在校」
//
// 口径与前端 utils/leaveState.js 的 isOnLeaveOn / filterPresentStudents 严格一致：
//   · 今天不在校 = 状态='请假中' 且 开始时间 <= 今天 <= 结束时间（首尾都算）
//   · 结束时间为空 = 请到销假为止，只卡开始时间
//   · 有 student_id 的请假只按 id 排除（同名在校生不能被误排）；没 id 的历史行才按姓名
// 搬到后端后，点名器一次请求就拿到过滤好的名单，省掉「读设置 → 再并行拉学生+请假」的往返。
// =========================================================================

const { db } = require('../db');
const { dayParam } = require('../utils/inputRules');
const { localDateStr, todayStr } = require('../utils/date');
const widgetSettingsStore = require('./widgetSettingsStore');

// 只取日期部分：库里可能是 '2026-09-02' / '2026-09-02 08:30' / ISO。
// 与前端 day10 同口径：切前 10 位（本地日期字符串本身就是 YYYY-MM-DD 开头）。
function day10(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : localDateStr(v);
  return String(v || '').slice(0, 10);
}

/** 这条请假是否覆盖 dateStr 这一天（与前端 isOnLeaveOn 同口径） */
function isOnLeaveOn(leave, dateStr) {
  if (!leave || leave['状态'] !== '请假中') return false;
  const day = day10(dateStr || todayStr());
  if (!day) return false;
  const start = day10(leave['开始时间']);
  if (!start) return false;
  if (start > day) return false;
  const end = day10(leave['结束时间']);
  if (end && end < day) return false;
  return true;
}

/**
 * 一次性返回点名候选名单。
 * @param {object} opts
 * @param {string} [opts.date] 目标日期 YYYY-MM-DD，缺省今天
 * @returns {{list: object[], excludedCount: number, includeProvisional: boolean, excludeAbsent: boolean}}
 */
function pickCandidates(opts = {}) {
  // 依赖可注入：单测传假的 db/settings，避开 backendRequire 缓存 + 多夹具串扰。
  const database = opts.db || db;
  // 读不到设置绝不能兜底成「开关全关 = 全员点名」——那样用户以为开关生效了，
  // 结果点到请假的同学。明确抛错，由路由返回错误、前端取消本次点名。
  const settings = (opts.readSettings || widgetSettingsStore.readSettings)();
  if (!settings) throw new Error('无法读取工具箱设置，本次点名已取消');
  const excludeAbsent = !!settings.rollcall_exclude_absent;
  const includeProvisional = !!settings.rollcall_include_provisional;

  // 正式/临时：默认只要正式学生（is_provisional=1 不进），开关开了才全量。
  const where = includeProvisional ? '' : 'WHERE COALESCE(is_provisional, 0) = 0';
  const students = database.prepare(`SELECT * FROM students ${where} ORDER BY position, id`).all();

  if (!excludeAbsent) {
    return { list: students, excludedCount: 0, includeProvisional, excludeAbsent };
  }

  // 请假只取覆盖目标日的：用 SQL 卡状态与日期前缀，最小口径交给 isOnLeaveOn 复核。
  const day = day10(dayParam(opts.date) || todayStr());
  const leaves = database.prepare(
    "SELECT student_id, 姓名, 状态, 开始时间, 结束时间 FROM leave_records WHERE 状态 = '请假中'"
  ).all().filter((l) => isOnLeaveOn(l, day));

  const absentIds = new Set();
  const absentNames = new Set();
  for (const l of leaves) {
    const raw = l.student_id;
    if (raw !== null && raw !== undefined && raw !== '') {
      const id = Number(raw);
      if (Number.isFinite(id)) { absentIds.add(id); continue; } // 有稳定引用就只认 id
    }
    const name = String(l['姓名'] || '').trim();
    if (name) absentNames.add(name);
  }

  let excludedCount = 0;
  const list = students.filter((stu) => {
    if (!stu) return false;
    const id = stu.id === null || stu.id === undefined || stu.id === '' ? NaN : Number(stu.id);
    const absentById = Number.isFinite(id) && absentIds.has(id);
    const absentByName = absentNames.has(String(stu['姓名'] || '').trim());
    if (absentById || absentByName) { excludedCount++; return false; }
    return true;
  });
  return { list, excludedCount, includeProvisional, excludeAbsent };
}

module.exports = { pickCandidates, isOnLeaveOn, day10 };
