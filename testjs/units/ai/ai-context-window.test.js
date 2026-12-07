// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// 行为归属：本文件 [行为] 用例真跑 estimateContextWindow / compressAtOf；
// [接线] 用例扫源码，每条都带变异反证。
// =========================================================================
// ai-context-window.test.js —— 上下文窗口估算（界面占比环 + 压缩阈值同源）
//
// 背景：窗口以前在 ai.memory.js 写死 64000，换模型不会变：
//   8k 模型会先撑爆，128k 模型又会过早压缩。现在统一由 ai.contextWindow.js 估：
//   模型名里的容量后缀 > 已知模型族 > 兜底 64000（保守，宁可早压也不能超）。
//   界面画的占比环与真正触发压缩的点必须用同一个函数算，否则两边各说各话。
// =========================================================================
const test = require('node:test')
const { read, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')

const MODEL = 'student-backend/routes/ai/ai.contextWindow.js'
const CONV = 'student-backend/routes/ai/ai.conversations.js'
const CONFIG = 'student-backend/routes/ai/ai.config.js'

const { estimateContextWindow, compressAtOf, effectiveWindow, compressAtFor, catalogWindow, normalizeModelName, FALLBACK_WINDOW } = require(abs(MODEL))

test('[行为] 模型名里的容量后缀优先于模型族', () => {
  // moonshot-v1-8k 属 moonshot 族，但后缀明确写 8k，必须听后缀
  assert.equal(estimateContextWindow('moonshot', 'moonshot-v1-8k'), 8 * 1024)
  assert.equal(estimateContextWindow('moonshot', 'moonshot-v1-32k'), 32 * 1024)
  assert.equal(estimateContextWindow('openai', 'gpt-4-128k'), 128 * 1024)
})

test('[行为] 公开目录（无需密钥）优先：qwen / kimi / glm 都能对上真值', () => {
  // contextCatalog.json 由 testjs/tools/gen-context-catalog.mjs 从 OpenRouter 公开 /models 生成。
  // 这条用例的意义：证明「不用任何厂商密钥」也能拿到窗口，且比按族猜准确。
  assert.equal(catalogWindow('qwen4-max'), 1000000)
  assert.equal(catalogWindow('kimi-k3.1-pro'), 1048576)
  assert.equal(catalogWindow('glm-5.4'), 1048576)
  assert.equal(estimateContextWindow('qwen', 'qwen-plus'), 1000000, '目录命中时不该落回族估算')
  assert.equal(catalogWindow('totally-unknown-llm'), 0, '目录没收录时必须返回 0，交给族估算/兜底')
})

test('[行为] 目录匹配会抹平 vendor 前缀 / 变体符号 / 渠道后缀', () => {
  // 各家原生模型名千奇百怪，进目录前必须归一化，否则永远匹配不上
  assert.equal(normalizeModelName('moonshotai/kimi-k3.1-pro:free'), 'kimi-k3.1-pro')
  assert.equal(normalizeModelName('~deepseek/deepseek-flash-latest'), 'deepseek-flash-latest')
  assert.equal(catalogWindow('qwen/qwen4-max'), 1000000)
  assert.equal(catalogWindow('QWEN4-MAX'), 1000000)
  // 带日期尾巴的版本号：剥掉后能命中主名
  assert.equal(catalogWindow('deepseek-v4.1-flash-1017'), 1048576)
})

test('[行为] 没写后缀时按模型族给值', () => {
  assert.equal(estimateContextWindow('openai', 'gpt-4o-mini'), 128000)
  assert.equal(estimateContextWindow('custom', 'claude-3-5-sonnet'), 200000)
  // 官方 Models & Pricing：deepseek-flash / legacy deepseek-v4-flash 均为 1M 上下文。
  // 上一版按 128k 估，占比环直接红线、压缩点被拉到 115k —— 数据错了比没有更糟。
  // 2026-12-06 实测 GET /models：deepseek-flash / deepseek-v4-pro 均为 1048576（=1M）
  assert.equal(estimateContextWindow('deepseek', 'deepseek-v4-flash'), 1048576)
  assert.equal(estimateContextWindow('deepseek', 'deepseek-flash'), 1048576)
  // qwen-plus 在公开目录里是 1000000（目录优先于族估算）
  assert.equal(estimateContextWindow('qwen', 'qwen-plus'), 1000000)
})

test('[行为] 认不出的模型回退保守值，不瞎猜大窗口', () => {
  assert.equal(estimateContextWindow('custom', 'my-local-llm'), FALLBACK_WINDOW)
  assert.equal(estimateContextWindow('', ''), FALLBACK_WINDOW)
  assert.ok(FALLBACK_WINDOW <= 64000, '兜底必须保守：估大了会把压缩点推过真实上限，请求直接 400')
})

test('[行为] 服务商声明过窗口就用真值，没声明才估算', () => {
  // /models 里带回并落库的 context_window 优先于本地表：这才是「不用手填」的正路
  assert.equal(effectiveWindow('deepseek', 'deepseek-v4-flash', 1234567), 1234567)
  assert.equal(effectiveWindow('deepseek', 'deepseek-v4-flash', 0), 1048576)
  assert.equal(effectiveWindow('deepseek', 'deepseek-v4-flash', null), 1048576)
  // 负数/脏值当作没声明，不能算出一个负阈值
  assert.equal(effectiveWindow('deepseek', 'deepseek-v4-flash', -1), 1048576)
  assert.equal(compressAtFor('deepseek', 'x', 2000000), Math.floor(2000000 * 0.9))
})

test('[行为] 压缩阈值由同一份估算派生（窗口的 90%）', () => {
  assert.equal(compressAtOf('deepseek', 'deepseek-v4-flash'), Math.floor(1048576 * 0.9))
  assert.equal(compressAtOf('moonshot', 'moonshot-v1-8k'), Math.floor(8192 * 0.9))
  // 同一模型两次调用必须稳定（占比环与阈值不能各算一次算出两个数）
  assert.equal(compressAtOf('x', 'y'), compressAtOf('x', 'y'))
})

const GUARDS = [
  {
    name: '对话链路按当前模型现算阈值，不再用写死的常量',
    file: CONV, src: () => read(CONV),
    ok: (s) => /compressAtFor\(s\.provider, s\.model, s\.context_window\)/.test(s) && !/CONTEXT_COMPRESS_AT/.test(s),
    mutate: (s) => s.replace('const compressAt = compressAtFor(s.provider, s.model, s.context_window);', 'const compressAt = 57600;'),
  },
  {
    name: '模型列表把窗口与压缩点一起下发（前端才能画环）',
    file: CONFIG, src: () => read(CONFIG),
    ok: (s) => /context_window: effectiveWindow\(r\.provider, r\.model, r\.context_window\)/.test(s)
      && /compress_at: compressAtFor\(r\.provider, r\.model, r\.context_window\)/.test(s),
    mutate: (s) => s.replace('context_window: effectiveWindow(r.provider, r.model, r.context_window),', ''),
  },
]

GUARDS.push(
  {
    name: '模型表有 context_window 列（建表 + 快照声明，老库靠 converge 补）',
    file: 'student-backend/schema/schema.ai.js',
    src: () => read('student-backend/schema/schema.ai.js') + read('student-backend/migrations/snapshot.js'),
    ok: (s) => /context_window INTEGER NOT NULL DEFAULT 0/.test(s) && /"context_window": "INTEGER NOT NULL DEFAULT 0"/.test(s),
    mutate: (s) => s.replace('"context_window": "INTEGER NOT NULL DEFAULT 0"', ''),
  },
  {
    name: '采集结果能落库（setContextWindow）且列表把它选出来',
    file: 'student-backend/services/aiConfigStore.js',
    src: () => read('student-backend/services/aiConfigStore.js'),
    ok: (s) => /function setContextWindow\(id, win\)/.test(s) && /context_window FROM ai_models ORDER BY id/.test(s),
    mutate: (s) => s.replace('context_window FROM ai_models ORDER BY id', 'reasoning FROM ai_models ORDER BY id'),
  },
  {
    name: '保存模型后后台学习服务商声明的窗口',
    file: CONFIG, src: () => read(CONFIG),
    ok: (s) => /async function learnContextWindow/.test(s) && /aiConfigStore\.setContextWindow\(id, win\)/.test(s)
      && (s.match(/learnContextWindow\(/g) || []).length >= 3
      // legacy 模型名不在 /models 列表里，必须能回退到服务商预设名，否则采集永远落空
      && /meta\[preset\.model\]/.test(s),
    mutate: (s) => s.replace('aiConfigStore.setContextWindow(id, win)', 'void win'),
  },
)

GUARDS.push(
  {
    name: '目录文件随包存在且条目足够（防误删/被空对象覆盖）',
    file: 'student-backend/routes/ai/contextCatalog.json',
    src: () => read('student-backend/routes/ai/contextCatalog.json'),
    ok: (s) => { const o = JSON.parse(s); return Object.keys(o).length >= 100 },
    mutate: (s) => '{}',
  },
  {
    name: '目录层优先于后缀与模型族（顺序错了就用不上真值）',
    file: MODEL, src: () => read(MODEL),
    ok: (s) => s.indexOf('const fromCatalog = catalogWindow(name)') > 0
      && s.indexOf('const fromCatalog = catalogWindow(name)') < s.indexOf('const bySuffix = suffixWindow(name)'),
    mutate: (s) => s.replace('const fromCatalog = catalogWindow(name)', 'const fromCatalog = 0'),
  },
)

for (const g of GUARDS) {
  test(`[接线] ${g.name}`, () => {
    const src = g.src()
    assert.ok(g.ok(src), `${g.file} 缺少${g.name}的接线`)
    const broken = g.mutate(src)
    assert.notEqual(broken, src, '变异体未生效（replace 没命中）')
    assert.ok(!g.ok(broken), `变异体仍被判绿：${g.name} 的判据没有实际约束力`)
  })
}
