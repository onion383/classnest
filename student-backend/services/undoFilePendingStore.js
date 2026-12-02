// ==================== 文件补偿待办（undo_file_pending） ====================
// 撤销/重做里带文件操作的一步（照片搬回收站、搬回原位）跨了 async 边界，进不了
// SQLite 事务，只能「先做不可逆的那步 + 失败时反向补偿」。补偿本身再失败时，状态
// 就停在半途（文件在原位、索引缺失，或反过来）。
//
// 原先这种情况只留一句 400 文案（err.leftover），进程一重启就再没人知道 ——
// 磁盘与索引的不一致会一直躺着，用户下次打开也不会被提示（V9-I-30）。
// 这张表把「还差哪一步才收敛」变成可重试的待办：启动时扫一遍，成功即出队。
//
// 只存「怎么收敛」，不存「要不要撤回」：撤回意图仍由 undo_history 的 dir 表达，
// 这条待办被清掉之后，原记录照样可撤可重做（flip 失败时已把 dir 改回去）。
const { db } = require('../db')
const { packJson, safeJson } = require('../utils/json')

// 每次启动只试一次；3 次仍失败说明不是瞬时占用（磁盘掉线 / 权限 / 目录被删），
// 继续撞只是让启动变慢。到点标 dead —— 保留在表里等界面提示，不静默丢弃。
const MAX_ATTEMPTS = 3
// 单次启动最多处理这么多条：病态数据（几万条）不该拖住启动。
const MAX_SWEEP = 20

const OPEN_STATES = ['pending', 'dead']

// 入队一条补偿待办。同一条记录的同一种补偿只保留一条：
// 用户反复点撤销会反复失败，但需要收敛的仍然是同一件事 ——
// 堆成 N 条只会让启动扫描重做 N 次同样的失败。
// attempts 不重置：这次又失败说明上次的判断没错，重试计数应该继续累加。
function enqueue({ recordId, type, mode, op, payload }) {
  const ts = new Date().toISOString()
  db.prepare(`
    INSERT INTO undo_file_pending (record_id, type, mode, op, payload, attempts, last_error, state, ts)
    VALUES (?, ?, ?, ?, ?, 0, '', 'pending', ?)
    ON CONFLICT(record_id, op) DO UPDATE SET
      type = excluded.type,
      mode = excluded.mode,
      payload = excluded.payload,
      state = 'pending',
      ts = excluded.ts
  `).run(
    Number(recordId) || 0, String(type || ''), String(mode || ''), String(op || ''),
    packJson(payload || {}, 'undo_file_pending.payload'), ts
  )
}

function toTask(row) {
  if (!row) return null
  return { ...row, payload: safeJson(row.payload, {}, 'undo_file_pending.payload') }
}

// 待收敛的（不含 dead）：启动扫描只取这些。按 id 升序 —— 先失败的先收，顺序稳定。
function listRetryable(limit) {
  const n = Math.min(Math.max(Number(limit) || MAX_SWEEP, 1), 200)
  return db.prepare(
    "SELECT * FROM undo_file_pending WHERE state = 'pending' ORDER BY id ASC LIMIT ?"
  ).all(n).map(toTask)
}

// 界面用：还开着（pending + dead）的全部条目，最新在前。
function listOpen(limit) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), 200)
  const marks = OPEN_STATES.map(() => '?').join(', ')
  return db.prepare(
    `SELECT * FROM undo_file_pending WHERE state IN (${marks}) ORDER BY id DESC LIMIT ?`
  ).all(...OPEN_STATES, n).map(toTask)
}

function countOpen() {
  const marks = OPEN_STATES.map(() => '?').join(', ')
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM undo_file_pending WHERE state IN (${marks})`
  ).get(...OPEN_STATES)
  return row ? row.n : 0
}

// 一次重试失败：计数 +1，到顶就标 dead（不再自动重试，但仍计入 countOpen 让界面能提示）
function markAttempt(id, message) {
  db.prepare(`
    UPDATE undo_file_pending
       SET attempts = attempts + 1,
           last_error = ?,
           state = CASE WHEN attempts + 1 >= ? THEN 'dead' ELSE 'pending' END
     WHERE id = ?
  `).run(String(message || '').slice(0, 500), MAX_ATTEMPTS, Number(id))
}

// 收敛成功（或人工确认无需再处理）→ 出队
function remove(id) {
  db.prepare('DELETE FROM undo_file_pending WHERE id = ?').run(Number(id))
}

// 界面点「重试」：把 dead 的重新放回 pending，给用户一次显式补救的机会。
// attempts 清零 —— 这是「换个条件再试」（用户可能已经修好了磁盘/权限），
// 不该继承之前撞满的计数，否则第一次失败就立刻又变 dead。
function rearmAll() {
  const info = db.prepare(
    "UPDATE undo_file_pending SET state = 'pending', attempts = 0 WHERE state = 'dead'"
  ).run()
  return info.changes
}

module.exports = {
  MAX_ATTEMPTS,
  MAX_SWEEP,
  enqueue,
  listRetryable,
  listOpen,
  countOpen,
  markAttempt,
  remove,
  rearmAll,
}
