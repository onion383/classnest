<template>
  <!-- MCP 提案弹窗：外部 AI 的写入请求都先落成提案，由人在这里确认或拒绝。
       两个栏目：未处理（要老师决策）/ 已处理（决策记录，可整批撤销，按条数保留）。
       与「MCP 访问记录」刻意分工，不是同一份数据的两个视图：
         · 那边是审计流水（读 + 已执行的写），不含被拒绝、过期、执行失败；
         · 这边是决策记录（四种结果都在），且只有这里能撤销。
       两处各写一份时间轴 CSS，不抽共用件：一边行高定长走虚拟滚动、一边随内容全量渲染，
       行高口径不同，合并只会把其中一边的取舍强加给另一边。
       自包含：打开时拉一次，可手动刷新；关闭后设置页不再为它维持轮询。 -->
  <DialogShell :visible="visible" :z-index="10070" overlay-class="bg-black/50" @overlay="close">
    <div class="dialog-card bg-surface rounded-lg border border-border shadow-lg p-5 flex flex-col mcp-dialog">
      <div class="flex items-center justify-between gap-3 mb-3 flex-shrink-0">
        <div class="flex items-center gap-1.5">
          <h3 class="text-lg font-bold text-text">MCP 提案</h3>
          <AppHelp aria-label="提案说明" :z-index="10075" :text="proposalHelp" />
        </div>
        <div class="flex items-center gap-3 flex-shrink-0">
          <button type="button" @click="refreshAll()" :disabled="busy || loading"
            class="btn-plain px-2.5 py-1 text-sm text-info disabled:opacity-40">刷新</button>
          <button class="dlg-close" title="关闭" @click="close">✕</button>
        </div>
      </div>

      <!-- 两栏：未处理带条数（有就去点），已处理只读 -->
      <div class="flex items-center gap-1 mb-3 flex-shrink-0">
        <button v-for="t in tabs" :key="t.value" type="button" @click="switchTab(t.value)"
          class="px-2.5 py-1 rounded text-sm transition-theme"
          :class="tab === t.value ? 'bg-bg-secondary text-text font-medium' : 'text-text-muted hover:text-text'">
          {{ t.label }}<span v-if="t.value === 'pending' && pending.length" class="text-warning"> {{ pending.length }}</span>
        </button>
      </div>

      <!-- 未处理：可确认 / 拒绝。卡片高度随 diff 变，所以自己一个容器、全量渲染 -->
      <div v-if="tab === 'pending'" class="flex-1 min-h-0 overflow-y-auto app-custom-scroll pr-1">
        <div class="space-y-2">
          <div v-for="p in pending" :key="p.proposal_id" class="bg-bg-secondary border rounded p-3"
            :class="isDanger(p) ? 'border-danger/50' : 'border-transparent'">
            <!-- 标题说「要改什么」，不用 AI 自填的 label：label 是调用方给的，
                 完全可以写「修正错别字」而实际删一行。操作名和表名是后端按数据翻出来的，骗不了人。 -->
            <div class="flex items-center justify-between gap-3">
              <p class="text-sm font-medium text-text min-w-0 truncate">{{ summaryOf(p) }}</p>
              <div class="flex items-center gap-1 flex-none">
                <span v-if="p.op_count > 1 && isDanger(p)"
                  class="text-[11px] px-1.5 py-0.5 rounded bg-danger/10 text-danger">含删除</span>
                <span v-if="hasMissing(p)"
                  class="text-[11px] px-1.5 py-0.5 rounded bg-danger/10 text-danger">行已不存在</span>
              </div>
            </div>

            <!-- 改动本体：要丢掉的值压暗（删除还加删除线），要写进去的值正常色，
                 一眼能看出「从什么变成什么」。英文表名一律不出现：后端已翻成中文。 -->
            <div class="mt-2 mb-2.5 space-y-0.5">
              <div v-for="(op, i) in p.ops" :key="i">
                <p v-if="p.op_count > 1" class="text-xs text-text-muted mb-0.5">{{ op.op_label }} · {{ op.table_label }}</p>
                <p v-for="f in op.fields" :key="f.col" class="text-sm text-text pl-3 leading-relaxed truncate"
                  :title="fieldText(op, f)">
                  <span class="text-text-muted">{{ f.col }}：</span>
                  <template v-if="op.operation === 'add'">
                    <span class="font-medium">{{ disp(f.after) }}</span>
                  </template>
                  <template v-else-if="op.operation === 'delete'">
                    <span class="text-text-muted line-through">{{ disp(f.before) }}</span>
                  </template>
                  <template v-else>
                    <span class="text-text-muted">{{ disp(f.before) }}</span>
                    <span class="text-text-muted"> → </span>
                    <span class="font-medium">{{ disp(f.after) }}</span>
                  </template>
                </p>
                <p v-if="op.fields.length === 0 && !op.missing" class="text-xs text-text-muted pl-3">没有可显示的字段</p>
              </div>
              <p v-if="p.more_ops" class="text-xs text-text-muted">还有 {{ p.more_ops }} 条操作未展开，确认前请先点「刷新」查看完整提案。</p>
            </div>

            <div class="flex gap-2">
              <button type="button" @click="decide(p.proposal_id, 'confirm')" :disabled="busy"
                class="px-3 py-1 rounded text-sm transition-theme disabled:opacity-50"
                :class="isDanger(p)
                  ? 'bg-danger hover:bg-danger-hover text-text-inverse'
                  : 'bg-primary hover:bg-primary-hover text-text-inverse'">{{ isDanger(p) ? '确认删除' : '确认执行' }}</button>
              <button type="button" @click="decide(p.proposal_id, 'reject')" :disabled="busy"
                class="bg-bg-secondary hover:bg-danger/20 text-text px-3 py-1 rounded text-sm transition-theme disabled:opacity-50">拒绝</button>
            </div>
            <!-- 条数/时间/AI 自填的说明放在最后一行小字：它是元信息，不该比改动本身更显眼。 -->
            <p class="text-[11px] text-text-muted mt-2 truncate">
              <span v-if="p.op_count > 1">{{ p.op_count }} 条 · </span>{{ fmtTime(p.created_at) }}<span v-if="p.label"> · {{ p.label }}</span>
            </p>
          </div>
          <p v-if="!pending.length && loading" class="text-sm text-text-muted py-8 text-center">正在读取提案…</p>
          <p v-else-if="!pending.length" class="text-sm text-text-muted py-8 text-center">
            {{ prefs.auto_confirm ? '自动执行已开启，新提案会直接执行，记录见「已处理」。' : '暂无待确认提案。' }}
          </p>
        </div>

        <!-- 已处理：决策时间轴。虚拟滚动下沉到 TimelineList（定高行），
             这里只声明行高与行内容。56 = 第一行 20（状态徽标 / 撤销按钮各带 py-0.5）
             + 间距 2 + 第二行 16 + 内边距 14（沿用「访问记录」原来的 7px 行内边距），
             实测 52、留 4px 余量；第二行缺失时由纵向居中吸收差异。 -->
      </div>

      <TimelineList v-else :items="done" :row-height="56" :key-of="(p) => p.proposal_id"
        :dot-class="dotClass" dot-fill="success" list-label="已处理提案">
        <template #row="{ item: p }">
          <div class="flex items-center gap-2">
            <span class="text-xs text-text-muted tabular-nums flex-none">{{ fmtTime(p.decided_at || p.created_at) }}</span>
            <span class="prop-act" :class="{ 'is-danger': isDanger(p) }">{{ actLabel(p) }}</span>
            <span class="text-sm text-text truncate">{{ titleText(p) }}</span>
            <span v-if="p.op_count > 1" class="text-xs text-text-muted flex-none">{{ p.op_count }} 条</span>
            <span class="ml-auto flex items-center gap-1 flex-none">
              <!-- 只有「已执行」需要后悔药：失败已整批回滚、拒绝与过期都没动数据。
                   撤销走「更改审查」同一套按 origin 整批回退（origin = proposal_id），
                   所以这里只加入口，不新建第二套撤销逻辑。 -->
              <button v-if="p.status === 'confirmed'" type="button" :disabled="!!undoingId"
                class="prop-undo text-xs px-1.5 py-0.5 rounded text-info hover:bg-info/10 transition-theme disabled:opacity-40"
                :title="flippedIds.has(p.proposal_id) ? '重做这次改动' : '撤销这次改动（数据回到执行前，可再重做）'"
                @click="toggleUndo(p)">{{ flippedIds.has(p.proposal_id) ? '重做' : '撤销' }}</button>
              <span class="text-xs px-1.5 py-0.5 rounded" :class="statusClass(p.status)">{{ statusLabel(p.status) }}</span>
            </span>
          </div>
          <p v-if="secondLine(p)" class="text-xs text-text-muted truncate mt-0.5" :title="secondLine(p)">{{ secondLine(p) }}</p>
        </template>
        <template #empty>
          <p v-if="loading" class="text-sm text-text-muted py-8 text-center">正在读取记录…</p>
          <p v-else class="text-sm text-text-muted py-8 text-center">暂无已处理记录。</p>
        </template>
      </TimelineList>

      <!-- 保留条数只作用于「已处理」：未处理的是确认队列，任何情况下都不会被裁掉 -->
      <div class="border-t border-border mt-3 pt-3 flex items-center gap-2 text-xs text-text-muted flex-shrink-0">
        <span>已处理保留</span>
        <AppSelect :model-value="prefs.proposal_keep" aria-label="已处理提案保留条数" :options="keepOptions" compact class="w-24"
          @change="onKeep" />
        <span class="ml-auto">{{ done.length }} 条</span>
      </div>
    </div>
  </DialogShell>
</template>

<script setup vapor>
import { computed, ref, watch } from 'vue'
import axios from 'axios'
import { useNotification } from '../../composables/useNotification.js'
import { formatDateTime } from '../../utils/dateTime.js'
import DialogShell from '../base/DialogShell.vue'
import TimelineList from '../base/TimelineList.vue'
import AppHelp from '../base/AppHelp.vue'
import AppSelect from '../base/AppSelect.vue'

const props = defineProps({
  visible: { type: Boolean, default: false },
})
const emit = defineEmits(['close', 'changed'])

const notify = useNotification()
const tabs = [
  { value: 'pending', label: '未处理' },
  { value: 'done', label: '已处理' },
]
const tab = ref('pending')
const pending = ref([])
const done = ref([])
// 后端默认 200；先给同一个值，避免下拉在首帧显示成空白
const prefs = ref({ proposal_keep: 0 })
const busy = ref(false)
const loading = ref(false)
// 已回退批次：刷新时以后端下发的 undone 为准（见 syncFlippedFromDone），
// 会话内再叠加本次点击的结果，保证重开窗口后界面与库里方向一致。
const flippedIds = ref(new Set())
const undoingId = ref('')

// 已处理列表的虚拟滚动在 TimelineList 里（定高行 + 垫片），这里不再自己算窗口：
// 行高只在模板上写一次（:row-height="56"），不再有第二个常量需要跟着改。

const proposalHelp = [
  '外部 AI 的写入请求不会直接落库，而是先变成一条提案。',
  '默认要点「确认执行」才真正写入；点「拒绝」丢弃。执行后可在「已处理」里就地撤销整批改动，撤销后还能重做。',
  '在设置里开启「自动执行提案」后，新提案不再进这一栏，直接执行并记入「已处理」；这些同样可以撤销。',
  '超过 24 小时未处理的会标记为过期，需让 AI 重新提交。',
  '已处理默认永久保留，系统不会自己删；可在下方改成只留最近若干条。未处理的不会因这个数字消失。',
  '「已处理」是决策记录：被拒绝、过期、执行失败的也在里面。读取与已执行的写入流水在「MCP 访问记录」，两处保留口径不同。',
].join('\n\n')

// 保留档位与后端范围对齐：0=永久（默认，系统不擅自删），50~2000 为限量。
// 当前值不在档位里时补一项，别让下拉显示成空。
const KEEP_BASE = [0, 50, 100, 200, 500, 1000, 2000]
const keepOptions = computed(() => {
  const cur = prefs.value.proposal_keep
  const nums = KEEP_BASE.includes(cur) ? KEEP_BASE : [...KEEP_BASE, cur].sort((a, b) => a - b)
  return nums.map((v) => ({ value: v, label: v === 0 ? '永久' : `${v} 条` }))
})

const STATUS_TEXT = { confirmed: '已执行', rejected: '已拒绝', failed: '失败', expired: '已过期' }
const STATUS_CLASS = {
  confirmed: 'bg-success/10 text-success',
  rejected: 'bg-surface-hover text-text-secondary',
  failed: 'bg-danger/10 text-danger',
  expired: 'bg-warning/10 text-warning',
}

// 每次打开都拉一次全量；关闭期间不再轮询（设置页摘要行负责显示条数）
watch(() => props.visible, (v) => {
  if (!v) return
  refreshAll({ notifyResult: false })
}, { immediate: true })

function close() { emit('close') }
function switchTab(v) {
  tab.value = v
  // 两栏各自一个滚动容器：切 tab 是卸载再挂载，滚动位置自然归零，不需要手动复位；
  // 切到已处理时补拉一次：确认动作之后列表已经变了，缓存的不作数。
  if (v === 'done') loadDone().catch(() => {}) // best-effort: 列表补拉失败不影响当前视图
}

// 提案卡片的显示口径：后端已把值归一（空→null、对象→JSON 文本、过长截断），
// 这里只负责「空值怎么说」和「怎么排成一行」，不重复做业务判断。
function disp(v) {
  return v === null || v === undefined || v === '' ? '（空）' : String(v)
}
// 一条字段改动：新增只给新值、删除只给旧值、修改给「改前 → 改后」
function fieldText(op, f) {
  if (op.operation === 'add') return `${f.col}：${disp(f.after)}`
  if (op.operation === 'delete') return `${f.col}：${disp(f.before)}`
  return `${f.col}：${disp(f.before)} → ${disp(f.after)}`
}
// 卡片标题：单条给「操作 · 中文表名」，批量给「批量 · N 处改动」。
// 两个值都是后端按数据翻出来的，不是调用方填的 —— 所以它比 label 可信，该放在最上面。
function summaryOf(p) {
  if (p.op_count > 1) return `批量 · ${p.op_count} 处改动`
  const op = (p.ops || [])[0]
  return op ? `${op.op_label} · ${op.table_label}` : '数据修改提案'
}

// ---- 时间轴条目的三段文字（已处理栏）----
// 与卡片不同，时间轴把「动作」「对象」「说明」拆成三段：动作做小标签、对象做标题、
// 说明落到第二行。信息量不变，但扫视时先看到「什么时候、动了哪张表」。
function actLabel(p) {
  if (p.op_count > 1) return '批量'
  const op = (p.ops || [])[0]
  return op ? (op.op_label || '修改') : '修改'
}
function titleText(p) {
  if (p.op_count > 1) return `${p.op_count} 处改动`
  const op = (p.ops || [])[0]
  if (!op) return '数据修改'
  return op.id ? `${op.table_label} #${op.id}` : op.table_label
}
// 第二行只在有内容时出现：结果的解释（失败/过期/已回退）优先，其次 AI 自填的 label。
// 行高固定，没有第二行时靠纵向居中吸收差异，不会出现"贴顶"。
function secondLine(p) {
  return [resultText(p), p.label].filter(Boolean).join(' · ')
}
// 圆点语义（通用状态名交给 TimelineList）：实心 = 数据留下了改动，空心 = 没有活跃改动
function dotClass(p) {
  if (p.status === 'failed') return 'is-danger'
  if (p.status === 'expired') return 'is-warn'
  if (p.status === 'rejected') return 'is-muted'
  if (flippedIds.value.has(p.proposal_id)) return 'is-muted'
  return ''
}
// 含删除的整卡标红：这是唯一「点下去就丢数据」的形态（虽然还能撤销回来）
function isDanger(p) {
  return (p.ops || []).some((op) => op.operation === 'delete')
}
// 行已被别处删掉：改动列表是空的，必须说明原因，否则看起来像卡片坏了
function hasMissing(p) {
  return (p.ops || []).some((op) => op.missing)
}
function statusLabel(s) { return STATUS_TEXT[s] || s || '未知' }
function statusClass(s) { return STATUS_CLASS[s] || 'bg-surface-hover text-text-secondary' }
// 只给「需要解释」的状态补一句；已执行/已拒绝的徽标本身已经说明结果
function resultText(p) {
  const r = p.result || {}
  if (p.status === 'failed') return r.error || '执行失败，数据已回滚'
  if (p.status === 'expired') return '超过 24 小时未处理'
  // 撤销是「把数据退回去」，不改提案自身的执行事实：状态仍是 confirmed，
  // 但必须让人看出「这一批改动已经退回去了」，否则会以为界面没反应。
  if (p.status === 'confirmed' && flippedIds.value.has(p.proposal_id)) return '改动已回退'
  return ''
}
function fmtTime(iso) {
  const dt = new Date(iso)
  return isNaN(dt.getTime()) ? String(iso || '') : formatDateTime(dt)
}

// 三个 load 都不再自己吞错：刷新按钮要把失败原因说出来（以前点刷新失败也毫无反馈，
// 列表保持旧内容，看起来像「刷新了但没变化」）。调用方各自决定是提示还是静默。
async function loadPending() {
  const r = await axios.get('/api/mcp/proposals', { params: { status: 'pending' } })
  pending.value = r.data.proposals || []
}
async function loadDone() {
  const r = await axios.get('/api/mcp/proposals', {
    // 0=永久保留（不裁剪）；界面仍只显示最近 200 条（列表后端 cap），保持既有口径
    params: { status: 'done', limit: prefs.value.proposal_keep || 200 },
  })
  done.value = r.data.proposals || []
  syncFlippedFromDone()
}
// 方向以后端为准：p.undone 是后端按撤销记录方向算出来的。只信会话内 Set 的话，
// 重开窗口 / 刷新后已回退的批次会重新显示成「已执行」，再点撤销实际 0 处改动
// （2026-12-11 审查 MCP-001）。
function syncFlippedFromDone() {
  const next = new Set()
  for (const p of done.value) if (p.undone === true) next.add(p.proposal_id)
  flippedIds.value = next
}
async function loadPrefs() {
  const r = await axios.get('/api/mcp/prefs')
  prefs.value = {
    proposal_keep: r.data.proposal_keep,
    auto_confirm: r.data.auto_confirm === true,
  }
}

// notifyResult=false 用于「打开弹窗时自动拉」：那时不该弹「已刷新」，
// 只有用户主动点按钮才给反馈。
async function refreshAll({ notifyResult = true } = {}) {
  loading.value = true
  try {
    const rs = await Promise.allSettled([loadPrefs(), loadPending(), loadDone()])
    if (!notifyResult) return
    const bad = rs.find((x) => x.status === 'rejected')
    if (bad) {
      const e = bad.reason || {}
      notify.error('刷新失败：' + (e.response?.data?.error || e.message || '未知原因'))
    } else {
      notify.success('已刷新')
    }
  } finally { loading.value = false }
}

async function onKeep(v) {
  const prev = prefs.value.proposal_keep
  prefs.value = { ...prefs.value, proposal_keep: Number(v) }
  try {
    const r = await axios.put('/api/mcp/prefs', { proposal_keep: Number(v) })
    prefs.value = { ...prefs.value, proposal_keep: r.data.proposal_keep }
    if (r.data.removed) notify.success(`已清理 ${r.data.removed} 条旧记录`)
    await loadDone()
    emit('changed')
  } catch (e) {
    prefs.value = { ...prefs.value, proposal_keep: prev }
    notify.error('保存保留条数失败：' + (e.response?.data?.error || e.message))
  }
}

async function decide(id, decision) {
  busy.value = true
  try {
    const r = await axios.post(`/api/mcp/proposals/${encodeURIComponent(id)}/decide`, { decision })
    if (r.data.status === 'failed') notify.error('执行失败：' + (r.data.result?.error || '未知原因'))
    else notify.success(decision === 'confirm' ? '已执行提案' : '已拒绝提案')
    // 提案已经处理完了，列表刷新失败不该把这次操作报成「处理失败」
    await Promise.all([loadPending(), loadDone()]).catch(() => {}) // best-effort: 提案已处理，列表刷新失败不报成处理失败
    emit('changed')
  } catch (e) { notify.error('处理提案失败：' + (e.response?.data?.error || e.message)) }
  finally { busy.value = false }
}

// 已执行提案的撤销 / 重做。走「更改审查」同一套按 origin 整批回退的接口，
// origin 就是 proposal_id（mcpProposalExec 登记撤销时传的就是它），所以后端零改动。
//
// 方向以「后端下发的 undone + 本次会话内点击过什么」为准：提案自身的状态仍是 confirmed
// （它确实执行过），撤销只翻撤销记录的方向，不回写提案表。
async function toggleUndo(p) {
  const id = p.proposal_id
  if (!id || undoingId.value) return
  undoingId.value = id
  const wasFlipped = flippedIds.value.has(id)
  try {
    const r = await axios.post(
      `/api/undo/origin/${encodeURIComponent(id)}/${wasFlipped ? 'redo' : 'undo'}`,
    )
    const n = Number(r.data.batch) || 0
    if (n === 0) {
      // 后端没有该方向的记录：这批改动已经不在可撤销/可重做状态（记录已被重做，
      // 或被之后的写入清空了 dir=0）。不能报「已撤销 0 处改动」——那是把空转说成成功。
      notify.info(wasFlipped ? '这批改动已经不在可重做状态' : '这批改动已经不在可撤销状态')
      // 刷新回后端真实方向：界面不再停留在与库相反的状态
      await loadDone().catch(() => {}) // best-effort: 刷新失败不改变「本次操作未生效」的结论
      return
    }
    // 换新 Set 而不是原地 add/delete：模板里用 .has() 判断，原地改不会触发重渲染
    const next = new Set(flippedIds.value)
    if (wasFlipped) next.delete(id)
    else next.add(id)
    flippedIds.value = next
    notify.success(wasFlipped ? `已重做 ${n} 处改动` : `已撤销 ${n} 处改动`)
    // 数据真的变了：通知外层刷新（设置页的提案摘要、以及各页面按域刷新）
    emit('changed')
  } catch (e) {
    notify.error((wasFlipped ? '重做' : '撤销') + '失败：' + (e.response?.data?.error || e.message))
  } finally { undoingId.value = '' }
}
</script>

<style scoped>
/* 弹窗固定尺寸：width/height 都写死（不再用 max-height）。
   两栏各有一个滚动容器（未处理是卡片列表、已处理是 TimelineList），卡片高度随 diff 变、
   已处理行定高 48px——若面板高度随内容伸缩，切「未处理/已处理」时窗口就会跳一下。
   固定高度后切换只有内容区重绘，外框一动不动。窄屏退到 92vw / 88vh 仍留边距。 */
.mcp-dialog { width: min(40rem, 92vw); height: min(80vh, 680px); max-height: none; }/* 行内「撤销 / 重做」：纯文字按钮。玻璃主题给所有 button 加了 1px 描边 + 荧光描边环
   （`:root:is([data-theme=glass]) button`，特异性 0,2,1，普通类压不住），11px 的小字会被
   包成一颗带光晕的胶囊，跟行尾的状态徽标挤成一团。按 .btn-plain 的同一手法在组件层收干净：
   不要边框、不要外发光、不要 ::before 荧光环；底色只在 hover 时出现。 */
.prop-undo {
  border: none !important;
  box-shadow: none !important;
}
.prop-undo::before {
  display: none !important;
  content: none !important;
}

/* 动作标签：已处理行的小标签（时间轴的行框与圆点在 TimelineList 里）。
   小号同色系，含删除的染红（与「含删除」的危险语义一致） */
.prop-act {
  flex: none;
  font-size: 11px;
  line-height: 1.5;
  padding: 0 6px;
  border-radius: 999px;
  color: color-mix(in srgb, var(--color-text, #111827) 75%, transparent);
  background: color-mix(in srgb, var(--color-text, #111827) 8%, transparent);
}
.prop-act.is-danger {
  color: color-mix(in srgb, var(--color-danger, #ef4444) 70%, var(--color-text, #111827));
  background: color-mix(in srgb, var(--color-danger, #ef4444) 14%, transparent);
}
</style>
