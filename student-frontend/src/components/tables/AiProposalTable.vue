<template>
  <!-- 快照还原：整库覆盖，强警示（文案由后端给出） -->
  <div v-if="isSnapshotRestore" class="rounded-lg border border-danger overflow-hidden">
    <div class="flex gap-3 px-3 py-2 text-xs border-b border-danger/40">
      <span class="text-text-muted flex-shrink-0 w-20 truncate">快照</span>
      <span class="text-text min-w-0 break-all">{{ proposal.snapshot }}</span>
    </div>
    <div class="px-3 py-2 text-xs text-danger leading-relaxed">
      {{ proposal.warning || '还原将覆盖当前全部数据，且无法撤销' }}
    </div>
  </div>
  <!-- 跨表批量操作：网格家族的整块写入单独还原；其余按表拆成各自的行状表格 -->
  <div v-else-if="isBatchOps" class="ai-proposal-hscroll">
   <div class="ai-proposal-hscroll-inner space-y-2">
    <div v-for="(op, gi) in batchGridOps" :key="'grid-' + gi" class="rounded-lg border border-border overflow-hidden px-3 py-2">
      <div class="text-text-muted text-xs mb-1">{{ TABLE_LABELS[op.table] || op.table }} · 网格预览</div>
      <AiGridPreview :table="op.table" :override="op.values" :label="op.label || proposal.label || ''" />
    </div>
    <div v-for="g in batchOpTables" :key="g.table" class="rounded-lg border border-border overflow-hidden">
      <div class="flex items-center gap-2 px-3 py-1.5 text-xs text-text-muted bg-surface-hover border-b border-border">
        <span>{{ TABLE_LABELS[g.table] || g.table }}</span>
        <span>（{{ g.rows.length }} 项）</span>
      </div>
      <DynamicTable
        :fields="g.fields"
        :rows="g.rows"
        :max-height="320"
        fit-content
        :min-table-width="batchOpTableMinWidth(g)"
        readonly
        hideFilter
        hideMoveButtons
        hideAddRow
        noRowDrag
      >
        <template #batchDiffCell="{ value }">
          <span v-if="value && typeof value === 'object' && value.changed" class="inline-flex flex-wrap items-center gap-1 rounded px-1.5 py-0.5 bg-warning/10 ring-1 ring-warning/30">
            <span class="text-text-muted line-through">{{ value.from }}</span>
            <span class="text-text-muted">→</span>
            <span class="text-text">{{ value.to }}</span>
          </span>
          <span v-else-if="value && typeof value === 'object' && value.to !== undefined" class="text-text">{{ value.to }}</span>
          <span v-else-if="value != null && value !== ''" class="text-text">{{ value }}</span>
          <span v-else class="text-text-muted">—</span>
        </template>
      </DynamicTable>
    </div>
   </div>
  </div>
  <!-- 技能提案（kind=skill）：新建/删除展示正文；更新改为按行级 diff，只列变更行 -->
  <div v-else-if="isSkill" class="rounded-lg border border-border overflow-hidden divide-y divide-border">
    <div class="flex gap-3 px-3 py-2 text-xs">
      <span class="text-text-muted flex-shrink-0 w-20 truncate">技能名</span>
      <span class="text-text min-w-0 break-all">{{ proposal.name }}</span>
    </div>
    <!-- 更新：行级 diff。按「行」计算改动量，只展示新增（+）/删除（-）的行，
         未改动的上下文行不铺开，避免把整篇正文再贴一遍 -->
    <template v-if="isSkillUpdate">
      <div class="flex items-center gap-4 px-3 py-1.5 text-xs">
        <span class="text-success">新增 {{ skillDiff.added }} 行</span>
        <span class="text-danger">删除 {{ skillDiff.removed }} 行</span>
      </div>
      <div v-if="skillDiffLines.length" class="px-3 py-2 max-h-60 overflow-auto font-mono text-xs leading-5">
        <div
          v-for="(l, i) in skillDiffLines"
          :key="i"
          class="whitespace-pre-wrap break-words"
          :class="l.type === 'add' ? 'text-success' : 'text-danger'"
        >{{ l.type === 'add' ? '+ ' : '- ' }}{{ l.text }}</div>
      </div>
      <div v-else class="px-3 py-2 text-xs text-text-muted">正文无变化</div>
    </template>
    <!-- 新建/删除：仍按原样展示正文 -->
    <template v-else>
      <div v-if="skillBefore" class="px-3 py-2">
        <div class="text-text-muted text-xs mb-1">原正文（将被覆盖）</div>
        <pre class="text-xs text-text-muted whitespace-pre-wrap break-words max-h-60 overflow-auto m-0 font-mono">{{ skillBefore }}</pre>
      </div>
      <div v-if="skillContent" class="px-3 py-2">
        <div class="text-text-muted text-xs mb-1">新正文</div>
        <pre class="text-xs text-text whitespace-pre-wrap break-words max-h-60 overflow-auto m-0 font-mono">{{ skillContent }}</pre>
      </div>
      <div v-if="proposal.operation === 'delete'" class="px-3 py-2 text-xs text-danger leading-relaxed">
        删除后该技能文件将从技能库移除，无法撤销。
      </div>
    </template>
  </div>
  <!-- 删除：展示库里现有记录，让用户看清将被删掉的是什么 -->
  <AiRecordTable v-else-if="isDelete" :table="proposal.table" :ids="deleteIds" />
  <!-- 前端设置提案：展示「设置项 → 新值」 -->
  <div v-else-if="isFront" class="rounded-lg border border-border overflow-hidden">
    <div class="flex gap-3 px-3 py-2 text-xs">
      <span class="text-text-muted flex-shrink-0 w-28 truncate">{{ frontLabel }}</span>
      <span class="text-text min-w-0 break-all">{{ frontValue }}</span>
    </div>
  </div>
  <!-- 整块写入且属于网格表：用只读 GridView 还原成网格预览（新值覆盖当前行的对应列） -->
  <AiGridPreview v-else-if="isGrid" :table="proposal.table" :override="proposal.values" :label="proposal.label" />
  <!-- 其它整块写入（如值日设置）：列出将被覆盖的列及其完整新值 -->
  <div v-else-if="isJson" class="ai-proposal-hscroll">
   <div class="ai-proposal-hscroll-inner rounded-lg border border-border overflow-hidden">
    <div class="flex gap-2 px-3 py-1.5 text-[11px] text-text-muted bg-surface-hover border-b border-border">
      <span class="w-20 flex-shrink-0">字段</span>
      <span class="w-16 flex-shrink-0">模式</span>
      <span class="w-24 flex-shrink-0">项</span>
      <span class="min-w-0 flex-1">旧值 → 新值</span>
    </div>
    <div v-for="(r, ri) in docRows" :key="ri" class="flex gap-2 px-3 py-1.5 text-xs border-b border-border last:border-b-0">
      <span class="w-20 flex-shrink-0 text-text-muted truncate" :title="r.field">{{ r.field }}</span>
      <span class="w-16 flex-shrink-0 text-text-muted truncate">{{ r.mode }}</span>
      <span class="w-24 flex-shrink-0 text-text truncate" :title="r.item">{{ r.item }}</span>
      <span class="min-w-0 flex-1 text-text break-all">
        <span v-if="r.from !== r.to" class="text-text-muted line-through">{{ r.from }}</span>
        <span v-if="r.from !== r.to" class="mx-1 text-text-muted">→</span>{{ r.to }}
      </span>
    </div>
   </div>
  </div>
  <!-- 批量修改：仍用通用行状表格，变更单元格走具名插槽显示「旧值划线 → 新值」并高亮 -->
  <div v-else-if="isBatchUpdate" class="ai-proposal-hscroll">
   <div class="ai-proposal-hscroll-inner rounded-lg border border-border overflow-hidden">
    <DynamicTable
      :fields="batchUpdateTable.fields"
      :rows="batchUpdateTable.rows"
      :max-height="320"
      fit-content
      :min-table-width="batchUpdateMinWidth"
      readonly
      hideFilter
      hideMoveButtons
      hideAddRow
      noRowDrag
    >
      <template #batchDiffCell="{ value }">
        <span v-if="value && typeof value === 'object' && value.changed" class="inline-flex flex-wrap items-center gap-1 rounded px-1.5 py-0.5 bg-warning/10 ring-1 ring-warning/30">
          <span class="text-text-muted line-through">{{ value.from }}</span>
          <span class="text-text-muted">→</span>
          <span class="text-text">{{ value.to }}</span>
        </span>
        <span v-else-if="value && typeof value === 'object' && value.to !== undefined" class="text-text">{{ value.to }}</span>
        <span v-else-if="value != null && value !== ''" class="text-text">{{ value }}</span>
        <span v-else class="text-text-muted">—</span>
      </template>
    </DynamicTable>
   </div>
  </div>
  <!-- 修改：优先展示「旧值 → 新值」对照，便于确认改了什么 -->
  <div v-else-if="isUpdateDiff" class="ai-proposal-hscroll">
   <div class="ai-proposal-hscroll-inner rounded-lg border border-border overflow-hidden divide-y divide-border">
    <div class="flex items-center gap-2 px-3 py-2 text-xs">
      <span class="text-text-muted flex-shrink-0">修改记录</span>
      <span class="text-text-muted flex-shrink-0">#{{ payload.id }}</span>
    </div>
    <div v-for="(d, i) in updateDiff" :key="i" class="flex items-center gap-2 px-3 py-2 text-xs">
      <span class="text-text-muted flex-shrink-0 w-24 truncate" :title="d.field">{{ d.field }}</span>
      <span class="min-w-0 flex-1 break-all text-text-muted line-through" :title="fmt(d.from, d.field)">{{ fmt(d.from, d.field) }}</span>
      <span class="text-text-muted flex-shrink-0">→</span>
      <span class="min-w-0 flex-1 break-all text-text" :title="fmt(d.to, d.field)">{{ fmt(d.to, d.field) }}</span>
    </div>
   </div>
  </div>
  <!-- 新增：把将要写入的字段横向列出（只读） -->
  <div v-else class="rounded-lg border border-border overflow-hidden">
    <DynamicTable
      :fields="fields"
      :rows="rows"
          :max-height="320"
          fit-content
          :min-table-width="proposalMinWidth"
          readonly
          hideFilter
          hideMoveButtons
      hideAddRow
      noRowDrag
    />
  </div>
</template>

<script setup vapor>
import { computed } from 'vue'
import DynamicTable from './DynamicTable/DynamicTable.vue'
import AiRecordTable from './AiRecordTable.vue'
import AiGridPreview, { GRID_TABLES } from './AiGridPreview.vue'
import { lineDiff } from '../../composables/ai/aiMessages.js'
import { buildBatchOpTables, buildBatchUpdateTable, buildDocPreviewRows, displayProposalField, selectBatchGridDocOps } from '../../utils/proposalPreviewRows.js'
// 设置项展示名与枚举值说明都与后端/AI 侧共用同一份真值（原先各手抄一份，加设置项时两边容易漏一处）
import { LABELS, FRONT_LABELS, FRONT_VALUE_LABELS, isHiddenProposalField } from '../../composables/ai/aiConstants.js'
// 表中文名取权限面板同一份真源（镜像在 aiConstants.LABELS），不再在这里手抄第二套。
// 未收录的表原样显示 key。
const TABLE_LABELS = LABELS

// 写提案预览：新增/修改展示「将要写入的值」，删除展示「将被删除的那条记录」
defineOptions({ name: 'AiProposalTable' })

const props = defineProps({
  proposal: { type: Object, required: true },
})

// 整库快照还原提案（kind=snapshot_restore）：覆盖全部数据，须强警示
const isSnapshotRestore = computed(() => props.proposal.kind === 'snapshot_restore')
// 跨表批量操作提案（kind=batch_ops）：整块写入网格家族的 op 改走网格预览，
// 其余按表拆成各自的行状表格（一张表一个 DynamicTable），不再只显示截断摘要。
const isBatchOps = computed(() => props.proposal.kind === 'batch_ops')
const batchGridOps = computed(() => selectBatchGridDocOps(props.proposal.ops || [], GRID_TABLES))
const batchOpTables = computed(() => {
  const gridOps = new Set(batchGridOps.value)
  const ops = (Array.isArray(props.proposal.ops) ? props.proposal.ops : []).filter((op) => !gridOps.has(op))
  return buildBatchOpTables(ops, isHiddenProposalField)
})
const batchOpTableMinWidth = (g) => Math.max(560, Math.min(1600, g.fields.length * 120))
// 表格高度交给 DynamicTable 的 fit-content：按内容自然长，超过 320px 才内部滚动。
const isDelete = computed(() => props.proposal.operation === 'delete')
// 技能提案（kind=skill）：新建/更新/删除技能库里的 md 指令文件
const isSkill = computed(() => props.proposal.kind === 'skill')
// 将要写入的新正文（删除无正文）
const skillContent = computed(() => isSkill.value && props.proposal.operation !== 'delete' ? String(props.proposal.content || '') : '')
// 原正文（更新/删除时后端附带 before）
const skillBefore = computed(() => isSkill.value && props.proposal.before ? String(props.proposal.before) : '')
// 更新技能（markdown）：原正文与新正文都存在，改为按行计算的行级 diff 展示
const isSkillUpdate = computed(() => {
  return isSkill.value && props.proposal.operation === 'update' && !!skillBefore.value && !!skillContent.value
})
// 行级 diff 结果：{ added, removed, lines:[{type,text}] }
const skillDiff = computed(() => isSkillUpdate.value ? lineDiff(skillBefore.value, skillContent.value) : null)
// 只展示「变更的行」（新增/删除），未改动的上下文行不再铺开，避免又贴一遍全文
const skillDiffLines = computed(() => skillDiff.value ? skillDiff.value.lines.filter((l) => l.type !== 'ctx') : [])
// 前端设置提案（主题/日夜模式等）
const isFront = computed(() => props.proposal.kind === 'front')
const frontLabel = computed(() => FRONT_LABELS[props.proposal.key] || props.proposal.key || '设置')
const frontValue = computed(() => {
  const v = props.proposal.value
  if (typeof v === 'boolean') return v ? '开启' : '关闭'
  if (v == null) return '空'
  return FRONT_VALUE_LABELS[v] || String(v)
})
// 整块写入提案（非行式表）：values 为「列名 → 该列完整新值」
const isJson = computed(() => props.proposal.kind === 'json')
// 整块写入且表属于网格家族时，用 GridView 网格预览
const isGrid = computed(() => isJson.value && GRID_TABLES.includes(props.proposal.table))
const jsonValues = computed(() => {
  const v = props.proposal.values
  if (!v || typeof v !== 'object') return {}
  // 整块写入同样是「列名 → 值」，内部外键/技术列不展示（仍会照常落库）
  const out = {}
  for (const k of Object.keys(v)) if (!isHiddenProposalField(k)) out[k] = v[k]
  return out
})
// doc 类提案不能整块 JSON.stringify：按「字段 → 模式 → 项」展开成旧值/新值表格。
const jsonBefore = computed(() => {
  const b = props.proposal.before
  if (!b || typeof b !== 'object' || Array.isArray(b)) return {}
  const out = {}
  for (const k of Object.keys(b)) if (!isHiddenProposalField(k)) out[k] = b[k]
  return out
})
const docRows = computed(() => buildDocPreviewRows(jsonValues.value, jsonBefore.value))
const isBatch = computed(() => !!props.proposal.batch)
// 批量修改提案（operation=update 且 batch，后端附 diffs:[{id,diff}]）：逐行展示对照
const isBatchUpdate = computed(() => {
  return props.proposal.operation === 'update' && props.proposal.batch === true
    && Array.isArray(props.proposal.diffs) && props.proposal.diffs.length > 0
})
// 每行 diff 里只保留业务字段：内部外键/排序等不展示
const batchUpdateDiffs = computed(() => isBatchUpdate.value
  ? props.proposal.diffs.map((u) => ({ ...u, diff: (u.diff || []).filter((d) => !isHiddenProposalField(d.field)) }))
  : [])
// 行式表格：列 = 所有变更字段并集，行 = 每条记录；单元格自带旧值/新值与高亮标记。
// 字段带 slot=batchDiffCell，直接复用 DynamicTable 的列宽/滚动/只读行为。
const batchUpdateTable = computed(() => {
  const built = buildBatchUpdateTable(batchUpdateDiffs.value)
  return {
    fields: [{ name: '记录' }, ...built.columns.map((name) => ({ name, slot: 'batchDiffCell' }))],
    rows: built.rows.map((r) => {
      const row = { 记录: `#${r.id}`, _rowKey: r.id }
      for (const [name, cell] of Object.entries(r.cells)) row[name] = cell
      return row
    }),
  }
})
const batchUpdateMinWidth = computed(() => Math.max(560, Math.min(1600, batchUpdateTable.value.fields.length * 140)))
// 修改提案的「旧值 → 新值」对照（后端在 update 提案里附带 diff）
const isUpdateDiff = computed(() => props.proposal.operation === 'update' && Array.isArray(props.proposal.diff) && props.proposal.diff.length > 0)
const updateDiff = computed(() => isUpdateDiff.value ? props.proposal.diff.filter((d) => !isHiddenProposalField(d.field)) : [])
const payload = computed(() => {
  const d = props.proposal.data
  return d && typeof d === 'object' ? d : {}
})
// update 的提案数据是 { id, changes }，只展示 id 与要改的字段
const changedFields = computed(() => {
  const c = payload.value.changes
  return c && typeof c === 'object' ? c : {}
})
const batchRows = computed(() => {
  return Array.isArray(payload.value.rows) ? payload.value.rows : []
})
// 内部字段（外键/排序/时间戳/技术标记）不出现在提案表列头；业务列原样保留。
// 只过滤展示列，不改 rows / 提案数据本身——确认后仍按原 payload 落库。
const visibleNames = (names) => names.filter((n) => !isHiddenProposalField(n)).map((name) => ({ name }))
const fields = computed(() => {
  if (props.proposal.operation === 'update') {
    return visibleNames(['id', ...Object.keys(changedFields.value)])
  }
  // 批量新增：各行列可能不同，取并集并保持首次出现的顺序
  if (isBatch.value) {
    const keys = []
    for (const r of batchRows.value) {
      for (const k of Object.keys(r || {})) if (!keys.includes(k)) keys.push(k)
    }
    return visibleNames(keys)
  }
  return visibleNames(Object.keys(payload.value))
})
// 仅用于展示：把布尔字段翻成「是/否」，原 proposal.payload 不动。
function displayRow(row) {
  const out = {}
  for (const [k, v] of Object.entries(row || {})) out[k] = displayProposalField(k, v)
  return out
}
const rows = computed(() => {
  if (props.proposal.operation === 'update') {
    return [{ ...displayRow(changedFields.value), id: payload.value.id, _rowKey: payload.value.id }]
  }
  if (isBatch.value) {
    return batchRows.value.map((r, i) => ({ ...displayRow(r), _rowKey: i }))
  }
  return [{ ...displayRow(payload.value), _rowKey: 1 }]
})
const deleteIds = computed(() => {
  // 批量删除：data.ids 为待删除的 id 列表，全部列出让用户看清将被删掉的记录
  if (isBatch.value && Array.isArray(payload.value.ids)) {
    return payload.value.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
  }
  const id = Number(payload.value.id)
  return Number.isInteger(id) && id > 0 ? [id] : []
})
// 窄容器（尤其 AI 悬浮窗）里给表格留够列宽，超出的部分交给 wrapper 横向滚动；
// 否则单元格会按「单字一行」硬挤，提案内容没法看。列越多留得越宽，设上限防止极端提案撑爆 DOM。
const proposalMinWidth = computed(() => Math.max(560, Math.min(1600, fields.value.length * 120)))

// 修改对照的单值展示：布尔字段先翻成「是/否」，空值显示为「空」，对象/数组转 JSON
function fmt(v, field) {
  const shown = displayProposalField(field, v)
  if (shown == null || shown === '') return '空'
  return typeof shown === 'object' ? JSON.stringify(shown) : String(shown)
}
</script>

<style scoped>
/* 非表格类提案（批量操作 / 字段对照 / JSON 值）在窄容器里同样用横向滚动，
   不让“字段名 : 值”被挤成单字竖排。内层固定下界，外层才是滚动容器。 */
.ai-proposal-hscroll {
  overflow-x: auto;
  overscroll-behavior-x: contain;
}
.ai-proposal-hscroll-inner {
  min-width: 560px;
}
</style>
