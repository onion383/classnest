<template>
  <DialogShell :visible="visible" :z-index="50" overlay-class="bg-black/30">
      <div ref="cardRef" class="bg-surface rounded-xl p-6 w-[680px] max-w-[94vw] shadow-card border border-border dialog-card">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-bold">值日设置</h3>
          <button
            @click="importVisible = true"
            class="bg-warning text-text-inverse px-3 py-1.5 rounded text-sm flex items-center gap-1.5"
            title="从表格批量导入劳动项目"
          >
            <IconGlyph name="download" :size="14" tint="current" /> 从表格批量导入
          </button>
        </div>

        <!-- 星期权重开关：与「值日项目权重算法」弹窗里的开关是同一个状态，改一处两处同步 -->
        <div class="mb-5">
          <div class="flex items-center justify-between gap-3">
            <span class="font-semibold text-text">开启星期权重</span>
            <AppSwitch :model-value="weekdayWeighted" @update:model-value="onWeekdayWeightedToggle" aria-label="开启星期权重" />
          </div>
          <p class="text-xs text-text-muted mt-1">开启后，值日项目权重表按「劳动项目 × 星期」分别计权重</p>
        </div>

        <!-- 时间（星期几）：日常值日勾星期；大扫除是「周期 + 星期几」 -->
        <div class="mb-5">
          <p class="font-semibold mb-2 text-text">{{ isBigMode ? '时间设置' : '时间' }}</p>

          <!-- 日常值日：勾选星期几 -->
          <div v-if="!isBigMode" class="flex flex-wrap gap-2">
            <label
              v-for="d in weekDays"
              :key="d"
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer select-none text-sm transition-theme"
              :class="isDayOn(d) ? 'bg-info/15 border-info text-info' : 'bg-surface-hover border-border text-text-secondary'"
            >
              <input type="checkbox" class="accent-info" :value="d" v-model="localDays" />
              {{ d }}
            </label>
          </div>

          <!-- 大扫除：周期 + 星期几（决定大扫除多久发生一次） -->
          <div v-else class="space-y-3">
            <div class="flex flex-wrap items-center gap-3">
              <div class="flex items-center gap-2">
                <span class="text-sm text-text-secondary">周期</span>
                <div class="flex gap-1.5">
                  <button
                    v-for="c in cycleOptions"
                    :key="c.value"
                    class="px-3 py-1.5 rounded-lg border text-sm transition-theme"
                    :class="localConfig.cycle === c.value
                      ? 'bg-info/15 border-info text-info'
                      : 'bg-surface-hover border-border text-text-secondary'"
                    @click="localConfig.cycle = c.value"
                  >{{ c.label }}</button>
                </div>
              </div>
              <div class="flex items-center gap-2">
                <span class="text-sm text-text-secondary">时间</span>
                <AppSelect
                  v-model="localConfig.weekday"
                  aria-label="大扫除星期"
                  :options="weekDays"
                  class="w-28"
                />
              </div>
            </div>
            <p class="text-xs text-text-muted">
              大扫除按此设置发生：{{ cycleLabel(localConfig.cycle) }}的{{ localConfig.weekday }}。<span v-if="nextBigDate">下一次：{{ nextBigDate }}</span>
            </p>
          </div>
        </div>

        <!-- 大扫除的任务分组：列 = 第X大组 / 第X小组 + 内置的「全部」 -->
        <div v-if="isBigMode" class="mb-5">
          <p class="font-semibold mb-2 text-text">任务分组</p>
          <div class="space-y-3">
            <div class="flex flex-wrap items-center gap-4">
              <div class="flex items-center gap-2">
                <span class="text-sm text-text-secondary">分组</span>
                <AppSelect
                  v-model="localConfig.groupType"
                  aria-label="大扫除任务分组"
                  :options="groupTypeOptions"
                  class="w-24"
                />
              </div>
              <div class="flex items-center gap-2">
                <span class="text-sm text-text-secondary">数量</span>
                <input
                  v-model.number="localConfig.groupCount"
                  type="number"
                  min="0"
                  :max="maxGroups"
                  :aria-label="`${groupTypeLabel}数量`"
                  class="w-20 border rounded px-2 py-1.5 text-sm bg-surface"
                />
                <span class="text-xs text-text-muted">个（第1{{ groupTypeLabel }} ~ 第{{ localConfig.groupCount || 0 }}{{ groupTypeLabel }}）</span>
              </div>
            </div>
            <p class="text-xs text-text-muted">
              每个人负责一块{{ groupTypeLabel }}区域，任务按区域划分（如「扫地」由每个{{ groupTypeLabel }}各出 1 人）；
              另有内置的「{{ allColumn }}」列，可从全体学生中选人（如倒垃圾全校一人）。
            </p>
          </div>
        </div>

        <!-- 劳动项目 -->
        <div class="mb-4">
          <p class="font-semibold mb-2 text-text">劳动项目</p>
          <div
            class="min-h-[120px] max-h-[240px] overflow-y-auto overscroll-contain app-custom-scroll rounded-lg border-2 border-dashed border-border p-2 space-y-2"
            :class="dragSource ? 'border-primary/60' : ''"
            @dragover.prevent="onBoxOver"
            @drop.prevent="onBoxDrop"
          >
            <div
              v-for="(it, i) in localItems"
              :key="it.name"
              class="flex items-center gap-2 bg-surface-hover rounded-lg px-2 py-1.5 border border-border"
              :class="dragSource && dragSource.type === 'box' && overIndex === i ? 'ring-2 ring-primary/50' : ''"
              @dragover.prevent.stop="onRowOver(i)"
              @drop.prevent.stop="onRowDrop(i)"
            >
              <span
                class="grip cursor-grab text-text-muted select-none px-1"
                title="拖动排序"
                draggable="true"
                @dragstart="onGripDrag(i)"
              >⋮⋮</span>

              <span class="flex-1 min-w-0 font-medium text-text truncate">{{ it.name }}</span>

              <div class="flex items-center gap-1 text-xs whitespace-nowrap">
                <span class="text-text-muted">辛苦度</span>
                <input v-model.number="it.difficulty" type="number" step="0.1" min="0" class="w-14 border rounded px-1 py-0.5 text-sm" :aria-label="`${it.name}辛苦度`" />
              </div>

              <div class="flex items-center gap-1 text-xs whitespace-nowrap">
                <span class="text-text-muted">人数</span>
                <input v-model.number="it.count" type="number" min="1" class="w-14 border rounded px-1 py-0.5 text-sm" :aria-label="`${it.name}人数`" />
              </div>

              <button class="text-danger hover:bg-danger/10 rounded px-1.5 py-0.5 text-sm transition-theme" title="删除" @click="removeItem(i)">删除</button>
            </div>

            <div v-if="!localItems.length" class="text-center py-6 text-text-muted/60 text-sm">
              从下方拖动劳动项目到此处
            </div>
          </div>
          <p class="text-xs text-text-muted mt-1">拖动左侧 ⋮⋮ 可调整顺序。</p>
          <p v-if="capacityShortage > 0" class="text-xs text-warning mt-1">
            学生人数超过值日位置数量，将有 {{ capacityShortage }} 人没有值日
          </p>
        </div>

        <!-- 可拖入的项目池 -->
        <div class="mb-5">
          <!-- 「添加项目」挪到标题行：项目池很长时它会滚出视野，放在滚动区里就点不到了 -->
          <div class="flex items-center justify-between gap-3 mb-2">
            <p class="font-semibold text-text">可选项目</p>
            <div class="flex items-center gap-1.5">
              <template v-if="adding">
                <input
                  v-model="newPoolName"
                  ref="newInput"
                  class="w-28 border px-2 py-1 rounded text-sm"
                  placeholder="项目名"
                  @keyup.enter="confirmAdd"
                  @blur="confirmAdd" aria-label="项目名"/>
                <button class="text-info hover:bg-info/10 rounded px-1.5 py-0.5 text-sm transition-theme" @click="confirmAdd">✓</button>
                <button class="text-text-muted hover:bg-surface-hover rounded px-1.5 py-0.5 text-sm transition-theme" @click="cancelAdd">✕</button>
              </template>
              <button
                v-else
                class="px-3 py-1.5 rounded-lg border border-dashed border-text-muted text-text-secondary text-sm hover:bg-surface-hover transition-theme"
                @click="startAdd"
              >+ 添加项目</button>
            </div>
          </div>
          <!-- 与劳动项目同口径：限高 + 内部滚动，池子再大也不会把弹窗顶出窗口 -->
          <div class="flex flex-wrap gap-2 max-h-[132px] overflow-y-auto overscroll-contain app-custom-scroll pr-1">
            <span
              v-for="name in poolChips"
              :key="name"
              class="px-3 py-1.5 rounded-lg border text-sm cursor-move select-none transition-theme"
              :class="isInList(name)
                ? 'opacity-40 border-border bg-surface-hover text-text-muted'
                : 'border-info/40 bg-info/10 text-info hover:bg-info/20'"
              :draggable="!isInList(name)"
              @dragstart="onPoolDrag(name)"
              :title="isInList(name) ? '已在列表' : '拖入上方方框'"
            >{{ name }}</span>
          </div>
        </div>

        <div class="flex justify-end gap-2 pt-2 border-t border-border">
          <button class="bg-surface-hover px-4 py-2 rounded text-text" @click="cancel">取消</button>
          <button class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme" @click="save">保存设置</button>
        </div>

        <!-- 从表格导入：只填充当前弹窗的劳动项目列表，仍需点「保存设置」才落库 -->
        <ImportExcel
          v-if="importMounted"
          :visible="importVisible"
          :existingFields="importFields"
          :requiredFields="[['劳动项目', '项目', '劳动项目名称', '项目名称', '值日项目']]"
          :templateName="'值日设置标准导入表'"
          @import-data="onImportData"
          @cancel="importVisible = false"
        />
      </div>

      <!-- 人数不足：总槽位 < 班级学生数时提示 -->
      <ConfirmDialog
        :visible="slotWarningVisible"
        title="人数不足提示"
        :message="`共 ${totalSlotCount} 个值日位置，但班上有 ${studentCount} 名学生，有 ${studentCount - totalSlotCount} 名学生将会没有值日，是否继续？`"
        confirm-text="确定保存"
        cancel-text="取消"
        :show-cancel="true"
        @confirm="confirmSave"
        @cancel="slotWarningVisible = false"
      />

      <!-- 导入会整体替换当前劳动项目：覆盖前先确认（F02-11） -->
      <ConfirmDialog
        :visible="!!importTarget"
        title="覆盖当前劳动项目"
        :message="`导入将替换当前已填写的 ${localItems.length} 个劳动项目，是否继续？`"
        confirm-text="确定覆盖"
        cancel-text="取消"
        :show-cancel="true"
        @confirm="applyImport"
        @cancel="importTarget = null"
      />
  </DialogShell>
</template>

<script setup vapor>
import { ref, computed, watch, nextTick, defineAsyncComponent } from 'vue'
import axios from 'axios'
import '../../styles/dialog-transition.css'
import DialogShell from '../base/DialogShell.vue'
import IconGlyph from '../base/IconGlyph.vue'
import AppSwitch from '../base/AppSwitch.vue'
import AppSelect from '../base/AppSelect.vue'
import { useNotification } from '../../composables/useNotification.js'
import { useCardHeightAnimation } from '../../composables/useCardHeightAnimation.js'
import { watchVisibleHydrate } from '../../composables/watchVisibleHydrate.js'
import { resolveHeader, normalizeLoose } from '../../utils/importSheet.js'
// 值日列名的前端唯一来源（内置列 / 周期选项 / 任务分组 / 派生规则）
import { ALL_COLUMN, CYCLES, GROUP_TYPES, GROUP_TYPE_LABELS, MAX_GROUPS, bigColumnNames } from '../../utils/dutyColumns.js'

const loadImportExcel = () => import('../import-export/ImportExcel.vue')
const ImportExcel = defineAsyncComponent(loadImportExcel)
const loadConfirmDialog = () => import('../base/ConfirmDialog.vue')
const ConfirmDialog = defineAsyncComponent(loadConfirmDialog)

const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const DEFAULT_POOL = ['擦黑板', '倒垃圾', '拖地', '扫地', '摆桌子']

defineOptions({ name: 'DutySettingsDialog' })

const props = defineProps({
  visible: Boolean,
  days: { type: Array, default: () => ['周一', '周二', '周三', '周四', '周五'] },
  items: { type: Array, default: () => [] },
  // 班级学生数：用于保存时判断「总槽位是否小于学生数」
  studentCount: { type: Number, default: 0 },
  // 星期权重开关当前值（父组件持有，保存时回传）
  weekdayWeighted: { type: Boolean, default: false },
  // 当前模式：daily=日常值日（列=星期几）/ big=大扫除（列=分组名+全部）
  mode: { type: String, default: 'daily' },
  // 大扫除的模式配置（周期 / 星期几 / 分组维度 id），保存时回传
  config: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['save', 'cancel', 'update:weekdayWeighted'])

// 弹窗高度过渡：增删劳动项目、切日常/大扫除（时间设置整块换形）都会让卡片瞬跳。
// 这些变化来自插槽内容、组件内部看不到，所以交给 ResizeObserver 跟卡片自身高度 ——
// 与收据 / 访问记录 / 导出同款公用动画，见 composables/useCardHeightAnimation.js
const cardRef = ref(null)
useCardHeightAnimation(cardRef)

// 星期权重开关：直通父组件（父组件持有唯一状态），两个弹窗改一处两处同步。
// 注意：这是显示维度的偏好（存 localStorage），不随「保存设置」落库，
// 所以这里走 write-through —— 点了立刻生效，取消也不会把它退回去。
const weekdayWeighted = computed({
  get: () => props.weekdayWeighted,
  set: (v) => emit('update:weekdayWeighted', v),
})
function onWeekdayWeightedToggle(v) {
  weekdayWeighted.value = v
}

// 组件内部使用本地副本，避免直接修改父传入的 props/响应式数据
const localDays = ref([])
const localItems = ref([])
const customPool = ref([])
const weekDays = ref(WEEK)
const dragSource = ref(null) // { type: 'pool', name } 或 { type: 'box', index }
const overIndex = ref(-1)
const adding = ref(false)
const newPoolName = ref('')
const newInput = ref(null)
const slotWarningVisible = ref(false)
// 触发人数不足提示时的槽位数，供确认文案写明「共 X 个位置、缺 Y 人」
const totalSlotCount = ref(0)

// —— 大扫除模式：任务分组 + 时间设置 ——
// 列名由「任务分组（大组/小组）+ 数量」派生：第1大组…第N大组 + 内置的「全部」列。
// 组数存后端（settings.big），列名是它的纯函数，前后端都不单独存一份列名。
const localConfig = ref({ cycle: 'week', weekday: '周三', groupType: 'big', groupCount: 3 })
const nextBigDate = ref('')

const isBigMode = computed(() => props.mode === 'big')
const allColumn = ALL_COLUMN
const cycleOptions = CYCLES
const groupTypeOptions = GROUP_TYPES
const maxGroups = MAX_GROUPS
// 当前分组类型的显示名（大组 / 小组）
const groupTypeLabel = computed(() => GROUP_TYPE_LABELS[localConfig.value.groupType] || GROUP_TYPE_LABELS.big)

function cycleLabel(cycle) {
  const c = CYCLES.find((x) => x.value === cycle)
  return c ? c.label : '一周'
}

const poolChips = computed(() => [...DEFAULT_POOL, ...customPool.value])
const isInList = computed(() => (name) => localItems.value.some(it => it.name === name))

// 弹窗由父组件 `v-if="settingsMounted"` 懒挂载，而 settingsMounted 是在 visible 变 true 的
// 同一个 flush 里置真的 —— 也就是**首次挂载时 props.visible 已经是 true**，没有 false→true
// 的变化，不带 immediate 的 watch 一次都不会跑，本地副本一直是空数组：
// 用户看到「重启后第一次打开设置，星期一个都没勾、劳动项目全没了」（真实故障 2026-11-11）。
// immediate 由 composable 统一兜住（并可在 Node 里真跑），见 composables/watchVisibleHydrate.js。
watchVisibleHydrate(() => props.visible, () => {
  localDays.value = [...props.days]
  localItems.value = props.items.map(it => ({ name: it.name, difficulty: it.difficulty == null ? 0.6 : it.difficulty, count: it.count || 1 }))
  customPool.value = []
  adding.value = false
  newPoolName.value = ''
  dragSource.value = null
  overIndex.value = -1
  slotWarningVisible.value = false
  // 大扫除：本地副本 = 父组件传来的配置（周期 / 星期几 / 任务分组 / 数量）
  const c = props.config || {}
  localConfig.value = {
    cycle: c.cycle || 'week',
    weekday: c.weekday || '周三',
    groupType: GROUP_TYPE_LABELS[c.groupType] ? c.groupType : 'big',
    groupCount: Number(c.groupCount) || 0,
  }
  nextBigDate.value = ''
  if (isBigMode.value) {
    loadNextBigDate()
  }
})

// 下一次大扫除日期：由后端算（命中日计算必须单源，前端再算一份必然对不上）
async function loadNextBigDate() {
  try {
    const res = await axios.get('/api/duty/big-dates?mode=big')
    nextBigDate.value = (res.data && res.data.next) || ''
  } catch (e) { console.error(e) }
}

function isDayOn(d) { return localDays.value.includes(d) }
function removeItem(i) { localItems.value.splice(i, 1) }
// 项目池拖入
function onPoolDrag(name) { dragSource.value = { type: 'pool', name } }
// 列表内拖动排序
function onGripDrag(i) {
  if (i >= localItems.value.length) return
  dragSource.value = { type: 'box', index: i }
}
// 悬停在空区域（末尾追加）
function onBoxOver() {
  if (dragSource.value) overIndex.value = localItems.value.length
}
// 悬停在某一行
function onRowOver(i) {
  if (dragSource.value) overIndex.value = i
}
function onRowDrop(i) {
  if (!dragSource.value) return
  placeAt(i)
}
function onBoxDrop() {
  if (!dragSource.value) return
  placeAt(overIndex.value >= 0 ? overIndex.value : localItems.value.length)
}
function placeAt(targetIdx) {
  const idx = Math.max(0, Math.min(targetIdx, localItems.value.length))
  const source = dragSource.value
  if (source.type === 'pool') {
    if (!localItems.value.some(it => it.name === source.name)) {
      localItems.value.splice(idx, 0, { name: source.name, difficulty: 0.6, count: 1 })
    }
  } else if (source.type === 'box' && source.index !== idx) {
    const moved = localItems.value.splice(source.index, 1)[0]
    localItems.value.splice(idx, 0, moved)
  }
  dragSource.value = null
  overIndex.value = -1
}
function startAdd() {
  adding.value = true
  newPoolName.value = ''
  nextTick(() => { if (newInput.value) newInput.value.focus() })
}
function cancelAdd() {
  adding.value = false
  newPoolName.value = ''
}
function confirmAdd() {
  const name = (newPoolName.value || '').trim()
  if (name) {
    if (defaultPoolHas(name) || customPool.value.includes(name)) {
      adding.value = false
      newPoolName.value = ''
      return
    }
    customPool.value.push(name)
  }
  adding.value = false
  newPoolName.value = ''
}
function defaultPoolHas(name) { return DEFAULT_POOL.includes(name) }

// ==================== 从表格导入劳动项目 ====================
const importVisible = ref(false)
// 待确认覆盖的导入结果：校验通过后先存这里，确认后再替换当前项目列表（F02-11）
const importTarget = ref(null)
const importMounted = ref(false)
watch(importVisible, (v) => { if (v) importMounted.value = true })
const importFields = [
  { name: '劳动项目' },
  { name: '人数' },
  { name: '辛苦度' }
]
// 文本里取数字：先取阿拉伯数字（全角先归一），没有再认「两 / 六 / 十」等中文数字
const CN_DIGITS = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
function pickNumber(raw) {
  const s = String(raw == null ? '' : raw).normalize('NFKC').trim()
  const m = s.replace(/[，,]/g, '').match(/\d+(\.\d+)?/)
  if (m) return Number(m[0])
  const cn = s.match(/[一二两三四五六七八九十]/)
  return cn ? CN_DIGITS[cn[0]] : null
}
// 人数：接受「2」「2人」「两 名」「２人」等写法；提取不到数字时回退默认 1
function parseCount(raw) {
  if (raw == null || raw === '') return 1
  const n = pickNumber(raw)
  return n == null ? 1 : Math.max(1, Math.round(n) || 1)
}
// 辛苦度：接受「0.6」「60%」「6 成」「六成」等写法；0.6 为默认
function parseDifficulty(raw) {
  if (raw == null || raw === '') return 0.6
  const s = String(raw).normalize('NFKC')
  const n = pickNumber(s)
  if (n == null) return 0.6
  const value = s.includes('%') ? n / 100 : (/成/.test(s) ? n / 10 : n)
  return Number.isFinite(value) ? Math.max(0, value) : 0.6
}
function onImportData({ fields, rows }) {
  // 表头宽松匹配：劳动项目 / 项目 / 项目名称、人数 / 需要人数、辛苦度 / 难度 等
  const nameHeader = resolveHeader(fields, ['劳动项目', '项目', '劳动项目名称', '项目名称', '值日项目'])
  const countHeader = resolveHeader(fields, ['人数', '需要人数', '人数需求', '每班人数'])
  const diffHeader = resolveHeader(fields, ['辛苦度', '辛苦程度', '难度', '劳动强度'])
  if (!nameHeader) {
    useNotification().error('未识别到「劳动项目」列，请检查表头')
    return
  }
  const objects = rows.map(row => {
    const obj = {}
    fields.forEach((name, i) => { obj[name] = String(row[i] ?? '').trim() })
    return obj
  })
  const errors = []
  const next = []
  const seen = new Set()
  objects.forEach((obj, idx) => {
    const rowNo = idx + 1
    const name = obj[nameHeader]
    if (!name) { errors.push(`第 ${rowNo} 行缺少「劳动项目」`); return }
    const key = normalizeLoose(name)
    if (seen.has(key)) return // 同名项目（含多空格/全角写法）只取第一行，避免重复项
    seen.add(key)
    const count = parseCount(countHeader ? obj[countHeader] : '')
    const difficulty = parseDifficulty(diffHeader ? obj[diffHeader] : '')
    next.push({ name, difficulty, count })
  })
  if (errors.length) {
    useNotification().error(errors[0] + (errors.length > 1 ? `（共 ${errors.length} 处问题）` : ''))
    return
  }
  if (!next.length) return useNotification().info('没有可导入的劳动项目')
  // 校验通过才关导入弹窗；覆盖现有项目前先确认（F02-11）
  importVisible.value = false
  importTarget.value = next
}
// 确认覆盖后才真正替换当前劳动项目列表
function applyImport() {
  const next = importTarget.value
  importTarget.value = null
  if (!next) return
  localItems.value = next
  useNotification().success(`已导入 ${next.length} 个劳动项目，请确认后点「保存设置」`)
}
function buildPayload() {
  // 过滤空姓名
  const items = localItems.value
    .filter(it => (it.name || '').trim())
    .map(it => ({ name: it.name.trim(), difficulty: Number(it.difficulty) || 0, count: Math.max(1, Math.round(Number(it.count)) || 1) }))
  // 日常值日：天数按 周一到周日 固定顺序输出，避免因勾选顺序导致列乱序
  // 大扫除：列名由「组数」派生（后端算），前端不传列名，只传配置
  const payload = { items }
  if (isBigMode.value) {
    payload.config = {
      cycle: localConfig.value.cycle,
      weekday: localConfig.value.weekday,
      groupType: localConfig.value.groupType,
      groupCount: Math.max(0, Math.min(MAX_GROUPS, Math.round(Number(localConfig.value.groupCount)) || 0)),
    }
  } else {
    payload.days = WEEK.filter(d => localDays.value.includes(d))
  }
  return payload
}
// 总槽位 = 列数 × 每列人数。大扫除列名派生，列数按 bigColumnNames 算（与后端同规则）。
// 抽出来供行内提示与保存确认共用，避免两处口径漂移。
function slotCountOf(payload) {
  const perDay = payload.items.reduce((t, it) => t + it.count, 0)
  const columnCount = isBigMode.value
    ? bigColumnNames(payload.config.groupType, payload.config.groupCount).length
    : payload.days.length
  return columnCount * perDay
}
// 行内即时提示：当前表单装得下多少人 / 差几人（口径与保存确认一致）
const currentSlotCount = computed(() => slotCountOf(buildPayload()))
const capacityShortage = computed(() =>
  Math.max(0, props.studentCount - currentSlotCount.value)
)

function save() {
  const payload = buildPayload()
  // 空项目清单会让 perDay/total 都为 0，槽位校验被跳过，最终保存出一张没有行的值日表。
  if (!payload.items.length) {
    useNotification().error('请至少添加一个有效的劳动项目')
    return
  }
  // 日常值日至少勾选一天：0 列保存后，值日表页没有合法列可填 ——
  // 之前它会兜底显示周一~周五，然后整表保存被后端以「列名不在设置里」拒绝。
  if (!isBigMode.value && !payload.days.length) {
    useNotification().error('日常值日至少要勾选一天')
    return
  }
  const total = slotCountOf(payload)
  if (props.studentCount > 0 && total > 0 && total < props.studentCount) {
    totalSlotCount.value = total
    slotWarningVisible.value = true
    return
  }
  emit('save', payload)
}
function confirmSave() {
  slotWarningVisible.value = false
  emit('save', buildPayload())
}
function cancel() { emit('cancel') }
</script>

<style scoped>
.grip { cursor: grab; }
.grip:active { cursor: grabbing; }
</style>