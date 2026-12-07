// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-reasoning-passthrough.test.js —— 思考模式多轮必须回传 reasoning_content
//
// 现象：多轮对话进行到第二轮时上游直接 400
//   400 invalid_request_error
//   The reasoning_content in the thinking mode must be passed back to the API.
// 前端表现是「上一轮的回复被一条错误回执替换掉」，很容易被误判成数据/图片坏了。
//
// 根因：loadConversationContext 从库里重建历史时只 map 了 { role, content }，
//   assistant 的思维链（只存在于 process_json 里）被丢掉，整段历史缺字段 → 上游拒收。
//
// 修法：重建时按 process_json 回收思维链并挂回 reasoning_content。
//   出口仍有 privacy.substitute 统一替换（walk 递归到所有字符串，含这个字段）。
//
// 判据：① 抽 reasoningOfRow 真跑（两条思考拼成一份 / 老会话 blob / 非助手不加）；
//      ② 接线断言（重建处真的挂字段、出口真的走 substitute、用户消息不挂）；
//      ③ 变异反证（只取第一条思考 → 拼合判据必须红）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const MEM = 'student-backend/routes/ai/ai.memory.js'
const CONV = 'student-backend/routes/ai/ai.conversations.js'

// reasoningOfRow 是纯函数（不碰库、不碰 privacy），抽函数体真跑即可
function loadReasoningOfRow(src = read(MEM)) {
  const body = extractFunctionInner(src, 'reasoningOfRow')
  return new Function(`return function reasoningOfRow(row) {\n${body}\n}`)()
}

const proc = (obj) => ({ role: 'assistant', content: '答案', process_json: JSON.stringify(obj) })

test('[行为] 思维链能从过程块里回收：多轮思考拼接、老会话走 blob', () => {
  const reason = loadReasoningOfRow()

  // 一次带工具的轮次会产生多条思考，落库只有一条 assistant → 拼回一份
  assert.equal(
    reason(proc({
      steps: [
        { id: 'r1', kind: 'reason', text: '先看他问的是哪门课' },
        { id: 's2', kind: 'tool', title: '查询成绩' },
        { id: 'r3', kind: 'reason', text: '再确认班级' },
      ],
    })),
    '先看他问的是哪门课\n\n再确认班级',
    '多条思考要按时间轴顺序拼成一份，工具步骤不参与'
  )

  // 老会话没有时间轴，只有整块 reasoning
  assert.equal(reason(proc({ reasoning: '  旧格式的整块思考  ' })), '旧格式的整块思考', '老会话走 proc.reasoning，并去掉首尾空白')

  // 用户消息永远不该带这个字段
  assert.equal(reason({ role: 'user', content: '你好', process_json: JSON.stringify({ steps: [{ kind: 'reason', text: 'x' }] }) }), '',
    '用户消息不挂 reasoning_content')

  // 过程块缺失/损坏/为空 → 返回空串（调用方据此决定加不加字段，而不是塞个空字段）
  assert.equal(reason({ role: 'assistant', content: '答案' }), '', '没有过程块时返回空串')
  assert.equal(reason({ role: 'assistant', content: '答案', process_json: '{坏 JSON' }), '', '过程块损坏按「没有思考」处理，不能让整轮崩掉')
  assert.equal(reason(proc({ steps: [{ kind: 'tool', title: '查询' }] })), '', '只有工具、没有思考时返回空串')

  // 只有空白的思考也不算
  assert.equal(reason(proc({ steps: [{ kind: 'reason', text: '   ' }] })), '', '纯空白思考不占字段')
})

test('[接线] 重建历史时挂回字段，且用户消息不带；出口仍走 privacy.substitute', () => {
  const mem = read(MEM)
  assert.match(mem, /const reasoning = reasoningOfRow\(r\)[\s\S]{0,80}if \(reasoning\) msg\.reasoning_content = reasoning/,
    'loadConversationContext 必须把思维链挂回 assistant 消息')
  assert.match(mem, /const messages = effectiveRows\.map\(\(r\) => \{[\s\S]{0,200}const msg = \{ role: r\.role, content: r\.content \}/,
    '仍然是逐条重建，不改消息顺序')

  const conv = read(CONV)
  assert.match(conv, /const modelMessages = privacy\.substitute\(messages, slug\)/,
    '出口必须过 privacy.substitute：思维链里同样有真名，递归替换要覆盖到')
})

test('[变异反证] 只取第一条思考，拼接判据必须红', () => {
  const broken = loadReasoningOfRow(read(MEM).replace('return parts.join(\'\\n\\n\');', 'return parts[0];'))
  const got = broken(proc({
    steps: [
      { kind: 'reason', text: '甲' },
      { kind: 'reason', text: '乙' },
    ],
  }))
  assert.equal(got, '甲', '变异生效：只回传第一段 → 后面的思考丢失，原判据确实在防这件事')
})

// ===== 错误回执不能进历史 =====
// 400 那条错误被当成助手消息写进库后，下一轮会把它当「我上一轮的回答」，
// 思考模式下还会因为这条没有 reasoning_content 再报一次 —— 越错越死。
function loadIsErrorReceipt(src = read(MEM)) {
  const body = extractFunctionInner(src, 'isErrorReceipt')
  const re = src.match(/const ERROR_RECEIPT_RE = \/(.+?)\/;/)
  assert.ok(re, '没找到错误回执前缀正则')
  return new Function(`const ERROR_RECEIPT_RE = /${re[1]}/;\nreturn function isErrorReceipt(row) {\n${body}\n}`)()
}

test('[行为] 错误回执判据：只认「没有过程块 + 报错文案」的助手消息', () => {
  const isErr = loadIsErrorReceipt()
  assert.equal(isErr({ role: 'assistant', content: '模型服务错误 400: {"error":{...}}', process_json: '' }), true, '模型服务 400 回执要识别出来')
  assert.equal(isErr({ role: 'assistant', content: '  请求失败  ', process_json: '' }), true, '请求失败同样不是模型输出')
  assert.equal(isErr({ role: 'assistant', content: '未收到回复', process_json: '' }), true, '空回复兜底也算回执')
  assert.equal(isErr({ role: 'assistant', content: '模型服务错误 400', process_json: '{"steps":[]}' }), false,
    '有过程块说明是真回复，不能因为文案巧合被丢掉')
  assert.equal(isErr({ role: 'assistant', content: '这是正常回答', process_json: '' }), false, '正常短回复不受影响')
  assert.equal(isErr({ role: 'user', content: '模型服务错误 400 是什么意思', process_json: '' }), false, '用户问什么是另一回事')
})

test('[接线] 重建历史时跳过错误回执；前端也不把回执写进库', () => {
  assert.match(read(MEM), /if \(isErrorReceipt\(\{ role: r\.role, content, process_json: r\.process_json \}\)\) continue;/,
    '重建历史要跳过错误回执，否则每轮都把它喂回模型')
  assert.match(read('student-frontend/src/composables/ai/aiChat.js'),
    /if \(!last\.isError && ctx\.conversationId\.value && \(last\.content \|\| proc\)\)/,
    '前端落库要排除错误回执（留界面提示，不进历史）')
})

test('[变异反证] 去掉「有过程块就不算回执」的保护，真回复会被误删', () => {
  const broken = loadIsErrorReceipt(read(MEM).replace('if (row.process_json) return false; // 有过程块 = 真回复', ''))
  assert.equal(
    broken({ role: 'assistant', content: '模型服务错误 400', process_json: '{"steps":[]}' }),
    true,
    '变异生效：去掉保护后，只要文案像报错就会被当回执丢掉 —— 原判据确实在防误伤'
  )
})
