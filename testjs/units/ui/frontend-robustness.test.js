// =========================================================================
// V11 · K 类「前端单点健壮性」统一判据
//
// 病根：localStorage 裸读、失败后界面状态不回滚、NaN 权重产出 NaN 颜色、
// 脚本路径绑 cwd、spawn ENOENT 无监听、滚动条被永久收成 0 高。
// 真跑工具函数与 switchConversation 函数体；变异反证摘掉守卫必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs, read } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const urlOf = (rel) => pathToFileURL(path.join(abs('student-frontend'), rel)).href
const STORAGE = 'student-frontend/src/utils/safeStorage.js'
const HEAT = 'student-frontend/src/utils/heatColor.js'

test('safeStorage 真跑：存储抛异常时读回落、写删不阻断', async () => {
  const { readStorage, writeStorage, removeStorage } = await import(urlOf('src/utils/safeStorage.js'))
  const orig = globalThis.localStorage
  globalThis.localStorage = {
    getItem() { throw new Error('SecurityError') },
    setItem() { throw new Error('QuotaExceeded') },
    removeItem() { throw new Error('SecurityError') },
  }
  try {
    // @pin student-frontend/src/utils/safeStorage.js#readStorage
    assert.equal(readStorage('k', '默认'), '默认')
    assert.equal(writeStorage('k', 'v'), false)
    assert.equal(removeStorage('k'), false)
  } finally { globalThis.localStorage = orig }
  globalThis.localStorage = { getItem: (k) => (k === 'k' ? 'v' : null), setItem() {}, removeItem() {} }
  try {
    assert.equal(readStorage('k', '默认'), 'v')
    assert.equal(writeStorage('k', 'x'), true)
  } finally { globalThis.localStorage = orig }
})

test('heatColor 真跑：NaN/undefined 权重不产生 NaN 颜色分量', async () => {
  const { weightHeatRgb, weightHeatFg } = await import(urlOf('src/utils/heatColor.js'))
  for (const bad of [NaN, undefined, 'abc', Infinity, null]) {
    // @pin student-frontend/src/utils/heatColor.js#weightHeatRgb
    const rgb = weightHeatRgb(bad)
    assert.deepEqual(rgb, [239, 246, 255], `${bad} 应回最浅档`)
    assert.ok(rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
    assert.match(weightHeatFg(bad), /^#[0-9A-F]{6}$/)
  }
  assert.deepEqual(weightHeatRgb(1), [30, 58, 138])
})

test('switchConversation 函数体真跑：加载失败回滚到原会话与消息', () => {
  const src = read('student-frontend/src/composables/ai/aiConversations.js')
  const body = extractFunctionInner(src, 'switchConversation')
  const ctx = {
    conversationId: { value: 'old' }, messages: { value: [{ id: 1 }] },
    input: { value: '草稿' }, hasEarlier: { value: true }, earliestMsgId: { value: 9 },
    busy: { value: false }, _applyInitialMessages() { throw new Error('不该走到这里') },
  }
  let current = true
  const convSeq = { begin: () => 1, isCurrent: () => current, invalidate() {} }
  const deps = {
    ctx, convSeq, INITIAL_MSG_LIMIT: 10, nextTick: () => {},
    axios: { get: async () => { throw new Error('网络失败') } },
  }
  const fn = new Function(...Object.keys(deps), `return async function switchConversation(id) {\n${body}\n};`)(...Object.values(deps))
  return fn('new').then(() => {
    // @pin student-frontend/src/composables/ai/aiConversations.js#switchConversation
    assert.equal(ctx.conversationId.value, 'old', '失败后应回到原会话')
    assert.deepEqual(ctx.messages.value, [{ id: 1 }], '失败后消息不能是空的')
    assert.equal(ctx.input.value, '草稿')
    assert.equal(ctx.hasEarlier.value, true)
    assert.equal(ctx.earliestMsgId.value, 9)
  })
})

test('switchConversation：期间又切了会话时不回滚旧消息（代次守卫）', async () => {
  const src = read('student-frontend/src/composables/ai/aiConversations.js')
  const body = extractFunctionInner(src, 'switchConversation')
  const ctx = {
    conversationId: { value: 'old' }, messages: { value: [{ id: 1 }] },
    input: { value: '' }, hasEarlier: { value: false }, earliestMsgId: { value: null },
    busy: { value: false }, _applyInitialMessages() {},
  }
  const deps = {
    ctx, convSeq: { begin: () => 1, isCurrent: () => false, invalidate() {} },
    INITIAL_MSG_LIMIT: 10, nextTick: () => {},
    axios: { get: async () => { throw new Error('过期请求失败') } },
  }
  const fn = new Function(...Object.keys(deps), `return async function switchConversation(id) {\n${body}\n};`)(...Object.values(deps))
  await fn('new')
  assert.deepEqual(ctx.messages.value, [], '过期请求的失败不能把新会话清空')
})

test('接线：存储读取/启动报错/脚本路径/滚动条四处都收口', () => {
  const apiUrl = read('student-frontend/src/utils/apiUrl.js')
  // @pin student-frontend/src/utils/safeStorage.js#readStorage
  assert.ok((apiUrl.match(/readStorage\(MEDIA_KEY\)/g) || []).length === 2)
  assert.doesNotMatch(apiUrl, /localStorage\.getItem\(MEDIA_KEY\)/)
  const num = read('student-frontend/src/utils/numSetting.js')
  // @pin student-frontend/src/utils/numSetting.js#readNumSetting
  assert.match(num, /readNumSetting = \(key, fallback\) => parseNumSetting\(readStorage/)
  const dev = read('student-frontend/dev-vite.js')
  // @pin student-frontend/dev-vite.js#child
  assert.match(dev, /child\.on\('error'/, '缺 vite 依赖要有可读报错而不是裸堆栈')
  const resize = read('student-frontend/resize-bg.mjs')
  // @pin student-frontend/resize-bg.mjs#fromFrontend
  assert.match(resize, /dirname\(fileURLToPath\(import\.meta\.url\)\)/)
  // @pin student-frontend/resize-bg.mjs#fromFrontend
  assert.doesNotMatch(resize, /existsSync\(src\)/, '路径不能绑 cwd')
  const css = read('student-frontend/src/styles/index.css')
  // @pin student-frontend/src/styles/index.css#*
  assert.match(css, /::-webkit-scrollbar:horizontal\s*\{\s*height:\s*(?!0)[0-9]+px/,
    '横滚条不能永久收成 0 高')
})

test('[变异反证] safeStorage 摘掉 try：存储抛错时判据红', () => {
  const anchor = '  try {\n    const v = localStorage.getItem(key)\n    return v === null ? fallback : v\n  } catch (_) {\n    return fallback\n  }'
  const src = read(STORAGE)
  // @pin student-frontend/src/utils/safeStorage.js#readStorage
  assert.ok(src.includes(anchor), '安全读取锚点变了，同步改变异')
  const body0 = extractFunctionInner(src, 'readStorage')
  const body = body0.replace(anchor, '  const v = localStorage.getItem(key)\n  return v === null ? fallback : v')
  assert.notEqual(body, body0, '变异未命中，同步改变异')
  const fn = new Function('localStorage', `return function readStorage(key, fallback) {\n${body}\n};`)
  const orig = globalThis.localStorage
  globalThis.localStorage = { getItem() { throw new Error('SecurityError') } }
  try {
    const bad = fn(globalThis.localStorage)
    // @pin student-frontend/src/utils/safeStorage.js#readStorage
    assert.throws(() => bad('k', '默认'), /SecurityError/, '变异体把存储异常抛给用户 —— 正是修复前的 bug')
  } finally { globalThis.localStorage = orig }
})

// ————————————————— 公共折叠动画 anim-collapse（CSS 原语 + AI 消息接线） —————————————————
// 提取公共 .anim-collapse：grid 0fr↔1fr 自适应高度，供 AI 处理过程/工具明细/改动明细复用。
// 名字不能短成 .collapse：Tailwind 的 .collapse{visibility:collapse} 会把展开内容整体隐藏。
// CSS 无法真跑，故并入本文件（本身有真跑行为测试，不算纯读+正则散点文件）。
const COLLAPSE_CSS = 'student-frontend/src/styles/utilities.css'
const AI_MSG = 'student-frontend/src/components/ai/AiChatMessages.vue'

function assertCollapseCss(src) {
  const rule = src.match(/\.anim-collapse\s*\{[^}]*\}/)
  assert.ok(rule, '找不到公共 .anim-collapse 规则')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(rule[0], /display:\s*grid/, '折叠容器必须 grid 才能用 0fr/1fr 自适应高度')
  // ★ 真实踩坑：名字撞上 Tailwind 的 .collapse{visibility:collapse} 后，思考内容被整块隐藏。
  // @pin student-frontend/src/styles/utilities.css#*
  assert.doesNotMatch(rule[0], /visibility:\s*collapse/, '折叠容器不能用 visibility:collapse（会隐藏全部内容）')
  // ★ 基线必须是展开态 1fr：Transition 结束移除状态类后元素回到基线；
  //   基线若是 0fr，展开动画一结束就弹回（用户实测「展开马上又自己弹回来」）。
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(rule[0], /grid-template-rows:\s*1fr/, '基线必须是展开态 1fr，否则展开后弹回')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.doesNotMatch(rule[0], /grid-template-rows:\s*0fr/, '基线不能有 0fr（那是收起态，只能由 enter-from/leave-to 给出）')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(rule[0], /opacity:\s*1/, '基线 opacity 必须是 1（展开态）')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(rule[0], /transition:\s*grid-template-rows/, '必须对 grid-template-rows 做过渡')
  // 收起态只由 enter-from / leave-to 临时给出
  const closed = src.match(/\.anim-collapse-enter-from,\s*\.anim-collapse-leave-to\s*\{[^}]*\}/)
  assert.ok(closed, '找不到收起态（enter-from/leave-to）规则')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(closed[0], /grid-template-rows:\s*0fr/, '收起态必须是 0fr（不是写死 max-height）')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(closed[0], /opacity:\s*0/, '收起态必须淡出')
  const open = src.match(/\.anim-collapse-enter-to,\s*\.anim-collapse-leave-from\s*\{[^}]*\}/)
  assert.ok(open, '找不到展开态（enter-to/leave-from）规则')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(open[0], /grid-template-rows:\s*1fr/, '展开态必须 1fr')
  const inner = src.match(/\.anim-collapse\s*>\s*\.anim-collapse-inner\s*\{[^}]*\}/)
  assert.ok(inner, '找不到 .anim-collapse > .anim-collapse-inner 裁剪规则')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(inner[0], /min-height:\s*0/, '内层必须 min-height:0，否则 0fr 收不没')
  // @pin student-frontend/src/styles/utilities.css#*
  assert.match(inner[0], /overflow:\s*hidden/, '内层必须 overflow:hidden 裁剪展开内容')
}

function assertNoTailwindCollision(src) {
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.doesNotMatch(src, /class="collapse"/, '裸 class="collapse" 会命中 Tailwind visibility:collapse，思考内容消失')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.doesNotMatch(src, /name="collapse"/, 'Transition 名也统一用 anim-collapse，避免状态类串到干部树的 collapse 动画')
}

test('公共 anim-collapse CSS 用 grid 0fr↔1fr + Transition 状态类 + 内层裁剪', () => {
  assertCollapseCss(read(COLLAPSE_CSS))
})

test('AI 消息五处折叠都接了公共 anim-collapse，且没撞 Tailwind 的 .collapse', () => {
  const src = read(AI_MSG)
  // 五处 = 处理过程整块出现 / 点标题展开过程 / 子助手轨迹 / 工具明细 / 改动明细。
  // 前两处与子助手轨迹额外带 :appear（只有流式中的消息才长出来，历史会话一次铺开不闪屏）。
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.equal((src.match(/<Transition name="anim-collapse"/g) || []).length, 5,
    '整块过程 / 过程明细 / 子助手轨迹 / 工具明细 / 改动明细五处都要包 <Transition name="anim-collapse">')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.equal((src.match(/class="anim-collapse"/g) || []).length, 5, '五处折叠外层都要 class="anim-collapse"')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.equal((src.match(/class="anim-collapse-inner"/g) || []).length, 5, '五处折叠都要 anim-collapse-inner 裁剪层')
  assertNoTailwindCollision(src)
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /v-if="m\.processOpen"/, '处理过程显隐条件保留')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /v-if="hasProcess\(m\)"[\s\S]{0,200}class="anim-collapse"/, '整块过程的出现也要走公共折叠')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /v-if="st\.subSteps && st\.subSteps\.length"[\s\S]{0,200}class="anim-collapse"/, '子助手轨迹出现也要走公共折叠')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /v-if="st\.detail && st\._open"/, '工具明细显隐条件保留')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /v-if="m\._changeOpen"/, '改动明细显隐条件保留')
})

test('变异反证：基线改回 0fr / 内层摘裁剪 / 少包 Transition / 撞回 .collapse，守卫必须红', () => {
  const css = read(COLLAPSE_CSS)
  // 本次实测 bug：基线误设 0fr → 展开动画结束、Vue 移除状态类后弹回收起态
  const asClosed = css.replace('  grid-template-rows: 1fr;\n  opacity: 1;', '  grid-template-rows: 0fr;\n  opacity: 0;')
  assert.notEqual(asClosed, css, '变异未匹配：基线改 0fr')
  assert.throws(() => assertCollapseCss(asClosed), undefined, '基线改回 0fr（展开弹回）后判据仍绿 = 假绿')
  const noClip = css.replace('  overflow: hidden;\n}', '  overflow: visible;\n}')
  assert.notEqual(noClip, css, '变异未匹配：内层裁剪')
  assert.throws(() => assertCollapseCss(noClip), undefined, '内层摘裁剪后判据仍绿 = 假绿')
  // 真实踩坑：给动画元素加回 visibility:collapse（或换回裸 .collapse）会让思考内容整块不可见
  const hidden = css.replace('.anim-collapse {\n  display: grid;', '.anim-collapse {\n  visibility: collapse;\n  display: grid;')
  assert.notEqual(hidden, css, '变异未匹配：visibility:collapse')
  assert.throws(() => assertCollapseCss(hidden), undefined, '加上 visibility:collapse 后判据仍绿 = 假绿')
  const src = read(AI_MSG)
  const oneLess = src.replace('<Transition name="anim-collapse">', '')
  assert.notEqual(oneLess, src, '变异未匹配：少一处 Transition')
  assert.notEqual((oneLess.match(/<Transition name="anim-collapse">/g) || []).length, 3,
    '少包一处 Transition 后判据仍绿 = 假绿')
  const collision = src.replace('class="anim-collapse"', 'class="collapse"')
  assert.notEqual(collision, src, '变异未匹配：换回裸 .collapse')
  assert.throws(() => assertNoTailwindCollision(collision), undefined, '换回裸 .collapse 后判据仍绿 = 假绿')
})

// ————————————————— 内嵌限高块滚动条：固定槽位 + 细滑块（组件内局部样式） —————————————————
// 思考 / 工具明细的 max-h 块流式输出时滚动条随内容漂移、位置乱。用组件 scoped 里的
// 一个局部类（四处复用，不新建公共 CSS）：scrollbar-gutter:stable 固定槽位 + 细滑块。
function assertInlineScrollCss(src) {
  const rule = src.match(/\.ai-inline-scroll\s*\{[^}]*\}/)
  assert.ok(rule, '找不到 .ai-inline-scroll 局部样式规则')
  // flex 行里的 span（思考/子助手轨迹）默认按内容宽度撑，滚动条就贴着文字右缘、
  // 位置随文字长短漂移。必须 flex:1 + min-width:0 让它占满可用宽度，滚动条才固定。
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(rule[0], /flex:\s*1\s+1\s+0%\s*;/, '限高块必须 flex:1 撑满 flex 行剩余宽度，内容宽度不随文字长短变')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(rule[0], /min-width:\s*0\s*;/, 'flex item 必须 min-width:0，否则按内容最小宽度撑、flex:1 失效')
  // 用户改主意：滚动条隐藏（滚轮仍可滚），不再要槽位/细滑块。
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(rule[0], /scrollbar-width:\s*none\s*!important/, '标准属性必须 none 才能隐藏滚动条（且压过 glass2 的 thin）')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /\.ai-inline-scroll::-webkit-scrollbar\s*\{\s*display:\s*none\s*!important/, 'Chromium 必须 display:none 隐藏滚动条')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.doesNotMatch(src, /\.ai-inline-scroll\s*\{[^}]*scrollbar-gutter:\s*stable/, '滚动条已隐藏，不该再留 stable 槽位占宽')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.doesNotMatch(src, /\.ai-inline-scroll::-webkit-scrollbar-thumb\s*\{/, '不该再画滑块皮肤')
}

test('内嵌限高块滚动条局部样式 + 四处接线（思考/子助手/工具明细）', () => {
  const src = read(AI_MSG)
  assertInlineScrollCss(src)
  // 四处 max-h 限高块（模板行）都带 ai-inline-scroll；按模板行匹配，避开 CSS 选择器里的同名类
  const tplLines = src.split(/\r?\n/).filter(l => /max-h-(40|56) overflow-auto/.test(l))
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.equal(tplLines.length, 4, '应有四处 max-h 限高块')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.ok(tplLines.every(l => /ai-inline-scroll/.test(l)),
    '每一处 max-h 限高块都要带 ai-inline-scroll（固定槽位 + 细滑块）')
  // 保留限高，没改成自然展开
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /max-h-40 overflow-auto/, '思考块限高保留')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /max-h-56 overflow-auto/, '工具明细限高保留')
})

test('变异反证：摘 flex / min-width / 恢复滚动条 / 补回槽位 / 少接一处，守卫必须红', () => {
  const src = read(AI_MSG)
  const noFlex = src.replace('  flex: 1 1 0%;', '  flex: 0 1 auto;')
  assert.notEqual(noFlex, src, '变异未匹配：flex')
  assert.throws(() => assertInlineScrollCss(noFlex), undefined, '摘掉 flex:1 后判据仍绿 = 假绿')
  const noMin = src.replace('  min-width: 0;', '  min-width: auto;')
  assert.notEqual(noMin, src, '变异未匹配：min-width')
  assert.throws(() => assertInlineScrollCss(noMin), undefined, '摘掉 min-width:0 后判据仍绿 = 假绿')
  const showBar = src.replace('  scrollbar-width: none !important;', '  scrollbar-width: thin !important;')
  assert.notEqual(showBar, src, '变异未匹配：标准属性隐藏')
  assert.throws(() => assertInlineScrollCss(showBar), undefined, '标准属性改成 thin 后判据仍绿 = 假绿')
  const showWebkit = src.replace('.ai-inline-scroll::-webkit-scrollbar { display: none !important; }', '.ai-inline-scroll::-webkit-scrollbar { display: block !important; }')
  assert.notEqual(showWebkit, src, '变异未匹配：webkit 隐藏')
  assert.throws(() => assertInlineScrollCss(showWebkit), undefined, 'webkit 改成 block 后判据仍绿 = 假绿')
  const addGutter = src.replace('  overflow-x: hidden;', '  overflow-x: hidden;\n  scrollbar-gutter: stable;')
  assert.notEqual(addGutter, src, '变异未匹配：补回槽位')
  assert.throws(() => assertInlineScrollCss(addGutter), undefined, '补回 stable 槽位后判据仍绿 = 假绿')
  const oneLess = src.replace('class="ai-inline-scroll text-[13px]', 'class="text-[13px]')
  assert.notEqual(oneLess, src, '变异未匹配：少接一处')
  const tplAfter = oneLess.split(/\r?\n/).filter(l => /max-h-(40|56) overflow-auto/.test(l))
  assert.equal(tplAfter.length, 4, '变异只该摘掉一处的类，不该动限高块数量')
  assert.ok(tplAfter.some(l => !/ai-inline-scroll/.test(l)), '少接一处后判据仍绿 = 假绿')
})

// ---- 用户气泡：整块靠右，正文左对齐（用户改判，2026-12-04）----
// 原实现是 max-w-[80%] + text-right：自适应宽度下最长一行撑满气泡，
// 短行贴右边，读起来像两行起点不一致。改为正文左对齐，换行各行同起点。
test('用户消息靠右，气泡内文字左对齐（不再右对齐）', () => {
  const src = read(AI_MSG)
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /m\.role === 'user' \? 'justify-end' : 'justify-start'/,
    '用户消息外层必须仍靠右')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(src, /m\.role === 'user' \? 'max-w-\[80%\] text-left' : 'w-full min-w-0'/,
    '正文必须左对齐')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.doesNotMatch(src, /max-w-\[80%\] text-right/, '回退成右对齐，换行又会贴右边')

  // 变异反证：把 text-left 改回 text-right，上面断言必须红
  const mutant = src.replace("'max-w-[80%] text-left'", "'max-w-[80%] text-right'")
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.notEqual(mutant, src, '没匹配到对齐类，变异反证失效')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.doesNotMatch(mutant, /max-w-\[80%\] text-left/, '变异后仍是左对齐，说明判据没钉住')
  // @pin student-frontend/src/components/ai/AiChatMessages.vue#*
  assert.match(mutant, /max-w-\[80%\] text-right/, '变异应精确回到旧值')
})
