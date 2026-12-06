// =========================================================================
// ai.contextWindow.js —— 模型上下文窗口的「估算」唯一来源
//
// 为什么不直接问模型：OpenAI 兼容协议里**没有**查询上下文窗口的接口。
//   /chat/completions 只在响应里回 usage（本轮真实用了多少 token），
//   /models 大多只返回 id 列表，少数网关才带 context_length；
//   而让模型「说说你的上下文窗口」得到的是训练语料里的旧数字 + 幻觉，
//   换一种问法答案就变，拿它当仪表盘等于拿幻觉当刻度。
//
// 所以「总量」只能来自这里：本地规则表 + 兜底值。已用（usage）始终是上游真值。
// 三层判定，越靠前越可信：
//   1. 模型名里的显式容量后缀：moonshot-v1-8k / qwen-32k / gpt-4-128k…
//   2. 已知模型族：同一族内部窗口基本一致（gpt-4o 128k、claude 200k…）
//   3. 兜底 64000 —— 刻意保守：估大了会让压缩点推后到真实上限之外，请求直接 400；
//      估小了只是压缩得早一点，代价可控。
//
// 这张表同时决定两件事，必须同源：给界面画的占比、以及真正触发压缩的阈值。
// =========================================================================

const FALLBACK_WINDOW = 64000
// 触发压缩的比例：窗口的 90%
const COMPRESS_RATIO = 0.9

// 模型族 → 窗口。
// 纪律：**每条都要有出处**（官方定价页 / 模型文档），查不到就删掉交给兜底，
// 别拿「主流水位」凑数 —— 上一版把 deepseek-flash 写成 128k，实际是 1M，
// 结果占比环显示 87% 红线、压缩点被拉到 115k，长对话被毫无必要地反复摘要。
// deepseek：2026-12-06 实测 GET https://api.deepseek.com/models 返回
//   deepseek-flash / deepseek-v4-pro 均为 context_window=1048576、max_output_tokens=393216。
//   这里取 1048576 而不是 1000000 —— 与真值一致，「估算」和「声明」切换时阈值不会跳变。
// 其余族条目仍是**未逐条核对**的保守估计，只用于「别估大导致 400」；
// 真要精确值只有两条路：服务商 /models 返回 context_length，或用户手填（见设置页）。
const FAMILY_WINDOWS = [
  [/deepseek/i, 1048576],
  [/gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5/i, 128000],
  [/claude/i, 200000],
  [/qwen/i, 1048576],
  [/glm/i, 1048576],
  [/moonshot|kimi/i, 1048576],
]

// 显式容量后缀：-8k / -32k / -128k；也认 gpt-4-32k 这种段内写法
function suffixWindow(model) {
  const m = /(?:^|[-_:])(\d{1,4})k(?:$|[-_:])/i.exec(model || '')
  if (!m) return 0
  const n = parseInt(m[1], 10)
  return n > 0 ? n * 1024 : 0
}

// 随包走的公开目录（contextCatalog.json，由 testjs/tools/gen-context-catalog.mjs 生成）：
// 来源是 OpenRouter 公开的 /api/v1/models —— **不需要任何密钥**就能读到 context_length，
// 覆盖 qwen / kimi / glm / gpt / claude / gemini / deepseek 等主流模型。
// 为什么做成静态文件而不是运行时去拉：应用只应连用户自己配置的服务商，多连一个第三方
// 就是新的出站面（还要过 egress 白名单）；而这张表变化很慢，随包发即可。
let _catalog = null
function catalog() {
  if (_catalog) return _catalog
  try { _catalog = require('./contextCatalog.json') || {} }
  catch (_) { _catalog = {} } // 文件缺失只损失精度，不影响可用性
  return _catalog
}

// 归一化：去掉 `~` 变体前缀、`vendor/` 前缀、`:free`/`:batch` 这类渠道后缀，转小写。
// 各家原生名（qwen-plus / kimi-k3.1-pro）与目录里的 `qwen/qwen4-max` 靠这一步对齐。
function normalizeModelName(model) {
  return String(model || '')
    .toLowerCase()
    .trim()
    .replace(/^~/, '')
    .replace(/^[a-z0-9_.-]+\//, '')
    .replace(/:(free|batch|tee|extended|online)$/, '')
}

// 查目录：先精确，再剥掉末尾的日期/编号（deepseek-v4.1-flash-1017 → deepseek-v4.1-flash）
function catalogWindow(model) {
  const key = normalizeModelName(model)
  if (!key) return 0
  const c = catalog()
  if (c[key] != null) return Number(c[key]) || 0
  const noDate = key.replace(/[-_.]?\d{4,8}$/, '')
  return (c[noDate] != null && Number(c[noDate])) || 0
}

function estimateContextWindow(provider, model) {
  const name = String(model || '')
  // 目录（公开发布方声明）最可信，其次才是名字里的容量后缀与模型族
  const fromCatalog = catalogWindow(name)
  if (fromCatalog) return fromCatalog
  const bySuffix = suffixWindow(name)
  if (bySuffix) return bySuffix
  for (const [re, win] of FAMILY_WINDOWS) {
    if (re.test(name)) return win
  }
  return FALLBACK_WINDOW
}

// 压缩阈值：窗口的 90%，与 estimateContextWindow 同源
function compressAtOf(provider, model) {
  return Math.floor(estimateContextWindow(provider, model) * COMPRESS_RATIO)
}

// 真正生效的窗口：服务商在 /models 里声明过（已存进 ai_models.context_window）就用真值，
// 否则退回估算。界面占比环、压缩阈值、提示文案都必须走这一个函数，否则三处各说各话。
function effectiveWindow(provider, model, stored) {
  const n = Number(stored) || 0
  return n > 0 ? n : estimateContextWindow(provider, model)
}

function compressAtFor(provider, model, stored) {
  return Math.floor(effectiveWindow(provider, model, stored) * COMPRESS_RATIO)
}

module.exports = {
  estimateContextWindow, compressAtOf, effectiveWindow, compressAtFor, catalogWindow, normalizeModelName,
  FALLBACK_WINDOW, COMPRESS_RATIO,
}
