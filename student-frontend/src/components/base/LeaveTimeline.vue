<template>
  <div class="leave-timeline bg-surface border border-border rounded-xl p-5" :class="{ 'tl-fill': fillHeight }">
    <!-- 标题（title 为空时不渲染，供页面把标题外置为子标题） -->
    <div v-if="title" class="flex items-center justify-between mb-4">
      <h3 class="text-base font-bold text-text">{{ title }}</h3>
    </div>

    <!-- 筛选区 -->
    <div class="flex flex-wrap items-center gap-3 mb-4">
      <input
        v-model.trim="keyword"
        type="text"
        :placeholder="searchPlaceholder"
        class="px-3 py-1.5 text-sm rounded-lg bg-surface-hover border border-border focus:outline-none focus:border-primary w-48" :aria-label="searchPlaceholder"/>
      <div class="w-32"><AppSelect v-model="filterType" aria-label="请假类型筛选" :options="filterTypeOptions" /></div>
      <div class="w-32"><AppSelect v-model="filterNode" aria-label="事件类型筛选" :options="filterNodeOptions" /></div>
    </div>

    <!-- 时间轴 -->
    <div ref="listEl" class="timeline" v-if="visibleNodes.length" :style="timelineStyle">
      <div
        v-for="(node, idx) in visibleNodes"
        :key="node.key"
        :data-row-id="node.key"
        class="timeline-row content-visibility-auto"
        :style="{ animationDelay: Math.min(idx, 10) * 30 + 'ms' }"
      >
        <div class="timeline-marker" :style="markerStyle(node)"></div>
        <!-- 右侧对齐模式（加分/扣分标签与操作按钮放右侧） -->
        <div v-if="alignRight" class="timeline-item flex" :style="itemStyle(node)">
          <div class="min-w-0 flex-1">
            <div class="text-xs text-text-muted mb-0.5">{{ node.time }}</div>
            <slot name="content" :node="node">
              <div class="text-sm text-text">{{ node.text }}</div>
            </slot>
          </div>
          <div class="flex items-center gap-2 shrink-0 self-center">
            <span class="px-2 py-0.5 rounded text-xs" :class="badgeClass(node)">
              {{ nodeTypeLabel(node.type) }}
            </span>
            <slot name="ops" :node="node" />
          </div>
        </div>
        <!-- 默认模式：内容上下堆叠，标签在下方 -->
        <template v-else>
          <div class="timeline-item" :style="itemStyle(node)">
            <div class="text-xs text-text-muted mb-0.5">{{ node.time }}</div>
            <div class="text-sm text-text">{{ node.text }}</div>
            <span class="inline-block mt-1 px-2 py-0.5 rounded text-xs" :class="badgeClass(node)">
              {{ nodeTypeLabel(node.type) }}
            </span>
            <slot name="ops" :node="node" />
          </div>
        </template>
      </div>
    </div>

    <!-- 空状态。两种「空」必须分开：
         · 一条记录都没有 → 显示页面传入的 emptyText；传了 emptyActionText 就配一个引导按钮
           （如加分页的「今天还没有人加分 / 去加分」）；
         · 有记录、只是被筛选挡住了 → 固定提示「暂无匹配」，此时引导去新增只会越搞越乱
           （数据本来就在，加一条新的并不能解决「为什么看不见」）。
         请假页两个 prop 都不传，走默认值：文案与改造前完全一致，且不出现按钮。
         加载中单独一档：数据还没回来时 nodes 也是空的，不挡一下会先闪出「还没有人加分 + 去加分」
         再变成列表 —— 那个按钮一闪而过，反而像故障。
         只在「首次就绪前」挡：数据已经落过一次之后（哪怕是空态），刷新时再切到「加载中…」
         会让卡片高度先缩后弹，看起来就是时间轴在闪动。 -->
    <div v-else-if="loading && !settled" class="tl-empty" :style="emptyStyle">
      <p class="tl-empty-text">加载中…</p>
    </div>
    <div v-else class="tl-empty" :style="emptyStyle">
      <!-- 搜索无结果：与表格 / 全局搜索空态同款版式（放大镜 + 文案 + 清除搜索）。
           数据本来就在，只是被关键字或下拉筛掉了，所以这里不给「去新增」——
           加一条新记录并不能回答「为什么看不见」，清除筛选才是出口。 -->
      <template v-if="filteredOut">
        <svg class="tl-empty-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <circle cx="21" cy="21" r="12" opacity="0.75" />
          <path d="M30 30l10 10" stroke-linecap="round" opacity="0.85" />
        </svg>
        <p class="tl-empty-text">暂无匹配的时间轴记录</p>
        <button type="button" class="bg-info text-text-inverse px-4 py-2 rounded flex items-center gap-1.5" @click="clearFilters">清除搜索</button>
      </template>
      <template v-else>
        <p class="tl-empty-text">{{ emptyText }}</p>
        <!-- 空态两条出路：主操作（去加分）在上，「从表格批量导入」在下。
             两者间距 18px（.empty-actions），避免两个按钮挤在一起。 -->
        <div
          v-if="emptyActionText || emptySecondaryActionText"
          class="empty-actions"
        >
          <button
            v-if="emptyActionText"
            type="button"
            class="bg-info text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"
            @click="emit('emptyAction')"
          >{{ emptyActionText }}</button>
          <button
            v-if="emptySecondaryActionText"
            type="button"
            class="empty-import-btn"
            @click="emit('emptySecondaryAction')"
          >{{ emptySecondaryActionText }}</button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup vapor>
import AppSelect from './AppSelect.vue'
import { zhCollator } from '../../utils/collator.js'
import { replayCssAnimations } from '../../utils/replayCssAnimations.js'
import { ref, computed, watch, nextTick } from 'vue'

defineOptions({ name: 'LeaveTimeline' })

const props = defineProps({
  // 节点结构：{ type, time, text, category, key }，type 对应 nodeTypes 里的 value
  nodes: { type: Array, default: () => [] },
  // 请假类型选项（用于筛选）
  typeOptions: { type: Array, default: () => [] },
  // 标题
  title: { type: String, default: '请假时间轴' },
  // 搜索框占位：默认沿用请假页文案；活动页传「搜索活动」。
  // 搜索本身是全字段索引（节点所有字段 + 状态标签 + searchExtras），并非只搜姓名。
  searchPlaceholder: { type: String, default: '按学生姓名筛选' },
  // 右侧对齐：把类型标签与操作按钮放到右侧（业务时间轴如加分/扣分使用）
  alignRight: { type: Boolean, default: false },
  // 时间轴列表最大高度（px），默认 420，业务方可按需调高
  maxHeight: { type: Number, default: 420 },
  // 固定窗格：用 maxHeight 的数值当固定高度，搜索过滤时窗格不缩（少结果留白、多结果内部滚动）
  fixedHeight: { type: Boolean, default: false },
  // 撑满外层容器高度：外层给固定高度时，卡片与时间轴区域一起填满（用于和表格同高切换）
  fillHeight: { type: Boolean, default: false },
  // 「一条记录都没有」时的提示文案。默认值与改造前写死的那句一致，老调用方不受影响。
  // 注意它不会出现在「有记录但被筛选挡住」的场景 —— 那时固定提示「暂无匹配」。
  emptyText: { type: String, default: '暂无匹配的时间轴记录' },
  // 空态下的引导按钮文案；留空则不显示按钮（请假页、导入预览等不需要）
  emptyActionText: { type: String, default: '' },
  // 空态下的第二入口文案（目前用于「从表格批量导入」）；留空则不显示
  emptySecondaryActionText: { type: String, default: '' },
  // 数据加载中：此时 nodes 也是空的，若不单独挡一下会先闪出空态（尤其是带按钮的空态）再变列表。
  // 不传则维持改造前行为（加载中直接显示空态文案）。
  loading: { type: Boolean, default: false },
  // 节点类型配置：{ value, label, colorKey: 'info'|'success'|'danger', color: hex }
  nodeTypes: {
    type: Array,
    default: () => [
      { value: 'apply', label: '已申请', colorKey: 'info', color: '#3b82f6' },
      { value: 'leave', label: '离开校园', colorKey: 'danger', color: '#dc2626' },
      { value: 'return', label: '返校', colorKey: 'success', color: '#16a34a' }
    ]
  },
  // 搜索补词：把「界面上显示、却不在节点字段里」的文字并进搜索索引。
  // 传 (node) => string，按节点返回该行 slot 里的固定文案；不传则只索引节点字段 + 状态 label。
  // 组件拿不到 slot 内容（它渲染在调用方作用域），所以只能由调用方提供。
  // 必须是 script 里定义好的稳定函数引用，别在模板里写内联箭头函数。
  searchExtras: { type: Function, default: null },
  // 跨页定位时递增该 token：清掉时间轴内部筛选（关键字/类型/事件），否则目标节点可能被筛掉不渲染
  resetToken: { type: Number, default: 0 }
})

const keyword = ref('');
const filterType = ref('');
const filterNode = ref('');
const listEl = ref(null);

// 固定高度时既不跟随内容缩，也不能让 scoped 的 max-height:420px 截掉：显式写 maxHeight:none。
const timelineStyle = computed(() => {
  if (props.fillHeight) return null
  return props.fixedHeight
    ? { height: props.maxHeight + 'px', maxHeight: 'none' }
    : { maxHeight: props.maxHeight + 'px' }
})

// 固定窗格时光轴本身是 height:maxHeight，空态若只按内容撑，搜不到时卡片会先缩一截、
// 清掉筛选后再弹回去 —— 窗格高度应当恒定，所以给空态补同一个 minHeight。
// fillHeight 不用管：卡片已被外层钉死，空态由 .tl-fill .tl-empty 的 flex:1 吃掉剩余高度。
const emptyStyle = computed(() => {
  if (props.fillHeight || !props.fixedHeight) return null
  return { minHeight: props.maxHeight + 'px' }
})

// 空态里的「清除搜索」：关键字 + 两个下拉都是过滤条件，只清关键字的话
// 下拉仍可能挡着，按钮点了还是「暂无匹配」，等于没生效。一次全清回全量列表。
function clearFilters() {
  keyword.value = ''
  filterType.value = ''
  filterNode.value = ''
}
watch(() => props.resetToken, () => clearFilters())

// 与设置搜索 / 数据管理搜索同款：稳定 key 下 DOM 复用，CSS 动画不会自动重播，
// 每次关键字变化把已有动画拨回 0，逐条错开的节奏由行内 animation-delay 保留。
watch(keyword, () => {
  nextTick(() => replayCssAnimations(listEl.value, 'tlRowIn'))
})

// 首屏加载是否已经落定（loading 第一次由真变假，或挂载时本来就不在加载）。
// 只用来决定「加载中…」占位要不要出场：它只该挡首次空白，不该在每次刷新时
// 把已经显示出来的空态/列表换掉 —— 那样卡片高度会先缩后弹（用户看到的闪动）。
// 挂载时立即求值：挂载瞬间数据可能已经回来了（异步 tab chunk 加载慢于父级请求）。
const settled = ref(!props.loading);
watch(() => props.loading, (v) => { if (!v) settled.value = true; }, { immediate: true });

// 空态引导按钮的点击：由页面决定打开哪个弹窗（时间轴本身不知道业务该怎么新增）
const emit = defineEmits(['emptyAction', 'emptySecondaryAction'])

const filterTypeOptions = computed(() => {
  return [{ value: '', label: '全部类型' }, ...props.typeOptions];
});
const filterNodeOptions = computed(() => {
  return [{ value: '', label: '全部事件' }, ...props.nodeTypes];
});

// 节点类型索引：value → 类型项。
// 为什么建索引：原来 nodeTypeLabel / nodeColor / badgeClass 每次调用都**线性 find**，
//   而 visibleNodes 的过滤里还有一次 → 每击一键就在 O(节点数 × 类型数) 上打转。
//   类型列表是 prop（很少变），建一次 Map 即可 O(1) 查。
const nodeTypeIndex = computed(() => {
  const m = new Map();
  for (const n of props.nodeTypes) m.set(n.value, n);
  return m;
});

// 每个节点的可搜索文本（haystack）缓存：节点对象 → 小写拼接串。
// 为什么缓存：原来每击一键都对**每个节点**重建一次
//   `Object.values(n).map(...).join(' ').toLowerCase()` —— 纯重复劳动。
//   节点对象引用不变时（列表数据没变），缓存直接命中。
//   值变了要失效：缓存里同时存「参与拼接的原值快照」，对不上就重算。
// 可搜索文本 = 节点字段值 + 两类「界面上看得见、却不在节点数据里」的文字：
//   ① 状态标签 label：节点只存 type（如 'future'），label（'未到'）在 nodeTypes 里。
//      只取**该节点自己**的 label，否则搜「未到」会把「已过」的节点一起捞出来。
//   ② 页面 slot 里写死的文案：由可选 prop searchExtras(node) 提供，按节点状态拼
//      （如倒计时的「距离该事件还有 N 天」/「已经过去了 N 天」），别两种都塞给所有节点。
// 缓存快照必须连 label / extras 一起比：nodeTypes 与 searchExtras 的输出都可能变，
// 只比 values 的话 visibleNodes 虽会重算，WeakMap 却仍命中旧串。
const haystackCache = new WeakMap();
function haystackOf(n) {
  const values = Object.values(n);
  const label = nodeTypeIndex.value.get(n.type)?.label || '';
  const extras = typeof props.searchExtras === 'function' ? String(props.searchExtras(n) || '') : '';
  const hit = haystackCache.get(n);
  // 原值快照逐项比对：任何一项变了就重算（不能只看引用，节点内容可能被就地改）
  if (hit && hit.values.length === values.length
    && hit.values.every((v, i) => v === values[i])
    && hit.label === label && hit.extras === extras) {
    return hit.text;
  }
  const text = [...values.map(v => String(v || '')), label, extras].join(' ').toLowerCase();
  haystackCache.set(n, { values: values.slice(), label, extras, text });
  return text;
}

const visibleNodes = computed(() => {
  const kw = keyword.value.toLowerCase();
  const type = filterType.value;
  const node = filterNode.value;
  return props.nodes
    .filter(n => {
      if (kw) {
        if (!haystackOf(n).includes(kw)) return false;
      }
      if (type && n.category !== type) return false;
      if (node && n.type !== node) return false;
      return true;
    })
    .slice()
    .sort((a, b) => zhCollator.compare(String(b.time), String(a.time)));
});

// 时间轴里本来有记录、只是被筛选挡住了（区别于「一条记录都没有」）。
// visibleNodes 为空时，只要 nodes 非空就一定是筛掉的 —— 两者展示文案与按钮都不同。
const filteredOut = computed(() => props.nodes.length > 0);

function nodeTypeLabel(type) {
  const t = nodeTypeIndex.value.get(type);
  return t ? t.label : type;
}
function nodeColor(node) {
  const t = nodeTypeIndex.value.get(node.type);
  return t ? t.color : '#9ca3af';
}
function markerStyle(node) {
  const c = nodeColor(node);
  return { color: c, background: c };
}
function itemStyle(node) {
  return { borderLeftColor: nodeColor(node) };
}
function badgeClass(node) {
  const t = nodeTypeIndex.value.get(node.type);
  const map = { info: 'bg-info/10 text-info', success: 'bg-success/10 text-success', danger: 'bg-danger/10 text-danger', muted: 'bg-surface-hover text-text-secondary border border-border' };
  return map[t && t.colorKey] || map.info;
}
</script>

<style scoped>
/* 空态：图标 + 文案 +（可选）按钮垂直堆叠、整体居中。
   尺寸沿用改造前那句 py-8 / text-sm / text-text-muted 的观感，不额外加高；
   高度由调用方决定（fixedHeight 给 minHeight，fillHeight 由 .tl-fill 撑满）。 */
.tl-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 32px 20px;
  box-sizing: border-box;
  text-align: center;
}
/* 搜索无结果时的放大镜：与表格 / 全局搜索空态同一套图形与尺寸 */
.tl-empty-icon {
  width: 44px;
  height: 44px;
  color: var(--color-text-muted, #94a3b8);
  opacity: 0.9;
}
.tl-empty-text {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-muted, #94a3b8);
}
.timeline {
  position: relative;
  padding-left: 16px;
  max-height: 420px;
  overflow-y: auto;
}
/* fillHeight：卡片撑满外层，时间轴区域吃掉剩余高度并内部滚动（与表格同高切换时不跳动） */
.tl-fill {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.tl-fill .timeline {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
/* fillHeight 下空态同样吃掉剩余高度：列表与空态互切时，窗格高度不变 */
.tl-fill .tl-empty {
  flex: 1 1 auto;
  min-height: 0;
}
.timeline::before {
  content: '';
  position: absolute;
  left: 28px;
  top: 6px;
  bottom: 6px;
  width: 2px;
  background: var(--color-border, rgba(0, 0, 0, 0.12));
  border-radius: var(--radius-xs);
}
/* 与设置搜索同款逐条浮入：延迟由行内 animation-delay 控制（30ms 错开） */
@keyframes tlRowIn {
  from { opacity: 0; transform: translateY(8px); }
  to   { opacity: 1; transform: translateY(0); }
}
.timeline-row {
  /* 行定位/圆点布局 */
  position: relative;
  display: flex;
  align-items: center;
  animation: tlRowIn 0.2s ease-out both;
  /* 行内留出左侧内边距：行带 content-visibility:auto（绘制裁剪），
     圆点外圈描边必须落在行盒子内，否则会被裁掉 */
  padding: 0 0 18px 6px;
  /* 圆点与卡片的间距：marker 的 box-shadow 外圈会向外扩 2px，
     原来 gap:2px 正好被它吃掉，蓝色描边几乎贴住卡片左边缘。
     留 14px（12px 净距 + 2px 外圈）。竖线 left:28px 是相对 .timeline
     的绝对定位，与 gap 无关，不用跟着改。 */
  gap: 14px;
}
.timeline-row:last-child {
  padding-bottom: 4px;
}
.timeline-marker {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 3px solid var(--color-surface, #ffffff);
  box-shadow: 0 0 0 2px currentColor;
}
.timeline-item {
  flex: 1;
  min-width: 0;
  background: var(--color-surface-hover, rgba(255, 255, 255, 0.5));
  border: 1px solid var(--color-border, rgba(0, 0, 0, 0.08));
  border-radius: var(--radius-control);
  padding: 8px 12px;
}
</style>