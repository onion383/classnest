<template>
  <!-- 定高行的时间轴列表：只负责「滚动 + 可见窗口 + 行框 + 圆点竖线」，
       行内容由调用方用 #row 插槽给出。目前两个消费者：
         · MCP 提案「已处理」：决策记录，行尾带撤销 / 重做
         · 访问记录：只读流水
       行高由 row-height 传入并写成内联样式 —— 高度只有一处定义，不再各写一个常量
       再靠注释提醒「改 CSS 必须同步改脚本」。
       圆点语义由调用方给：dot-class 返回通用状态名（is-success / is-danger /
       is-warn / is-muted），dot-fill 决定「实心点默认用什么颜色」。
       空列表由 #empty 插槽接管（各处的加载中 / 读取失败 / 暂无说法不同）。 -->
  <div ref="scrollEl" class="flex-1 min-h-0 overflow-y-auto app-custom-scroll pr-1" @scroll="onScroll">
    <template v-if="items.length">
      <div v-if="win.padTop" :style="{ height: `${win.padTop}px` }" aria-hidden="true"></div>
      <ul class="tl" :aria-label="listLabel || undefined">
        <li v-for="item in rows" :key="keyOf(item)" class="tl-row" :style="{ height: `${rowHeight}px` }">
          <span class="tl-gutter"><i class="tl-dot" :class="[`fill-${dotFill}`, dotClass(item)]"></i></span>
          <div class="tl-body"><slot name="row" :item="item" /></div>
        </li>
      </ul>
      <div v-if="win.padBottom" :style="{ height: `${win.padBottom}px` }" aria-hidden="true"></div>
    </template>
    <slot v-else name="empty" />
  </div>
</template>

<script setup vapor>
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useDisposables } from '../../utils/disposables.js'
import { visibleFixedRows } from '../../utils/virtualRows.js'

const props = defineProps({
  items: { type: Array, default: () => [] },
  // 行高必须固定（index * step 算位置）；内容超出由 .tl-row 的 overflow 裁掉。
  // 56 = 第一行 20（12px 徽标 / 按钮各带 py-0.5）+ 间距 2 + 第二行 16（text-xs 自带 1rem 行高）
  // + 内边距 14，实测 52；取 56 留 4px 余量，字体缩放时不至于把第二行裁掉半截。
  rowHeight: { type: Number, default: 56 },
  rowGap: { type: Number, default: 0 },
  keyOf: { type: Function, required: true },
  dotClass: { type: Function, default: () => '' },
  dotFill: { type: String, default: 'primary' },
  listLabel: { type: String, default: '' },
})

const scrollEl = ref(null)
const scrollTop = ref(0)
// 视口高挂载后测一次，之后随窗口缩放更新；默认值只兜首帧
const viewH = ref(420)
const d = useDisposables()

// 已提交的窗口：只有 start/end 真的移动时才换引用。
//
// 为什么不能直接 computed：滚动一屏（56px）才换一行，但 scroll 事件每帧都来。
// 用 computed 的话每帧都算出新对象 → rows 新数组 → v-for 把窗口内 50+ 行 vnode
// 全部重新 diff 一遍，#row 插槽函数（父作用域里的 fmtTime / titleText…）也跟着重跑。
// 98% 的滚动帧其实一行都没动，这些全是白做的主线程开销，滚动观感就是发涩。
// contentH 也要比：追加一条时 start/end 可能不变，但下垫片高度变了。
function computeView() {
  return visibleFixedRows({
    scrollTop: scrollTop.value,
    viewH: viewH.value,
    rowH: props.rowHeight,
    gap: props.rowGap,
    count: props.items.length,
  })
}
function keyOfWin(v) { return `${v.start}:${v.end}:${v.contentH}` }

const win = shallowRef(computeView())
let winKey = keyOfWin(win.value)

function syncWin() {
  const next = computeView()
  const key = keyOfWin(next)
  if (key === winKey) return   // 窗口没动：win 引用不变，rows 返回缓存，整块跳过重渲染
  winKey = key
  win.value = next
}
// 用 watch 而不是 watchEffect：syncWin 要读旧值做比较，watchEffect 会把这个读
// 记成依赖，写回时再触发自己（自触发循环）。
watch([scrollTop, viewH, () => props.rowHeight, () => props.rowGap, () => props.items.length], syncWin)

const rows = computed(() => props.items.slice(win.value.start, win.value.end))

function onScroll(e) {
  if (!e.target) return
  scrollTop.value = e.target.scrollTop
}
function measure() {
  const el = scrollEl.value
  if (el && el.clientHeight) viewH.value = el.clientHeight
}
onMounted(measure)
d.listen(window, 'resize', measure, { passive: true })

// 列表变短（裁剪 / 刷新后条数减少）时，浏览器会把 scrollTop 夹回内容高度，
// 但我们手里的旧值还停在原处，垫片就会按越界位置算出一屏空白。重新读一次真实值。
// 顺带补测视口高：容器高度不一定固定（访问记录弹窗是内容撑高，打开时先只有
// 「正在读取记录…」那 80 来 px），条数一变高度就变，光靠挂载时测一次 + 窗口
// resize 会一直用空列表那个高度算窗口，行数多了下面会留一屏空垫片。
watch(() => props.items.length, () => {
  nextTick(() => {
    if (scrollEl.value) scrollTop.value = scrollEl.value.scrollTop
    measure()
  })
})
</script>

<style scoped>
.tl {
  --line: var(--color-border, #e5e7eb);
  padding: 2px 0;
}
/* 高度由 row-height 内联给出；overflow 裁掉超出部分，两行以内的内容不会撑破行距。
   内边距沿用「访问记录」原来那一套（7px 上下），行看起来有呼吸感，不是一条压一条的表格行 */
.tl-row {
  display: flex;
  gap: 10px;
  padding: 7px 4px;
  border-radius: var(--radius-control, 6px);
  overflow: hidden;
}
.tl-row:hover {
  background: color-mix(in srgb, var(--color-text, #111827) 4%, transparent);
}
.tl-gutter {
  position: relative;
  width: 12px;
  flex: none;
  display: flex;
  justify-content: center;
}
/* 竖线画在 gutter 上；首行从圆点起、末行到圆点止，两端不悬空 */
.tl-gutter::before {
  content: '';
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: 1px;
  background: var(--line);
  top: 0;
  bottom: 0;
}
.tl-row:first-child .tl-gutter::before { top: 50%; }
.tl-row:last-child .tl-gutter::before { bottom: 50%; }
.tl-row:only-child .tl-gutter::before { display: none; }
.tl-dot {
  position: relative;
  z-index: 1;
  width: 7px;
  height: 7px;
  margin-top: 7px;
  border-radius: 999px;
  box-shadow: 0 0 0 3px var(--color-surface, #fff);
}
/* 实心点：dot-fill 给默认色，行级 is-success 可覆盖（访问记录里读=主色、写=成功色） */
.tl-dot.fill-primary { background: var(--color-primary, #3b82f6); }
.tl-dot.fill-success { background: var(--color-success, #22c55e); }
.tl-dot.is-success { background: var(--color-success, #22c55e); }
/* 空心点：颜色只做提示，不另立一套配色 */
.tl-dot.is-danger { background: var(--color-surface, #fff); border: 1.5px solid var(--color-danger, #ef4444); }
.tl-dot.is-warn { background: var(--color-surface, #fff); border: 1.5px solid var(--color-warning, #f59e0b); }
.tl-dot.is-muted { background: var(--color-surface, #fff); border: 1.5px solid var(--color-border-strong, #9ca3af); }
.tl-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
</style>
