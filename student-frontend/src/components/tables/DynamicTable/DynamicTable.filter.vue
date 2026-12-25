<template>
  <!-- 表头筛选面板：Teleport 到 body 后自己定位，避免被表格容器/弹窗的 overflow 裁剪 -->
  <div
    ref="panel"
    class="dtf-panel"
    :style="posStyle"
    @click.stop
    @mousedown.stop
    @contextmenu.stop.prevent
  >
    <!-- 排序：降序 / 升序（只读表不接收 toggleSort，故不显示） -->
    <div v-if="!readonly" class="dtf-sort">
      <button
        type="button"
        class="dtf-sort-btn"
        :class="{ 'is-on': sortOrder === 'desc' }"
        @click="$emit('sort', 'desc')"
      >
        <IconGlyph name="arrowDown" tint="current" glyph :size="13" :stroke-width="2" />
        <span>降序</span>
      </button>
      <button
        type="button"
        class="dtf-sort-btn"
        :class="{ 'is-on': sortOrder === 'asc' }"
        @click="$emit('sort', 'asc')"
      >
        <IconGlyph name="arrowUp" tint="current" glyph :size="13" :stroke-width="2" />
        <span>升序</span>
      </button>
    </div>

    <!-- 搜索即筛选：关键字同步给父组件，表格 / 值列表 / 勾选态一并收窄 -->
    <div class="dtf-search">
      <IconGlyph name="search" tint="current" glyph class="dtf-search-icon" :size="13" :stroke-width="2" />
      <input
        ref="kw"
        :value="keyword"
        class="dtf-search-input"
        :placeholder="'搜索' + (field === 'id' ? 'ID' : field) + '的值'"
        autocomplete="off"
        @input="$emit('update:keyword', $event.target.value)"
        @keydown.enter.prevent="onEnter"
        @keydown.esc.prevent="$emit('close')" :aria-label="'搜索' + (field === 'id' ? 'ID' : field) + '的值'"/>
      <button v-if="keyword" type="button" class="dtf-search-clear" title="清空搜索" @click="$emit('update:keyword', '')">
        <IconGlyph name="close" tint="current" glyph :size="11" :stroke-width="2.6" />
      </button>
    </div>

    <!-- 搜索结果：值 + 出现次数 + 勾选态 -->
    <div class="dtf-list">
      <button
        v-for="(opt, i) in shownOptions"
        :key="opt.value"
        type="button"
        class="dtf-item"
        :class="{ 'is-on': opt.selected }"
        :style="{ '--i': i }"
        @click="$emit('toggle', opt.value)"
      >
        <span class="dtf-item-label">{{ displayValue(opt.value) }}</span>
        <span class="dtf-item-count">({{ opt.count }})</span>
        <IconGlyph name="check" tint="current" glyph class="dtf-item-check" :size="13" :stroke-width="2.6" />
      </button>
      <p v-if="!shownOptions.length" class="dtf-none">{{ keyword ? '没有匹配的值' : '没有可选的值' }}</p>
      <p v-else-if="truncated" class="dtf-none">仅显示前 {{ OPTION_LIMIT }} 项，输入关键字缩小范围</p>
    </div>

    <div class="dtf-foot">
      <span class="dtf-foot-info">已选 {{ selectedCount }}/{{ countBase.length }}</span>
      <button type="button" class="dtf-foot-btn" @click="$emit('clear')">清除筛选</button>
    </div>
  </div>
</template>

<script setup vapor>
// 表头筛选面板（DynamicTable 专用）
// 职责：展示「排序 / 值搜索 / 值复选」三块，并把用户操作抛给 DynamicTable 处理；
// 自身只负责定位、关键字过滤与过渡动画，不持有筛选状态。
// 样式不走独立 css：基础样式在 styles/index.css，毛玻璃/夜间覆盖在各主题 css 里。
import { ref, computed, onMounted, nextTick } from 'vue'
import { useDisposables } from '../../../utils/disposables.js'
import IconGlyph from '../../../components/base/IconGlyph.vue'

const PANEL_W = 268

defineOptions({ name: 'ColumnFilter' })

const props = defineProps({
  field: { type: String, default: '' },
  // [{ value, count, selected }]（已按父组件的关键字收窄，用于值列表显示）
  options: { type: Array, default: () => [] },
  // 不受本列关键字影响的完整列选项，用于底部「已选 X/Y」计数（缺省回退 options）
  totalOptions: { type: Array, default: () => [] },
  keyword: { type: String, default: '' },
  sortOrder: { type: String, default: '' },
  readonly: { type: Boolean, default: false },
  anchorEl: { type: Object, default: null }
})

const emit = defineEmits(['update:keyword', 'sort', 'toggle', 'clear', 'close'])

// 先放在屏幕外：mounted 里量出真实高度后再定位，避免出现一帧贴在左上角
const pos = ref({ left: -9999, top: -9999 })
const z = ref(10020)

const panel = ref(null)
const kw = ref(null)

// 高基数列（学号/姓名/备注）去重值可能上千，面板一次全渲染没有意义，
// 最多显示前 OPTION_LIMIT 项，其余靠关键字缩小范围（Q1-09）。
// 表格/值列表的收窄在父组件 buildFilterOptions 已完成，这里只做上限截断。
const OPTION_LIMIT = 200
const shownOptions = computed(() => props.options.slice(0, OPTION_LIMIT))
const truncated = computed(() => props.options.length > OPTION_LIMIT)
const countBase = computed(() => { return props.totalOptions.length ? props.totalOptions : props.options })
const selectedCount = computed(() => { return countBase.value.filter(o => o.selected).length })
const posStyle = computed(() => { return { left: pos.value.left + 'px', top: pos.value.top + 'px', zIndex: z.value } })

function displayValue(v) { return v === '' ? '（空白）' : v }
// 面板贴在触发按钮下方，左边缘与放大镜按钮对齐、向右展开（原先是右边缘对齐按钮、
// 向左展开，会盖住前面几列）；下方空间不足则翻到上方，右侧超出视口时往回收。
function place() {
  const el = panel.value
  const h = el ? el.offsetHeight : 260
  const a = props.anchorEl
  let left = Math.round((window.innerWidth - PANEL_W) / 2)
  let top = 96
  if (a && typeof a.getBoundingClientRect === 'function') {
    const r = a.getBoundingClientRect()
    left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - PANEL_W - 8))
    top = r.bottom + 6
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6)
  }
  pos.value = { left, top }
  z.value = _layerZ()
}
// 层级：从触发按钮往上取祖先里最大的 z-index 再叠一层，保证压过包住表格的弹窗/浮层
function _layerZ() {
  let max = 0
  let el = props.anchorEl
  while (el && el !== document.body && el !== document.documentElement) {
    const z = parseInt(window.getComputedStyle(el).zIndex, 10)
    if (!Number.isNaN(z) && z > max) max = z
    el = el.parentElement
  }
  return Math.max(10020, max + 10)
}
function onViewportChange() { emit('close') }
// 只剩一个匹配值时，回车直接勾选，省一次点击
function onEnter() {
  if (shownOptions.value.length === 1) emit('toggle', shownOptions.value[0].value)
}

// 视口变化就收起面板：监听走 disposables，卸载时自动摘掉（不再手写一对 add/remove）。
const d = useDisposables()
d.listen(window, 'resize', onViewportChange)

onMounted(() => {
  place()
  // 打开即聚焦搜索框：直接开打要筛的值
  nextTick(() => { if (kw.value) kw.value.focus() })
})
</script>
