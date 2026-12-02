<template>
  <DialogShell :visible="visible" :z-index="50" overlay-class="bg-black/30">
    <div class="bg-surface rounded-lg p-6 w-[36rem] max-w-[92vw] max-h-[88vh] shadow-card dialog-card flex flex-col overflow-hidden">
      <h3 class="text-lg font-bold mb-4 flex-shrink-0 flex items-center gap-2">
        值日项目权重算法
        <span class="text-xs font-normal text-text-muted">{{ is2d ? '二维：项目 × 星期' : '一维：按项目' }}</span>
      </h3>

      <!-- 星期权重开关：与「值日设置」弹窗里的开关是同一个状态，改一处两处同步 -->
      <div class="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-hover px-3 py-2 mb-4 flex-shrink-0">
        <div>
          <span class="text-sm font-medium text-text">开启星期权重</span>
          <p class="text-xs text-text-muted mt-0.5">开启后按「劳动项目 × 星期」分别计权重</p>
        </div>
        <AppSwitch :model-value="weekdayWeighted" @update:model-value="onWeekdayWeightedToggle" aria-label="开启星期权重" />
      </div>

      <!-- 中心区域：一个位置 / 矩形区域，权重均为 1 -->
      <div class="border border-border rounded-lg p-4 mb-4 flex-shrink-0">
        <div class="flex items-center gap-4 mb-3">
          <span class="text-sm font-medium text-text w-24 flex-shrink-0">中心区域</span>
          <AppSelect v-model="centerType" aria-label="中心区域类型" :options="centerTypeOptions" class="w-40" />
        </div>

        <div v-if="centerType === 'point'" class="flex items-center gap-4 flex-wrap">
          <span class="text-sm text-text-muted w-24 flex-shrink-0">中心位置</span>
          <label class="text-sm text-text-secondary">项目
            <AppSelect v-model="pointItem" aria-label="中心位置项目" :options="itemOptions" class="w-32 ml-1" />
          </label>
          <label v-if="is2d" class="text-sm text-text-secondary">星期
            <AppSelect v-model="pointDay" aria-label="中心位置星期" :options="dayOptions" class="w-24 ml-1" />
          </label>
        </div>

        <div v-else class="flex items-center gap-4 flex-wrap">
          <span class="text-sm text-text-muted w-24 flex-shrink-0">项目范围</span>
          <!-- flex 布局：AppSelect 根节点是 div（块级），放在 label 里会上下堆叠，这里强制排成一行 -->
          <label class="flex items-center gap-2 text-sm text-text-secondary">
            <AppSelect v-model="itemStart" aria-label="项目范围起始" :options="itemOptions" class="w-28 flex-shrink-0" />
            <span class="mx-1">~</span>
            <AppSelect v-model="itemEnd" aria-label="项目范围结束" :options="itemOptions" class="w-28 flex-shrink-0" />
          </label>
        </div>
        <div v-if="centerType === 'rect' && is2d" class="flex items-center gap-4 flex-wrap mt-2">
          <span class="text-sm text-text-muted w-24 flex-shrink-0">星期范围</span>
          <label class="flex items-center gap-2 text-sm text-text-secondary">
            <AppSelect v-model="dayStart" aria-label="星期范围起始" :options="dayOptions" class="w-24 flex-shrink-0" />
            <span class="mx-1">~</span>
            <AppSelect v-model="dayEnd" aria-label="星期范围结束" :options="dayOptions" class="w-24 flex-shrink-0" />
          </label>
        </div>
      </div>

      <!-- 递减速率（含最小值） -->
      <p class="text-sm font-medium text-text mb-1 flex-shrink-0">递减速率（每跨一格减少的权重，0–1 小数）</p>
      <p class="text-xs text-text-muted mb-3 flex-shrink-0">距离 = 上下项目步数相加{{ is2d ? ' + 左右星期步数相加' : '' }}</p>
      <div class="mb-4 p-3 rounded-lg bg-surface/55 backdrop-blur-md flex-shrink-0">
        <div class="border border-border rounded-lg p-4">
          <div class="grid grid-cols-2 gap-3">
            <label class="flex items-center justify-center gap-2 text-sm text-text-secondary">上（轻项目方向）
              <input type="number" step="0.01" min="0" max="1" v-model.number="rateUp" class="w-24 border border-border bg-bg text-text px-2 py-1 rounded text-center" />
            </label>
            <label v-if="is2d" class="flex items-center justify-center gap-2 text-sm text-text-secondary">左（靠前天）
              <input type="number" step="0.01" min="0" max="1" v-model.number="rateLeft" class="w-24 border border-border bg-bg text-text px-2 py-1 rounded text-center" />
            </label>
            <label class="flex items-center justify-center gap-2 text-sm text-text-secondary">下（重项目方向）
              <input type="number" step="0.01" min="0" max="1" v-model.number="rateDown" class="w-24 border border-border bg-bg text-text px-2 py-1 rounded text-center" />
            </label>
            <label v-if="is2d" class="flex items-center justify-center gap-2 text-sm text-text-secondary">右（靠后天）
              <input type="number" step="0.01" min="0" max="1" v-model.number="rateRight" class="w-24 border border-border bg-bg text-text px-2 py-1 rounded text-center" />
            </label>
            <label class="col-span-2 flex items-center justify-center gap-2 text-sm text-text-secondary">最小值
              <input type="number" step="0.01" min="0" max="1" v-model.number="minValue" class="w-24 border border-border bg-bg text-text px-2 py-1 rounded text-center" />
            </label>
          </div>
        </div>
      </div>

      <!-- 超出最小值设定的提示 -->
      <p v-if="overflow" class="text-sm text-info mb-4 flex-shrink-0">已超出最小值设定，已自动设为满足条件的最大梯度</p>

      <!-- 实时热力图预览 -->
      <p class="text-sm font-medium text-text mb-3 flex-shrink-0">权重预览</p>
      <div class="mb-4 p-3 rounded-lg bg-surface/55 backdrop-blur-md flex-1 min-h-0 flex flex-col">
        <div class="border border-border rounded-lg p-4 flex-1 min-h-0 flex flex-col">
          <div class="overflow-auto min-h-0 flex-1" style="max-height: 16rem;">
            <div class="w-max mx-auto">
              <!-- 表头：星期 -->
              <div class="grid gap-1 mb-1" :style="{ gridTemplateColumns: `70px repeat(${previewCols.length}, minmax(0, 1fr))` }">
                <div></div>
                <div v-for="d in previewCols" :key="'h_'+d" class="text-xs text-text-muted text-center">{{ d }}</div>
              </div>
              <div v-for="(row, ri) in previewRows" :key="'r_'+ri" class="grid gap-1 mb-1 items-center" :style="{ gridTemplateColumns: `70px repeat(${previewCols.length}, minmax(0, 1fr))` }">
                <div class="text-xs text-text-muted truncate text-right pr-1">{{ row.label }}</div>
                <div
                  v-for="(cell, ci) in row.cells"
                  :key="'c_'+ci"
                  class="w-full h-8 flex items-center justify-center text-[11px] rounded border border-border"
                  :style="{ background: cell.bg, color: cell.fg }"
                >{{ cell.text }}</div>
              </div>
            </div>
          </div>
          <p class="text-xs text-text-muted mt-2 text-center flex-shrink-0">中心区域为 1，{{ is2d ? '向四周按上下左右速率递减' : '向上下按速率递减，同项目所有天共用同一权重' }}</p>
        </div>
      </div>

      <div class="flex justify-end gap-2 flex-shrink-0">
        <button @click="$emit('cancel')" class="bg-surface-hover px-4 py-2 rounded text-text border border-border">取消</button>
        <button @click="apply" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme">生成并应用</button>
      </div>
    </div>
  </DialogShell>
</template>

<script setup vapor>
import '../../styles/dialog-transition.css'
import DialogShell from '../base/DialogShell.vue'
import AppSelect from '../base/AppSelect.vue'
import AppSwitch from '../base/AppSwitch.vue'
import { ref, computed, watch } from 'vue'
import { watchVisibleHydrate } from '../../composables/watchVisibleHydrate.js'

defineOptions({ name: 'DutyWeightAlgorithmDialog' })

const props = defineProps({
  visible: Boolean,
  days: { type: Array, default: () => [] },
  items: { type: Array, default: () => [] },
  // '1d'（按项目，所有天同权重）| '2d'（项目 × 星期）
  dimension: { type: String, default: '1d' },
})
const emit = defineEmits(['cancel', 'apply', 'update:dimension'])

// 本地维度：弹窗内切换即时生效（预览跟着变），同时通知父组件写回全局状态。
// 与「值日设置」弹窗里的「开启星期权重」是同一个开关 —— 那个开关改的也是 weightDimension。
const dimension = ref(props.dimension)
watch(() => props.dimension, (v) => { if (v !== dimension.value) dimension.value = v })
watch(dimension, (v) => { if (v !== props.dimension) emit('update:dimension', v) })
const is2d = computed(() => dimension.value === '2d')
// 开关 ⇄ 维度 双向绑定：开关就是「是否二维（按项目×星期）」
const weekdayWeighted = computed({
  get: () => is2d.value,
  set: (v) => { dimension.value = v ? '2d' : '1d' },
})
function onWeekdayWeightedToggle(v) {
  weekdayWeighted.value = v
}

const centerTypeOptions = ref([
  { value: 'point', label: '一个位置' },
  { value: 'rect', label: '矩形区域' },
])
const centerType = ref('point')
const pointItem = ref('')
const pointDay = ref('')
const itemStart = ref('')
const itemEnd = ref('')
const dayStart = ref('')
const dayEnd = ref('')
const rateUp = ref(0.1)
const rateDown = ref(0.1)
const rateLeft = ref(0.1)
const rateRight = ref(0.1)
const minValue = ref(0)

const dayCount = computed(() => props.days.length)
const itemCount = computed(() => props.items.length)
const itemOptions = computed(() => props.items.map(it => ({ value: it.name, label: it.name })))
const dayOptions = computed(() => props.days.map(d => ({ value: d, label: d })))
// 中心矩形（0-based 索引，已夹到边界）
const centerRect = computed(() => {
  const items = props.items.map(it => it.name)
  const days = props.days
  const clamp = (v, arr) => Math.max(0, Math.min(arr.length - 1, arr.indexOf(v) < 0 ? 0 : arr.indexOf(v)))
  let r1, r2, c1, c2
  if (centerType.value === 'point') {
    r1 = r2 = clamp(pointItem.value, items)
    c1 = c2 = clamp(pointDay.value, days)
  } else {
    const s = clamp(itemStart.value, items), e = clamp(itemEnd.value, items)
    r1 = Math.min(s, e); r2 = Math.max(s, e)
    const ds = clamp(dayStart.value, days), de = clamp(dayEnd.value, days)
    c1 = Math.min(ds, de); c2 = Math.max(ds, de)
  }
  return { r1, r2, c1, c2 }
})
// 权重矩阵：{项目名: {星期: 数值}}
const result = computed(() => {
  const { r1, r2, c1, c2 } = centerRect.value
  const ru = _rate(rateUp.value), rd = _rate(rateDown.value)
  const rl = _rate(rateLeft.value), rr = _rate(rateRight.value)
  const dist = (r, c) => {
    const up = Math.max(0, r1 - r)
    const down = Math.max(0, r - r2)
    if (!is2d.value) return up * ru + down * rd
    const left = Math.max(0, c1 - c)
    const right = Math.max(0, c - c2)
    return up * ru + down * rd + left * rl + right * rr
  }
  let maxDist = 0
  for (let r = 0; r < itemCount.value; r++) {
    if (is2d.value) {
      for (let c = 0; c < dayCount.value; c++) maxDist = Math.max(maxDist, dist(r, c))
    } else {
      maxDist = Math.max(maxDist, dist(r, 0))
    }
  }
  const min = _rate(minValue.value)
  const overflow = maxDist > (1 - min) + 1e-9
  const gradient = overflow ? (1 - min) / (maxDist || 1) : 1
  const matrix = {}
  props.items.forEach((it, r) => {
    matrix[it.name] = {}
    props.days.forEach((d, c) => {
      let w = 1 - dist(r, c) * gradient
      w = Math.max(min, Math.min(1, w))
      matrix[it.name][d] = Math.round(w * 1000) / 1000
    })
  })
  return { matrix, overflow }
})
const overflow = computed(() => result.value.overflow)
// 预览列：一维只显示「权重」，二维按星期展开
const previewCols = computed(() => (is2d.value ? props.days : ['权重']))
// 预览行：[{label, cells:[{text, bg, fg}]}]
const previewRows = computed(() => {
  const m = result.value.matrix
  return props.items.map(it => ({
    label: it.name,
    cells: previewCols.value.map(col => {
      const w = is2d.value
        ? (m[it.name]?.[col] ?? 0)
        : (Object.values(m[it.name] || {})[0] ?? 0)
      return { text: w.toFixed(2), ...heat(w) }
    })
  }))
})

// immediate：弹窗由父组件按 mounted 标记懒挂载，首次挂载时 visible 已经是 true，
// 没有 false→true 的变化，不 immediate 的话 resetDefaults 一次都不跑，首次打开是空表。
// immediate 由 composable 统一兜住（可在 Node 里真跑），见 composables/watchVisibleHydrate.js
watchVisibleHydrate(() => props.visible, resetDefaults)

function _rate(v) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
}
// 打开时默认中心落在正中
function resetDefaults() {
  const items = props.items, days = props.days
  const ci = Math.max(0, Math.floor(items.length / 2))
  const cd = Math.max(0, Math.floor(days.length / 2))
  const midItem = items[ci]?.name || ''
  const midDay = days[cd] || ''
  pointItem.value = midItem
  pointDay.value = midDay
  itemStart.value = midItem
  itemEnd.value = midItem
  dayStart.value = midDay
  dayEnd.value = midDay
}
function heat(w) {
  const k = Math.max(0, Math.min(1, w))
  const from = [239, 246, 255], to = [30, 58, 138]
  const rgb = from.map((f, i) => Math.round(f + (to[i] - f) * k))
  const lin = v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
  const L = 0.2126 * lin(rgb[0] / 255) + 0.7152 * lin(rgb[1] / 255) + 0.0722 * lin(rgb[2] / 255)
  return { bg: `rgb(${rgb.join(', ')})`, fg: L < 0.45 ? '#FFFFFF' : '#1E293B' }
}
function apply() {
  emit('apply', result.value.matrix)
}
</script>
