// =========================================================================
// useCadreTreeDrag.js —— 班干部职务树的指针拖拽排序（块级让位 + FLIP 落位）
//
// 为什么不用原生 HTML5 drag：Chromium 在原生 drag 会话期间不推进 CSS transition，
// 相邻行只能「瞬间跳过去」，做不出智能排表那种平滑让位（见 useRowSortDrag.js 同款结论）。
// 所以 ⠿ 手柄走 mousedown 指针拖拽：跟手虚影 + 相邻同级块 transform 让位 + 松手落位。
//
// 与表格那套（applyRowShift）不能直接复用的两个原因：
//   ① 树里「同级行」之间还夹着各自子容器/整棵子树，一行的高度 ≠ 它在流里占的高度。
//      用行高当位移，块越高错得越离谱（拖父级时下面的行会整片压到子树上）。
//      这里按**块**（职务行 + 它的子容器）算 pitch = 相邻块 top 差（含行间距），
//      再把块按新顺序从块顶依次铺开 —— 与 computeRowReorder 同构，只是单位换成块。
//   ② 落点不能再问 elementFromPoint：让位一发生，指针底下就换成了别的行，
//      判定跟着翻 → 行在原地抽搐（老版本的主症）。这里改成**按下时缓存几何、拖动中纯数值比较**，
//      与 GridView.resolveRowIndexAt 完全同一套思路。
//
// 落位为什么是「零跳动 + FLIP」：
//   让位预览给出的布局就是重排后的真实布局，所以松手后只要把位移清掉，
//   画面应该一动不动。数据是异步的（POST 后 loadTree 重绘），所以：
//   清位移要等重绘落地（await onDrop → nextTick）之后再一次性做，
//   再按「松手时的视觉位置 → 新位置」补一段 FLIP，兜住跨级/失败/高度变化这几种预览失真。
// =========================================================================
import { onBeforeUnmount, nextTick } from 'vue'
import { createEdgeAutoScroll } from './tableDragFx'
import { useDisposables } from '../utils/disposables.js'

const EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)'
// 让位时长与智能排表对齐；落位比让位略长一点，收尾更稳
const SHIFT_MS = 180
const DROP_MS = 220
// 插入位判定的滞回死区（px）：交界处上下微抖不切换
const DEAD = 5
const GROUP_ATTR = 'data-cadre-sort'   // 同级让位分组（职务 'c<父id>'、成员 'm<职务id>'）
const ITEM_ATTR = 'data-cadre-item'    // 需要整体平移的元素（职务块 = 行 + 子容器；成员 = 行自身）
const ZONE_ATTR = 'data-child-zone'    // 子容器：拖进去 = 成为它的下级
const DIM = 0.32                       // 被拿起那一块的透明度

// =========================================================================
// 纯函数区（可脱离 DOM 单测）
// =========================================================================

/**
 * 纯函数：块在流里占的高度 pitch。
 * 用「相邻块 top 差」而不是「自身高」——行与行之间的 margin 折叠后落在块外，
 * 只量自身高会让每次让位都少一格间距，越往下拖累积错位越多。
 * 末块没有下一块可参照，用自身高 + 其余块的中位间距补。
 * @param {Array<{top:number,bottom:number}>} rects 按 DOM 顺序
 * @returns {number[]} 与 rects 等长的 pitch
 */
export function measurePitch(rects) {
  const n = rects ? rects.length : 0
  const out = new Array(n).fill(0)
  if (!n) return out
  const gaps = []
  for (let i = 0; i < n - 1; i++) {
    const h = Math.round(rects[i].bottom - rects[i].top)
    const pitch = Math.round(rects[i + 1].top - rects[i].top)
    out[i] = pitch > 0 ? pitch : h
    const gap = out[i] - h
    // 间距异常（块高为 0 / 中间夹了别的东西）时不参与取中位，避免把 pitch 带偏
    if (gap >= 0 && gap <= 40) gaps.push(gap)
  }
  gaps.sort((a, b) => a - b)
  const gap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0
  const last = n - 1
  out[last] = Math.round(rects[last].bottom - rects[last].top) + gap
  return out
}

/**
 * 纯函数：指针纵坐标 → 插入位 p（0..n）。
 * 落在某行上半 → 插到它之前，下半 → 之后；交界处按 prevP 给 ±dead 死区，
 * 否则指针停在两行中线附近时 p 会逐帧翻，表现为「某行一直在纠结要不要让位」。
 */
export function insertIndexAt(items, y, prevP = -1, dead = DEAD) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (y < it.rowBottom) {
      const mid = (it.rowTop + it.rowBottom) / 2
      const edge = prevP === i ? mid + dead : (prevP === i + 1 ? mid - dead : mid)
      return y < edge ? i : i + 1
    }
  }
  return items.length
}

/**
 * 纯函数：块级「连续重排」——块按新顺序从块顶依次铺开，每块占自身 pitch。
 * 块总高不变、块内首尾相接，所以不会出现「高块挪进矮槽」的溢出/留空。
 * @returns {number[]} 每个下标的新 top（下标与 items 对齐）
 */
export function layoutBlockTops(items, from, to) {
  const n = items.length
  const tops = new Array(n)
  for (let i = 0; i < n; i++) tops[i] = items[i].top
  if (!n || from == null || to == null || from === to || from < 0 || from >= n) return tops
  const order = []
  for (let i = 0; i < n; i++) order.push(i)
  const [moved] = order.splice(from, 1)
  order.splice(Math.max(0, Math.min(to, n - 1)), 0, moved)
  let cursor = items[0].top
  for (const idx of order) {
    tops[idx] = cursor
    cursor += items[idx].pitch
  }
  return tops
}

function hitRow(rows, pt) {
  const list = rows || []
  for (let i = 0; i < list.length; i++) {
    const r = list[i]
    if (r.own) continue // 自己那一支（自己 + 下级）不能当落点
    if (pt.y >= r.top && pt.y <= r.bottom) return r
  }
  return null
}

function deepestZone(zones, pt) {
  let best = null
  for (const z of zones || []) {
    if (z.own) continue
    if (pt.x < z.left || pt.x > z.right) continue
    if (pt.y < z.top || pt.y > z.bottom) continue
    if (!best || z.depth > best.depth) best = z
  }
  return best
}

function beforeAfter(row, y, prev) {
  // 跨级落到别人的行上：上下半判前后，同样给死区（prev 为上一次同行的判定）
  if (prev && prev.mode === 'node' && prev.nodeId === row.id) return prev.position
  const mid = (row.top + row.bottom) / 2
  return y < mid ? 'before' : 'after'
}

function reorderPlan(geom, y, prev) {
  const items = geom.items
  const prevP = prev && prev.mode === 'reorder' ? prev.p : -1
  const p = insertIndexAt(items, y, prevP)
  const to = geom.from < p ? p - 1 : p
  return { mode: 'reorder', p, to: Math.max(0, Math.min(to, items.length - 1)) }
}

/**
 * 纯函数：指针落点 → 拖拽计划。
 *
 * 判定优先级（顺序即优先级，拖动中必须单调，否则界面会抽搐）：
 *   ① 某一行上 → 同组 = 重排；跨组职务 = 换父级前后；成员行 = 归入/插到该成员；
 *   ② 子容器（虚线框）里 → 成为它的下级；
 *   ③ 同组纵向范围（行与行之间的缝）→ 按最近兄弟重排；
 *   ④ 都不沾 → 空白（移到顶级末尾，与原有 onDropEmpty 一致）。
 *
 * @param {{type:'cadre'|'member', from:number, group:string, ownerId:number|null,
 *          items:Array, rows:Array, zones:Array}} geom
 * @param {{x:number,y:number}} pt
 * @param {object|null} prev 上一次的计划（插入位滞回要用）
 */
export function planCadreTarget(geom, pt, prev = null) {
  const items = geom.items || []
  if (!items.length) return { mode: 'empty' }
  const y = pt.y

  const row = hitRow(geom.rows, pt)
  if (row) {
    // 同类型 + 同组 → 同层重排
    if (row.type === geom.type && row.group === geom.group) return reorderPlan(geom, y, prev)
    if (geom.type === 'cadre') {
      if (row.type === 'cadre') {
        return { mode: 'node', nodeId: row.id, position: beforeAfter(row, y, prev) }
      }
      // 职务拖到「别人家的成员行」→ 归入该成员所属职务。
      // 老实现这里落到 empty（整棵跳到顶级末尾），是明显的误伤。
      return { mode: 'child', zoneId: row.ownerId }
    }
    // 成员拖到职务行 → 追加到该职务；拖到别处成员行 → 插到那一位之前
    if (row.type === 'cadre') return { mode: 'append', nodeId: row.id }
    return { mode: 'member', nodeId: row.ownerId, memberId: row.id }
  }

  const zone = deepestZone(geom.zones, pt)
  if (zone) return { mode: 'child', zoneId: zone.id }

  const first = items[0]
  const last = items[items.length - 1]
  if (y >= first.top - 12 && y <= last.bottom + 12) return reorderPlan(geom, y, prev)
  return { mode: 'empty' }
}

/**
 * 纯函数：拖拽计划 → 与后端 move 接口完全一致的 payload。
 * 重排要换算成「插到某个兄弟之前 / 末尾之后」——moveCadre 按 target.nodeId 反推下标，
 * 成员接口没有 after，只能靠 memberId = null 表达「追加到末尾」。
 */
export function targetPayload(geom, plan) {
  if (!plan) return null
  if (plan.mode === 'empty') return { kind: 'empty' }
  if (plan.mode === 'child') return { kind: 'child', nodeId: plan.zoneId }
  if (plan.mode === 'node') return { kind: 'node', nodeId: plan.nodeId, position: plan.position }
  if (plan.mode === 'member') return { kind: 'member', nodeId: plan.nodeId, memberId: plan.memberId }
  if (plan.mode === 'append') return { kind: 'append', nodeId: plan.nodeId }
  const items = geom.items || []
  const rest = items.filter((_, i) => i !== geom.from)
  const at = Math.max(0, Math.min(plan.to, rest.length))
  const before = rest[at] || null
  if (geom.type === 'member') {
    return { kind: 'member', nodeId: geom.ownerId, memberId: before ? before.id : null }
  }
  if (before) return { kind: 'node', nodeId: before.id, position: 'before' }
  const last = rest[rest.length - 1]
  if (!last) return null
  return { kind: 'node', nodeId: last.id, position: 'after' }
}

/** 计划的等价签名：字符串相同就不重画（每帧全量遍历是卡顿主因） */
function planSig(p) {
  if (!p) return ''
  return [p.mode, p.to, p.p, p.nodeId, p.zoneId, p.memberId, p.position].join('|')
}

// =========================================================================
// 组件侧
// =========================================================================

/**
 * @param {{ onDrop: (payload:object)=>Promise<any>|void, getScroller?: ()=>HTMLElement|null }} opts
 */
export function useCadreTreeDrag({ onDrop, getScroller = null }) {
  const d = useDisposables()

  let ghost = null         // 跟手虚影（cloned 行）
  let frame = null         // 落点高亮框（fixed 覆盖层）
  let grab = null
  let drag = null          // { type, id, group, ownerId, rowEl, blockEl }
  let geom = null          // 按下时缓存的几何（见 collectGeom）
  let plan = null          // 当前拖拽计划
  let lastEv = null
  let raf = 0
  let autoScroll = null
  let cancelMove = null
  let cancelUp = null
  let lastScrollTop = 0
  let busy = false         // 落位提交中：拒绝新的拖拽
  let hotZone = null       // 当前高亮的子容器元素
  let picked = false       // 是否已越过启动阈值（单纯点一下 ⠿ 不该把行压暗/抬起）
  let startPoint = null

  // ---------- 样式写入（带备忘录，同值不写） ----------
  function paint(el, dy, dim) {
    if (!el) return
    if (!el.__cdT) {
      el.__cdT = 1
      el.style.transition = `transform ${SHIFT_MS}ms ${EASE}, opacity ${SHIFT_MS}ms ease`
    }
    const y = Math.round(dy)
    if (el.__cdY !== y) {
      el.__cdY = y
      el.style.transform = y ? `translateY(${y}px)` : ''
    }
    const op = dim ? String(DIM) : ''
    if (el.__cdO !== op) {
      el.__cdO = op
      el.style.opacity = op
    }
  }

  function forget(el) {
    if (!el) return
    el.__cdT = 0
    el.__cdY = 0
    el.__cdO = ''
  }

  /**
   * 清掉让位与压暗。
   * instant=true：先关过渡、清位移、强制提交，再放开过渡——用于「数据已落地、位置本来就对」
   * 的收尾，不能让它滑一遍。instant=false：带过渡滑回原位，用于取消/原地松手。
   */
  function clearFx(instant) {
    if (!geom) return
    const els = geom.items.map((it) => it.el).filter(Boolean)
    if (!els.length) { geom = null; return }
    if (!instant) {
      for (const el of els) {
        paint(el, 0, false)
        // 滑回原位后把 inline 过渡收回，交回样式层（不收回的话下次拖拽会拿到旧过渡）
        d.timeout(() => {
          if (!el.isConnected) return
          el.style.transition = ''
          forget(el)
        }, SHIFT_MS + 60)
      }
      geom = null
      return
    }
    for (const el of els) {
      el.style.transition = 'none'
      el.style.transform = ''
      el.style.opacity = ''
      forget(el)
    }
    void els[0].offsetHeight // 提交「无过渡」状态，否则恢复过渡后浏览器补一次动画
    for (const el of els) el.style.transition = ''
    geom = null
  }

  // ---------- 落点框 ----------
  function ensureFrame() {
    if (frame) return frame
    const el = document.createElement('div')
    el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;pointer-events:none;display:none;'
      + 'box-sizing:border-box;border-radius:6px;will-change:transform;'
    document.body.appendChild(el)
    frame = el
    return el
  }

  function drawFrame(rect, dashed) {
    const el = ensureFrame()
    if (!rect || rect.width <= 0 || rect.height <= 0) { el.style.display = 'none'; return }
    el.style.display = 'block'
    el.style.transform = `translate(${Math.round(rect.left)}px, ${Math.round(rect.top)}px)`
    el.style.width = Math.round(rect.width) + 'px'
    el.style.height = Math.round(rect.height) + 'px'
    el.style.border = `2px ${dashed ? 'dashed' : 'solid'} var(--color-info, #3b82f6)`
    el.style.background = dashed ? 'color-mix(in srgb, var(--color-info, #3b82f6) 10%, transparent)' : 'transparent'
  }

  function hideFrame() {
    if (frame) frame.style.display = 'none'
  }

  function setHotZone(id) {
    let el = null
    if (id != null) {
      const sc = getScroller && getScroller()
      const base = sc || document
      el = base.querySelector(`[${ZONE_ATTR}="${id}"]`)
    }
    if (hotZone && hotZone !== el) hotZone.classList.remove('cadre-zone-hot')
    if (el && el !== hotZone) el.classList.add('cadre-zone-hot')
    hotZone = el
  }

  // ---------- 几何缓存 ----------
  function collectGeom() {
    const sc = getScroller && getScroller()
    const base = sc || document

    // 同组兄弟（DOM 顺序 = 数据顺序）；块 = 行 + 它的子容器
    const items = []
    for (const el of base.querySelectorAll(`[${GROUP_ATTR}="${drag.group}"]`)) {
      const block = el.closest(`[${ITEM_ATTR}]`) || el
      const rb = el.getBoundingClientRect()
      const bb = block.getBoundingClientRect()
      items.push({
        id: Number(el.dataset.rowId != null ? el.dataset.rowId : el.dataset.memberId),
        el: block,
        top: bb.top,
        bottom: bb.bottom,
        h: bb.height,
        rowTop: rb.top,
        rowBottom: rb.bottom,
        left: bb.left,
        width: bb.width,
        pitch: 0,
      })
    }
    const pitches = measurePitch(items)
    for (let i = 0; i < items.length; i++) items[i].pitch = pitches[i]
    const from = items.findIndex((it) => it.el === drag.blockEl)

    // 全树的行（职务行 + 成员行）：落点候选
    const rows = []
    for (const el of base.querySelectorAll(`[${GROUP_ATTR}]`)) {
      const isMember = el.dataset.memberId != null
      const r = el.getBoundingClientRect()
      if (!r.height) continue
      rows.push({
        id: Number(isMember ? el.dataset.memberId : el.dataset.rowId),
        type: isMember ? 'member' : 'cadre',
        group: el.getAttribute(GROUP_ATTR) || '',
        ownerId: isMember ? Number(el.dataset.memberOwner) : null,
        // 自己这一支（自身行 + 下级所有行）不是合法落点：拖进去等于没动或成环
        own: !!(drag.blockEl && drag.blockEl.contains(el)),
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
      })
    }
    rows.sort((a, b) => a.top - b.top)

    // 全树的子容器：拖进去 = 成为它的下级
    const zones = []
    for (const el of base.querySelectorAll(`[${ZONE_ATTR}]`)) {
      const r = el.getBoundingClientRect()
      if (!r.height) continue
      let depth = 0
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (p.hasAttribute && p.hasAttribute(ZONE_ATTR)) depth++
      }
      zones.push({
        id: Number(el.dataset.childZone),
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        depth,
        // 自己所在的那一支（自身 + 祖先 + 子树）都不是合法落点：拖进去等于没动或成环
        own: drag.blockEl
          ? (el === drag.blockEl || el.contains(drag.blockEl) || drag.blockEl.contains(el))
          : false,
      })
    }

    geom = {
      type: drag.type,
      from,
      group: drag.group,
      ownerId: drag.ownerId,
      items,
      rows,
      zones,
    }
    lastScrollTop = sc ? sc.scrollTop : 0
  }

  /**
   * 滚动补偿：只把缓存整体平移，**绝不重新测量**。
   * 拖动中让位块带着 transform，重新测量量到的是视觉位置，缓存一被污染后面每格都算错。
   */
  function syncScroll() {
    const sc = getScroller && getScroller()
    if (!sc || !geom) return
    const dy = sc.scrollTop - lastScrollTop
    if (!dy) return
    lastScrollTop = sc.scrollTop
    for (const it of geom.items) {
      it.top -= dy; it.bottom -= dy; it.rowTop -= dy; it.rowBottom -= dy
    }
    for (const r of geom.rows) { r.top -= dy; r.bottom -= dy }
    for (const z of geom.zones) { z.top -= dy; z.bottom -= dy }
  }

  // ---------- 应用计划 ----------
  function applyPlan() {
    if (!geom) return
    const { items, from } = geom
    const reorder = plan && plan.mode === 'reorder'
    const tops = reorder ? layoutBlockTops(items, from, plan.to) : null
    let slot = null
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const dy = tops ? tops[i] - it.top : 0
      paint(it.el, dy, i === from)
      if (i === from && tops) slot = { left: it.left, top: tops[i], width: it.width, height: it.h }
    }
    if (reorder) {
      setHotZone(null)
      drawFrame(slot, false)
      return
    }
    if (plan && plan.mode === 'child') {
      const z = geom.zones.find((it) => it.id === plan.zoneId)
      setHotZone(plan.zoneId)
      drawFrame(z ? { left: z.left, top: z.top, width: z.right - z.left, height: z.bottom - z.top } : null, false)
      return
    }
    setHotZone(null)
    const row = plan && plan.nodeId != null
      ? geom.rows.find((r) => r.type === 'cadre' && r.id === plan.nodeId)
      : null
    drawFrame(row ? { left: row.left, top: row.top, width: row.right - row.left, height: row.bottom - row.top } : null, true)
  }

  function applyMove() {
    if (!geom || !lastEv || !drag || !picked) return
    if (ghost) {
      syncScroll()
      ghost.style.transform = `translate(${lastEv.clientX - grab.x}px, ${lastEv.clientY - grab.y}px)`
    }
    const next = planCadreTarget(geom, { x: lastEv.clientX, y: lastEv.clientY }, plan)
    if (planSig(next) === planSig(plan)) return
    plan = next
    applyPlan()
  }

  // ---------- 虚影 ----------
  function createGhost(rowEl, rect) {
    const wrap = document.createElement('div')
    wrap.style.cssText = 'position:fixed;left:0;top:0;z-index:100000;pointer-events:none;overflow:hidden;'
      + 'will-change:transform;contain:layout paint;box-shadow:0 8px 22px rgba(0,0,0,.22);border-radius:8px;'
      + `width:${rect.width}px;height:${rect.height}px;opacity:.94`
    const clone = rowEl.cloneNode(true)
    // 选中行的双圈不能跟着虚影走（看着像两个焦点）
    clone.classList.remove('row-selected')
    clone.style.cssText = `margin:0;width:${rect.width}px;transition:none`
    wrap.appendChild(clone)
    document.body.appendChild(wrap)
    wrap.style.transform = `translate(${rect.left}px, ${rect.top}px)`
    return wrap
  }

  function killGhost() {
    if (ghost) { ghost.remove(); ghost = null }
  }

  // ---------- 收尾 ----------
  function detach() {
    if (cancelMove) { cancelMove(); cancelMove = null }
    if (cancelUp) { cancelUp(); cancelUp = null }
    if (raf) { cancelAnimationFrame(raf); raf = null }
    if (autoScroll) { autoScroll.stop(); autoScroll = null }
  }

  function reset() {
    drag = null
    plan = null
    lastEv = null
    grab = null
    picked = false
    startPoint = null
    lastScrollTop = 0
  }

  function abort(instant = false) {
    detach()
    killGhost()
    setHotZone(null)
    hideFrame()
    clearFx(instant)
    reset()
    busy = false
  }

  /**
   * 松手落位。
   *
   * 顺序是踩出来的，不能换：
   *   1. 记下「被拖块此刻的视觉位置」——它是 FLIP 的起点；
   *   2. 交数据（await onDrop，内部 POST + loadTree 重绘）；
   *   3. 等重绘落地再清位移：重排后的真实位置正好等于预览位置，所以画面不该动；
   *   4. 若仍有偏差（跨级、行高变动、接口失败回滚），补一段 FLIP 滑过去。
   * 第 2、3 步之间不能清位移：清了就会先弹回原位，等数据到了再「啪」一下跳过去。
   */
  async function finish(ev) {
    detach()
    if (ev && typeof ev.clientY === 'number') lastEv = ev
    if (!picked) { abort(true); return } // 只点了一下手柄：什么都没发生
    if (lastEv) applyMove()

    const curGeom = geom
    const curPlan = plan
    const from = curGeom ? curGeom.from : -1
    const src = curGeom && from >= 0 ? curGeom.items[from] : null
    const startRect = src ? src.el.getBoundingClientRect() : null
    const type = drag ? drag.type : ''
    const id = drag ? drag.id : null

    killGhost()
    setHotZone(null)
    hideFrame()

    // 原地没动（或没算出目标）：平滑滑回，不提交
    if (!curGeom || !curPlan || from < 0 || (curPlan.mode === 'reorder' && curPlan.to === from)) {
      clearFx(false)
      reset()
      return
    }

    const payload = targetPayload(curGeom, curPlan)
    plan = null
    if (!payload) {
      clearFx(true)
      reset()
      return
    }

    busy = true
    try {
      // 交给父组件 → 后端 + 撤销链路；dragged 与 target 的形态和原生 drop 时完全一致
      await onDrop({ dragged: { type, id }, target: payload })
    } catch (e) { // best-effort: onDrop → handleMove 内部已 toast；这里只保证拖拽现场收回，不重复报错
    }
    try {
      await nextTick()
      clearFx(true)
      if (startRect) flipInto(startRect, type, id)
    } finally {
      reset()
      busy = false
    }
  }

  /** FLIP：把落位后的那一块从「松手时的视觉位置」滑到真实位置 */
  function flipInto(start, type, id) {
    if (!start) return
    const sc = getScroller && getScroller()
    const base = sc || document
    const attr = type === 'member' ? 'data-member-id' : 'data-row-id'
    const rowEl = base.querySelector(`[${attr}="${id}"]`)
    const el = rowEl ? (rowEl.closest(`[${ITEM_ATTR}]`) || rowEl) : null
    if (!el || typeof el.animate !== 'function') return
    const now = el.getBoundingClientRect()
    if (!now.width && !now.height) return
    const dx = Math.round(start.left - now.left)
    const dy = Math.round(start.top - now.top)
    if (!dx && !dy) return // 预览位置 = 真实位置：零跳动，这才是不抖的关键
    el.animate(
      [{ transform: `translate(${dx}px, ${dy}px)`, opacity: DIM }, { transform: 'translate(0, 0)', opacity: 1 }],
      { duration: DROP_MS, easing: EASE }
    )
  }

  /** 手柄 mousedown：进入指针拖拽 */
  function startDrag(e, dragged) {
    if (e.button !== 0 || busy) return
    const handle = e.currentTarget
    const rowEl = handle && handle.closest ? handle.closest(`[${GROUP_ATTR}]`) : null
    if (!rowEl) return
    // 上一次没正常收尾（窗口外松手 / 切窗口）→ 先清干净再开新的
    if (geom || ghost) abort(true)
    e.preventDefault()

    const blockEl = rowEl.closest(`[${ITEM_ATTR}]`) || rowEl
    drag = {
      type: dragged.type,
      id: dragged.id,
      group: rowEl.getAttribute(GROUP_ATTR) || '',
      ownerId: rowEl.dataset.memberOwner != null ? Number(rowEl.dataset.memberOwner) : null,
      rowEl,
      blockEl,
    }
    const rect = rowEl.getBoundingClientRect()
    grab = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    startPoint = { x: e.clientX, y: e.clientY }
    picked = false
    collectGeom()
    if (!geom || geom.from < 0 || !geom.items.length) { abort(true); return }
    // 起手不建虚影、不压暗：先等指针离开阈值（见 move），否则「点一下 ⠿」也会闪一次

    const move = (ev2) => {
      lastEv = ev2
      if (!picked) {
        if (Math.abs(ev2.clientX - startPoint.x) < 3 && Math.abs(ev2.clientY - startPoint.y) < 3) return
        picked = true
        ghost = createGhost(rowEl, rect)
        plan = { mode: 'reorder', p: geom.from, to: geom.from }
        applyPlan()
      }
      if (autoScroll) autoScroll.update(ev2.clientX, ev2.clientY)
      if (raf) return
      raf = requestAnimationFrame(() => { raf = null; applyMove() })
    }
    const up = (ev2) => { finish(ev2) }
    cancelMove = d.listen(window, 'mousemove', move, { passive: true })
    cancelUp = d.listen(window, 'mouseup', up, { passive: true })

    // 边缘自动滚动：容器只有 500px 高，默认 edge=56 会把可视区占掉一半，
    // 压到 28 留出中间安全区；maxSpeed 也降下来，34px 高的行不需要 22px/帧。
    autoScroll = createEdgeAutoScroll(() => (getScroller ? getScroller() : null), () => {
      syncScroll()
      if (raf) return
      raf = requestAnimationFrame(() => { raf = null; applyMove() })
    }, { edge: 28, maxSpeed: 10 })
  }

  onBeforeUnmount(() => abort(true))
  d.add(() => abort(true))
  d.add(() => { if (frame) { frame.remove(); frame = null } })

  return { startDrag }
}
