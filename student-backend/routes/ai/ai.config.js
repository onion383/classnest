const express = require('express');
const crypto = require('crypto');
const aiConfigStore = require('../../services/aiConfigStore');
const { publicToolError } = require('../../utils/publicToolError');
const { sendError, clientError } = require('../../utils/sendError');
const { privacy: aiPrivacy } = require('../../services/aiPrivacy');
const { effectiveWindow, compressAtFor } = require('./ai.contextWindow');

const router = express.Router();

// 数据保护那份配置的读写语义（字段白名单 / 表清单 / 单表改档）抽在 privacy.shared.js，
// MCP 侧用的是同一套——两边各写一份迟早长出差别。
const { normalizePrivacyPatch, privacyTables, setTableLevel } = require('./privacy.shared');

// ---------------- 配置 ----------------
function currentSettings() {
  // 启用状态来自 ai_settings；模型参数来自当前选中的模型
  const en = aiConfigStore.readFlags();
  const m = aiConfigStore.readActiveModel();
  return {
    enabled: !!en.enabled,
    floatingEnabled: en.floating_enabled == null ? true : !!en.floating_enabled,
    provider: m.provider || 'deepseek',
    base_url: m.base_url || '',
    model: m.model || '',
    api_key: m.api_key || '',
    reasoning: m.reasoning == null ? true : !!m.reasoning,
    // 服务商声明过就带上，没声明为 0（调用方用 effectiveWindow 退回估算）
    context_window: Number(m.context_window) || 0,
  };
}

// 提供商的默认 base_url / model（用户可自行覆盖）
const PROVIDER_PRESETS = {
  deepseek: { base_url: 'https://api.deepseek.com', model: 'deepseek-flash' },
  openai: { base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  moonshot: { base_url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  qwen: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  glm: { base_url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  custom: { base_url: '', model: '' },
};

// 出站地址校验统一走 services/aiEndpoint（协议 / 主机 / 元数据 / 私网 / 重定向 / DNS 解析 IP，N3-08 + TBD-001）
const { normalizeAiBaseUrl, guardedFetch, temporaryAllowHosts: tempAllowHosts } = require('../../services/aiEndpoint');

// 白名单口径只在这里算一次：已保存模型的 host，外加（**仅限测试连接 / 发现模型**）
// 当前请求里显式填的 host。
// 为什么要区分：temporaryAllowHosts 会让私网判定对这个 host 失效。放在对话 / 记忆
// 主路径上，等于「任何能改 base_url 的路径都自动获得内网出站授权」（导入包写入
// ai_models、被改过的配置都会被算成授权）；而那两个端点是用户当场填地址、当场
// 点按钮，授权意图明确，也就「第一次添加本地 Ollama」必须放行的场景（V11-R-04）。
function egressOpts(cfg, { temporary = false } = {}) {
  const allowHosts = aiConfigStore.allowedEgressHosts();
  // 临时白名单的判定在 aiEndpoint 里（纯函数，可单测）：这里只决定「要不要」。
  const temporaryAllowHosts = tempAllowHosts(cfg.base_url, temporary);
  return { allowHosts, temporaryAllowHosts };
}

// opts.temporary 只在测试连接 / 发现模型时传 true，默认不给 —— 对话主路径不能自己
// 给自己发授权。
function resolveEndpoint(cfg, opts = {}) {
  const preset = PROVIDER_PRESETS[cfg.provider] || PROVIDER_PRESETS.custom;
  const egress = egressOpts(cfg, opts);
  const base = normalizeAiBaseUrl(cfg.base_url || preset.base_url || '', egress);
  const model = cfg.model || preset.model;
  return { url: `${base}/chat/completions`, model, egress };
}

// 推理开关 → 各服务商的请求参数（不支持的服务商返回空对象，避免注入未知字段导致 400）
//   deepseek / glm：{"thinking":{"type":"enabled|disabled"}}
//   qwen（DashScope 兼容模式）：{"enable_thinking": true|false}
//   openai：仅开启时传 reasoning_effort（非推理模型不支持关闭，故关闭时不传）
function reasoningParams(provider, on) {
  switch (provider) {
    case 'deepseek':
    case 'glm':
      return { thinking: { type: on ? 'enabled' : 'disabled' } };
    case 'qwen':
      return { enable_thinking: !!on };
    case 'openai':
      return on ? { reasoning_effort: 'high' } : {};
    default:
      return {}; // moonshot / custom 等暂不注入
  }
}

// discover 的结果按「服务商 + 地址 + 密钥哈希」缓存 5 分钟。
// 理由：这是个**真实外网请求**（超时 20s），而前端每次打开设置页、每次新增模型都会
// 对每个服务商各发一次；来回切几次就反复联网，实测每次几百毫秒到数秒。
const DISCOVER_TTL_MS = 5 * 60 * 1000;
const DISCOVER_CACHE_MAX = 32;
const discoverCache = new Map(); // key -> { models, at }
function discoverCacheKey(provider, base, apiKey) {
  const kh = crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 16);
  return `${provider || ''}|${base}|${kh}`;
}

// /models 里可能带的「窗口」字段名（各家叫法不一）：命中就当作真值
const CONTEXT_KEYS = ['context_length', 'context_window', 'max_context_length', 'max_input_tokens', 'max_context_tokens']
function pickDiscoverMeta(items) {
  const meta = {}
  for (const it of items) {
    for (const k of CONTEXT_KEYS) {
      const v = it[k]
      if (typeof v === 'number' && v > 0) { meta[it.id] = v; break }
    }
  }
  return meta
}

// 识别指定服务商可用模型：调用 OpenAI 兼容的 GET /models 接口
async function discoverModels(cfg) {
  if (!cfg.api_key) throw new Error('尚未填写 API Key');
  const preset = PROVIDER_PRESETS[cfg.provider] || PROVIDER_PRESETS.custom;
  // 发现模型发生在保存之前，地址还没进模型表 → 显式临时放行本次填写的 host
  const opts = egressOpts(cfg, { temporary: true });
  const base = normalizeAiBaseUrl(cfg.base_url || preset.base_url || '', opts);
  const cacheKey = discoverCacheKey(cfg.provider, base, cfg.api_key);
  const hit = discoverCache.get(cacheKey);
  if (hit && Date.now() - hit.at < DISCOVER_TTL_MS) return { models: hit.models.slice(), meta: { ...(hit.meta || {}) } };
  const r = await guardedFetch(`${base}/models`, {
    headers: { Authorization: `Bearer ${cfg.api_key}` },
    signal: AbortSignal.timeout(20000),
  }, opts);
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`模型服务返回 ${r.status}: ${text.slice(0, 200)}`);
  }
  const j = await r.json();
  // 兼容服务商返回非数组（如 {"data":{"models":[]}} 或错误信封）：不能直接 .map
  // 否则抛 TypeError，前端只看到「服务器错误」而不是可读的服务商响应异常（K01-09）
  const list = j && Array.isArray(j.data) ? j.data : [];
  const items = list.filter((x) => x && x.id);
  const models = items.map((x) => x.id);
  // 顺手把服务商**自己声明**的上下文窗口捡出来：OpenAI 兼容协议没有「查窗口」接口，
  // 但部分网关会在 /models 的每条里带 context_length / context_window / max_input_tokens。
  // 有就用真值，没有就交给本地估算表 —— 所以这里只做「有则采用」，不猜。
  const meta = pickDiscoverMeta(items);
  if (models.length) {
    // 只缓存成功结果：失败不缓存，用户配好密钥重试时能立刻生效
    discoverCache.set(cacheKey, { models, meta, at: Date.now() });
    // 简单容量上限：服务商/地址/密钥组合有限，超了淘汰最早插入的一条
    if (discoverCache.size > DISCOVER_CACHE_MAX) {
      discoverCache.delete(discoverCache.keys().next().value);
    }
  }
  return { models, meta };
}

// 通用连通性测试：向模型发一条极短请求验证，返回 { ok, message }
async function testConnection(cfg) {
  if (!cfg.api_key) return { ok: false, message: '尚未填写 API Key' };
  try {
    // 测试连接同样在保存之前，用户当场填的地址要能试
    const { url, model, egress } = resolveEndpoint(cfg, { temporary: true });
    const r = await guardedFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      signal: AbortSignal.timeout(20000),
    }, egress);
    if (!r.ok) {
      const text = await r.text();
      return { ok: false, message: publicToolError(`模型服务返回 ${r.status}: ${text.slice(0, 300)}`) };
    }
    const j = await r.json();
    if (j.error) return { ok: false, message: publicToolError(`接口报错：${j.error.message || JSON.stringify(j.error)}`) };
    return { ok: true, message: '连接成功' };
  } catch (err) {
    return { ok: false, message: publicToolError(`连接失败：${err.message || '网络错误'}`) };
  }
}

// GET /api/ai/config —— 返回启用状态 + 其他页面小窗开关
router.get('/config', (req, res) => {
    const s = currentSettings();
  res.json({ success: true, data: { enabled: s.enabled, floatingEnabled: s.floatingEnabled } });
});

// PUT /api/ai/config —— 切换启用状态 / 小窗开关（只更新请求里带了的字段）
router.put('/config', (req, res) => {
    const body = req.body || {};
  if (body.enabled !== undefined) {
    aiConfigStore.setEnabled(body.enabled)
  }
  if (body.floatingEnabled !== undefined) {
    aiConfigStore.setFloatingEnabled(body.floatingEnabled)
  }
  res.json({ success: true, message: '已保存' });
});

// GET /api/ai/privacy —— AI 数据保护开关 + 可读表清单（判据 §6：刷新读的是 ai_settings，不是 localStorage）
// 表清单由后端下发：READ_TABLES 是唯一来源，前端不重复维护一份表名。
router.get('/privacy', (req, res) => {
  const cur = aiConfigStore.readPrivacy();
  res.json({ success: true, data: { ...cur, tables: privacyTables(cur) } });
});

// PUT /api/ai/privacy —— 写开关；只更新请求里带了的字段，未知字段忽略。
// 也可以只写一张表的权限：{ table, level }（与五个开关互斥，一次请求不混两种语义）。
// 写入后清映射缓存：开关/被关表变化要让下一次对话立刻读到新状态。
router.put('/privacy', (req, res) => {
  if (req.body && req.body.table !== undefined) {
    const r = setTableLevel(req.body.table, req.body.level, { read: aiConfigStore.readPrivacy, set: aiConfigStore.setPrivacy });
    if (r.error) return res.status(400).json({ error: r.error });
    try { aiPrivacy.invalidate(); } catch (_) { /* best-effort: 缓存清理失败不阻断设置保存 */ }
    return res.json({ success: true, data: { ...r, tables: privacyTables(r) }, message: '已保存' });
  }
  const next = aiConfigStore.setPrivacy(normalizePrivacyPatch(req.body));
  try { aiPrivacy.invalidate(); } catch (_) { /* best-effort: 缓存清理失败不阻断设置保存 */ }
  res.json({ success: true, data: { ...next, tables: privacyTables(next) }, message: '已保存' });
});

// GET /api/ai/models —— 模型列表（密钥仅标记是否已填，不下发明文）
router.get('/models', (req, res) => {
    const rows = aiConfigStore.listModels();
  res.json({
    success: true,
    data: rows.map((r) => ({
      id: r.id,
      name: r.name,
      provider: r.provider,
      base_url: r.base_url,
      model: r.model,
      is_active: !!r.is_active,
      hasApiKey: !!r.api_key,
      reasoning: r.reasoning == null ? true : !!r.reasoning,
      // 上下文窗口与压缩阈值：随模型一起下发，界面画占比环用它，
      // 后端真正触发压缩也用同一个函数（ai.contextWindow.js），两边不会各算一套。
      // context_window 是「生效值」：服务商声明过就是真值，否则是按模型名估的。
      // context_declared 是服务商原始声明（0 = 没采到），界面据此标注「声明」或「估算」。
      context_window: effectiveWindow(r.provider, r.model, r.context_window),
      context_declared: Number(r.context_window) || 0,
      compress_at: compressAtFor(r.provider, r.model, r.context_window),
    })),
  });
});

// 后台采集窗口：保存模型后顺手问一次 GET /models，把服务商声明的 context_window 存进库里。
// 为什么要后台：保存动作本身只等 testConnection，再叠一次 20s 超时的发现请求会把「添加模型」
// 拖成两步握手；这里 fire-and-forget，失败就继续用估算值，模型照常可用。
// discoverModels 有 5 分钟缓存，用户刚点过「识别」时这一步零成本。
async function learnContextWindow(id, cfg) {
  try {
    const found = await discoverModels(cfg)
    const meta = found.meta || {}
    // 精确命中优先；命中不了按「服务商预设模型名」再试一次。
    // 为什么需要这一步：legacy 名（如 deepseek-v4-flash）在 /chat/completions 仍被接受，
    // 但 /models 只列当前名（deepseek-flash），按配置名精确查会永远查不到 → 采集静默落空。
    const preset = PROVIDER_PRESETS[cfg.provider] || PROVIDER_PRESETS.custom
    const win = Number(meta[cfg.model]) || Number(meta[preset.model]) || 0
    if (win > 0) aiConfigStore.setContextWindow(id, win)
  } catch (_) { /* best-effort: 采集失败不影响模型可用性，界面会退回估算 */ }
}

// POST /api/ai/models —— 添加模型：先自动测连通，通过才保存
router.post('/models', async (req, res) => {
  try {
    const { name, provider, base_url, model, api_key } = req.body;
    if (!model) return res.status(400).json({ error: '请填写模型名' });
    // 同一服务商已配置过密钥时可留空自动复用；否则必须填写
    let key = api_key || '';
    if (!key) key = aiConfigStore.findReusableApiKey(provider || 'deepseek');
    if (!key) return res.status(400).json({ error: '请填写 API Key' });
    const t = await testConnection({ provider, base_url, model, api_key: key });
    if (!t.ok) return res.status(400).json({ error: t.message });
    const cnt = aiConfigStore.countModels();
    const isActive = cnt === 0 ? 1 : 0; // 首个添加的模型自动设为选中
    const info = aiConfigStore.insertModel({
      name: name || model,
      provider: provider || 'deepseek',
      base_url: base_url || '',
      model,
      api_key: key,
      is_active: isActive,
    });
    // 后台把服务商声明的上下文窗口补上（不阻塞本次保存）
    learnContextWindow(info.lastInsertRowid, { provider: provider || 'deepseek', base_url: base_url || '', api_key: key, model });
    // 并发首添时两个请求都可能读到 count===0 并各自置 1（K01-08）。
    // 插入后统一走 activateModel 的「先清其余、再置目标」事务，最终只会留下一条 active。
    if (isActive) aiConfigStore.activateModel(info.lastInsertRowid);
    res.json({ success: true, message: t.message + '，已添加', id: info.lastInsertRowid });
  } catch (err) { sendError(res, err, req); }
});

// PUT /api/ai/models/:id/active —— 选中某个模型为当前使用
router.put('/models/:id/active', (req, res) => {
    const id = Number(req.params.id);
  // 先校验 id：原来的写法是「无条件先把所有模型清成未激活，再按 id 绑 1」，
  // 一旦 id 是 NaN / 不存在的值，第二步绑 0 行 —— 结果所有模型都没有 is_active，
  // AI 直接不可用，而且接口还返回 success。
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: '模型 id 无效' });
  const exists = aiConfigStore.findModelId(id);
  if (!exists) return res.status(404).json({ error: '模型不存在' });
  // 同一事务内「先清其余、再置目标」：任一语句失败都不会留下「全空」的中间态
  aiConfigStore.activateModel(id);
  res.json({ success: true, message: '已选中该模型' });
});

// DELETE /api/ai/models/:id —— 删除模型；删除当前选中时将下一项设为选中
router.delete('/models/:id', (req, res) => {
    const id = Number(req.params.id);
  const m = aiConfigStore.findModelActive(id);
  if (!m) return res.status(404).json({ error: '模型不存在' });
  const active = !!m.is_active;
  aiConfigStore.deleteModel(id);
  if (active) {
    const other = aiConfigStore.findOtherModelId(id);
    if (other) aiConfigStore.setModelActive(other.id);
  }
  res.json({ success: true, message: '已删除' });
});

// POST /api/ai/models/discover —— 用表单里填写的密钥识别该服务商可用模型（密钥为空则复用同服务商已有密钥）
router.post('/models/discover', async (req, res) => {
  try {
    const { provider, base_url, api_key } = req.body;
    let key = api_key || '';
    if (!key) key = aiConfigStore.findReusableApiKey(provider || 'deepseek');
    const found = await discoverModels({ provider, base_url, api_key: key });
    if (!found.models.length) throw clientError('该服务商未返回可用模型');
    // meta: { 模型 id → 服务商声明的上下文窗口 }，没带的就不出现（前端回退本地估算）
    res.json({ success: true, models: found.models, meta: found.meta });
  } catch (err) {
    sendError(res, err, req);
  }
});

// PUT /api/ai/models/:id —— 编辑模型：可改 名称/服务商/模型名/Base URL/API Key，先验证连通再保存。
//   仅传 model（卡片内下拉切换）时，其余字段沿用原值。API Key 留空表示不改动（优先沿用本条已有密钥）。
router.put('/models/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = aiConfigStore.findModel(id);
    if (!existing) return res.status(404).json({ error: '模型不存在' });
    const { provider, name, base_url, model, api_key } = req.body;
    if (!model) return res.status(400).json({ error: '请选择模型' });
    const nextProvider = provider || existing.provider;
    const nextBaseUrl = base_url == null ? existing.base_url : base_url;
    // 密钥：填了用新的；服务商未变且留空时沿用本条已有密钥（或同服务商其它条目的密钥）
    let key = api_key || '';
    if (!key && nextProvider === existing.provider) {
      key = aiConfigStore.findReusableApiKey(nextProvider) || existing.api_key || '';
    }
    if (!key) return res.status(400).json({ error: '请填写 API Key' });
    const t = await testConnection({ provider: nextProvider, base_url: nextBaseUrl, model, api_key: key });
    if (!t.ok) return res.status(400).json({ error: t.message });
    aiConfigStore.updateModel(id, {
      name: typeof name === 'string' && name.length ? name : existing.name,
      provider: nextProvider,
      base_url: nextBaseUrl,
      model,
      api_key: key,
      // 只改显示名/密钥时保留已采集的窗口；换了模型名就清零重采 —— 旧窗口对新模型是错的，
      // 宁可先按估算，也不能拿 1M 去跑一个 32k 模型（请求会被上游 400 拒掉）。
      context_window: model === existing.model ? undefined : 0,
    });
    // 后台重新采集窗口（采不到就继续用估算）
    learnContextWindow(id, { provider: nextProvider, base_url: nextBaseUrl, api_key: key, model });
    res.json({ success: true, message: t.message + '，已保存' });
  } catch (err) { sendError(res, err, req); }
});

// PUT /api/ai/models/:id/reasoning —— 切换该模型是否开启推理（思考模式）
router.put('/models/:id/reasoning', (req, res) => {
    const id = Number(req.params.id);
  const on = req.body && req.body.reasoning ? 1 : 0;
  const info = aiConfigStore.setReasoning(id, on);
  if (!info.changes) return res.status(404).json({ error: '模型不存在' });
  res.json({ success: true, message: '已保存' });
});



module.exports = router;
module.exports.resolveEndpoint = resolveEndpoint;
module.exports.currentSettings = currentSettings;
module.exports.reasoningParams = reasoningParams;
