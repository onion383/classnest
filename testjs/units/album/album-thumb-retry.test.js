// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// album-thumb-retry.test.js —— 相册缩略图 404 必须能自愈
// 运行：npm run test:units
//
// 背景（真实故障）：清理微缩图之后进相册，一屏图全是空白，等十秒也不长回来。
// 两个原因叠在一起：
//   ① 后端：批量接口一次要 12 张 > 现场生成配额闸 8 张 → 整批被拒 → 全部转交子进程
//      → 子进程出图前，单张接口也一路 404「排队生成中」。
//      （行为层由 testjs/smoke/album-thumbs-rebuild-batch-test.cjs 钉）
//   ② 前端：error 就把 <img> 换成 data URI 占位图。占位图是直接写进 DOM 的，
//      而模板里 :src 算出来仍是原来那个 URL —— Vue 比较后认为「没变化」就不碰 DOM，
//      于是**刷新页面之前永远不会重试**。
//
// 这个文件守的是 ②：404 不等于「这张照片没有缩略图」，必须退避重试几次，
// 只有一直拿不到才认定真的没有、贴占位图。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const VIEW = abs('student-frontend/src/views/AlbumView.vue')

// 统一换行：仓库存 LF，但老 checkout 的 .vue 可能是 CRLF ——
// 判据里有按 \n 写的锚点，不归一就会「代码明明没变却匹配不到」。
const src = () => fs.readFileSync(VIEW, 'utf8').replace(/\r\n/g, '\n')

/** 取某个顶层函数的函数体（AST，替代手动花括号配平） */
const { extractFunctionInner, extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
function fnBody(code, name) {
  return extractFunctionInner(code, name)
}

test('照片格子的 @error 必须传 photoId（拿不到 id 就没法按图重试）', () => {
  const code = src()
  // 只约束网格里的 <img>：相册封面的 error 处理是「贴 data URI 兜底」，
  // 它没有占位层也不参与按图重试，允许只传 $event。
  const gridAt = code.indexOf('v-if="!isVideo(p) && thumbSrc(p)"')
  assert.ok(gridAt > 0, '找不到网格缩略图的 <img>（模板结构变了？下面这条判据会失效）')
  const errAt = code.indexOf('@error="onThumbError($event, p.id)"', gridAt)
  assert.ok(errAt > gridAt && errAt < gridAt + 900,
    '网格缩略图的 @error 必须传 p.id，否则失败后无法按图重试')
})

test('照片格子失败走占位层，不把 src 改成 data URI', () => {
  const body = fnBody(src(), 'onThumbError')
  assert.match(body, /THUMB_RETRY_MAX/, 'onThumbError 里必须有重试上限判断（否则一次 404 就永久占位）')
  assert.match(body, /thumbRetry/, 'onThumbError 里必须更新重试计数（否则 URL 不变，浏览器不会重发）')
  // 封面（id 为 null）没有占位层，保留 data URI 兜底
  assert.match(body, /if \(id == null\) \{[\s\S]{0,240}?THUMB_PLACEHOLDER/,
    '封面分支应保留 data URI 兜底（它的模板里没有占位层）')
  // 照片格子：直接把 e.target.src 改成 data URI 是上一版的坑 ——
  // 模板算出的 URL 没变，Vapor 不碰 DOM，重试成功后也换不回来（永久占位）。
  assert.match(body, /markThumbBroken\(id, true\)/, '照片格子失败时必须立刻盖上占位层')
})

/* ============ 失败时的观感：不许出现破图 + alt 文本（「裂缝」） ============
 * 真实反馈：整屏格子显示成「破图图标 + IMG_2022....jpg 文件名」。
 * 根因是 onThumbError 在重试窗口内什么都不做，<img> 一直停在加载失败态，
 * 浏览器就把 alt 文本画出来了（100+200+2400ms 一共 2.7 秒）。 */
test('模板有占位层，且失败时盖住那张破图', () => {
  const code = src()
  assert.match(code, /class="thumb-ph[^"]*absolute inset-0/, '缺少覆盖在格子上的占位层')
  assert.match(code, /v-if="!isVideo\(p\) && \(!thumbSrc\(p\) \|\| thumbBroken\.has\(p\.id\)\)"/,
    '占位层必须在「无 src」或「加载失败」两种情况下显示')
  // 破图必须被藏起来，否则 alt 文本（文件名）会露出来
  assert.match(code, /:class="thumbBroken\.has\(p\.id\) \? 'opacity-0' : ''"/,
    '失败时 <img> 必须 opacity-0，否则浏览器会画出破图图标和 alt 文本')
  // 但 <img> 不能从 DOM 移除：重试靠 src 变化触发，元素没了就没人重新请求
  assert.match(code, /v-if="!isVideo\(p\) && thumbSrc\(p\)"/,
    '<img> 的 v-if 不许包含 thumbBroken —— 移除元素后重试不会发生')
  assert.match(code, /@load="onThumbLoad\(p\.id\)"/, '必须有 @load：成功时要把占位层撤掉')
})

test('占位层给了两种状态文案 + 查看原图提示', () => {
  const code = src()
  assert.match(code, /正在生成微缩图/, '缺少「正在生成微缩图」文案')
  assert.match(code, /生成微缩图失败/, '缺少「生成微缩图失败」文案')
  assert.match(code, /可直接点击此处查看原图/, '缺少「可直接点击此处查看原图」提示')
  const body = fnBody(code, 'thumbPhTitle')
  assert.match(body, /THUMB_RETRY_MAX/, '文案必须按重试次数切换，否则永远是同一个状态')
})

test('重试 URL 带 &r=N（同 URL 不会重新请求）', () => {
  const body = fnBody(src(), 'withThumbRetry')
  // @pin student-frontend/src/views/AlbumView.vue#withThumbRetry
  assert.match(body, /&r=\$\{/, 'withThumbRetry 必须拼 &r=N，否则 <img> src 不变、不会重发请求')
})

test('网格缩略图回落到 withThumbRetry（不是直接 albumThumbUrl）', () => {
  const body = fnBody(src(), 'thumbSrc')
  assert.match(body, /withThumbRetry\(/, 'thumbSrc 批量回落时必须走 withThumbRetry')
  // @pin student-frontend/src/views/AlbumView.vue#*
  assert.doesNotMatch(body, /albumThumbUrl\(/, 'thumbSrc 里不该再直接调 albumThumbUrl（会绕过重试）')
})

test('重试定时器走 useDisposables（卸载后不许再有回调写状态）', () => {
  const code = src()
  const body = fnBody(code, 'onThumbError')
  // @pin student-frontend/src/views/AlbumView.vue#*
  assert.match(body, /thumbD\.timeout\(/, '重试定时器必须用 d.timeout 登记')
  // @pin student-frontend/src/views/AlbumView.vue#*
  assert.doesNotMatch(body, /(^|[^.\w])setTimeout\(/, 'onThumbError 里不许裸 setTimeout（卸载后回调仍会跑）')
  // @pin student-frontend/src/views/AlbumView.vue#*
  assert.match(code, /const thumbD = useDisposables\(\)/, '缺少 useDisposables() 登记表')
})


/* ================= D-015：真跑重试状态机，不只看源码里有没有那几个标识符 =================
 * 上面那些断言能证明「代码里有 THUMB_RETRY_MAX」，但证明不了「三次之后真的停」。
 * 这里把 onThumbError / withThumbRetry / thumbPhTitle / markThumbBroken / onThumbLoad
 * 从 SFC 里抽出来，用**假定时器**（记录排期、手动推进）真跑：
 *   · 每次失败排一次、延迟按 100/200/2400 梯度；
 *   · 同一轮连发多个 error 只排一次（否则 3 次上限一秒就用完）；
 *   · 推进后 URL 变成 &r=N（浏览器才会重发）；
 *   · 用尽后不再排期，文案变「生成微缩图失败」；
 *   · 成功回调把占位层撤掉。
 */

// 常量从源码读值（不写死 3 / [100,200,2400]：改梯度不该让测试误红）
function constOf(code, name) {
  const m = code.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]|\\d+)`))
  assert.ok(m, `源码里找不到常量 ${name}`)
  return JSON.parse(m[1])
}

function buildRetryEnv() {
  const code = src()
  const scheduled = []
  const state = {
    thumbRetry: { value: new Map() },
    thumbBroken: { value: new Set() },
    thumbRetryScheduled: new Map(),
  }
  const loaded = []
  const env = { scheduled, state, loaded }
  const decls = ['markThumbBroken', 'thumbPhTitle', 'onThumbLoad', 'withThumbRetry', 'onThumbError']
    .map((n) => extractFunctionDecl(code, n)).join('\n')
  const factory = new Function(
    'thumbRetry', 'thumbBroken', 'thumbRetryScheduled', 'thumbD',
    'THUMB_RETRY_MAX', 'THUMB_RETRY_DELAYS', 'THUMB_PLACEHOLDER',
    'albumThumbUrl', 'batchThumbUrl', 'markThumbLoaded',
    `${decls}
return { markThumbBroken, thumbPhTitle, onThumbLoad, withThumbRetry, onThumbError };`,
  )
  const api = factory(
    state.thumbRetry, state.thumbBroken, state.thumbRetryScheduled,
    // 假定时器：只记录，由用例决定何时「到点」
    { timeout: (fn, ms) => { scheduled.push({ fn, ms }); return { cancel() { scheduled.length = 0 } } } },
    constOf(code, 'THUMB_RETRY_MAX'), constOf(code, 'THUMB_RETRY_DELAYS'),
    'data:image/gif;base64,PLACEHOLDER',
    (id) => `/api/album/thumb/${id}`,
    () => null,
    (id) => loaded.push(id),
  )
  return Object.assign(env, api, {
    fire() { const t = scheduled.shift(); assert.ok(t, '没有待触发的重试'); t.fn() },
  })
}

test('[行为] 一次 404：立刻盖占位层、排一次 100ms 重试、URL 先不变', () => {
  const env = buildRetryEnv()
  env.onThumbError({ target: {} }, 42)
  assert.ok(env.state.thumbBroken.value.has(42), '失败要立刻盖住破图（否则 alt 文件名会露出来）')
  assert.equal(env.scheduled.length, 1, '失败要排一次重试')
  assert.equal(env.scheduled[0].ms, constOf(src(), 'THUMB_RETRY_DELAYS')[0], '第一次退避延迟必须是梯度首项')
  assert.equal(env.withThumbRetry(42), '/api/album/thumb/42', '重试计数还没加，URL 不该带 &r')
})

test('[行为] 三次失败按 100/200/2400 退避，用尽后停止排期并改文案', () => {
  const env = buildRetryEnv()
  const delays = constOf(src(), 'THUMB_RETRY_DELAYS')
  const max = constOf(src(), 'THUMB_RETRY_MAX')

  for (let i = 0; i < max; i += 1) {
    env.onThumbError({ target: {} }, 7)
    assert.equal(env.scheduled.length, 1, `第 ${i + 1} 次失败应排一次重试`)
    assert.equal(env.scheduled[0].ms, delays[Math.min(i, delays.length - 1)], `第 ${i + 1} 次退避延迟不对`)
    env.fire()
    assert.equal(env.withThumbRetry(7), `/api/album/thumb/7&r=${i + 1}`, '推进后 URL 必须带 &r=N（浏览器才重发）')
  }
  assert.equal(env.thumbPhTitle(7), '生成微缩图失败', '用尽前文案不该是「失败」')
  env.onThumbError({ target: {} }, 7)
  assert.equal(env.scheduled.length, 0, '用尽后不许再排期（否则无限重试）')
  assert.equal(env.thumbPhTitle(7), '生成微缩图失败')
})

test('[行为] 同一轮连发多个 error 只排一次（否则上限一秒就用完）', () => {
  const env = buildRetryEnv()
  env.onThumbError({ target: {} }, 8)
  env.onThumbError({ target: {} }, 8)
  env.onThumbError({ target: {} }, 8)
  assert.equal(env.scheduled.length, 1, '同一个 <img> 连发 error 不能排三次')
})

test('[行为] 成功后撤掉占位层', () => {
  const env = buildRetryEnv()
  env.onThumbError({ target: {} }, 9)
  assert.ok(env.state.thumbBroken.value.has(9))
  env.onThumbLoad(9)
  assert.equal(env.state.thumbBroken.value.has(9), false, '加载成功要把占位层撤掉')
  assert.deepEqual(env.loaded, [9], '单张接口的图要记进 loaded')
})

test('[行为] 相册封面（id 为 null）贴 data URI 兜底，不排重试', () => {
  const env = buildRetryEnv()
  const target = { src: '/old.png' }
  env.onThumbError({ target }, null)
  // @pin student-frontend/src/views/AlbumView.vue#*
  assert.match(target.src, /^data:/, '封面没有占位层，只能退回 data URI')
  assert.equal(env.scheduled.length, 0, '封面不参与按图重试')
})

test('变异反证：删掉「重试用尽」守卫后，停止排期判据必须失败', () => {
  const code = src()
  const mutated = code.replace('  if (n >= THUMB_RETRY_MAX) return // 用尽：占位层显示「生成微缩图失败」\n', '')
  assert.notEqual(mutated, code, '变异没匹配到用尽守卫')
  const max = constOf(code, 'THUMB_RETRY_MAX')
  const saved = src
  // 用变异源码重建一次环境（把 src 临时指向变异文本的等价物：直接内联构造）
  const scheduled = []
  const state = { thumbRetry: { value: new Map([[5, max]]) }, thumbBroken: { value: new Set() }, thumbRetryScheduled: new Map([[5, max]]) }  // 与计数对齐：否则会被「本轮已排期」那道守卫挡掉
  const decls = ['markThumbBroken', 'onThumbError'].map((n) => extractFunctionDecl(mutated, n)).join('\n')
  const factory = new Function(
    'thumbRetry', 'thumbBroken', 'thumbRetryScheduled', 'thumbD',
    'THUMB_RETRY_MAX', 'THUMB_RETRY_DELAYS', 'THUMB_PLACEHOLDER', 'albumThumbUrl', 'batchThumbUrl', 'markThumbLoaded',
    `${decls}
return { onThumbError };`,
  )
  const api = factory(state.thumbRetry, state.thumbBroken, state.thumbRetryScheduled,
    { timeout: (fn, ms) => scheduled.push({ fn, ms }) },
    max, constOf(code, 'THUMB_RETRY_DELAYS'), 'data:,', (id) => `/t/${id}`, () => null, () => {})
  void saved
  api.onThumbError({ target: {} }, 5)
  assert.equal(scheduled.length, 1, '去掉用尽守卫后，已达上限仍会继续排期 —— 这正是要拦的无限重试')
})
