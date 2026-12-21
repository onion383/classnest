<template>
  <!-- data-cadre-item：拖拽时整体平移的单元 = 职务行 + 它的子容器（整块让位/落位都按它算高度） -->
  <div :data-cadre-item="node.id">
    <!-- 职务行：母/子职务统一用蓝色标记，靠缩进区分层级 -->
    <div
      :data-row-id="node.id"
      :data-cadre-sort="sortGroup"
      class="flex flex-wrap items-center gap-2 px-3 py-1.5 my-1.5 rounded-md text-text-inverse text-sm cursor-default transition-shadow duration-150"
      :class="[level === 0 ? 'row-root' : 'bg-primary cadre-row-child', selectedId === node.id ? 'row-selected' : '']"
      @mousedown="onRowMouseDown"
      @dragover.prevent
      @drop.prevent.stop="onDropRow($event)"
    >
      <!-- 折叠箭头：只要展开区里有内容（本级学生或下级职务）就可折叠，不再因为「没有下级职务」而被禁用 -->
      <button
        type="button" @mousedown.prevent @click="toggle"
        :disabled="!hasContent"
        class="w-4 text-center leading-none text-[14px] cursor-pointer disabled:cursor-default disabled:opacity-30 transition-theme text-text-inverse/80 hover:text-text-inverse"
        title="折叠/展开"
      >{{ collapsed ? '▸' : '▾' }}</button>
      <!-- 拖柄：指针拖拽（智能排表同款让位），不再用原生 HTML5 drag -->
      <span
        class="cursor-grab select-none text-text-inverse/70"
        @mousedown.stop="onHandleDown($event, 'cadre', node.id)"
      >⠿</span>
      <span>{{ node.name }}</span>
      <!-- 任命 badge：仅统计本职务直接担任的学生数 / 上限（不含下级职务） -->
      <span class="chip">任命 {{ memberCount }}/{{ node.max_count }}</span>
      <!-- 添加学生：行内输入 + 确认（下拉备选逻辑与座位表一致） -->
      <span class="add-inline ml-auto">
        <input
          v-model="keyword"
          class="add-input"
          placeholder="添加学生"
          autocomplete="off"
          @click.stop
          @focus="onInputFocus"
          @input="onInputChange"
          @keydown="onInputKeydown"
          @blur="closeSuggest" aria-label="添加学生"/>
        <button
          type="button"
          class="chip"
          :disabled="!String(keyword).trim()"
          @mousedown.prevent
          @click.stop="confirmAdd"
        >确认</button>
      </span>
      <!-- 行内操作 -->
      <span class="actions transition-theme text-text-inverse/80">
        <button class="chip" title="添加下级职务" type="button" @mousedown.prevent @click.stop="$emit('add-child', node)">＋ 添加下级</button>
        <button class="chip" title="设置本职位名称与可担任人数" type="button" @mousedown.prevent @click.stop="$emit('edit', node)">✎ 设置</button>
        <button class="chip danger" title="删除本职务（包含其成员）" type="button" @mousedown.prevent @click.stop="$emit('remove', node)">×</button>
      </span>
    </div>

    <!-- 子容器：缩进的虚线框，放本级学生与下级职务；也是拖放目标。
         结构刻意分两层（外层裁剪、内层承担样式与淡入淡出）：
           · 外层 collapse-box 只改 height（0 ↔ 实测高度）做裁剪；
           · 内层 collapse-body 高度始终是自然高度、不随动画变化，所以淡入淡出落在它身上
             只是纯合成，不会像「改高度 + 自己带 opacity」那样每帧重栅格化整块内容；
           · min-h-[34px] 必须在内层：留在外层的话外层永远收不到 0，
             折叠动画会在最后剩一条 34px 的窄带被 display:none 直接抹掉（看着就是卡一下）。 -->
    <Transition
      name="collapse"
      @enter="onCollapseEnter"
      @after-enter="onCollapseAfterEnter"
      @leave="onCollapseLeave"
      @after-leave="onCollapseAfterLeave"
      @enter-cancelled="onCollapseCancel"
      @leave-cancelled="onCollapseCancel"
    >
    <div
      v-show="!collapsed"
      :data-child-zone="node.id"
      class="collapse-box ml-6 mt-1"
      @dragover.prevent
      @drop.prevent.stop="onDropChild($event)"
    >
    <div
      class="collapse-body border border-dashed rounded-md p-1 min-h-[34px]"
      :class="level === 0 ? 'border-info/50' : 'border-info/40'"
    >
      <!-- 本级担任学生（缩进一级） -->
      <div
        v-for="m in node.members"
        :key="m.id"
        :data-member-id="m.id"
        :data-member-owner="node.id"
        :data-cadre-sort="`m${node.id}`"
        :data-cadre-item="`m${m.id}`"
        class="cadre-member-row mb-1 last:mb-0 flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-md bg-surface-hover border border-border text-text text-[14px]"
        @dragover.prevent
        @drop.prevent.stop="onDropMember($event, m)"
      >
        <span class="cursor-grab select-none text-text-muted" @mousedown.stop="onHandleDown($event, 'member', m.id)">⠿</span>
        <span class="min-w-0 break-words cursor-text" title="双击修改学生" @dblclick.stop="openEdit(node, m)">{{ m.student_name }}<span class="text-text-muted ml-1">{{ node.name }}</span></span>
        <span class="ml-auto flex items-center gap-1">
          <button class="chip" title="修改学生" type="button" @mousedown.prevent @click.stop="openEdit(node, m)">✎ 改学生</button>
          <button class="danger-sm" title="移除" type="button" @mousedown.prevent @click.stop="$emit('remove-member', node, m)">×</button>
        </span>
      </div>
      <!-- 下级职务（再缩进一级，与「本级学生」区分层级） -->
      <div v-if="(node.children || []).length > 0" class="ml-6">
        <CadreTreeList
          v-for="child in node.children"
          :key="child.id"
          :node="child"
          :all-students="allStudents"
          :level="level + 1"
          :selected-id="selectedId"
          :sort-group="`c${node.id}`"
          @select="$emit('select', $event)"
          @add-student="$emit('add-student', $event)"
          @add-child="$emit('add-child', $event)"
          @edit="$emit('edit', $event)"
          @remove="$emit('remove', $event)"
          @remove-member="(childNode, member) => $emit('remove-member', childNode, member)"
          @edit-member="(childNode, member, student) => $emit('edit-member', childNode, member, student)"
          @drop-move="onDropBubble($event)"
        />
      </div>
      <div v-if="(node.children || []).length === 0 && (node.members || []).length === 0" class="text-[14px] text-text-muted px-2 py-1">暂无下级职务 / 担任学生，可拖入或添加</div>
    </div>
    </div>
    </Transition>

    <!-- 候选下拉：公共浮层组件（Teleport + fixed + 动画 + 定位），此处只给行内容与选人回调 -->
    <StudentCandidatePopup
      :visible="suggest.visible"
      :anchor-el="activeInputEl"
      :items="candidates"
      :highlight-index="suggest.index"
      :row-key-prefix="keyword?.trim() || ''"
      :z-index="editDialogVisible ? 10010 : 10002"
      :position="{ minWidth: 180, justify: 'center' }"
      :provisional-text="canCreateProvisional ? `${keyword?.trim()} · 新增临时学生` : ''"
      empty-text="无匹配学生"
      @select="pickCandidate"
      @create-provisional="createProvisional"
      @update:highlight-index="suggest.index = $event"
    >
      <template #row="{ item }">
        <span class="flex-1 min-w-0 truncate">{{ studentRowLabel(item) }}</span>
        <!-- 临时学生：与值日/座位候选同款标记，便于认出是建档而非正式名册的人 -->
        <span v-if="item.is_provisional" class="shrink-0 text-[10px] leading-4 px-1 rounded bg-warning/15 text-warning">临时</span>
      </template>
    </StudentCandidatePopup>

    <!-- 改学生弹窗：双击姓名或行尾按钮都走这里，输入框复用同一套候选下拉 -->
    <DialogShell :visible="editDialogVisible" :z-index="10003" @overlay="cancelEdit">
      <div class="bg-surface p-6 rounded-xl w-96 shadow-card dialog-card border border-border">
        <h3 class="text-lg font-bold text-text mb-1">修改学生</h3>
        <p class="text-sm text-text-muted mb-4">{{ editTarget?.member?.student_name }} · {{ node.name }}</p>
        <label class="block text-sm text-text-secondary mb-1">选择新学生</label>
        <input
          v-model="keyword"
          class="add-input dialog-input"
          autocomplete="off"
          aria-label="修改学生"
          @click.stop
          @focus="onInputFocus"
          @input="onInputChange"
          @keydown="onInputKeydown"
          @blur="closeSuggest"
        />
        <div class="flex justify-end gap-2 mt-4">
          <button class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer" type="button" @click="cancelEdit">取消</button>
          <button class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer" type="button" :disabled="!String(keyword || '').trim()" @click="confirmAdd">保存</button>
        </div>
      </div>
    </DialogShell>
  </div>
</template>

<script setup vapor>
import { useNotification } from '../composables/useNotification.js'
import DialogShell from './base/DialogShell.vue'
import StudentCandidatePopup from './base/StudentCandidatePopup.vue'
import { studentRowLabel } from '../utils/studentLabel.js'
import { studentCandidateHit } from '../utils/tableSearch.js'
import { ref, computed, nextTick, inject } from 'vue'

defineOptions({ name: 'CadreTreeList' })

const props = defineProps({
  node: { type: Object, required: true },
  allStudents: { type: Array, default: () => [] },
  level: { type: Number, default: 0 },
  selectedId: { type: [Number, String], default: null },
  // 同级让位分组：根级 'croot'、子级 'c<父id>'；成员行自身用 'm<职务id>'
  sortGroup: { type: String, default: 'croot' }
})

// 根组件 provide 的指针拖拽上下文；递归子组件都 inject 到同一个 startDrag
const treeDrag = inject('cadreTreeDrag', null)
// 折叠态优先用父级（CadreManage）集中管理的集合：跨页定位可展开祖先链；
// 未提供时退回本地状态（独立使用场景）
const collapseCtx = inject('cadreCollapse', null)
const localCollapsed = ref(false)
const collapsed = computed(() => (collapseCtx ? collapseCtx.collapsedIds.has(props.node.id) : localCollapsed.value))
function onHandleDown(e, type, id) {
  if (treeDrag && treeDrag.startDrag) treeDrag.startDrag(e, { type, id })
}

const emit = defineEmits(['add-child', 'edit', 'remove', 'remove-member', 'edit-member', 'drop-move', 'select', 'add-student'])

// 改学生弹窗：双击姓名 / 行尾按钮都打开它
const editDialogVisible = ref(false)
const editTarget = ref(null) // { node, member }
// 行内添加 / 弹窗修改共用的输入内容
const keyword = ref('')
// 从候选点选的学生：同名时按 id 定人，不能靠输入框里的姓名再 find 一次
const pickedStudent = ref(null)
// 候选下拉状态（定位由公共浮层组件负责，这里只留显隐与键盘高亮）
const suggest = ref({ visible: false, index: 0 })
// 锚点必须是响应式 ref：公共组件 watch 它来量视口坐标（focus 时输入框可能刚挂载）
const activeInputEl = ref(null)

const hasChildren = computed(() => {
  return !!(props.node.children && props.node.children.length)
})
// 本职务直接担任的学生数（不含下级职务）
const memberCount = computed(() => {
  return (props.node.members || []).length
})
// 展开区里是否有内容（本级学生或下级职务）：有内容即可折叠，空职务才禁用箭头
const hasContent = computed(() => {
  return hasChildren.value || memberCount.value > 0
})
// 候选学生：排除本职务已担任的学生；改人时放行当前成员本人，按 id / name:姓名 定人
const candidates = computed(() => {
  const kw = String(keyword.value || '').trim()
  const existing = new Set((props.node.members || [])
    .filter((m) => !(editTarget.value && editTarget.value.member.id === m.id))
    .map((m) => (m.student_id == null ? `name:${String(m.student_name || '').trim()}` : m.student_id)))
  return props.allStudents.filter((s) => {
    const key = s.id == null ? `name:${String(s.姓名 ?? '').trim()}` : s.id
    return !existing.has(key) && studentCandidateHit(String(s.姓名 ?? ''), kw)
  })
})
// 名册里没有匹配的姓名时给「新增临时学生」入口（与卫生值日候选同款）。
// 同名多人的情况 candidates 非空，仍只让用户从候选里点，不在这里另建同名临时学生。
const canCreateProvisional = computed(() => {
  return String(keyword.value || '').trim().length > 0 && candidates.value.length === 0
})
function toggle() {
  if (!hasContent.value) return
  if (collapseCtx) {
    if (collapseCtx.collapsedIds.has(props.node.id)) collapseCtx.collapsedIds.delete(props.node.id)
    else collapseCtx.collapsedIds.add(props.node.id)
    return
  }
  localCollapsed.value = !localCollapsed.value
}
// 选中：按下即选中（不用等 click 的抬起时机），响应更跟手
function onRowMouseDown(e) {
  // 行内输入框有自己的交互（原 @click.stop 亦不选中），其余区域按下即选中
  if (e.target.closest('input, select, textarea, .add-inline')) return
  emit('select', props.node.id)
}
// ============ 展开/折叠：auto 高度过渡（height:auto 无法用纯 CSS 过渡，故用 JS 量取实际高度） ============
// 只在这一次切换里写 height，结束后交回 auto —— 之后增删学生/下级还能自然撑开。
// 曲线走项目统一的 cubic-bezier(.22,.61,.36,1)，**不要回弹超调**：
// 高度一旦超过真实高度，下面整棵树会被推下去再弹回来，看着就是「抖一下」。
function onCollapseEnter(el) {
  el.style.height = '0px'
  void el.offsetHeight // 提交起点，否则浏览器合并成一次样式变更、动画不播
  el.style.height = el.scrollHeight + 'px'
}
function onCollapseAfterEnter(el) {
  el.style.height = ''
}
function onCollapseLeave(el) {
  el.style.height = el.scrollHeight + 'px'
  void el.offsetHeight
  el.style.height = '0px'
}
function onCollapseAfterLeave(el) {
  el.style.height = ''
}
// 过渡被快速切换打断时不会触发 after-*，这里补一次归还，避免残留固定高度
function onCollapseCancel(el) {
  el.style.height = ''
}
// 是否显示候选：定位、等弹窗回弹动画、序号守卫、越界翻转全交给公共浮层组件，
// 这里只决定「该不该显示」；组件在锚点定位完成后才挂 DOM，不会在旧坐标闪一帧。
function scheduleShowSuggest() {
  suggest.value.visible = candidates.value.length > 0 || canCreateProvisional.value
}
function onInputFocus(e) {
  activeInputEl.value = e.currentTarget
  suggest.value.index = 0
  scheduleShowSuggest()
}
function onInputChange(e) {
  activeInputEl.value = e.currentTarget
  suggest.value.index = 0
  scheduleShowSuggest()
}
function onInputKeydown(e) {
  // 中文输入法组字期间（isComposing）不能响应回车/方向键：
  // 拼音还没打完就按回车会选中候选，把用户正在输入的拼音吞掉。
  if (e.isComposing || e.keyCode === 229) return
  const list = candidates.value
  if (e.key === 'Tab' || e.key === 'Enter') {
    if (list.length > 0) {
      e.preventDefault()
      // 弹窗/行内输入共用 suggest，index 可能来自上一次输入，先夹到当前列表范围内
      const idx = Math.min(Math.max(suggest.value.index, 0), list.length - 1)
      pickCandidate(list[idx])
    }
    else if (canCreateProvisional.value) { e.preventDefault(); createProvisional() }
    return
  }
  if (e.key === 'ArrowDown') {
    if (list.length > 0) { e.preventDefault(); suggest.value.index = (suggest.value.index + 1) % list.length }
    return
  }
  if (e.key === 'ArrowUp') {
    if (list.length > 0) { e.preventDefault(); suggest.value.index = (suggest.value.index - 1 + list.length) % list.length }
    return
  }
  if (e.key === 'Escape') closeSuggest()
}
// 选中候选项：记住选中的是哪一个（同名两人靠 id 区分），再填入输入框
function pickCandidate(s) {
  // 候选列表在输入/弹窗切换时会变，旧 index 可能取到 undefined；忽略它而不是抛异常
  if (!s) return
  pickedStudent.value = s
  keyword.value = String(s.姓名 ?? '')
  closeSuggest()
}
// 名册外姓名：与卫生值日同款入口。直接确认（不带学生 id），后端按姓名建临时学生
function createProvisional() {
  confirmAdd()
}
function closeSuggest() {
  suggest.value.visible = false
}
// 行内添加与弹窗改人共用的选人确认：点选候选优先，同名歧义不猜人。
function confirmAdd() {
  const name = String(keyword.value || '').trim()
  if (!name) return
  // 点选的候选优先（学生对象带 id）：同名两人时不能按姓名取第一个。
  // 手输姓名仍允许（兼容旧习惯），但同名歧义时提示从候选选，不静默挑一个。
  const picked = pickedStudent.value
  let student = null
  if (picked && String(picked.姓名 || '').trim() === name) student = picked
  else {
    const matches = props.allStudents.filter(s => String(s.姓名 || '').trim() === name)
    if (matches.length === 1) student = matches[0]
    if (matches.length > 1) {
      useNotification().error(`「${name}」有多位同学，请从下拉候选里选一位`)
      return
    }
  }
  // 名册外姓名不再拦：交后端按姓名建档（resolveOne create:true）。
  if (!student) student = { id: null, 姓名: name }
  const target = editTarget.value
  closeSuggest()
  keyword.value = ''
  pickedStudent.value = null
  if (!target) {
    emit('add-student', { nodeId: props.node.id, student })
    return
  }
  editDialogVisible.value = false
  editTarget.value = null
  // 选的还是原来那个人就不发请求
  if (String(target.member.student_id ?? '') === String(student.id ?? '') && target.member.student_name === name) return
  emit('edit-member', target.node, target.member, student)
}

// 双击姓名 / 行尾按钮：同一个弹窗，输入框预填当前姓名
function openEdit(node, m) {
  editTarget.value = { node, member: m }
  keyword.value = String(m.student_name || '')
  pickedStudent.value = null
  suggest.value.index = 0
  editDialogVisible.value = true
  nextTick(() => {
    const input = document.querySelector('.dialog-input')
    if (!input) return
    activeInputEl.value = input
    // 等弹窗回弹动画结束后才定位显示，由公共浮层组件负责
    scheduleShowSuggest()
  })
}
function cancelEdit() {
  editDialogVisible.value = false
  editTarget.value = null
  keyword.value = ''
  pickedStudent.value = null
  closeSuggest()
}

// 拖到职务行上：职务→同级重排（按指针上下分为前/后）；成员→追加到该职务
function onDropRow(e) {
  const dragged = readDrag(e)
  if (!dragged) return
  if (dragged.type === 'member') {
    emit('drop-move', { dragged, target: { kind: 'append', nodeId: props.node.id } })
    return
  }
  const rect = e.currentTarget.getBoundingClientRect()
  const pos = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after'
  emit('drop-move', { dragged, target: { kind: 'node', nodeId: props.node.id, position: pos } })
}
// 拖到子容器上：职务→追加为该职务下级；成员→追加到该职务
function onDropChild(e) {
  const dragged = readDrag(e)
  if (!dragged) return
  emit('drop-move', { dragged, target: { kind: 'child', nodeId: props.node.id } })
}
// 拖到成员行上：成员→在所在职务内排序；职务→忽略
function onDropMember(e, m) {
  const dragged = readDrag(e)
  if (!dragged || dragged.type !== 'member') return
  emit('drop-move', { dragged, target: { kind: 'member', nodeId: props.node.id, memberId: m.id } })
}
function onDropBubble(payload) {
  emit('drop-move', payload)
}
function readDrag(e) {
  try { return JSON.parse(e.dataTransfer.getData('text/plain')) } catch (err) { return null }
}
</script>

<style scoped>
/* ============ 展开 / 折叠：两层结构 ============
   外层只裁高度（height 由 JS 钩子量取），内层负责样式与淡入淡出。
   为什么不把 opacity 也放在外层：外层每帧都在变高，透明度叠在它身上会让浏览器
   每帧重新栅格化这一整块（毛玻璃卡片里还要重算背景模糊）——这才是卡的主因；
   内层高度全程不变，opacity 落在它身上就退化成纯合成。 */
.collapse-box {
  overflow: hidden;
}
.collapse-body {
  transition: opacity 140ms ease;
}
.collapse-enter-active {
  overflow: hidden;
  transition: height 180ms cubic-bezier(0.22, 0.61, 0.36, 1);
}
.collapse-leave-active {
  overflow: hidden;
  transition: height 140ms cubic-bezier(0.5, 0, 0.85, 0.3);
}
.collapse-enter-from > .collapse-body,
.collapse-leave-to > .collapse-body {
  opacity: 0;
}

/* 拖拽落点：指针停在某个子容器上（= 要把它变成这一级的下级）时整框点亮。
   类名由 useCadreTreeDrag 在拖动中直接挂/摘，拖拽期不会有重渲染，不会被 Vue 冲掉。
   描边挂在 .collapse-box（外层有 overflow:hidden，挂在内层会被自己裁掉一半）。 */
.cadre-zone-hot {
  border-radius: var(--radius-md, 8px);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-info, #3b82f6) 35%, transparent);
}
.cadre-zone-hot > .collapse-body {
  border-color: var(--color-info, #3b82f6);
  background: color-mix(in srgb, var(--color-info, #3b82f6) 12%, transparent);
  transition: border-color 120ms ease, background-color 120ms ease;
}

/* 职务行：日间沿用主题蓝；夜间根行与下级行统一成原来根行的蓝灰色调（主题蓝 40% + slate-600） */
.row-root {
  background-color: var(--color-primary, #3b82f6);
}
:root[data-mode="night"]:is([data-theme="glass"], [data-theme="glass2"]) .row-root,
:root[data-mode="night"]:is([data-theme="glass"], [data-theme="glass2"]) .cadre-row-child {
  background-color: color-mix(in srgb, var(--color-primary, #3b82f6) 40%, #475569);
}

/* 选中行：白色内圈 + 蓝色外圈（蓝底行上也能看清）；夜间深灰蓝底上改为半透明白圈，不用亮蓝外圈 */
.row-selected {
  box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--color-info, #3b82f6);
}
:root[data-mode="night"]:is([data-theme="glass"], [data-theme="glass2"]) .row-selected {
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.55), 0 0 0 4px #475569;
}

/* 职务行内统一小控件：任命徽标 / 确认 / 操作按钮，除功能外外观完全一致 */
.chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  height: 22px;
  padding: 0 6px;
  margin: 0;
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: var(--radius-xs);
  background: rgba(255, 255, 255, 0.2);
  color: inherit;
  font-size: 14px;
  line-height: 1;
  white-space: nowrap;
}
button.chip {
  cursor: pointer;
  font-family: inherit;
}
button.chip:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.35);
  color: #fff;
}
button.chip.danger:hover:not(:disabled) {
  background: var(--color-danger, #ef4444);
  color: #fff;
}
button.chip:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* 添加学生：输入框与旁边控件同高、同圆角 */
.add-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.add-input {
  width: 110px;
  height: 22px;
  padding: 0 6px;
  font-size: 14px;
  line-height: 1;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: var(--radius-xs);
  background: var(--color-surface, #fff);
  color: var(--color-text, #1f2937);
  outline: none;
}
.add-input:focus {
  border-color: var(--color-info, #3b82f6);
}
.dialog-input {
  width: 100%;
  height: 34px;
  font-size: 14px;
}

/* 行内操作：与「添加学生」之间用分隔线拉开距离，区分两类操作；组内间距与整行一致 */
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: 10px;
  padding-left: 10px;
  border-left: 1px solid color-mix(in srgb, currentColor 30%, transparent);
}
.danger-sm {
  border: none;
  background: transparent;
  color: var(--color-text-muted, #6b7280);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  border-radius: var(--radius-xs);
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
}
.danger-sm:hover {
  background: var(--color-danger, #ef4444);
  color: #fff;
}
/* 成员行的「改学生」在浅底上不能套蓝底按钮那套白字悬浮：
   这里让底色按文字色自身淡染，文字保持原色，日/夜都看得清。 */
.cadre-member-row button.chip:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit;
}
</style>