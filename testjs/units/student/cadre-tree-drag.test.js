// =========================================================================
// cadre-tree-drag.test.js —— 班干部职务树指针拖拽的让位与落位
//
// 判据分三层：
//   ① 纯函数真跑（pitch / 插入位 / 块级铺开 / 落点解析 / payload 换算）；
//   ② 变异反证：把关键算法改坏，断言必须变红（否则判据是假绿）；
//   ③ 组件接线静态钉：手柄走指针拖拽、块标记在位、落点仍走 handleMove。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadBundledEsm, read } = require('#testjs/units/_mechanism.cjs')

const DRAG = 'student-frontend/src/composables/useCadreTreeDrag.js'
const LIST = 'student-frontend/src/components/CadreTreeList.vue'
const MANAGE = 'student-frontend/src/components/CadreManage.vue'

async function dragMod(transform = null) {
  return loadBundledEsm(DRAG, transform)
}

// 三个同级职务块：A 带一棵子树（块高 120），B/C 只有行（块高 40）
const ITEMS = () => [
  { id: 1, top: 100, bottom: 220, rowTop: 100, rowBottom: 132, pitch: 120, h: 120, left: 0, width: 600 },
  { id: 2, top: 220, bottom: 260, rowTop: 220, rowBottom: 252, pitch: 40, h: 40, left: 0, width: 600 },
  { id: 3, top: 260, bottom: 300, rowTop: 260, rowBottom: 292, pitch: 40, h: 40, left: 0, width: 600 },
]
const ROWS = () => [
  { id: 1, type: 'cadre', group: 'croot', top: 100, bottom: 132, left: 0, right: 600, own: true },
  { id: 2, type: 'cadre', group: 'croot', top: 220, bottom: 252, left: 0, right: 600, own: false },
  { id: 3, type: 'cadre', group: 'croot', top: 260, bottom: 292, left: 0, right: 600, own: false },
  { id: 9, type: 'cadre', group: 'c2', top: 400, bottom: 432, left: 24, right: 600, own: false },
  { id: 91, type: 'member', group: 'm9', ownerId: 9, top: 436, bottom: 468, left: 48, right: 600, own: false },
]
function geomCadre(from = 0) {
  return { type: 'cadre', from, group: 'croot', ownerId: null, items: ITEMS(), rows: ROWS(), zones: [] }
}

test('[行为] measurePitch 用相邻块 top 差（含行间距），末块用中位间距补齐', async () => {
  const { measurePitch } = await dragMod()
  // 块高不同：A=120（带子树）、B=40
  const p = measurePitch([{ top: 0, bottom: 120 }, { top: 126, bottom: 166 }])
  assert.equal(p[0], 126, 'pitch 必须是下一个块的 top 差，不是自身高度')
  assert.equal(p[1], 46, '末块 = 自身高 + 中位间距（40 + 6）')
  // 行高相等时 pitch = 行高 + 间距
  const q = measurePitch([{ top: 0, bottom: 32 }, { top: 38, bottom: 70 }, { top: 76, bottom: 108 }])
  assert.deepEqual(q, [38, 38, 38])
})

test('[行为] layoutBlockTops 按各块自身 pitch 连续铺开，高块不压到矮槽', async () => {
  const { layoutBlockTops } = await dragMod()
  const items = ITEMS()
  // A（高 120）往下挪一位：B 顶到 A 的位置，A 落在 B 原来的顶 + 一行高
  const t1 = layoutBlockTops(items, 0, 1)
  assert.equal(t1[1], 100, 'B 让到块顶')
  assert.equal(t1[0], 140, 'A 落到 B 让出的槽（块顶 + B 的 pitch），不能压在 B 身上')
  assert.equal(t1[2], 260, '块外不动')
  // C（矮块）往上挪到块顶
  const t2 = layoutBlockTops(items, 2, 0)
  assert.equal(t2[2], 100)
  assert.equal(t2[0], 140)
  assert.equal(t2[1], 260)
  // 原地不重排
  assert.deepEqual(layoutBlockTops(items, 1, 1), [100, 220, 260])
})

test('[行为] insertIndexAt 中线切换 + 交界滞回死区', async () => {
  const { insertIndexAt } = await dragMod()
  const items = ITEMS()
  assert.equal(insertIndexAt(items, 90), 0, '第一行上半 → 插到最前')
  assert.equal(insertIndexAt(items, 130), 1, '第一行下半 → 插到它之后')
  assert.equal(insertIndexAt(items, 300), 3, '最后一行之下 → 末尾')
  // 死区：已经在 p=0 时要越过「中线 + 5px」才切走，否则指针停在交界处会来回翻
  assert.equal(insertIndexAt(items, 118, 0), 0, '停在中线附近仍保持 p=0')
  assert.equal(insertIndexAt(items, 124, 0), 1, '越过死区才切换')
  assert.equal(insertIndexAt(items, 118, 1), 1, '反向：已经在 p=1 时同样保持')
})

test('[行为] planCadreTarget：重排 / 跨级 / 子容器 / 自己的子树都不是落点', async () => {
  const { planCadreTarget } = await dragMod()
  const g = geomCadre(0)
  // 同组行下半 → 重排到它之后（最终下标 1）
  assert.deepEqual(planCadreTarget(g, { x: 100, y: 245 }), { mode: 'reorder', p: 2, to: 1 })
  // 同组行上半 → 插到它之前
  assert.equal(planCadreTarget(g, { x: 100, y: 262 }).to, 1)
  // 别的组（下级职务）的行 → 换父级前后
  assert.deepEqual(planCadreTarget(g, { x: 100, y: 405 }), { mode: 'node', nodeId: 9, position: 'before' })
  // 子容器里 → 成为它的下级（行优先，行不命中才看框）
  g.zones = [{ id: 3, top: 300, bottom: 340, left: 24, right: 600, depth: 1, own: false }]
  assert.deepEqual(planCadreTarget(g, { x: 100, y: 320 }), { mode: 'child', zoneId: 3 })
  // 自己那一支的行（own）必须跳过：否则拖自己会判成「插到自己下级后面」
  // （跳过 → 落回同组重排，最终下标还是 0，等于没动）
  assert.equal(planCadreTarget(g, { x: 100, y: 120 }).mode, 'reorder')
  // 框在横向范围外 → 不算子容器
  assert.deepEqual(planCadreTarget(g, { x: 900, y: 320 }), { mode: 'empty' })
})

test('[行为] planCadreTarget：成员拖拽 → 同组重排 / 归入别的职务 / 别的职务的成员行', async () => {
  const { planCadreTarget } = await dragMod()
  const g = {
    type: 'member',
    from: 0,
    group: 'm5',
    ownerId: 5,
    items: [
      { id: 11, top: 500, bottom: 532, rowTop: 500, rowBottom: 532, pitch: 36, h: 32 },
      { id: 12, top: 536, bottom: 568, rowTop: 536, rowBottom: 568, pitch: 36, h: 32 },
    ],
    rows: [
      { id: 11, type: 'member', group: 'm5', ownerId: 5, top: 500, bottom: 532, own: true },
      { id: 12, type: 'member', group: 'm5', ownerId: 5, top: 536, bottom: 568, own: false },
      { id: 9, type: 'cadre', group: 'croot', top: 400, bottom: 432, own: false },
      { id: 91, type: 'member', group: 'm9', ownerId: 9, top: 436, bottom: 468, own: false },
    ],
    zones: [],
  }
  // 同组下一位的下半 → 插到它之后（最终下标 1）
  assert.equal(planCadreTarget(g, { x: 100, y: 560 }).to, 1)
  // 拖到职务行 → 追加到该职务
  assert.deepEqual(planCadreTarget(g, { x: 100, y: 405 }), { mode: 'append', nodeId: 9 })
  // 拖到别的职务的成员行 → 插到那一位之前
  assert.deepEqual(planCadreTarget(g, { x: 100, y: 450 }), { mode: 'member', nodeId: 9, memberId: 91 })
})

test('[行为] targetPayload 把重排换算成「插到兄弟之前 / 末尾之后」，后端接口不用改', async () => {
  const { targetPayload } = await dragMod()
  const g = geomCadre(0)
  // A 往下一位 → 插到 C 之前（moveCadre 按 target 反推下标，得到的就是 1）
  assert.deepEqual(targetPayload(g, { mode: 'reorder', p: 2, to: 1 }),
    { kind: 'node', nodeId: 3, position: 'before' })
  // A 挪到最后 → 排在 C 之后
  assert.deepEqual(targetPayload(g, { mode: 'reorder', p: 3, to: 2 }),
    { kind: 'node', nodeId: 3, position: 'after' })
  // 成员追加到末尾：成员接口没有 after，用 memberId=null 表达
  const gm = { type: 'member', from: 0, ownerId: 5, items: [{ id: 11 }, { id: 12 }] }
  assert.deepEqual(targetPayload(gm, { mode: 'reorder', p: 2, to: 1 }),
    { kind: 'member', nodeId: 5, memberId: null })
  assert.deepEqual(targetPayload(gm, { mode: 'reorder', p: 1, to: 0 }),
    { kind: 'member', nodeId: 5, memberId: 12 })
  // 其余落点原样透传（与原生 drop 的 payload 一一对应）
  assert.deepEqual(targetPayload(g, { mode: 'child', zoneId: 7 }), { kind: 'child', nodeId: 7 })
  assert.deepEqual(targetPayload(g, { mode: 'empty' }), { kind: 'empty' })
  assert.equal(targetPayload(g, null), null)
})

test('[行为] 变异反证：pitch 用自身高 / 铺开用固定行高 / 不跳过自己子树，必须红', async () => {
  const base = await dragMod()
  // 变异 1：pitch 退回「自身高」（老实现的错法）
  const m1 = await dragMod((src) => {
    const out = src.replace('out[i] = pitch > 0 ? pitch : h', 'out[i] = h')
    if (out === src) throw new Error('变异未匹配：pitch')
    return out
  })
  assert.equal(base.measurePitch([{ top: 0, bottom: 120 }, { top: 126, bottom: 166 }])[0], 126)
  assert.equal(m1.measurePitch([{ top: 0, bottom: 120 }, { top: 126, bottom: 166 }])[0], 120,
    'pitch 改回自身高后必须变化，否则判据假绿')

  // 变异 2：块级铺开退回「固定行高」
  const m2 = await dragMod((src) => {
    const out = src.replace('cursor += items[idx].pitch', 'cursor += items[0].h')
    if (out === src) throw new Error('变异未匹配：layout')
    return out
  })
  assert.equal(base.layoutBlockTops(ITEMS(), 0, 1)[0], 140)
  assert.notEqual(m2.layoutBlockTops(ITEMS(), 0, 1)[0], 140, '固定行高铺开必须算出不同的落点')

  // 变异 3：不再跳过自己子树的行
  const m3 = await dragMod((src) => {
    const out = src.replace('if (r.own) continue // 自己那一支（自己 + 下级）不能当落点', '')
    if (out === src) throw new Error('变异未匹配：own')
    return out
  })
  const g = geomCadre(0)
  // 被拖块自己的子树上有一行（下级职务）：落在它身上不能当落点
  g.rows.push({ id: 5, type: 'cadre', group: 'c1', top: 170, bottom: 200, left: 24, right: 600, own: true })
  assert.equal(base.planCadreTarget(g, { x: 100, y: 180 }).mode, 'reorder')
  assert.equal(m3.planCadreTarget(g, { x: 100, y: 180 }).mode, 'node', '放开 own 后必须能落到自己下级身上')
})

test('职务行 / 成员行带 data-cadre-item（块级让位与落位的平移单元）', () => {
  const list = read(LIST)
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(list, /<div :data-cadre-item="node\.id">/, '职务块（行 + 子容器）必须整体带 data-cadre-item')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(list, /:data-cadre-item="`m\$\{m\.id\}`"/, '成员行的平移单元就是它自己')
  // 落点高亮：拖动中直接挂/摘的类名必须有对应样式，否则加了个空类
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(list, /\.cadre-zone-hot\s*\{/, '子容器落点高亮类必须有样式')
})

test('拖拽接线：指针拖拽 + 几何命中 + FLIP 落位，不再回退到 elementFromPoint', () => {
  const drag = read(DRAG)
  const list = read(LIST)
  const manage = read(MANAGE)
  // 手柄仍走指针拖拽（原生 drag 会话不推进 transition）
  // @pin student-frontend/src/components/CadreTreeList.vue#onHandleDown
  assert.match(list, /@mousedown\.stop="onHandleDown\(\$event, 'cadre', node\.id\)"/)
  // @pin student-frontend/src/components/CadreTreeList.vue#onHandleDown
  assert.match(list, /treeDrag\.startDrag\(e, \{ type, id \}\)/)
  // 落点必须靠缓存几何算：按指针下的元素命中会在让位后读到别的行，判定来回翻
  // @pin student-frontend/src/composables/useCadreTreeDrag.js#applyMove
  assert.doesNotMatch(drag, /\.elementFromPoint\(/, '不得回退到按指针下的元素判落点')
  // @pin student-frontend/src/composables/useCadreTreeDrag.js#applyPlan
  assert.match(drag, /layoutBlockTops\(/, '让位必须按块级连续重排')
  // @pin student-frontend/src/composables/useCadreTreeDrag.js#flipInto
  assert.match(drag, /\.animate\(/, '落位必须有 FLIP 收尾')
  // @pin student-frontend/src/composables/useCadreTreeDrag.js#*
  assert.match(drag, /cubic-bezier\(0\.22, 0\.61, 0\.36, 1\)/, '曲线照抄智能排表')
  // 落点仍复用 handleMove → 后端/撤销链路一行不动
  // @pin student-frontend/src/components/CadreManage.vue#handleMove
  assert.match(manage, /useCadreTreeDrag\(/)
  // @pin student-frontend/src/components/CadreManage.vue#handleMove
  assert.match(manage, /provide\(/)
  // @pin student-frontend/src/components/CadreManage.vue#handleMove
  assert.match(manage, /onDrop:\s*\(payload\)\s*=>\s*handleMove\(payload\)/, '落点必须仍走 handleMove')
})
