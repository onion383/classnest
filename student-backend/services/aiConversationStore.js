// ==================== ai_conversations / ai_messages 的 SQL 出口 ====================
// 档 C · M12-B7：会话路由与上下文压缩共用这一份读写实现。
const { db } = require('../db')

// 时间戳显式写 ISO 8601 UTC（带 Z），不依赖列上的 CURRENT_TIMESTAMP 默认值 ——
// 默认值是 UTC 却不带后缀，读的人分不清时区（2026-12-11 统一口径）。
const nowIso = () => new Date().toISOString()

function exists(id) {
  return !!db.prepare('SELECT 1 FROM ai_conversations WHERE id = ?').get(id)
}

function createConversation(title) {
  const ts = nowIso()
  return db.prepare('INSERT INTO ai_conversations (title, created_at, updated_at) VALUES (?, ?, ?)').run(title, ts, ts)
}

function listConversations() {
  return db.prepare(`
    SELECT c.id, c.title, c.updated_at,
           (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) AS msg_count
    FROM ai_conversations c
    ORDER BY c.updated_at DESC, c.id DESC
  `).all()
}

// 删会话（含其消息）。两条写必须在同一事务里：中间崩溃会留下「消息没了、会话壳还在」
// 的零消息空会话（K04-02）。显式删消息保留作 FK 未生效时的应用层兜底。
function deleteConversation(id) {
  db.transaction(() => {
    db.prepare('DELETE FROM ai_messages WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM ai_conversations WHERE id = ?').run(id)
  })()
}

// 读取消息：上下文重建用（不含 created_at，少取一列）。
function listMessages(conversationId) {
  return db.prepare('SELECT id, role, content, process_json, attachments_json FROM ai_messages WHERE conversation_id = ? ORDER BY id')
    .all(conversationId)
}

// 读取消息：界面列表用（带 created_at）。
function listMessagesForUi(conversationId) {
  return db.prepare('SELECT id, role, content, process_json, attachments_json, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY id')
    .all(conversationId)
}

// 分页读取：倒序取 limit+1 条再升序返回；调用方据多取的一条判断 hasMore。
function listMessagesPage(conversationId, { beforeId, afterId, limit }) {
  const hasBefore = Number.isInteger(beforeId) && beforeId > 0
  const hasAfter = Number.isInteger(afterId) && afterId > 0
  // afterId：取 id > 游标的「新消息」，升序排在最前几条的 limit+1 条探边界；
  // 与 beforeId 互斥（afterId 优先）—— 两个方向同时传没有业务语义。
  const forward = hasAfter
  const where = forward ? 'conversation_id = ? AND id > ?'
    : hasBefore ? 'conversation_id = ? AND id < ?' : 'conversation_id = ?'
  const params = forward ? [conversationId, afterId, limit + 1]
    : hasBefore ? [conversationId, beforeId, limit + 1] : [conversationId, limit + 1]
  const order = forward ? 'ASC' : 'DESC'
  return db.prepare(`
    SELECT id, role, content, process_json, attachments_json, created_at FROM (
      SELECT id, role, content, process_json, attachments_json, created_at FROM ai_messages
      WHERE ${where} ORDER BY id ${order} LIMIT ?
    ) ORDER BY id
  `).all(...params)
}

// page：提问时老师所在页面（route name，已由调用方白名单校验，未知传 ''）。
// 只留档：本文件所有读取消息的 SELECT 都是显式列名且不含 page，
// 所以它永远不会随上下文进模型（见 schema.ai.js 的说明）。
function insertMessage(conversationId, role, content, processJson, attachmentsJson, page) {
  const r = db.prepare('INSERT INTO ai_messages (conversation_id, role, content, process_json, attachments_json, page, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(conversationId, role, content, processJson, attachmentsJson, page || '', nowIso())
  // 用户设了保留档位才清（默认永久时 autoClean 是空操作）；延迟 require 避免加载期成环。
  require('./retentionStore').autoClean('messages')
  return r
}

function touch(conversationId) {
  db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE id = ?').run(nowIso(), conversationId)
}

// 用第一条用户消息作标题（只替换默认标题）。
function autoTitle(conversationId, content) {
  db.prepare("UPDATE ai_conversations SET title = ? WHERE id = ? AND title = '新对话'")
    .run((content || '新对话').slice(0, 30), conversationId)
}

function updateMessage(conversationId, messageId, content, processJson) {
  db.prepare('UPDATE ai_messages SET content = ?, process_json = ? WHERE id = ? AND conversation_id = ?')
    .run(content, processJson, messageId, conversationId)
}

function lastAssistantId(conversationId) {
  return db.prepare("SELECT id FROM ai_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1")
    .get(conversationId)
}

function deleteMessage(id) {
  db.prepare('DELETE FROM ai_messages WHERE id = ?').run(id)
}

function deleteMessages(conversationId, ids) {
  return db.prepare(
    `DELETE FROM ai_messages WHERE conversation_id = ? AND id IN (${ids.map(() => '?').join(',')})`
  ).run(conversationId, ...ids)
}

// ---------- 上下文压缩 / 重建（ai.memory.js 使用） ----------
function getSummary(id) {
  return db.prepare('SELECT summary FROM ai_conversations WHERE id = ?').get(id)
}

function getMeta(id) {
  return db.prepare('SELECT summary, summary_upto, last_prompt_tokens FROM ai_conversations WHERE id = ?').get(id)
}

// 只取标题：数据访问记录要写「哪次对话读了什么」，每轮取一次（不是每次工具调用），
// 比在每条记录里存对话 id、让前端再翻译成人话便宜得多。
function getTitle(id) {
  const r = db.prepare('SELECT title FROM ai_conversations WHERE id = ?').get(id)
  return String((r && r.title) || '')
}

function updateSummary(id, summary, upto) {
  db.prepare('UPDATE ai_conversations SET summary = ?, summary_upto = ? WHERE id = ?').run(summary, upto, id)
}

function setLastPromptTokens(id, tokens) {
  db.prepare('UPDATE ai_conversations SET last_prompt_tokens = ? WHERE id = ?').run(tokens, id)
}

module.exports = {
  exists,
  createConversation,
  listConversations,
  deleteConversation,
  listMessages,
  listMessagesForUi,
  listMessagesPage,
  insertMessage,
  touch,
  autoTitle,
  updateMessage,
  lastAssistantId,
  deleteMessage,
  deleteMessages,
  getSummary,
  getMeta,
  getTitle,
  updateSummary,
  setLastPromptTokens,
}
