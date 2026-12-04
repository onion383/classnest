// =========================================================================
// undoVirtual.js —— 撤销列表的窗口化渲染决策（复用 DynamicTable 的虚拟滚动算法）
//
// 撤销列表是 <ul>/<li>、行高不固定（折叠行矮、展开批次行高），不能直接套表格那套。
// 这里只做纯决策：给定已测量的行高 + 估算值，算出该渲染的窗口 [start,end) 与上下垫片高度。
//  DOM 层用 ResizeObserver 把实测高度喂回来，滚动时二分查找定位窗口（O(log n)）。
//
// 滞后开关：行数 < virtualFrom 时整表渲染（窗口退化为全部），避免小列表反复切换。
// =========================================================================

// 前缀和：pre[i] = 前 i 行的累计高度。测过的行用真实高度，其余用估算值。
export function heightPrefix(rows, heights, estH) {
  const pre = new Array(rows.length + 1)
  pre[0] = 0
  for (let i = 0; i < rows.length; i++) {
    const h = heights && heights.get(rows[i].key)
    pre[i + 1] = pre[i] + (h != null ? h : estH)
  }
  return pre
}

// 二分查找：返回「累计高度 <= target」的最大行下标。
// 用前缀和定位，滚动时不遍历所有行。
export function rowAtOffset(pre, target) {
  let lo = 0
  let hi = pre.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (pre[mid] <= target) lo = mid
    else hi = mid - 1
  }
  return lo
}

// 算渲染窗口 + 上下垫片。
// @param {object} o
//   rows: 全部行（含 key）
//   heights: Map<key, 实测高度>
//   estH: 未测行的估算高度
//   scrollTop: 容器滚动位置
//   viewportH: 容器可视高度
//   overscan: 上下缓冲行数
//   virtualFrom: 少于这么多行就整表渲染（返回 start=0/end=rows.length/垫片 0）
// @returns {{start:number,end:number,padTop:number,padBottom:number,active:boolean}}
export function undoVirtualWindow({ rows = [], heights, estH = 40, scrollTop = 0, viewportH = 300, overscan = 6, virtualFrom = 60 } = {}) {
  const n = rows.length
  if (n < virtualFrom) return { start: 0, end: n, padTop: 0, padBottom: 0, active: false }

  const pre = heightPrefix(rows, heights, estH)
  const start = Math.max(0, rowAtOffset(pre, scrollTop) - overscan)
  const end = Math.min(n, rowAtOffset(pre, scrollTop + viewportH) + overscan + 1)
  const s = Math.min(Math.max(0, start), n)
  const e = Math.min(Math.max(s, end), n)
  return {
    start: s,
    end: e,
    padTop: pre[s],
    padBottom: Math.max(0, pre[n] - pre[e]),
    active: e - s < n,
  }
}
