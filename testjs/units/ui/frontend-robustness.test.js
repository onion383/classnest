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
