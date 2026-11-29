// =========================================================================
// ai-privacy-outbound.test.js —— 脱敏异常不发原文 + 附件文件名出站替换（1-9 / #1）
//
// 原缺陷三处：
//   ① ai.helpers.js toolResultContent：privacy.substitute 抛错时 catch 返回原文 → 真名真号发给模型
//   ② mcpTools.js maskResult：同样 catch 返回原文 → 外部 AI 拿到真实数据
//   ③ ai.llm.js buildSystemPrompt：附件文件名 a.name 原样拼入 prompt，没过 out()
//
// 判据形态（V9-I-35 / V9-I-50 改）：不再切源码字符串比对写法 —— 那样只固定「代码长什么样」，
// 换个表达就假红、删了逻辑却可能照过。现在注入真 privacy 单例后**真跑函数**，看返回值里
// 有没有真名真号。②（MCP 侧 maskResult 的 catch）在 mcp-privacy.test.js 用真实 MCP 客户端覆盖。
// =========================================================================
const test = require('node:test')
const { ROOT } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')

const { loadMutated } = require('#testjs/units/_mechanism.cjs')
const backendRequire = (rel) => require(path.join(ROOT, rel))

// dbManager 在 require 期就校主密钥（dbManager.base.js:40），单测里给个固定假值，
// 与 _db-express-fixture 的做法一致；本文件不落盘、不建库。
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'ai-privacy-outbound-test-key'

const HELPERS = 'student-backend/routes/ai/ai.helpers.js'
const LLM = 'student-backend/routes/ai/ai.llm.js'

const aiPrivacy = backendRequire('student-backend/services/aiPrivacy.js')
const { privacy } = aiPrivacy
const dbManager = backendRequire('student-backend/dbManager/dbManager.js')

// 真名单例被多个模块以同一对象引用，改属性即可让 helpers/llm 里的 privacy 同步生效。
function withPrivacy(stub, fn) {
  const origSubstitute = privacy.substitute
  const origEnabled = privacy.enabled
  const origReadMemory = dbManager.readMemory
  Object.assign(privacy, stub)
  // buildSystemPrompt 会读长期记忆（落盘 md），与本次判据无关，桩成空串。
  dbManager.readMemory = () => ''
  try { return fn() } finally {
    privacy.substitute = origSubstitute
    privacy.enabled = origEnabled
    dbManager.readMemory = origReadMemory
  }
}

const REAL = { rows: [{ 姓名: '张三', 家长联系电话: '13812345678' }] }
const alias = (v) => String(v).replace(/张三/g, 'S-aaaaaa').replace(/13812345678/g, 'P-bbbbbb')

// 判据抽成函数：正式用例与变异反证共用同一份断言，否则「变异后必须红」只是空跑一遍。
function expectToolResultMasked(out) {
  assert.ok(!out.includes('张三'), '真名出现在了发往模型的工具结果里')
  assert.ok(!out.includes('13812345678'), '真号出现在了发往模型的工具结果里')
  return out
}

function expectPromptNameMasked(prompt) {
  assert.ok(prompt.includes('请假证明-S-aaaaaa.pdf'), '文件名没过 out() = 每轮提示都在泄漏真名')
  assert.ok(!prompt.includes('张三'), 'prompt 里出现了真名')
}

// ———————————————————— ① 工具结果出站：失败不回原文 ————————————————————

test('工具结果出站：substitute 生效时真名真号换成代号', () => {
  const out = withPrivacy({ substitute: alias, enabled: () => true },
    () => backendRequire(HELPERS).toolResultContent(REAL, 'testslug'))
  assert.ok(out.includes('S-aaaaaa'), '姓名必须被换成代号')
  assert.ok(out.includes('P-bbbbbb'), '电话必须被换成代号')
  expectToolResultMasked(out)
})

test('工具结果出站：substitute 抛错时返回占位，绝不回退原文', () => {
  const out = withPrivacy({ substitute() { throw new Error('seed 读不出来') }, enabled: () => true },
    () => backendRequire(HELPERS).toolResultContent(REAL, 'testslug'))
  expectToolResultMasked(out)
  assert.match(JSON.parse(out).error, /脱敏失败|暂不可用/, '要给一条不含真实数据的占位')
})

test('工具结果出站：没传 slug（MCP 方向 B）不做替换，保持既有行为', () => {
  const out = withPrivacy({ substitute: alias, enabled: () => true },
    () => backendRequire(HELPERS).toolResultContent(REAL))
  assert.ok(out.includes('张三'), '无 slug 时走原样输出，这是设计口径不是缺陷')
})

// ———————————————————— ③ system prompt：附件名过 out() ———————————————————

test('system prompt：附件文件名在拼入 prompt 前过 out()', () => {
  const prompt = withPrivacy({ substitute: alias, enabled: () => true },
    () => backendRequire(LLM).buildSystemPrompt('testslug', [{ name: '请假证明-张三.pdf' }], '', []))
  expectPromptNameMasked(prompt)
})

test('system prompt：对话摘要同样过 out()', () => {
  const prompt = withPrivacy({ substitute: alias, enabled: () => true },
    () => backendRequire(LLM).buildSystemPrompt('testslug', [], '家长张三来电说孩子发烧', []))
  assert.ok(prompt.includes('S-aaaaaa'), '摘要必须过 out()')
  assert.ok(!prompt.includes('张三'), '摘要里的真名泄漏了')
})

// ———————————————————— 变异反证：改回原文写法，判据必须红 ————————————————

test('变异反证：helpers 的 catch 改回「原文照发」→ 判据必须红', () => {
  const broken = loadMutated(HELPERS, (s) => s.replace(
    "catch (_) { text = JSON.stringify({ error: '数据保护脱敏失败，工具结果暂不可用，请勿猜测内容' }); }",
    'catch (_) { /* 变异：吞掉错误，text 保持原文 */ }'))
  assert.throws(
    () => withPrivacy({ substitute() { throw new Error('boom') }, enabled: () => true },
      () => expectToolResultMasked(broken.toolResultContent(REAL, 'testslug'))),
    /真名出现在了发往模型的工具结果里|真号出现在了发往模型的工具结果里/,
    'catch 吞掉错误、原文照发还判绿 = 判据假绿')
})

test('变异反证：附件名去掉 out() → 判据必须红', () => {
  const broken = loadMutated(LLM,
    (s) => s.replace('.map((name) => out(name));', '.map((name) => name);'))
  assert.throws(
    () => withPrivacy({ substitute: alias, enabled: () => true },
      () => expectPromptNameMasked(
        broken.buildSystemPrompt('testslug', [{ name: '请假证明-张三.pdf' }], '', []))),
    /没过 out\(\)|prompt 里出现了真名/,
    '去掉 out() 还判绿 = 判据假绿')
})
