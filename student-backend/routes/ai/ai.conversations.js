const express = require('express');
const { publicToolError } = require('../../utils/publicToolError');
const { sendError } = require('../../utils/sendError')
const aiConversationStore = require('../../services/aiConversationStore');
const dbManager = require('../../dbManager/dbManager');
const { currentSettings } = require('./ai.config');
const { buildSystemPrompt, consumeStream, getMainTools, networkError } = require('./ai.llm');
// 页面白名单：注入提示与「消息落库留档」共用同一份判定，未知值两边都当没传
const { knownPageKey } = require('./ai.pages');
const { toolResultContent, hasUnbackedToolClaim } = require('./ai.helpers');
const { privacy } = require('../../services/aiPrivacy');
// 工具执行器惰性加载：仅在执行工具/取工具信息时才 require
const tools = () => require('./ai.tools/tools');
const { loadConversationContext, compressConversation, compressingConvs } = require('./ai.memory');
// 压缩阈值按「当前模型估算窗口的 90%」现算，不再用全局部件常量：
// 界面上的占比环与真正触发压缩的点必须同一个数（见 ai.contextWindow.js）。
const { compressAtFor } = require('./ai.contextWindow');
const { createBudget } = require('./ai.budget');
// 安全通道：SSE 逐帧封包（仅在加密会话下生效，否则明文直通）
const { encodeStreamEvent } = require('../../services/secureChannel');

const router = express.Router();

// 会话是否存在：写消息/删会话/读消息前统一校验。
// 不做这一步时，向不存在的会话追加消息会留下孤儿行（SQLite 未开外键约束），
// 读消息则返回空列表，前端无法区分「新会话」与「会话已被删除」。
function conversationExists(id) {
  return aiConversationStore.exists(id);
}

// ---------------------------------------------------------------------------
// 对话记录持久化
// ---------------------------------------------------------------------------

// POST /api/ai/conversations —— 新建会话，body: { title? }
router.post('/conversations', (req, res) => {
    const title = (req.body && req.body.title) || '新对话';
  const info = aiConversationStore.createConversation(title);
  res.json({ success: true, id: info.lastInsertRowid, title });
});

// GET /api/ai/conversations —— 会话列表（按最近更新排序）
router.get('/conversations', (req, res) => {
  try {
    const rows = aiConversationStore.listConversations();
    res.json({ success: true, data: rows });
  } catch (err) {
    sendError(res, err);
  }
});

// DELETE /api/ai/conversations/:id —— 删除会话（含其消息）
router.delete('/conversations/:id', (req, res) => {
    if (!conversationExists(req.params.id)) return res.status(404).json({ error: '会话不存在' });
  aiConversationStore.deleteConversation(req.params.id);
  res.json({ success: true });
});

// 消息行反序列化：过程块 / 附件按 JSON 字符串落库，返回前解析成对象
function parseMessageRows(rows) {
  return rows.map((r) => {
    const { process_json: pj, attachments_json: aj, ...rest } = r;
    let process = null;
    if (pj) { try { process = JSON.parse(pj); } catch (_) { process = null; } }
    let attachments = [];
    if (aj) { try { const p = JSON.parse(aj); if (Array.isArray(p)) attachments = p; } catch (_) { /* best-effort: 忽略损坏记录 */ } }
    return { ...rest, process, attachments };
  });
}

// GET /api/ai/conversations/:id/messages —— 读取某会话的历史消息
// 取法：
//   1) limit=N            —— 最近 N 条（升序返回），用于恢复/切换会话时快速呈现；
//   2) limit=N&before_id=X —— id < X 的更早 N 条（升序返回），用于上翻补载更早的历史；
//   3) limit=N&after_id=X  —— id > X 的新消息 N 条（升序返回），用于浮窗/另一个窗口
//                            发过消息后，主界面通过 KeepAlive onActivated 增量拉取；
//   4) 不传 limit         —— 返回全部（兼容旧调用）。
// 响应附 hasMore：before 方向表示还有更早的，after 方向表示还有更新的。
router.get('/conversations/:id/messages', (req, res) => {
  try {
    if (!conversationExists(req.params.id)) return res.status(404).json({ error: '会话不存在' });
    const limit = Number(req.query.limit);
    const beforeId = Number(req.query.before_id);
    const afterId = Number(req.query.after_id);
    const forward = Number.isInteger(afterId) && afterId > 0;
    const hasLimit = Number.isInteger(limit) && limit > 0;
    if (!hasLimit) {
      const all = aiConversationStore.listMessagesForUi(req.params.id);
      return res.json({ success: true, data: parseMessageRows(all), hasMore: false });
    }
    // 多取 1 条探测边界：before 方向倒序取，第 limit+1 条升序后落首位；
    // after 方向正序取，第 limit+1 条升序后落末位。丢弃它，只回 limit 条。
    const rows = aiConversationStore.listMessagesPage(req.params.id, { beforeId, afterId, limit });
    const hasMore = rows.length > limit;
    const kept = hasMore ? (forward ? rows.slice(0, limit) : rows.slice(1)) : rows;
    res.json({ success: true, data: parseMessageRows(kept), hasMore });
  } catch (err) {
    sendError(res, err);
  }
});

// 单条消息 / 过程块 / 附件的长度上限（K02-06）：没有上限时一次错误请求就能把
// 几十 MB 文本写进库，sqlite 与前端渲染都会被拖垮。附件按「本轮上传的文本」计。
const MAX_MSG_CHARS = 200000;
const MAX_PROCESS_CHARS = 100000;
// 多模态消息（text + image_url 内嵌 data URL）天生超过纯文本上限：一张 1600px 的截图，
// base64 就是几十万字符。不放行的后果不是「少存一条记录」，而是这条 user 消息整个没进库，
// 下一轮模型完全看不到图（用户看到的却是「我没收到图片」）。文字仍守 20 万，图片放到 12MB。
const MAX_MSG_CHARS_MULTIMODAL = 12 * 1024 * 1024;
// 按内容形态选上限：只对「真的是带图的消息数组」放宽，普通的超长文本照旧拦。
function messageCharLimit(content) {
  if (typeof content !== 'string' || content.indexOf('"image_url"') < 0) return MAX_MSG_CHARS;
  try {
    const parts = JSON.parse(content);
    if (Array.isArray(parts) && parts.some((p) => p && p.type === 'image_url')) return MAX_MSG_CHARS_MULTIMODAL;
  } catch (_) { /* best-effort: 不是合法 JSON：按纯文本算，别因为一句长得像的正文放宽 */ }
  return MAX_MSG_CHARS;
}
const MAX_ATTACHMENTS = 20;
const MAX_ATTACH_CHARS = 200000;

// POST /api/ai/conversations/:id/messages —— 追加一条消息；默认截断过长历史
router.post('/conversations/:id/messages', (req, res) => {
  try {
    if (!conversationExists(req.params.id)) return res.status(404).json({ error: '会话不存在' });
    const { role, content, process, attachments } = req.body;
    if (!role || typeof content !== 'string') return res.status(400).json({ error: '缺少消息内容' });
    const charLimit = messageCharLimit(content);
    if (content.length > charLimit) return res.status(400).json({ error: `消息过长（上限 ${charLimit} 字符）` });
    // 过程块（步骤 / 思维链 / 耗时）以 JSON 字符串落库
    let processJson = '';
    if (process) { try { processJson = JSON.stringify(process); } catch (_) { processJson = ''; } }
    if (processJson.length > MAX_PROCESS_CHARS) return res.status(400).json({ error: '过程块过大' });
    // 本轮上传的文件（{name, text}）随消息落库，后续轮次仍可读取（完整上下文）
    let attachmentsJson = '';
    if (Array.isArray(attachments) && attachments.length) {
      if (attachments.length > MAX_ATTACHMENTS) return res.status(400).json({ error: `一次最多附带 ${MAX_ATTACHMENTS} 个文件` });
      if (attachments.some((a) => a && typeof a.text === 'string' && a.text.length > MAX_ATTACH_CHARS)) {
        return res.status(400).json({ error: `附件文本过长（单个上限 ${MAX_ATTACH_CHARS} 字符）` });
      }
      try { attachmentsJson = JSON.stringify(attachments.filter((a) => a && a.name && a.text)); } catch (_) { attachmentsJson = ''; }
    }
    // 老师提问时所在的页面：只对用户消息留档，且必须过白名单（脏值存成空串而不是原样入库）。
    // 助手消息不记 —— 和提问是同一轮同一页，重复存只会让「这条是谁在哪问的」变模糊。
    const page = role === 'user' ? knownPageKey(req.body.page) : '';
    const info = aiConversationStore.insertMessage(req.params.id, role, content, processJson, attachmentsJson, page);
    aiConversationStore.touch(req.params.id);
    if (role === 'user') {
      // 用第一条用户消息作标题
      aiConversationStore.autoTitle(req.params.id, content);
    }
    res.json({ success: true, id: info.lastInsertRowid });
  } catch (err) {
    sendError(res, err);
  }
});

// PUT /api/ai/conversations/:id/messages/:mid —— 覆盖更新一条消息的正文与过程块
// 用于「反馈轮次并入原助手消息」：后续轮次的输出继续写回同一条助手消息，时间轴保持连续
router.put('/conversations/:id/messages/:mid', (req, res) => {
  try {
    if (!conversationExists(req.params.id)) return res.status(404).json({ error: '会话不存在' });
    const { content, process } = req.body;
    if (typeof content !== 'string') return res.status(400).json({ error: '缺少消息内容' });
    const charLimit = messageCharLimit(content);
    if (content.length > charLimit) return res.status(400).json({ error: `消息过长（上限 ${charLimit} 字符）` });
    let processJson = '';
    if (process) { try { processJson = JSON.stringify(process); } catch (_) { processJson = ''; } }
    if (processJson.length > MAX_PROCESS_CHARS) return res.status(400).json({ error: '过程块过大' });
    aiConversationStore.updateMessage(req.params.id, req.params.mid, content, processJson);
    aiConversationStore.touch(req.params.id);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err);
  }
});

// DELETE /api/ai/conversations/:id/messages/last-assistant —— 重试前移除最近一条助手回复
router.delete('/conversations/:id/messages/last-assistant', (req, res) => {
  // 与同文件其余 PUT/DELETE 一致：不存在的会话回 404，不静默回 success:true（coverage route.not_found_404）。
  try {
    if (!conversationExists(req.params.id)) return res.status(404).json({ error: '会话不存在' });
    const row = aiConversationStore.lastAssistantId(req.params.id);
    if (row) aiConversationStore.deleteMessage(row.id);
    res.json({ success: true, removed: !!row });
  } catch (err) {
    sendError(res, err, req);
  }
});

// POST /api/ai/conversations/:id/messages/delete —— 回退本轮时按消息 id 精确删除（body: { ids }）
router.post('/conversations/:id/messages/delete', (req, res) => {
  try {
    const ids = Array.isArray(req.body && req.body.ids)
      ? req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    if (!ids.length) return res.json({ success: true, removed: 0 });
    const info = aiConversationStore.deleteMessages(req.params.id, ids);
    aiConversationStore.touch(req.params.id);
    res.json({ success: true, removed: info.changes });
  } catch (err) {
    sendError(res, err);
  }
});


// ===== 用户「插队纠正」：让运行中的流在工具轮次间隙看到用户补的话 =====
// 场景：AI 正按错误方向推理/调工具，用户补一句纠正，希望模型下一步就改，
// 而不是等整轮结束再发一条新消息（那时错误已经写进库了）。
// 只存内存、不写库：落库由前端负责，避免同一条消息出现两次；按「班级 + 会话」隔离。
const pendingInjections = new Map();
function injectionKey(slug, id) { return `${slug || ''}:${id}`; }
// 取走该会话本轮攒下的全部纠正消息，转成模型可直接接在 tool result 后的 user 消息。
// splice(0) 取走即清，同一条不会在后续工具轮次重复注入；隐私替换与重建上下文同口径。
function takeInjections(key, slug) {
  const items = pendingInjections.get(key)
  if (!items || !items.length) return []
  return items.splice(0).map((item) => ({
    id: item.id,
    role: 'user',
    content: privacy.substitute([{ role: 'user', content: item.text }], slug)[0].content,
  }))
}

router.post('/chat/inject', (req, res) => {
  try {
    const id = Number(req.body && req.body.conversationId) || 0;
    const text = typeof (req.body && req.body.text) === 'string' ? req.body.text.trim() : '';
    if (!id || !text) return res.status(400).json({ error: '缺少会话或内容' });
    if (!aiConversationStore.exists(id)) return res.status(404).json({ error: '会话不存在' });
    const key = injectionKey(req.user && req.user.dbSlug, id);
    const arr = pendingInjections.get(key) || [];
    const item = { id: `ij${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, text };
    arr.push(item);
    pendingInjections.set(key, arr);
    res.json({ success: true, id: item.id });
  } catch (err) { sendError(res, err); }
});

// POST /api/ai/chat/stream —— body: { messages, attachments, conversationId }
//   消息落库由前端另行负责；conversationId 存在时，后端按会话从库中重建完整上下文
//   （全量历史消息 + 历史附件），并用已有摘要裁剪较早部分，接近上下文上限时自动压缩。
router.post('/chat/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders();
  const send = (obj) => { try { res.write(`data: ${JSON.stringify(encodeStreamEvent(req, obj))}\n\n`); } catch (_) {} }; // best-effort: SSE 客户端已断开时写帧失败可忽略

  // 心跳帧：上游模型停顿、或工具执行很久时，网关/代理会把「没有字节流动」的连接
  // 判成空闲并断开，前端只能干等且分不清「还在算」和「已经死了」。
  // SSE 里以 ':' 开头的是注释帧，客户端会忽略，不影响协议（审查 v4 · B03-02）。
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n') } catch (_) {} }, 15000); // best-effort: 心跳帧写入失败说明客户端断开，由后续流程收尾
  if (heartbeat.unref) heartbeat.unref();
  const stopHeartbeat = () => clearInterval(heartbeat);
  res.on('close', stopHeartbeat);
  res.on('finish', stopHeartbeat);

  // 客户端断开（用户点「中断」或关闭页面）时 res 会触发 close：
  //   - 标记 clientGone，让下方循环及时停止、不再调用模型
  //   - 该信号传给 consumeStream，同步 abort 上游 fetch，避免白跑
  // 断开后写入 res 可能触发 'error'（EPIPE），这里吞掉，避免未捕获异常
  res.on('error', () => {});
  const clientGone = new AbortController();
  res.on('close', () => { if (!res.writableEnded) clientGone.abort(); });

  let s;
  let injectKey = ''; // 本流的「插队纠正」槽位，finally 里清掉，避免跨轮残留
  try { s = currentSettings(); } catch (_) {} // best-effort: 设置读不到时按未配置 AI 处理
  if (!s || !s.enabled || !s.api_key) {
    send({ type: 'err', message: '尚未启用 / 配置 AI，请先在【系统设置 → AI 助手设置】填写并启用' });
    return res.end();
  }
  // 本轮生效的压缩阈值：服务商声明过窗口就用真值，否则按模型名估算（见 ai.contextWindow.js）
  const compressAt = compressAtFor(s.provider, s.model, s.context_window);

  // 完整上下文：优先按会话从数据库重建（含全量历史消息与历史附件），并用已有摘要裁剪较早部分；
  // 无会话（conversationId 为 0）时回退到前端本次带来的消息与附件。
  //
  // 审查 v4 · B03-08：原先只要 loadConversationContext 返回 null 就回退到请求体消息，
  // 而它返回 null 的**唯一**含义是「会话不存在」（ai.memory.js:75）。
  // 于是「会话已被删除 / id 传错」被静默当成「新建会话」处理 —— 前端拿到回复却
  // 写不回任何会话（persistMessage 对不存在的会话会 404 被吞掉），用户看到的是
  // 「这轮对话凭空消失」。这里改成显式区分两种语义。
  const conversationId = Number(req.body && req.body.conversationId) || 0;
  const slug = req.user && req.user.dbSlug;
  injectKey = injectionKey(slug, conversationId);
  // 新一轮开始：上一轮没被消费掉的插队消息不再带进这一轮（那条已由前端落库，
  // 会在下方 loadConversationContext 重建的上下文里出现，不需要再注入一次）。
  pendingInjections.delete(injectKey);
  let convCtx = conversationId ? loadConversationContext(conversationId, slug) : null;
  if (conversationId && !convCtx) {
    // 传了会话 id 但库里查不到 → 会话已被删除或 id 无效，明确报错而不是静默降级。
    // code 让前端能识别并自愈（清掉失效的 conversationId，下次发送自动新建会话）。
    send({ type: 'err', code: 'conversation_missing', message: '当前对话已被删除或不存在，请新建对话后重试' });
    return res.end();
  }
  let messages = convCtx ? convCtx.messages : req.body.messages;
  if (!Array.isArray(messages)) { send({ type: 'err', message: '缺少消息' }); return res.end(); }
  let attachments = convCtx
    ? convCtx.attachments
    : (Array.isArray(req.body.attachments) ? req.body.attachments : []);

  // 安全网：上一轮实际用量已超过阈值时先同步压缩，避免本轮直接撑爆上下文
  // compressInfo：本轮压缩结果的对外说明（{count, upto} 或 {pending:true}），随 done 事件下发，
  // 让界面能显示「刚才有 N 条旧对话被并成摘要了」——压缩不再是用户无感的隐形动作。
  let compressInfo = null;
  if (convCtx && convCtx.lastPromptTokens > compressAt && !compressingConvs.has(conversationId)) {
    compressingConvs.add(conversationId);
    try {
      const cr = await compressConversation(s, conversationId, convCtx.effectiveRows, convCtx.upto, slug);
      if (cr) {
        compressInfo = cr;
        convCtx = loadConversationContext(conversationId, slug);
        messages = convCtx.messages;
        attachments = convCtx.attachments;
      }
    } catch (_) { /* best-effort: 压缩失败不阻塞对话 */ }
    finally { compressingConvs.delete(conversationId); }
  }

  // 本轮启用的技能（md 指令文件）：前端按「/」选中的技能名，读取内容注入系统提示
  const skills = dbManager.readSkills(req.user && req.user.dbSlug, req.body.skills);
  // 跨轮补证据：把此前轮次实际执行过的工具步骤追加到系统提示末尾。
  // 只用一段文本，不改消息序列形状（不插入中间 system 消息、不重放 tool_calls），
  // 因此对所有上游接口都兼容；没有历史工具记录时 toolTrace 为空串，零影响。
  // 老师此刻所在页面（前端每轮带上 route name）：只用于消歧与提示本页可写表，
  // 键在 ai.pages.js 白名单里才生效，未知值等于没传。
  const systemText = buildSystemPrompt(slug, attachments, convCtx && convCtx.summary, skills, req.body && req.body.page)
    + (convCtx ? convCtx.toolTrace : '');
  // 3.3：老师亲口打进来的姓名、以及落库为真值的历史消息，都要出站替换成代号，
  // 否则「工具结果里是代号、用户话里是真名」两套并存，模型必然对不上。
  // tools().latestUserImages 放在替换之后仍可用——替换只动字符串，不动 image_url 结构。
  const modelMessages = privacy.substitute(messages, slug);
  const history = [{ role: 'system', content: systemText }, ...modelMessages];
  let proposal = null;
  let ask = null;
  let exportFile = null;
  let exportImage = null;
  let answerText = ''; // 仅最终轮的正文；中间轮（调用工具那几轮）的草稿文本归入过程块
  const blocks = [];   // record 表格 / chart 图表数据块（拼到正文末尾，前端渲染）
  // 联网搜索开关：仅当请求未显式关闭（webSearch === false）时下发 web_search 工具
  const webSearchOn = !!(req.body && req.body.webSearch !== false);
  // 预算闸门：主对话与子助手共用同一本账（审查 v4 · B03-10）。
  // 超限后不再继续调用模型，把已有信息收尾成最终回答，避免「模型自己无限循环调工具」。
  const budget = createBudget();
  const ctx = {
    blocks, slug: req.user && req.user.dbSlug, images: tools().latestUserImages(messages), attachments, signal: clientGone.signal, cfg: s, budget,
    // 对话标题：数据访问记录里「谁读了什么」的那个「谁」（每轮取一次，工具层直接用）。
    convTitle: conversationId ? aiConversationStore.getTitle(conversationId) : '',
    // 子助手轨迹实时下发：增量事件挂到当前工具步骤 id 上，前端据此把片段追加到那一格过程块。
    // 只在工具执行期间有 stepId，没有宿主步骤时不下发（避免前端收到孤儿事件）。
    stepId: null,
    emitSub: (p) => {
      if (!ctx.stepId) return;
      send({ type: 'sub_step', stepId: ctx.stepId, ...p });
    },
  };
  const steps = [];    // 过程块：本轮所有步骤（过程文本 / 工具调用）
  let stepSeq = 0;
  const startedAt = Date.now();
  // 本轮对话累计 token（含工具调用的所有轮次；服务未返回用量时保持 0）
  const tokenTotal = { prompt: 0, completion: 0, total: 0 };
  let maxPromptTokens = 0; // 单次调用最大的 prompt token（判断是否接近上下文上限）
  const donePayload = () => {
    afterRound();
    // 收尾对账：本轮没有任何工具调用记录，正文却声称「已调用／已生成产物」。
    // 不改写模型原文（保留可追溯性），补一条由系统给出、基于 steps 的事实说明，
    // 让「我调用了工具」不再是一句无证据的最终结论。
    const claimNote = hasUnbackedToolClaim(answerText, steps)
      ? '\n\n> 系统核对：本轮没有实际的工具调用记录，上文中「已调用工具／已生成产物」的说法没有依据。'
      : '';
    return {
      reply: tools().appendBlocks(answerText + claimNote, blocks), steps, ms: Date.now() - startedAt,
      // tokens 取统一预算闸门的累计值（含子助手消耗）——原先只统计主对话自己那几轮
      tokens: budget.total() || tokenTotal.total,
      promptTokens: tokenTotal.prompt, completionTokens: tokenTotal.completion,
      // 上下文压缩的可见说明：本轮真压过就报条数；仅触发后台压缩时报 pending。
      // 前端据此在回复末尾显示一行「较早 N 条已压缩为摘要」，不让压缩继续是隐形动作。
      compressed: compressInfo || (maxPromptTokens > compressAt ? { pending: true } : null),
    };
  };

  // 每轮结束时：记录本轮实际用量；若已达上下文阈值，后台摘要较早消息并持久化（不阻塞本次响应）
  function afterRound() {
    if (!conversationId || maxPromptTokens <= 0) return;
    try { aiConversationStore.setLastPromptTokens(conversationId, maxPromptTokens); } catch (_) {} // best-effort: token 数回写失败不影响本轮对话
    if (!convCtx || maxPromptTokens <= compressAt || compressingConvs.has(conversationId)) return;
    compressingConvs.add(conversationId);
    const rows = convCtx.effectiveRows;
    const upto = convCtx.upto;
    setImmediate(async () => {
      try { await compressConversation(s, conversationId, rows, upto, slug); }
      catch (_) { /* best-effort: 后台压缩失败忽略，下次再试 */ }
      finally { compressingConvs.delete(conversationId); }
    });
  }

  // 消息落库统一由前端的 POST /conversations/:id/messages 负责（含图片多模态、错误提示），
  // 这里不再重复写入，否则刷新后同一轮回答会出现两条。

  try {
    // 工具链轮次上限：只要模型持续调用工具就继续，直到模型自己给出最终回答；上限仅作防死循环兜底
    for (let r = 0; r < 12; r++) {
      if (clientGone.signal.aborted) return res.end();
      // 预算闸门：累计用量超限就不再调模型（再调一次也是超限），
      // 直接把已有信息收尾，并告知模型/用户已达上限（B03-10）
      if (budget.exceeded()) {
        const note = budget.note();
        send({ type: 'note', text: note });
        // 让模型看到「已达上限」这条约束，好让它在下一句给出收尾结论
        history.push({ role: 'system', content: note });
        answerText = answerText || '';
        send({ type: 'done', ...donePayload() });
        return res.end();
      }
      // 3.5：正文与思维链各自挂一个流式反查器。模型吐出的分片可能把 S-a3f1c9 切成两半，
      // hold-back 最多 9 字符，避免用户眼看代号闪一下再变回真名。
      // push() 返回的是反查后的文本（发界面）；consumeStream 返回的 text/reasoning 仍是原样代号
      // （回灌上游 + 落库过程块另走 restore，见下方 reasonStep / answerText）。
      const textUnmask = privacy.stream(slug);
      const reasonUnmask = privacy.stream(slug);
      const { text, toolCalls, reasoning, usage } = await consumeStream(
        s,
        history,
        (d) => { const shown = textUnmask.push(d); if (shown) send({ type: 'delta', text: shown }); },
        (d) => { const shown = reasonUnmask.push(d); if (shown) send({ type: 'reasoning', text: shown }); },
        clientGone.signal,
        getMainTools(s, webSearchOn)
      );
      // 轮末 flush：把缓冲区里最后一个代号吐出来（否则会永远卡在缓冲里）。
      const tailText = textUnmask.flush();
      if (tailText) send({ type: 'delta', text: tailText });
      const tailReason = reasonUnmask.flush();
      if (tailReason) send({ type: 'reasoning', text: tailReason });
      if (usage) {
        maxPromptTokens = Math.max(maxPromptTokens, usage.prompt_tokens || 0);
        tokenTotal.prompt += usage.prompt_tokens || 0;
        tokenTotal.completion += usage.completion_tokens || 0;
        tokenTotal.total += usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0);
        // 记入统一预算闸门（含子助手消耗的那部分，见 ai.budget.js）
        budget.add(usage, 'main');
      }

      // 思考（思维链）作为时间轴上的一个步骤：插在本轮的工具/文本步骤之前，
      // 这样前端的过程块里「思考 / 工具」会按时间交替出现，而不是把思维链堆在最上面
      if (reasoning) {
        // 过程块是给用户看的，思维链里的代号要还原成真名；但下方 history 里回传的
        // reasoning_content 仍是原样代号（带 tools 的上游要求原样回传，见 :344）。
        const reasonStep = { id: 'r' + (++stepSeq), kind: 'reason', text: privacy.restore(reasoning, slug), status: 'done' };
        steps.push(reasonStep);
        send({ type: 'step', step: reasonStep });
      }

      if (toolCalls && toolCalls.length) {
        // 中间轮的草稿文本归入过程块：前端收到后清空正文，把它作为一条「过程文本」步骤
        if (text) {
          // commit_process 这条路的草稿文本同样含代号，下发到界面与落库都要真值。
          const shownText = privacy.restore(text, slug);
          const textStep = { id: 'p' + (++stepSeq), kind: 'text', text: shownText };
          steps.push(textStep);
          send({ type: 'commit_process', text: shownText });
        }
        history.push({
          role: 'assistant',
          content: text || '',
          // 带 tools 的思考模式要求把思维链原样回传，否则后续轮次可能报错
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          tool_calls: toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments } })),
        });
        for (const tc of toolCalls) {
          const info = tools().TOOL_INFO[tc.name] || { running: '正在调用工具…', done: '调用工具' };
          const sid = 's' + (++stepSeq);
          ctx.stepId = sid;
          const t0 = Date.now();
          send({ type: 'step', step: { id: sid, kind: 'tool', title: info.running, status: 'running' } });
          let args = {};
          try { args = JSON.parse(tc.arguments || '{}'); } catch (_) {} // best-effort: 工具参数非法时按空对象处理，由工具自身校验
          const out = await tools().runTool(tc.name, args, ctx);
          if (out.proposal) proposal = out.proposal;
          if (out.ask) ask = out.ask;
          const result = out.result;
          history.push({ role: 'tool', tool_call_id: tc.id, content: toolResultContent(result, ctx && ctx.slug) });
          // 工具执行结束 → 更新同一步骤为 done/error，并附上摘要与耗时
          const step = {
            id: sid,
            kind: 'tool',
            // 工具名随步骤一起落库（前端过程块不用它，但 loadConversationContext
            // 要靠它把「界面标题」还原成模型能对应上的真实工具调用记录）。
            tool: tc.name,
            title: info.done,
            status: result && result.error ? 'error' : 'done',
            summary: tools().toolSummary(tc.name, result),
            detail: tools().toolDetailText(result),
            // 子助手的思考 / 工具轨迹：挂在 run_subagent 这一步下，随 steps 落库，刷新后仍在
            ...(Array.isArray(out.trace) && out.trace.length ? { subSteps: out.trace } : {}),
            ms: Date.now() - t0,
          };
          steps.push(step);
          send({ type: 'step', step });
          // 导出文件：把规格下发给前端（前端负责生成文件并弹系统保存对话框），本轮继续让模型收尾
          if (out.exportFile) {
            exportFile = out.exportFile;
            send({ type: 'export_file', exportFile });
          }
          // 导出图片：把图片规格下发给前端（前端用 html2canvas 渲染成 PNG 并弹系统保存对话框）
          if (out.exportImage) {
            exportImage = out.exportImage;
            send({ type: 'export_image', exportImage });
          }
          // 若本轮出现写提案，下发提案并停止继续推理
          if (proposal) {
            send({ type: 'proposal', proposal });
            send({ type: 'done', ...donePayload() });
            return res.end();
          }
          // 出现提问：下发问题与选项，停止本轮，等用户点选后作为新一轮消息继续
          if (ask) {
            send({ type: 'ask', ask });
            send({ type: 'done', ...donePayload() });
            return res.end();
          }

        }
        // 用户插队纠正：把流运行期间送进来的新用户消息并入下一轮模型请求。
        // 位置在 tool result 之后、下一轮 assistant 之前，符合 tools API 的消息顺序。
        for (const m of takeInjections(injectKey, slug)) {
          history.push({ role: m.role, content: m.content });
          send({ type: 'injected', id: m.id });
        }
        continue;
      }

      // 纯文本轮：本轮文本即为最终正文（已通过 delta 流式发出）。
      // done 的 reply 是前端落库的那份，必须还原成真值——库内永远是真名。
      answerText = privacy.restore(text || '', slug);
      send({ type: 'done', ...donePayload() });
      return res.end();
    }
    send({ type: 'done', ...donePayload() });
    return res.end();
  } catch (err) {
    // 客户端已断开（用户中断）：静默结束，不回报错也不写 SSE
    if (clientGone.signal.aborted) return res.end();
    // 业务错误（显式 expose）保留可读文案；原生异常（SQL/路径/errno）脱敏（V10-K02-01）。
    const raw = String((err && err.message) || 'AI 请求失败');
    // 出站请求本身失败（DNS / 连接被拒 / 超时）没有状态码，原文还是英文，先单独归类
    const net = networkError(err);
    // code 让前端区分「值得重试的偶发故障」与「重试也没用的账户/参数问题」（余额不足、密钥失效）
    const code = net ? net.code : (err && err.code ? String(err.code) : '');
    const message = net ? net.message : (err && err.expose ? raw : publicToolError(raw));
    send({ type: 'err', ...(code ? { code } : {}), message });
    return res.end();
  } finally {
    if (injectKey) pendingInjections.delete(injectKey);
  }
});


module.exports = router;
module.exports.messageCharLimit = messageCharLimit;
