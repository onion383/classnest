<template>
  <!-- 导出聊天记录：选择消息（可展开/勾选/按角色筛选）→ 导出范围 → 格式 + 文件名（外观沿用导出表格弹窗） -->
  <DialogShell :visible="visible" :z-index="10001" @overlay="cancel">
    <div class="bg-surface p-5 rounded-lg shadow-card border border-border dialog-card chat-card flex flex-col relative">
      <h3 class="text-lg font-bold mb-3">导出聊天记录</h3>

      <!-- 选择对话：只在调用方给了会话清单时出现（数据导出面板的「AI 对话」、数据管理的会话列表）。
           「全部对话」= 按会话分批拉取消息后拼成一张表，每行多一列「对话」用于区分；
           顺序是调用方给的会话顺序 + 会话内原有顺序，不按时间重排（也不带时间列）。 -->
      <div v-if="convOptions.length" class="mb-4">
        <p class="font-semibold mb-2">选择对话：</p>
        <AppSelect v-model="pickedConv" aria-label="选择对话" class="w-full" :options="convOptions" />
      </div>

      <!-- 消息勾选区：AI 消息表导出时整块隐藏（那是「整表备份」，不该让人一条条挑），
           只留对话选择 / 导出范围 / 格式 / 文件名。 -->
      <div v-if="!hideMessagePicker" class="mb-4 flex flex-col min-h-0">
        <div class="flex items-center justify-between mb-2">
          <p class="font-semibold">选择聊天记录：</p>
          <div class="flex items-center gap-1">
            <button
              v-for="f in FILTERS" :key="f.value"
              @click="filter = f.value"
              class="text-xs px-2.5 py-1 rounded-md border transition-theme cursor-pointer"
              :class="filter === f.value ? 'border-primary text-primary' : 'border-border text-text-muted hover:text-text'"
            >{{ f.label }}</button>
          </div>
        </div>

        <div v-if="loading" class="text-sm text-text-muted py-6 text-center">正在加载聊天记录…</div>
        <div v-else-if="!visibleMsgs.length" class="text-sm text-text-muted py-6 text-center">没有可导出的聊天记录</div>
        <div v-else ref="listRef" class="msg-list border border-border rounded-lg overflow-y-auto app-custom-scroll">
          <div
            v-for="m in visibleMsgs" :key="m.id"
            class="msg-row flex items-start gap-2 px-2.5 py-2 border-b border-border last:border-b-0"
          >
            <input type="checkbox" class="mt-1 shrink-0" :aria-label="`选择消息：${(m.content || '（无内容）').slice(0, 20)}`" :checked="isSelected(m.id)" @change="toggle(m.id)" />
            <span
              v-if="showConvTag"
              class="shrink-0 text-[11px] leading-5 px-1.5 rounded mt-0.5 max-w-[7rem] truncate conv-tag"
              :title="m.convTitle || '未命名对话'"
            >{{ m.convTitle || '未命名对话' }}</span>
            <span
              class="shrink-0 text-[11px] leading-5 px-1.5 rounded mt-0.5"
              :class="m.role === 'user' ? 'role-user' : 'role-ai'"
            >{{ m.role === 'user' ? '用户' : 'AI回复' }}</span>
            <div class="flex-1 min-w-0">
              <div v-if="!isExpanded(m.id)" class="text-sm text-text truncate">{{ m.content || '（无内容）' }}</div>
              <div v-else class="text-sm text-text whitespace-pre-wrap break-words">{{ m.content || '（无内容）' }}</div>
            </div>
            <button
              v-if="isLong(m)"
              @click="toggleExpand(m.id)"
              class="shrink-0 text-xs text-primary hover:underline cursor-pointer mt-0.5"
            >{{ isExpanded(m.id) ? '收起' : '展开' }}</button>
          </div>
        </div>
        <div v-if="!loading && visibleMsgs.length" class="flex items-center justify-between mt-1.5 text-xs text-text-muted">
          <label class="flex items-center gap-1 cursor-pointer">
            <input type="checkbox" :checked="allSelected" @change="toggleAll" /> 全选（当前筛选）
          </label>
          <span>已选 {{ selectedIds.length }} / {{ msgs.length }} 条</span>
        </div>
      </div>
      <CustomScrollbar v-if="!hideMessagePicker" :target="listRef" />

      <div class="mb-4">
        <p class="font-semibold mb-2">导出范围：</p>
        <AppSelect v-model="range" aria-label="导出范围" class="w-full" :options="RANGES" />
      </div>

      <div class="mb-4">
        <p class="font-semibold mb-2">导出格式：</p>
        <AppSelect v-model="exportFormat" aria-label="导出格式" class="w-full" :options="FORMAT_OPTIONS" no-scroll />
      </div>

      <div class="mb-4">
        <label class="font-semibold block mb-1">文件名</label>
        <input v-model="filename" class="filename-input border border-border bg-surface text-text p-2 w-full !rounded-[12px]" aria-label="文件名" />
      </div>

      <div class="text-right">
        <button @click="cancel" class="bg-surface-hover text-text border border-border px-4 py-1.5 rounded-lg mr-2 cursor-pointer">取消</button>
        <button @click="doExport" :disabled="exporting || !selectedIds.length" class="bg-info text-text-inverse border-none px-4 py-1.5 rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">{{ exporting ? '导出中…' : '导出' }}</button>
      </div>
    </div>
  </DialogShell>
</template>

<script setup vapor>
import { ref, computed, watch } from 'vue'
import axios from 'axios'
import AppSelect from '../base/AppSelect.vue'
import DialogShell from '../base/DialogShell.vue'
import CustomScrollbar from '../base/CustomScrollbar.vue'
import { useNotification } from '../../composables/useNotification'
import { parseMessages } from '../../composables/ai/aiMessages.js'
import { runTableExport, FORMAT_OPTIONS, FORMAT_LABELS } from '../../composables/exportFormats.js'
import '../../styles/dialog-transition.css'

// 单条消息正文超过该长度即提供「展开」按钮（预览只显示一行，展开看全文）
const PREVIEW_MAX = 60

defineOptions({ name: 'ExportChatDialog' })
const props = defineProps({
  visible: { type: Boolean, default: false },
  conversationId: { type: [Number, String], default: null },
  conversationName: { type: String, default: '' },
  // 会话清单（[{ id, title }]）：给了就出现「选择对话」下拉，可选「全部对话」。
  // 不给则沿用老行为——只导 conversationId 这一个会话。
  conversations: { type: Array, default: () => [] },
  // 隐藏「选择聊天记录」整块（勾选 / 角色筛选 / 全选）：数据导出面板的「AI 消息」
  // 是整表备份，不需要一条条挑；AI 对话那条仍然保留勾选。
  hideMessagePicker: Boolean,
})
const emit = defineEmits(['update:visible'])
const { success: notifySuccess, error: notifyError, info: notifyInfo } = useNotification()

const FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'user', label: '仅用户' },
  { value: 'ai', label: '仅AI回复' },
]
const RANGES = [
  { value: 'content', label: '仅最后输出内容' },
  { value: 'reasoning', label: '仅思维链' },
  { value: 'all', label: '全部' },
]

const loading = ref(false)
const msgs = ref([])
const selectedIds = ref([])
const expandedIds = ref([])
const filter = ref('all')
const range = ref('content')
const exportFormat = ref('md')
const filename = ref('')
const exporting = ref(false)
// 当前选中的对话：'all' 或某个会话 id。仅在 props.conversations 非空时有意义
const pickedConv = ref('all')
// 消息列表滚动容器（自定义滚动条的目标）
const listRef = ref(null)

// 「全部对话」排在最前；只有一个会话时不必给「全部」（它就是那一个）
const convOptions = computed(() => {
  const list = props.conversations.map((c) => ({ value: c.id, label: c.title || '未命名对话' }))
  return list.length > 1 ? [{ value: 'all', label: `全部对话（${list.length} 个）` }, ...list] : list
})
const isAllConv = computed(() => props.conversations.length > 1 && pickedConv.value === 'all')
// 消息行里是否显示对话名：只在「全部」时显示，单会话时那列是废话
const showConvTag = computed(() => isAllConv.value)

// 本次要拉哪些会话的消息
function targetConversations() {
  if (!props.conversations.length) {
    return props.conversationId == null ? [] : [{ id: props.conversationId, title: props.conversationName }]
  }
  if (pickedConv.value === 'all') return props.conversations
  const one = props.conversations.find((c) => String(c.id) === String(pickedConv.value))
  return one ? [one] : []
}

const visibleMsgs = computed(() => {
  if (filter.value === 'user') return msgs.value.filter((m) => m.role === 'user')
  if (filter.value === 'ai') return msgs.value.filter((m) => m.role === 'assistant')
  return msgs.value
})
const allSelected = computed(() => {
  const vis = visibleMsgs.value
  return !!vis.length && vis.every((m) => selectedIds.value.includes(m.id))
})

// 打开时初始化（onOpen 里自己拉一次）。切换对话时也重拉，但**不能**再拉一次已经拉过的那个：
// 原先用 suppressReload 布尔挡重复，可 Vue 的 watcher 回调走 pre 队列（异步），
// onOpen 里「置 true → 改 pickedConv → 立刻复位 false」三步都在回调执行之前跑完，
// 回调醒来时标志已是 false → 打开弹窗会请求两遍消息。
// 改成比对「上次已加载的选择」：onOpen 与 watcher 两个入口都先写这个值，
// 晚到的回调发现值没变就直接返回，不依赖任何时序。
let lastLoadedConv = null
watch(() => props.visible, (v) => { if (v) onOpen() }, { immediate: true })

function isSelected(id) { return selectedIds.value.includes(id) }
function isExpanded(id) { return expandedIds.value.includes(id) }
function isLong(m) { return (m.content || '').length > PREVIEW_MAX || /[\r\n]/.test(m.content || '') }
function toggle(id) {
  const i = selectedIds.value.indexOf(id)
  if (i >= 0) selectedIds.value.splice(i, 1)
  else selectedIds.value.push(id)
}
function toggleExpand(id) {
  const i = expandedIds.value.indexOf(id)
  if (i >= 0) expandedIds.value.splice(i, 1)
  else expandedIds.value.push(id)
}
function toggleAll() {
  const vis = visibleMsgs.value
  if (allSelected.value) {
    selectedIds.value = selectedIds.value.filter((id) => !vis.some((m) => m.id === id))
  } else {
    for (const m of vis) { if (!selectedIds.value.includes(m.id)) selectedIds.value.push(m.id) }
  }
}
// 消息里承载的思维链：优先取 process.reasoning，其次从「思考」步骤拼接
function reasoningOf(m) {
  if (m.reasoning && String(m.reasoning).trim()) return String(m.reasoning).trim()
  const steps = Array.isArray(m.steps) ? m.steps : []
  return steps.filter((s) => s.kind === 'reason' && s.text).map((s) => s.text).join('\n\n').trim()
}
// 切换对话时重拉消息：只在「弹窗开着且确实换了选择」时触发
watch(pickedConv, () => {
  if (!props.visible || pickedConv.value === lastLoadedConv) return
  lastLoadedConv = pickedConv.value
  filename.value = defaultName()
  loadMessages()
})

function defaultName() {
  if (isAllConv.value) return '聊天记录'
  const one = targetConversations()[0]
  return (one && one.title) || props.conversationName || '聊天记录'
}
function onOpen() {
  filter.value = 'all'
  range.value = 'content'
  exportFormat.value = 'md'
  expandedIds.value = []
  selectedIds.value = []
  exporting.value = false
  // 从数据管理的会话列表进来：默认选中的就是点的那一条；从数据导出面板进来（没传 id）：默认全部
  pickedConv.value = props.conversations.length
    ? (props.conversationId != null ? props.conversationId : 'all')
    : 'all'
  // 先记账再拉：pickedConv 的变化会把 watcher 排进 pre 队列，它醒来看到值相同就跳过
  lastLoadedConv = pickedConv.value
  filename.value = defaultName()
  loadMessages()
}
// 拉一个会话的消息，整理成导出用的扁平结构
async function fetchOne(conv, seqRef) {
  const { data } = await axios.get(`/api/ai/conversations/${conv.id}/messages`)
  return parseMessages(data.data)
    .map((m) => ({
      id: m._id != null ? m._id : `x${conv.id}-${seqRef.n++}`,
      convTitle: conv.title || '',
      role: m.role,
      content: (m.content || '').trim(),
      reasoning: reasoningOf(m),
    }))
    .filter((m) => m.content || m.reasoning)
}
async function loadMessages() {
  msgs.value = []
  const targets = targetConversations()
  if (!targets.length) return
  loading.value = true
  try {
    const seqRef = { n: 0 }
    const out = []
    // 全部对话时按 4 个一批并发：会话多时一口气全发会同时占满连接池，
    // 反而让「正在加载」卡在最后几个上；串行又太慢。
    for (let i = 0; i < targets.length; i += 4) {
      const parts = await Promise.all(targets.slice(i, i + 4).map((c) => fetchOne(c, seqRef)))
      for (const p of parts) out.push(...p)
    }
    msgs.value = out
    selectedIds.value = out.map((m) => m.id)
  } catch (err) {
    // 失败不能显示成「没有可导出的聊天记录」：区分故障与空数据（F02-10）
    msgs.value = []
    const msg = (err && err.response && err.response.data && err.response.data.error) || (err && err.message)
    notifyError(msg ? '读取聊天记录失败：' + msg : '读取聊天记录失败，请重试')
  }
  finally { loading.value = false }
}
// 依据导出范围拼出二维数据（列 + 行）；「全部对话」时前面多一列对话名，
// 否则几十个会话的消息混在一张表里，看不出哪句属于哪段对话
function buildTable() {
  const sel = msgs.value.filter((m) => selectedIds.value.includes(m.id))
  const role = (m) => (m.role === 'user' ? '用户' : 'AI回复')
  const head = showConvTag.value ? ['对话'] : []
  const row = (m, ...cells) => (showConvTag.value ? [m.convTitle || '', ...cells] : cells)
  if (range.value === 'reasoning') return { columns: [...head, '角色', '思维链'], rows: sel.map((m) => row(m, role(m), m.reasoning)) }
  if (range.value === 'all') return { columns: [...head, '角色', '内容', '思维链'], rows: sel.map((m) => row(m, role(m), m.content, m.reasoning)) }
  return { columns: [...head, '角色', '内容'], rows: sel.map((m) => row(m, role(m), m.content)) }
}
function cancel() { emit('update:visible', false) }
async function doExport() {
  if (exporting.value) return
  const sel = msgs.value.filter((m) => selectedIds.value.includes(m.id))
  if (!sel.length) { notifyInfo('请至少选择一条聊天记录'); return }
  if (range.value === 'reasoning' && !sel.some((m) => m.reasoning)) {
    notifyInfo('所选聊天记录中没有思维链内容'); return
  }
  const name = (filename.value || '').trim() || '聊天记录'
  exporting.value = true
  try {
    const { columns, rows } = buildTable()
    const saved = await runTableExport({ format: exportFormat.value, columns, rows, filename: name, title: name })
    // saved 为空串：用户在系统保存对话框中点了取消（或保存失败），保留弹窗便于重新导出
    if (saved) {
      notifySuccess(`已成功导出 ${FORMAT_LABELS[exportFormat.value] || '文件'}`)
      emit('update:visible', false)
    }
  } catch (err) {
    console.error('导出失败:', err)
    // 带出后端可读原因（参数/权限/文件占用），与 ExportMarkdownDialog / ExportExcel 同口径（F02-06）
    const msg = (err && err.response && err.response.data && err.response.data.error) || (err && err.message)
    notifyError(msg ? '导出失败：' + msg : '导出失败，请重试')
  } finally {
    exporting.value = false
  }
}
</script>

<style scoped>
.chat-card {
  width: 640px;
  max-width: 92vw;
}
.msg-list {
  max-height: 40vh;
}
.msg-row:hover {
  background: var(--color-surface-hover, rgba(0, 0, 0, 0.04));
}
.role-user {
  background: color-mix(in srgb, var(--color-primary) 16%, transparent);
  color: var(--color-primary-ink, var(--color-primary));
}
.role-ai {
  background: color-mix(in srgb, var(--color-success, #10b981) 18%, transparent);
  color: var(--color-success, #10b981);
}
/* 「全部对话」时每行前面的对话名：弱化处理，别和角色标签抢注意力 */
.conv-tag {
  background: color-mix(in srgb, var(--color-text-muted, #6b7280) 12%, transparent);
  color: var(--color-text-muted, #6b7280);
}
.filename-input {
  transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}
.filename-input:focus {
  border-color: #3b82f6 !important;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.28) !important;
  outline: none;
  /* 背景保持主题的 bg-surface，不写死近白：夜间白底浅字约 1.1:1 */
}
</style>
