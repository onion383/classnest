// =========================================================================
// ai-dev-prompt.test.js —— 开发提示词只在源码开发模式注入（打包版剥离）
//
// 事故面：SYSTEM_PROMPT 第一句写死了「现在软件正在测试还没有上线，和你对话的都是
// 开发者，你除了班级管理还可以做开发」。打包给老师后，模型仍以为对面是开发者，
// 会把「改代码 / 调配置」当成正常诉求来响应。
//
// 判据形态：真跑 buildSystemPrompt，看返回的 prompt 里有没有那句话；
// 不比对源码字符串写法。三步闭环：
//   ① 无标志 / 非 '1' → 不含（默认生产版）；
//   ② 显式 '1'        → 含；
//   ③ 变异反证：把条件摘掉、或把句子塞回 SYSTEM_PROMPT 常量 → 判据必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { ROOT } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const backendRequire = (rel) => require(path.join(ROOT, rel))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'ai-dev-prompt-test-key'

const LLM = 'student-backend/routes/ai/ai.llm.js'
const DEV_SENTENCE = '现在软件正在测试还没有上线'
const ROLE = '你是这个班级管理软件的 AI 助手，服务于一位班主任。'

// buildSystemPrompt 要读长期记忆（落盘 md），与本判据无关，桩成空串；
// privacy 也桩成直通，避免脱敏替换影响断言里的中文。
function stubDeps() {
  const dbManager = backendRequire('student-backend/dbManager/dbManager.js')
  const { privacy } = backendRequire('student-backend/services/aiPrivacy.js')
  const prevMem = dbManager.readMemory
  const prevSub = privacy.substitute
  const prevEnabled = privacy.enabled
  dbManager.readMemory = () => ''
  privacy.substitute = (v) => v
  privacy.enabled = () => false
  return () => {
    dbManager.readMemory = prevMem
    privacy.substitute = prevSub
    privacy.enabled = prevEnabled
  }
}

// 用传入的 env 值调用 buildSystemPrompt，跑完恢复原值（测试并发下不污染其他文件）。
// 两个变量都显式管：runner 自身若带 ELECTRON_RUN_AS_NODE（Electron 环境）会假红。
function buildWith(envValue, mod, packagedRuntime = false) {
  const key = 'CLASSNEST_AI_DEV_PROMPT'
  const runKey = 'ELECTRON_RUN_AS_NODE'
  const prev = process.env[key]
  const prevRun = process.env[runKey]
  if (envValue === undefined) delete process.env[key]
  else process.env[key] = envValue
  if (packagedRuntime) process.env[runKey] = '1'
  else delete process.env[runKey]
  const restore = stubDeps()
  try {
    return (mod || backendRequire(LLM)).buildSystemPrompt('devprompt', [], '', [])
  } finally {
    restore()
    if (prev === undefined) delete process.env[key]
    else process.env[key] = prev
    if (prevRun === undefined) delete process.env[runKey]
    else process.env[runKey] = prevRun
  }
}

function expectDevPrompt(prompt) {
  assert.ok(!prompt.includes(DEV_SENTENCE), '打包版/未注入标志的 prompt 不该出现开发提示词')
  assert.ok(prompt.includes(ROLE), '角色句必须仍在')
  return prompt
}

function expectDevPromptOn(prompt) {
  assert.ok(prompt.includes(ROLE + DEV_SENTENCE), '开发标志打开时角色句后必须紧跟开发提示词')
  return prompt
}

test('无标志：默认生产版，prompt 不含开发提示词', () => {
  expectDevPrompt(buildWith(undefined))
})

test("标志为 '0'（打包版显式注入）：prompt 不含开发提示词", () => {
  expectDevPrompt(buildWith('0'))
})

test("标志为非 '1' 的任意值：按保守口径当生产版", () => {
  expectDevPrompt(buildWith('true'))
})

test("标志为 '1'（源码开发模式）：prompt 含开发提示词且紧跟角色句", () => {
  expectDevPromptOn(buildWith('1'))
})

test("标志误设为 '1' 但跑在打包版运行时（ELECTRON_RUN_AS_NODE=1）：仍不含", () => {
  expectDevPrompt(buildWith('1', null, true))
})

test('SYSTEM_PROMPT 常量本身不含开发提示词（剥离而不是复制一份）', () => {
  // @pin student-backend/routes/ai/ai.llm.js#SYSTEM_PROMPT
  const shared = backendRequire(LLM).SYSTEM_PROMPT
  assert.ok(!shared.includes(DEV_SENTENCE), '开发句不能留在共享常量里，否则每条 prompt 都带')
  // 行为侧同时确认：无标志时真跑出来的 prompt 也不含（避免只靠常量静态判断）
  expectDevPrompt(buildWith(undefined))
})

// ———————————————————— 变异反证 ————————————————————

test('变异反证：删掉按标志注入的分支 → 开发版判据必须红', () => {
  const broken = loadMutated(LLM, (s) => s.replace(
    "if (process.env.ELECTRON_RUN_AS_NODE !== '1' && process.env.CLASSNEST_AI_DEV_PROMPT === '1') {\n    prompt = prompt.replace(ROLE_INTRO, ROLE_INTRO + DEV_PROMPT_INTRO);\n  }",
    ''))
  assert.throws(
    () => expectDevPromptOn(buildWith('1', broken)),
    /开发标志打开时角色句后必须紧跟开发提示词/,
    '注入分支删掉还判绿 = 判据假绿')
})

test('变异反证：把开发句塞回 SYSTEM_PROMPT 常量 → 生产版判据必须红', () => {
  const broken = loadMutated(LLM, (s) => s.replace('const SYSTEM_PROMPT = `${ROLE_INTRO}', 'const SYSTEM_PROMPT = `${ROLE_INTRO}${DEV_PROMPT_INTRO}'))
  assert.throws(
    () => expectDevPrompt(buildWith(undefined, broken)),
    /打包版\/未注入标志的 prompt 不该出现开发提示词/,
    '开发句回到共享常量还判绿 = 判据假绿')
})

test('变异反证：摘掉打包运行时双保险 → 标志误设的判据必须红', () => {
  const broken = loadMutated(LLM, (s) => s.replace(
    "if (process.env.ELECTRON_RUN_AS_NODE !== '1' && process.env.CLASSNEST_AI_DEV_PROMPT === '1') {",
    "if (process.env.CLASSNEST_AI_DEV_PROMPT === '1') {"))
  assert.throws(
    () => expectDevPrompt(buildWith('1', broken, true)),
    /打包版\/未注入标志的 prompt 不该出现开发提示词/,
    '双保险摘掉还判绿 = 判据假绿')
})
