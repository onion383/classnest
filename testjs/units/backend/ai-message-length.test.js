// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-message-length.test.js —— 带图的消息不该被纯文本上限拦在库外
//
// 现象：发一张手机拍的作业照片，界面里图还在，模型却回「对话里没有可识别的图片」。
// 网络面板里能看到 POST /api/ai/conversations/:id/messages 400。
//
// 根因：消息落库的长度上限按纯文本算（20 万字符）。图片以 data URL 内嵌进 content，
//   一张 1600px 的截图 base64 就几十万字符 → 400 → 这条 user 消息压根没进库 →
//   下一轮后端从库重建上下文，模型完全看不到这张图。
//   （前端 persistMessage 是 best-effort，失败不冒泡，所以界面毫无提示。）
//
// 修法：按内容形态选上限 —— 真是「text + image_url」数组才放宽到 12MB，纯文本照旧 20 万。
//
// 判据：抽 messageCharLimit 真跑（四种形态）+ 变异反证（去掉 JSON 校验 → 长正文被放宽，判据红）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const CONV = 'student-backend/routes/ai/ai.conversations.js'

function loadLimit(src = read(CONV)) {
  const decl = extractFunctionDecl(src, 'messageCharLimit')
  const maxPlain = Number((src.match(/const MAX_MSG_CHARS = (\d+);/) || [])[1])
  const multiExpr = (src.match(/const MAX_MSG_CHARS_MULTIMODAL = (.+);/) || [])[1]
  assert.ok(maxPlain && multiExpr, '常量没找到，判据已失效')
  const multi = new Function(`return (${multiExpr});`)()
  return new Function('MAX_MSG_CHARS', 'MAX_MSG_CHARS_MULTIMODAL', `return ${decl};`)(maxPlain, multi)
}

const imgPart = (n) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(n)}` } })

test('[行为] 上限按内容形态选：带 image_url 的消息数组才放宽', () => {
  const limitOf = loadLimit()
  const TEXT_MAX = 200000
  const IMG_MAX = 12 * 1024 * 1024

  assert.equal(limitOf('普通的一句话'), TEXT_MAX, '纯文本仍是 20 万')
  assert.equal(limitOf(JSON.stringify([{ type: 'text', text: 'x'.repeat(300000) }])), TEXT_MAX,
    '只有文本的消息数组不放宽')
  assert.equal(limitOf(JSON.stringify([{ type: 'text', text: '看图' }, imgPart(400000)])), IMG_MAX,
    '带图的消息必须放宽，否则整条落库失败')
  assert.equal(limitOf('这是一段正文，里面提到 "image_url" 这个词'.repeat(1000)), TEXT_MAX,
    '正文里出现 image_url 字样、但不是 JSON 数组 → 仍按纯文本拦（别给绕过上限留口子）')
  assert.equal(limitOf(undefined), TEXT_MAX, '非字符串按纯文本上限，调用方另有 typeof 守卫')
})

test('[接线] 新增与更新两条写入路径都走动态上限', () => {
  const src = read(CONV)
  assert.equal((src.match(/const charLimit = messageCharLimit\(content\);/g) || []).length, 2,
    'POST 与 PUT 两条路径都要用 messageCharLimit，别只改一半')
  assert.doesNotMatch(src, /if \(content\.length > MAX_MSG_CHARS\)/, '旧的硬编码比较不能残留')
  assert.match(src, /const MAX_MSG_CHARS_MULTIMODAL = 12 \* 1024 \* 1024;/, '图片上限要写清楚量级')
})

test('[变异反证] 去掉「必须是含 image_url 的数组」校验，长正文会被误放宽', () => {
  const broken = loadLimit(read(CONV).replace(
    'if (Array.isArray(parts) && parts.some((p) => p && p.type === \'image_url\')) return MAX_MSG_CHARS_MULTIMODAL;',
    'return MAX_MSG_CHARS_MULTIMODAL;'
  ))
  // 这条 payload 里确实出现 "image_url" 这个键名、也能 JSON.parse 成数组，
  // 但没有任何真正的图片部件：正解按纯文本拦，去掉校验后才会放宽到 12MB。
  const sneaky = JSON.stringify([{ type: 'text', text: '他就这么说', image_url: null }])
  assert.equal(broken(sneaky), 12 * 1024 * 1024,
    '变异生效：只要长得像 JSON 就放宽 → 纯文本也能塞 12MB，原判据确实在防这件事')
})
