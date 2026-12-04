// V10-U02-01 已结案：变异反证抽真函数体注入假 api 回放；静态源码判据只作旁证。
// // 行为归属：tab 切换是否真不闪由 testjs/probe/ 的 Vapor 探针（GUI）覆盖；本文件钉 v-show 保活与 prefetch 的接线形态。
// =========================================================================
// cadre-tab-no-flicker.test.js —— 班干部 tab 反复切换不闪跳（保活）
//
// 症状：学生信息 ↔ 班干部管理 来回切时，班干部页每次都先闪「还没有任何职务」
// 空态、再被职务树替换；且选中/折叠/滚动状态丢失、/cadres + /students 重复拉取。
// 根因：原用 v-if，切走即卸载、切回即重新挂载（tree 重置为 []、loading=false →
//       模板空态条件 !loading && tree.length===0 命中，闪一下）。
//
// 修法：改用 v-show 保活（Vapor 下 KeepAlive 包 v-if 异步组件会编译崩溃，已实测），
// + 悬停标签 prefetch chunk（首次切换不等下载）。
//
// 判据（源码文本事实 + 变异反证）：
//   ① 班干部组件用 v-show="activeTab === 'cadres'"，不是 v-if；
//   ② 学生分支配对改成 v-show="activeTab !== 'cadres'"，且不再是 template v-else；
//   ③ CadreManage 仍是 defineAsyncComponent(loadCadreManage) 懒加载 + onTabHover prefetch；
//   ④ 变异反证：把 v-show 换回 v-if → 判据 ① 必须失败。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')

const PARENT = 'student-frontend/src/views/ClassroomView.vue'
const CHILD = 'student-frontend/src/components/CadreManage.vue'

test('班干部 tab 用 v-show 保活（不是 v-if）', () => {
  const src = read(PARENT)
  // @pin student-frontend/src/views/ClassroomView.vue#CadreManage
  assert.match(src, /<CadreManage\s+v-show="activeTab === 'cadres'"/,
    '班干部组件必须是 v-show（保活，切走不卸载）')
  // @pin student-frontend/src/views/ClassroomView.vue#CadreManage
  assert.doesNotMatch(src, /<CadreManage\s+v-if="activeTab === 'cadres'"/,
    '班干部组件不能退回 v-if（会重新挂载导致空态闪跳）')
})

test('学生分支配对改成 v-show，不再是 template v-else', () => {
  const src = read(PARENT)
  assert.match(src, /<div\s+v-show="activeTab !== 'cadres'">/,
    '学生分支必须是 v-show 容器')
  assert.doesNotMatch(src, /<template\s+v-else>/, '学生分支不能还是 v-else')
})

test('仍是异步懒加载 + hover 预取（保活不牺牲首次加载）', () => {
  const src = read(PARENT)
  // @pin student-frontend/src/views/ClassroomView.vue#loadCadreManage
  assert.match(src, /const loadCadreManage\s*=\s*\(\)\s*=>\s*import\(/, 'loader 必须是命名函数')
  // @pin student-frontend/src/views/ClassroomView.vue#loadCadreManage
  assert.match(src, /defineAsyncComponent\(loadCadreManage\)/, '仍是异步组件')
  // @pin student-frontend/src/views/ClassroomView.vue#onTabHover
  assert.match(src, /@hover="onTabHover"/, 'Tabs 必须挂 hover')
  // @pin student-frontend/src/views/ClassroomView.vue#loadCadreManage
  assert.match(src, /if \(value === 'cadres'\) prefetch\(loadCadreManage\)/, 'hover 必须预取 loader')
})

test('CadreManage 有 name（保活/调试标识）', () => {
  assert.match(read(CHILD), /defineOptions\(\{\s*name:\s*'CadreManage'\s*\}\)/
    || /defineOptions\(\{ name: 'CadreManage' \}\)/)
})

// loadTree 真跑：抽出产品函数，注入假 api / ref / 序号守卫，直接看 tree.value 的引用。
// 「内容没变就不换数组」正是防闪跳的行为本身；原来只数源码里的 JSON.stringify，
// 把比较改成永远为真照样绿。模板层 v-show/v-if 仍需 GUI 探针，保留静态旁证。
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
function loadTreeOf(src = read(CHILD), treeResult = []) {
  const calls = { errors: [], api: [] }
  const tree = { value: [] }
  const loading = { value: false }
  const stale = { value: false }
  let seq = 0
  const deps = {
    tree, loading,
    treeSeq: {
      begin: () => { seq += 1; return seq },
      isCurrent: (s) => s === seq && !stale.value,
    },
    api: async (opt) => { calls.api.push(opt); return { data: { tree: treeResult } } },
    error: (m) => calls.errors.push(m),
  }
  const run = new Function(...Object.keys(deps),
    `return async function loadTree() {\n${extractFunctionInner(src, 'loadTree')}\n};`)(...Object.values(deps))
  return { run, calls, tree, loading, stale }
}

test('[行为·保活] 职务树内容没变就不换引用，变了才换', async () => {
  const oldTree = [{ id: 1, name: '班长' }]
  const first = loadTreeOf(read(CHILD), oldTree)
  assert.equal(await first.run(), true, '首次加载要成功')
  assert.strictEqual(first.tree.value, oldTree, '首次加载落下新树')
  assert.equal(first.loading.value, false, '加载完必须翻转 loading')

  const sameCopy = JSON.parse(JSON.stringify(oldTree))
  const second = loadTreeOf(read(CHILD), sameCopy)
  second.tree.value = oldTree
  assert.equal(await second.run(), true)
  assert.strictEqual(second.tree.value, oldTree,
    '内容一样却换了数组引用 → 整棵递归树重画，就是用户看到的闪跳')

  const changed = [{ id: 1, name: '学习委员' }]
  const third = loadTreeOf(read(CHILD), changed)
  third.tree.value = oldTree
  assert.equal(await third.run(), true)
  assert.strictEqual(third.tree.value, changed, '内容真的变了必须替换')
})

test('[行为·保活] 过期响应不覆盖新树，也不碰 loading', async () => {
  const h = loadTreeOf(read(CHILD), [{ id: 2, name: '旧响应' }])
  const fresh = [{ id: 1, name: '新树' }]
  h.tree.value = fresh
  h.loading.value = true
  h.stale.value = true
  assert.equal(await h.run(), false, '过期响应必须自报未生效')
  assert.strictEqual(h.tree.value, fresh, '过期响应不能覆盖新树')
  assert.equal(h.loading.value, true, 'loading 由在途的新响应负责关，旧响应不许插手')
  assert.deepEqual(h.calls.errors, [], '过期响应静默丢弃，不弹错误')
})

test('[变异反证] 无脑替换 / 摘掉代次守卫后，行为判据必须红', async () => {
  const norm = read(CHILD).replace(/\r\n/g, '\n')
  const alwaysReplace = norm.replace(
    'if (JSON.stringify(next) !== JSON.stringify(tree.value)) tree.value = next', 'tree.value = next')
  const noGuard = norm.replace(
    '    if (!treeSeq.isCurrent(my)) return false\n    const next = res.data.tree || []',
    '    const next = res.data.tree || []')
  assert.notEqual(alwaysReplace, norm, '变异未匹配：内容比较写法变了')
  assert.notEqual(noGuard, norm, '变异未匹配：代次守卫写法变了')

  const oldTree = [{ id: 1, name: '班长' }]
  const a = loadTreeOf(alwaysReplace, JSON.parse(JSON.stringify(oldTree)))
  a.tree.value = oldTree
  await a.run()
  assert.notStrictEqual(a.tree.value, oldTree, '去掉比较后同内容也换引用 —— 判据必须抓到')

  const b = loadTreeOf(noGuard, [{ id: 2, name: '旧响应' }])
  const fresh = [{ id: 1, name: '新树' }]
  b.tree.value = fresh
  b.stale.value = true
  await b.run()
  assert.notStrictEqual(b.tree.value, fresh, '去掉代次守卫后旧响应覆盖新树 —— 判据必须抓到')
})

// ————————————————— 变异反证 —————————————————

test('变异反证：把 v-show 换回 v-if → 保活判据必须失败', () => {
  const original = read(PARENT)
  const broken = original.replace(
    /<CadreManage\s+v-show="activeTab === 'cadres'"/,
    `<CadreManage v-if="activeTab === 'cadres'"`
  )
  assert.notEqual(broken, original, '变异没生效')
  assert.throws(() => assert.match(broken, /<CadreManage\s+v-show="activeTab === 'cadres'"/))
})

// ————————————————— 树面板 / 学生表都固定 500px —————————————————
// 父级 ClassroomView 根无高度约束，CadreManage 的 h-full+flex-1 不生效 → 树随内容撑长。
// 修法（限位）：外层卡片 h-[500px] 固定高度 + shrink-0 + overflow-hidden；卡片内 flex 列，
// 提示条是固定头部、treeScrollRef 是下面 flex-1 min-h-0 overflow-y-auto 的独立滚动区。
// 学生管理表在 ClassroomView 传 :max-height="500" 覆盖 DynamicTable 默认 400，切 tab 高度一致。
function assertTreePanelFixed(src) {
  const at = src.indexOf('class="tree-scroll')
  assert.ok(at >= 0, '找不到树面板卡片 tree-scroll')
  const start = src.lastIndexOf('<div', at)
  const end = src.indexOf('>', at)
  const tag = src.slice(start, end + 1)
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(tag, /(?:^|\s)h-\[500px\]/, '树面板卡片必须设 h-[500px] 固定高度（与学生表一致）')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.doesNotMatch(tag, /max-h-\[/, '固定高度不能退回 max-h 上限')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.doesNotMatch(tag, /flex-1/, '固定高度卡片不能再挂 flex-1 被拉伸')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(tag, /shrink-0/, '固定高度必须 shrink-0，避免父级压缩')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(tag, /overflow-hidden/, '卡片必须 overflow-hidden，把滚动交给内层树区')
}

function assertFixedPx(src) {
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(src, /(?:^|\s)h-\[500px\]/, '树面板固定高度必须是 500px')
}

function assertStudentTableHeight(src) {
  const at = src.indexOf('<DynamicTable')
  assert.ok(at >= 0, '找不到学生管理表 DynamicTable')
  const end = src.indexOf('>', at)
  const tag = src.slice(at, end + 1)
  // @pin student-frontend/src/views/ClassroomView.vue#*
  assert.match(tag, /:max-height="500"/, '学生管理表必须传 :max-height="500"')
}

test('树面板与学生管理表都固定 500px、内部滚动', () => {
  assertTreePanelFixed(read(CHILD))
  assertFixedPx(read(CHILD))
  assertStudentTableHeight(read(PARENT))
})

test('变异反证：退回 max-h / 重新 flex-1 / 任一表改成别的高度，守卫必须红', () => {
  const src = read(CHILD)
  const asMax = src.replace('h-[500px]', 'max-h-[500px]')
  assert.notEqual(asMax, src, '变异未匹配：固定高度改 max-h')
  assert.throws(() => assertTreePanelFixed(asMax), undefined, '退回 max-h 后判据仍绿 = 假绿')
  const asFlex = src.replace('h-[500px] shrink-0 flex flex-col overflow-hidden', 'h-[500px] flex-1 flex flex-col overflow-hidden')
  assert.notEqual(asFlex, src, '变异未匹配：卡片 shrink-0 改 flex-1')
  assert.throws(() => assertTreePanelFixed(asFlex), undefined, '重新挂 flex-1 后判据仍绿 = 假绿')
  const asScroll = src.replace('flex flex-col overflow-hidden', 'flex flex-col overflow-y-auto')
  assert.notEqual(asScroll, src, '变异未匹配：卡片 overflow-hidden 改 overflow-y-auto')
  assert.throws(() => assertTreePanelFixed(asScroll), undefined, '卡片自己滚起来后判据仍绿 = 假绿')
  const asDefault = src.replace('h-[500px]', 'h-[400px]')
  assert.notEqual(asDefault, src, '变异未匹配：树面板 500px 改 400px')
  assert.throws(() => assertFixedPx(asDefault), undefined, '树面板改回 400px 后判据仍绿 = 假绿')
  const view = read(PARENT)
  const viewDefault = view.replace(':max-height="500"', ':max-height="400"')
  assert.notEqual(viewDefault, view, '变异未匹配：学生表 500px 改 400px')
  assert.throws(() => assertStudentTableHeight(viewDefault), undefined, '学生表改回默认 400px 后判据仍绿 = 假绿')
})

// ————————————————— 拖动提示限位 + 无白底 + 智能排表同款进场动画 —————————————————
// 原方案 sticky 吸顶要靠白底遮滚上来的节点，且 4px 位移小到看不见。改为限位：
// 提示条是卡片固定头部（和树滚动容器是兄弟节点），压根不在滚动流里 → 不随滚动移动、
// 也不用画白底，直接透出卡片毛玻璃；进场用智能排表同款 180ms 曲线从 -8px 滑入。
function assertTreeHintLimited(src) {
  const hint = src.indexOf('class="tree-hint ')
  assert.ok(hint >= 0, '找不到树拖动提示 tree-hint')
  const scroll = src.indexOf('ref="treeScrollRef"')
  assert.ok(scroll >= 0, '找不到树滚动容器 treeScrollRef')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.ok(hint < scroll, '提示条必须在滚动容器之前（是固定头部、不在滚动流里）')
  const hintTag = src.slice(src.lastIndexOf('<div', hint), src.indexOf('>', hint) + 1)
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(hintTag, /shrink-0/, '提示条必须 shrink-0，不被父级压缩')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.doesNotMatch(hintTag, /is-pinned|onTreeScroll/, '限位方案不应再有吸顶态/滚动监听')
  const scrollTag = src.slice(src.lastIndexOf('<div', scroll), src.indexOf('>', scroll) + 1)
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(scrollTag, /flex-1/, '树区必须 flex-1 吃掉卡片剩余高度')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(scrollTag, /min-h-0/, '树区必须 min-h-0，否则撑破卡片')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(scrollTag, /overflow-y-auto/, '树区必须自己滚动')

  const rule = src.match(/\.tree-hint\s*\{[^}]*\}/)
  assert.ok(rule, '找不到 .tree-hint 样式')
  // @pin student-frontend/src/components/CadreManage.vue#*
  assert.doesNotMatch(rule[0], /background(-color)?\s*:/, '提示条不能画底色，要透出卡片毛玻璃')
  // @pin student-frontend/src/components/CadreManage.vue#*
  assert.doesNotMatch(rule[0], /position:\s*sticky/, '限位方案不需要 sticky')
  // @pin student-frontend/src/components/CadreManage.vue#*
  assert.match(rule[0], /animation:\s*treeHintIn 180ms cubic-bezier\(0\.22, 0\.61, 0\.36, 1\) both/,
    '进场动画必须照抄智能排表的 180ms cubic-bezier(.22,.61,.36,1)')
  const kf = src.match(/@keyframes\s+treeHintIn\s*\{[^}]*\}/)
  assert.ok(kf, '找不到 treeHintIn 关键帧')
  // @pin student-frontend/src/components/CadreManage.vue#*
  assert.match(kf[0], /translateY\(-8px\)/, '进场要有 8px 可见位移，不能小到看不见')
}

test('提示条是固定头部（限位）、不随树滚动、无白底、进场用智能排表同款动画', () => {
  assertTreeHintLimited(read(CHILD))
})

test('变异反证：退回吸顶 / 补白底 / 改曲线 / 缩位移，守卫必须红', () => {
  const src = read(CHILD)
  const asSticky = src.replace('class="tree-hint shrink-0"', 'class="tree-hint sticky top-0"')
  assert.notEqual(asSticky, src, '变异未匹配：提示条退回 sticky')
  assert.throws(() => assertTreeHintLimited(asSticky), undefined, '退回吸顶后判据仍绿 = 假绿')
  const withBg = src.replace('  padding: 0 0 6px;', '  background: white;\n  padding: 0 0 6px;')
  assert.notEqual(withBg, src, '变异未匹配：补白底')
  assert.throws(() => assertTreeHintLimited(withBg), undefined, '补白底后判据仍绿 = 假绿')
  const noEase = src.replace('cubic-bezier(0.22, 0.61, 0.36, 1) both', 'ease both')
  assert.notEqual(noEase, src, '变异未匹配：进场曲线')
  assert.throws(() => assertTreeHintLimited(noEase), undefined, '换曲线后判据仍绿 = 假绿')
  const tiny = src.replace('translateY(-8px)', 'translateY(-1px)')
  assert.notEqual(tiny, src, '变异未匹配：位移')
  assert.throws(() => assertTreeHintLimited(tiny), undefined, '位移缩到看不见后判据仍绿 = 假绿')
})

// ————————————————— 树区滚动条：完整版（箭头 + 常显，不 compact） —————————————————
function assertTreeScrollbarFull(src) {
  const at = src.indexOf('<CustomScrollbar')
  assert.ok(at >= 0, '找不到树区滚动条 CustomScrollbar')
  const tag = src.slice(at, src.indexOf('>', at) + 1)
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.match(tag, /:target="treeScrollRef"/, '滚动条目标必须是树滚动容器')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.doesNotMatch(tag, /\bcompact\b/, '完整版不能是 compact 细滑块')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.doesNotMatch(tag, /auto-hide/, '完整版要常显，不能 auto-hide')
  // @pin student-frontend/src/components/CadreManage.vue#treeScrollRef
  assert.doesNotMatch(tag, /:arrows="false"/, '完整版要保留上下箭头')
}

test('树区滚动条是完整版（常显 + 箭头，非 compact）', () => {
  assertTreeScrollbarFull(read(CHILD))
})

test('变异反证：退回 compact / 关箭头 / 加 auto-hide，守卫必须红', () => {
  const src = read(CHILD)
  const asCompact = src.replace('<CustomScrollbar :target="treeScrollRef" />', '<CustomScrollbar :target="treeScrollRef" compact />')
  assert.notEqual(asCompact, src, '变异未匹配：退回 compact')
  assert.throws(() => assertTreeScrollbarFull(asCompact), undefined, '退回 compact 后判据仍绿 = 假绿')
  const noArrow = src.replace('<CustomScrollbar :target="treeScrollRef" />', '<CustomScrollbar :target="treeScrollRef" :arrows="false" />')
  assert.notEqual(noArrow, src, '变异未匹配：关箭头')
  assert.throws(() => assertTreeScrollbarFull(noArrow), undefined, '关箭头后判据仍绿 = 假绿')
  const asHide = src.replace('<CustomScrollbar :target="treeScrollRef" />', '<CustomScrollbar :target="treeScrollRef" auto-hide />')
  assert.notEqual(asHide, src, '变异未匹配：加 auto-hide')
  assert.throws(() => assertTreeScrollbarFull(asHide), undefined, '加 auto-hide 后判据仍绿 = 假绿')
})

// =========================================================================
// 展开/折叠动画：裁剪层与淡入淡出层必须分离
//
// 症状：职务树展开/收起来的瞬间「卡一下」，大幅展开时下面整棵树还会被推下去弹回来。
// 三个真因（实测：109 节点整树重排只要 0.1ms，所以不是布局慢）：
//   ① 最小高度 34px 挂在被赋 height:0 的那个元素上 → 永远收不到 0，
//      最后一条 34px 由 display:none 直接抹掉（收尾必然掉一下）；
//   ② 展开曲线 cubic-bezier(.34,1.3,.64,1) 带超调 → 高度越过真实高度再回来，
//      下面的行被整片推下去再弹回；
//   ③ 高度动画元素自己还带 opacity 过渡 → 每帧重新栅格化这块内容
//      （毛玻璃卡片里还要重算背景模糊），这才是「特别卡」的主因。
// 修法：外层 .collapse-box 只改 height + overflow:hidden；内层 .collapse-body
//       承担边框/内边距/最小高度与 opacity（内层高度全程不变，opacity 退化成纯合成）。
// =========================================================================
const LIST_FILE = 'student-frontend/src/components/CadreTreeList.vue'

function assertCollapseStructure(src) {
  // 用前缀匹配，别写死整串：给外层补 ml-6/mt-1 这类原子类时整串就变了
  const boxAt = src.indexOf('class="collapse-box')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(boxAt >= 0, '找不到折叠裁剪层 .collapse-box')
  const boxTag = src.slice(src.lastIndexOf('<div', boxAt), src.indexOf('>', boxAt) + 1)
  // @pin student-frontend/src/components/CadreTreeList.vue#onCollapseEnter
  assert.match(boxTag, /:data-child-zone="node\.id"/,
    'data-child-zone 必须挂在外层：折叠后外层 rect 为 0，拖拽落点才会自动失效')
  // @pin student-frontend/src/components/CadreTreeList.vue#onCollapseLeave
  assert.doesNotMatch(boxTag, /min-h-/,
    '裁剪层不能带最小高度，否则 height:0 被夹住、收尾会抹掉一条窄带')
  const bodyAt = src.indexOf('class="collapse-body')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(bodyAt >= 0, '找不到折叠内层 .collapse-body')
  const bodyTag = src.slice(bodyAt, src.indexOf('>', bodyAt) + 1)
  // @pin student-frontend/src/components/CadreTreeList.vue#onCollapseEnter
  assert.match(bodyTag, /min-h-\[34px\]/, '最小高度必须落在内层')
  const enter = src.match(/\.collapse-enter-active\s*\{[^}]*\}/)
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(enter, '找不到 .collapse-enter-active')
  // @pin student-frontend/src/components/CadreTreeList.vue#onCollapseEnter
  assert.doesNotMatch(enter[0], /opacity/,
    '高度动画层不能再叠 opacity（会导致每帧重栅格化整块内容）')
  // @pin student-frontend/src/components/CadreTreeList.vue#onCollapseEnter
  assert.doesNotMatch(src, /cubic-bezier\(0\.34,\s*1\.3/,
    '展开不许用回弹超调曲线（会把下方内容推下去再弹回来）')
  // @pin student-frontend/src/components/CadreTreeList.vue#onCollapseEnter
  assert.match(src, /\.collapse-enter-from\s*>\s*\.collapse-body/,
    '淡入淡出必须落在内层')
}

test('展开/折叠：裁剪层只改高度，最小高度与淡入淡出都在内层', () => {
  assertCollapseStructure(read(LIST_FILE))
})

test('变异反证：min-h 搬回外层 / 叠 opacity / 退回回弹曲线 / 淡入淡出挪回外层，必须红', () => {
  const src = read(LIST_FILE)
  const withMinH = src.replace('class="collapse-box', 'class="collapse-box min-h-[34px]')
  assert.notEqual(withMinH, src, '变异未匹配：min-h 搬回外层')
  assert.throws(() => assertCollapseStructure(withMinH), undefined, 'min-h 回外层后判据仍绿 = 假绿')

  const withOpacity = src.replace(
    'transition: height 180ms cubic-bezier(0.22, 0.61, 0.36, 1);',
    'transition: height 180ms cubic-bezier(0.22, 0.61, 0.36, 1), opacity 140ms ease;'
  )
  assert.notEqual(withOpacity, src, '变异未匹配：高度层又叠 opacity')
  assert.throws(() => assertCollapseStructure(withOpacity), undefined, '叠 opacity 后判据仍绿 = 假绿')

  const withBounce = src.replace(
    'height 180ms cubic-bezier(0.22, 0.61, 0.36, 1)',
    'height 0.2s cubic-bezier(0.34, 1.3, 0.64, 1)'
  )
  assert.notEqual(withBounce, src, '变异未匹配：退回回弹曲线')
  assert.throws(() => assertCollapseStructure(withBounce), undefined, '回弹曲线回来后判据仍绿 = 假绿')

  const flat = src.replace('.collapse-enter-from > .collapse-body', '.collapse-enter-from')
  assert.notEqual(flat, src, '变异未匹配：淡入淡出挪回外层')
  assert.throws(() => assertCollapseStructure(flat), undefined, '淡入淡出回外层后判据仍绿 = 假绿')
})
