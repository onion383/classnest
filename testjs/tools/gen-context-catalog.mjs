// =========================================================================
// gen-context-catalog.mjs —— 生成 student-backend/routes/ai/contextCatalog.json
//
// 数据来源：OpenRouter 公开的 GET /api/v1/models —— **无需任何密钥**，返回每个模型的
//   context_length。这是目前唯一「不问厂商要 key 也能拿到窗口」的稳定公开源。
//
// 为什么随包发一张静态表，而不是运行时去拉：
//   · 应用只应连用户自己配置的服务商，多连一个第三方就是新的出站面（还要过 egress 白名单）；
//   · 这张表变化很慢，几个月才动一次，没必要每次联网。
//
// 用法（项目根目录）：
//   node testjs/tools/gen-context-catalog.mjs
//   node testjs/tools/gen-context-catalog.mjs --check   # 只比较、不写文件（CI 用）
//
// 生成规则：
//   · 只收常见厂商前缀，避免把几百个微调模型塞进包里；
//   · 模型名归一化：去 `~` 变体前缀、去 `vendor/`、去 `:free` / `:batch` 这类渠道后缀、转小写；
//   · 同名冲突时取非变体条目、且窗口更大的那个（变体通常是同一模型的限流/批量渠道）。
// =========================================================================
import fs from 'node:fs'
import path from 'node:path'

const OUT = path.join('student-backend', 'routes', 'ai', 'contextCatalog.json')
const SRC = 'https://openrouter.ai/api/v1/models'
const VENDORS = /^(deepseek|qwen|moonshotai|z-ai|zhipu|openai|anthropic|google|x-ai|mistralai|meta-llama)\//i

function normalize(id) {
  return String(id || '')
    .toLowerCase()
    .replace(/^~/, '')
    .replace(/^[a-z0-9_.-]+\//, '')
    .replace(/:(free|batch|tee|extended|online)$/, '')
}

async function build() {
  const r = await fetch(SRC, { signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error(`OpenRouter /models 返回 ${r.status}`)
  const j = await r.json()
  const list = Array.isArray(j.data) ? j.data : []
  const out = {}
  for (const m of list) {
    if (!VENDORS.test(m.id || '')) continue
    const ctx = Number(m.context_length) || 0
    if (ctx <= 0) continue
    const key = normalize(m.id)
    if (!key) continue
    const variant = /[~:]/.test(m.id)
    if (out[key] == null || (!variant && ctx > out[key])) out[key] = ctx
  }
  const sorted = {}
  for (const k of Object.keys(out).sort()) sorted[k] = out[k]
  return { json: JSON.stringify(sorted), count: Object.keys(sorted).length, fetched: list.length }
}

const { json, count, fetched } = await build()
if (count < 50) throw new Error(`只解析到 ${count} 条（上游返回 ${fetched} 条），拒绝用可疑数据覆盖目录`)

if (process.argv.includes('--check')) {
  let cur = ''
  try { cur = fs.readFileSync(OUT, 'utf8') } catch (_) { /* 文件缺失即视为过期 */ }
  if (cur.trim() !== json.trim()) {
    console.error(`contextCatalog.json 已过期（上游现有 ${count} 条）。跑一次 node testjs/tools/gen-context-catalog.mjs`)
    process.exit(1)
  }
  console.log(`contextCatalog.json 与上游一致（${count} 条）`)
} else {
  fs.writeFileSync(OUT, json)
  console.log(`已写入 ${OUT}：${count} 条 / ${(Buffer.byteLength(json) / 1024).toFixed(1)}KB（上游 ${fetched} 条）`)
}
