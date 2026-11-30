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
