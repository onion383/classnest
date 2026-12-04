// =========================================================================
// ai-thinking-scroll-collapse.test.js —— AI 思考链的「跟滚 + 公用折叠动画」
//
// 两件事：
//   A. 限高小窗（思考 / 子助手轨迹）在流式输出时要跟着滚到最新一行，
//      但用户上滑后必须停手、滑回底部再恢复 —— 真跑 utils/scrollFollow.js 的判定；
//   B. 思考链「展开 / 收起」的每一处（整块出现、点标题、子助手轨迹、工具明细、
//      改动汇总）都走公共 anim-collapse 原语，且每个过渡都带 inner 层
//      （grid 0fr↔1fr 收不干净就是少了内层 min-height:0）。
//
// 变异反证放在 A：把「长高沿用意图」改成「按实时距离判定」，用例 2 立刻变红；
// 把跟随写成永远贴底，用例 3 变红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const FE = abs('student-frontend/src')
const read = (rel) => fs.readFileSync(path.join(FE, rel), 'utf8')
const MESSAGES = 'components/ai/AiChatMessages.vue'

let mod
test.before(async () => {
  mod = await import(pathToFileURL(path.join(FE, 'utils/scrollFollow.js')).href)
})

// 视口 160 高、内容 1000 高、视口停在顶部 → 距底 840
const AT_TOP = { scrollTop: 0, scrollHeight: 1000, clientHeight: 160 }
const AT_BOTTOM = { scrollTop: 840, scrollHeight: 1000, clientHeight: 160 }

test('[行为] 贴底判定：距底 0 / 16 算贴底，17 不算', () => {
  const eps = mod.FOLLOW_EPS
  assert.equal(eps, 16, '阈值改动要连着用例一起改，否则两边口径会悄悄分叉')
  assert.equal(mod.isNearBottom({ scrollTop: 100, scrollHeight: 300, clientHeight: 200 }), true)
  assert.equal(mod.isNearBottom({ scrollTop: 84, scrollHeight: 300, clientHeight: 200 }, eps), true)
  assert.equal(mod.isNearBottom({ scrollTop: 83, scrollHeight: 300, clientHeight: 200 }, eps), false)
  assert.equal(mod.isNearBottom(AT_BOTTOM), true)
  assert.equal(mod.isNearBottom(AT_TOP), false)
})

test('[行为] 用户没动、内容长高 → 仍跟随（不能拿长高后的实时距离判定）', () => {
  const stick = mod.resolveStick({ live: true, stick: true, metrics: AT_TOP, source: 'grow' })
  assert.equal(stick, true, '长高本身会把视口「推离」底部，按实时距离判就等于第一帧断跟随')
})

test('[行为] 用户上滑后继续长高 → 不跟随（不锁死贴底）', () => {
  const released = mod.resolveStick({ live: true, stick: true, metrics: AT_TOP, source: 'scroll' })
  assert.equal(released, false, '滚动事件里距底 840，必须判成「用户想翻上去」')
  assert.equal(mod.resolveStick({ live: true, stick: released, metrics: AT_TOP, source: 'grow' }), false,
    '上滑之后内容再长也不能把人拽回底部')
})

test('[行为] 滑回底部 → 自动恢复跟随', () => {
  assert.equal(mod.resolveStick({ live: true, stick: false, metrics: AT_BOTTOM, source: 'scroll' }), true)
})

test('[行为] 本轮已结束 / 历史会话 → 永不自动滚（打开停在开头）', () => {
  assert.equal(mod.resolveStick({ live: false, stick: true, metrics: AT_TOP, source: 'grow' }), false)
  assert.equal(mod.resolveStick({ live: false, stick: true, metrics: AT_BOTTOM, source: 'scroll' }), false)
})

test('[变异反证] 同一组尺寸，判据真的区分「滚动」与「长高」', () => {
  const grow = mod.resolveStick({ live: true, stick: true, metrics: AT_TOP, source: 'grow' })
  const scroll = mod.resolveStick({ live: true, stick: true, metrics: AT_TOP, source: 'scroll' })
  assert.notEqual(grow, scroll, '两者相等说明只看了位置、没看来源（要么误杀跟随，要么锁死贴底）')
})

test('[接线] 三处限高小窗都挂了 v-follow-scroll，且只在流式中跟随', () => {
  const src = read(MESSAGES)
  const uses = src.match(/v-follow-scroll="[^"]*"/g) || []
  assert.equal(uses.length, 3, '旧 reasoning blob / 主思考 / 子助手思考，一处不能漏：' + uses.join(' | '))
  for (const u of uses.slice(1)) {
    assert.match(u, /_live/, '历史消息不该自动滚：绑定值必须带上 _live')
    assert.match(u, /processDone/, '本轮结束后停止跟随')
  }
  assert.match(read('main.js'), /app\.directive\('followScroll', vFollowScroll\)/,
    '指令没注册，模板里的 v-follow-scroll 只是一个无效属性')
})

test('[接线] 隐藏滚动条的同时关掉滚动锚定，避免和指令抢 scrollTop', () => {
  assert.match(read(MESSAGES), /\.ai-inline-scroll\s*\{[\s\S]*overflow-anchor:\s*none/)
})

test('[接线] 思考链的每一处展开/收起都走公共 anim-collapse，且都带 inner 层', () => {
  const src = read(MESSAGES)
  const transitions = src.match(/<Transition name="anim-collapse"/g) || []
  const inners = src.match(/class="anim-collapse-inner"/g) || []
  // 整块出现 / 点标题展开 / 子助手轨迹 / 工具明细 / 改动汇总
  assert.ok(transitions.length >= 5, `折叠过渡只有 ${transitions.length} 处，少于预期 5 处`)
  assert.equal(inners.length, transitions.length, '0fr 收不干净就是少了 anim-collapse-inner')
  assert.match(src, /:appear="!!m\._live"/, '整块出现的动画只给流式中，否则打开历史会话会集体长出来')
})

// ---------------------------------------------------------------------------
// B. 过程块自动展开的闸门：回复末尾不能「展开又关闭」
//    后端每轮是先流完正文、再补发这一轮的「思考」步骤（ai.conversations.js: delta 先、step 后）。
//    若 step / commit_process 仍无条件 processOpen=true，正文刚收起的思考链会被重新顶开，
//    紧接着 done 又收起 —— 就是用户看到的「最后结束那里突然展开关闭一次」。
// ---------------------------------------------------------------------------
const CHAT = 'composables/ai/aiChat.js'
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

function autoOpen() {
  const src = read(CHAT)
  return new Function('m', extractFunctionInner(src, 'autoOpenProcess'))
}

test('[行为] 自动展开闸门：正文已开始 / 用户手动收起 → 不再弹开', () => {
  const open = autoOpen()
  const fresh = { processOpen: false }
  open(fresh)
  assert.equal(fresh.processOpen, true, '还没输出正文时，思考/工具事件要让人看见过程')

  const answered = { processOpen: false, _answerStarted: true }
  open(answered)
  assert.equal(answered.processOpen, false, '正文已经开始输出，收尾补发的思考步骤不能再把块弹开')

  const userClosed = { processOpen: false, _procUserClosed: true }
  open(userClosed)
  assert.equal(userClosed.processOpen, false, '用户手动收起后，后续每一步都弹回来等于跟用户对着干')

  const opened = { processOpen: true, _answerStarted: true, _procUserClosed: false }
  open(opened)
  assert.equal(opened.processOpen, true, '已经在展开态时调用必须是无操作（不能顺手关掉）')
})

test('[接线] 四个流式事件都用闸门开块；首个 delta 才收起并上锁', () => {
  const src = read(CHAT)
  const opens = src.match(/autoOpenProcess\(last\)/g) || []
  assert.equal(opens.length, 4, 'reasoning / step / sub_step / commit_process 四处都要过闸门')
  assert.doesNotMatch(src, /last\.processOpen = true/, '还有无条件展开的写法：回复末尾会闪「展开又关闭」')
  assert.match(src, /if \(!last\._answerStarted\) \{\s*last\._answerStarted = true\s*if \(!last\._procUserClosed\) last\.processOpen = false/,
    '正文开始只收起一次，且要给自动展开上锁（_answerStarted）')
  assert.match(read(MESSAGES), /function toggleProcess\(m\)[\s\S]*?_procUserClosed = !m\.processOpen/,
    '点标题栏要记下用户意图，供闸门判断')
})
