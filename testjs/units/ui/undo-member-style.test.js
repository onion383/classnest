// =========================================================================
// undo-member-style.test.js —— 更改审查里批次展开的明细行按正式样式排版
//
// 用户反馈：批次「一次改动（5 项）」展开后，里面的明细（宋雨泽等）字号小、
// 像附注，跟上面的正式撤销行不是一个待遇。要求：明细按正式样子，前面加缩进。
// 改法：明细 label text-xs→text-sm、padding-left 16px + 竖线、按钮 11px→12px。
//
// 判据：模板与 CSS 的关键取值都被钉住；变异反证改回小字号必红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const SRC = abs('student-frontend/src/views/SettingsView/SettingsView.vue')
const src = fs.readFileSync(SRC, 'utf8')

function ruleOf(selector) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const at = clean.indexOf(selector + ' {')
  assert.ok(at >= 0, `找不到 ${selector} 规则`)
  const open = clean.indexOf('{', at)
  const close = clean.indexOf('}', open)
  return clean.slice(open + 1, close)
}

function memberBlock(s = src) {
  const at = s.indexOf('<ul class="undo-members">')
  return s.slice(at, s.indexOf('</ul>', at))
}

test('明细行按正式行排版：时间 + 来源标签 + 内容 + 撤销这一条', () => {
  const member = memberBlock()
  assert.match(member, /fmtTs\(m\.ts\)/, '明细行带自己的时间')
  assert.match(member, /sourceLabel\(ent\.source\)\s*\}\}批量/, '来源标签加「批量」区分父行')
  assert.match(member, /class="text-sm truncate min-w-0 flex-1"/, '内容用 text-sm 且占满剩余空间')
  assert.ok(!member.includes('text-xs truncate'), '内容不能还是 text-xs')
  assert.match(member, /'撤销这一条'/, '按钮文案是「撤销这一条」')
})

test('父批次行按钮文案为「撤销全部」', () => {
  const data = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.data.js'), 'utf8')
  assert.match(data, /entry\.origin && entry\.count > 1\) return '撤销全部'/, '批次行退全部')
})

test('明细行有缩进 + 竖线，视觉上属于上一步但按正式行排版', () => {
  const rule = ruleOf('.undo-member')
  assert.match(rule, /padding:\s*4px 0 4px 16px/, '左侧缩进 16px')
  assert.match(rule, /border-left:\s*2px solid/, '竖线引导归属')
  assert.match(rule, /align-items:\s*center/, '与正式行一样垂直居中')
})

test('明细按钮字号 12px（与正式行按钮 text-xs 同档）', () => {
  assert.match(ruleOf('.undo-only'), /font-size:\s*12px/)
})

test('收起/展开有过渡动画（grid 0fr→1fr，自适应高度）', () => {
  assert.match(src, /<Transition name="undo-expand"[^>]*>/, '明细区包在 Transition 里')
  assert.match(ruleOf('.undo-expand-wrap'), /grid-template-rows:\s*1fr/, 'wrap 用 grid 行')
  assert.match(ruleOf('.undo-expand-wrap'), /transition:\s*grid-template-rows/, '行高有过渡')
  assert.match(ruleOf('.undo-expand-wrap'), /grid-template-rows 0\.12s ease,\s*opacity 0\.12s ease/, '动画走快档 0.12s')
  assert.match(src, /\.undo-expand-enter-from,\s*\.undo-expand-leave-to\s*\{[^}]*grid-template-rows:\s*0fr/, '进入/离开起点收起')
  assert.match(ruleOf('.undo-expand-wrap > :deep(.undo-expand-inner)'), /overflow:\s*hidden/, '内层裁剪才能收到 0')
})

test('展开明细限高 + 内部滚动：再多条也留在面板可见范围内', () => {
  assert.match(src, /class="undo-expand-inner"/, '明细外包一层裁剪容器')
  const rule = ruleOf('.undo-members')
  assert.match(rule, /max-height:\s*12rem/, '明细限高，不撑出面板')
  assert.match(rule, /overflow-y:\s*auto/, '超出时明细自己滚动')
  assert.match(rule, /overscroll-behavior:\s*contain/, '明细滚到底不带动外层')
})

test('展开后把批次头部滚到容器顶：data-undo-key + after-enter + 定位接线', () => {
  assert.match(src, /:data-undo-key="ent\.key"/, '批次行带定位锚点')
  assert.match(src, /<Transition name="undo-expand" @after-enter="scrollUndoRowToTop\(ent\.key\)">/, '展开动画结束后才滚（等高度就位）')
  assert.match(src, /function toggleUndoExpand\(key\)/, '展开入口存在')
  assert.match(src, /undoExpanded\[key\] = !undoExpanded\[key\]/, '入口只切状态')
  assert.match(src, /function scrollUndoRowToTop\(key\)/, '滚动逻辑独立成函数（由 after-enter 触发，收起不触发）')
  assert.match(src, /box\.querySelector\(`\[data-undo-key="\$\{CSS\.escape\(key\)\}"\]`\)/, '按锚点定位目标行')
  assert.match(src, /undoRowScrollTarget\(box, row\)/, '用纯函数算目标位置')
  assert.match(src, /box\.scrollTop = top/, '瞬时定位（smooth 会和展开动画抢布局卡住）')
  assert.ok(!/behavior:\s*'smooth'/.test(src), '不能再回到 smooth')
  // 只钉滚动函数体：整文件别处（设置搜索动画）有合法的 nextTick，不能一刀切。
  // 这个函数由 after-enter 触发，此刻高度已就位，用 nextTick 反而拿不到最终 scrollHeight。
  const scrollBody = extractFunctionInner(src, 'scrollUndoRowToTop')
  assert.ok(!/nextTick/.test(scrollBody), '滚动函数里不能用 nextTick：那时展开动画刚起步、scrollHeight 还没就位')
})

test('undoRowScrollTarget 真跑：下方算正偏移、上方钳 0、空间够不滚、无 row 返回 null', () => {
  const dataSrc = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.data.js'), 'utf8')
  const fn = new Function(`return function undoRowScrollTarget(box, row, margin = 6) {\n${extractFunctionInner(dataSrc, 'undoRowScrollTarget')}\n}`)()
  // box: 视口 [top, bottom]，当前 scrollTop；row: [top, bottom]
  const boxAt = (top, bottom, scrollTop) => ({ getBoundingClientRect: () => ({ top, bottom }), scrollTop })
  const rowAt = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom }) })

  // 行在视口下方（row.bottom 超出 box.bottom=400）→ 目标 = 50 + (340-100) - 6 = 284
  assert.equal(fn(boxAt(100, 400, 50), rowAt(340, 520)), 284)
  // 自定义留白 margin=10 → 280
  assert.equal(fn(boxAt(100, 400, 50), rowAt(340, 520), 10), 280)
  // 空间够：整批已完整落在 [100,400] 内 → null 不滚
  assert.equal(fn(boxAt(100, 400, 50), rowAt(150, 380)), null, '整批可见就不滚')
  // 行在容器上方：20 + (50-100) - 6 = -36 → 钳 0
  assert.equal(fn(boxAt(100, 400, 20), rowAt(50, 90)), 0)
  assert.equal(fn(boxAt(100, 400, 30), null), null, '没定位到行就不滚')
  assert.equal(fn(null, rowAt(100, 200)), null, '没容器也不滚')
})

test('[变异反证] 去掉空间判定 / 钳 0 / scrollTop 偏移，纯函数必红', () => {
  const dataSrc = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.data.js'), 'utf8')
  const body = extractFunctionInner(dataSrc, 'undoRowScrollTarget')
  const mk = (b) => new Function(`return function(box, row, margin) {\n${b}\n}`)()
  const box = (top, bottom, scrollTop) => ({ getBoundingClientRect: () => ({ top, bottom }), scrollTop })
  const row = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom }) })

  // 变异 1：去掉「空间够不滚」的早退 → 整批可见时不再返回 null
  const noSpace = body.replace('if (rowRect.top >= boxRect.top && rowRect.bottom <= boxRect.bottom) return null', '')
  assert.notEqual(noSpace, body, '变异命中：去掉空间判定')
  assert.notEqual(mk(noSpace)(box(100, 400, 50), row(150, 380), 6), null, '变异后可见也滚')

  // 变异 2：去掉钳 0 → 返回负值
  const noClamp = body.replace('Math.max(0, box.scrollTop + (rowRect.top - boxRect.top) - margin)', 'box.scrollTop + (rowRect.top - boxRect.top) - margin')
  assert.notEqual(noClamp, body, '变异命中：去掉钳 0')
  assert.equal(mk(noClamp)(box(100, 400, 20), row(50, 90), 6), -36, '变异后真的返回负值')

  // 变异 3：丢掉当前 scrollTop
  const noScroll = body.replace('box.scrollTop + (rowRect.top - boxRect.top) - margin', '(rowRect.top - boxRect.top) - margin')
  assert.notEqual(noScroll, body, '变异命中：丢掉当前滚动位置')
  assert.equal(mk(noScroll)(box(100, 400, 50), row(340, 520), 6), 234, '变异后漏算已有滚动')
})

test('[变异反证] 去掉 after-enter 触发 / 去掉锚点，定位必红', () => {
  const noHook = src.replace('@after-enter="scrollUndoRowToTop(ent.key)"', '')
  assert.notEqual(noHook, src, '变异命中：去掉 after-enter 钩子')
  assert.ok(!/@after-enter="scrollUndoRowToTop\(ent\.key\)"/.test(noHook), '变异后钩子确实没了')
  const noAnchor = src.replace(':data-undo-key="ent.key"', '')
  assert.ok(!/:data-undo-key="ent\.key"/.test(noAnchor), '变异后锚点确实没了')
})

test('[变异反证] 明细内容改回 text-xs，判据必红', () => {
  // 只改明细行的那处（正式行也用 text-sm，别误改）
  const at = src.indexOf('<ul class="undo-members">')
  const memberEnd = src.indexOf('</ul>', at)
  const member = src.slice(at, memberEnd)
  const mutated = src.slice(0, at) + member.replace('text-sm truncate min-w-0 flex-1', 'text-xs truncate') + src.slice(memberEnd)
  assert.notEqual(mutated, src, '变异未命中')
  assert.ok(memberBlock(mutated).includes('text-xs truncate'), '变异后确实退回小字号')
})
