<template>
  <!--
    学生候选浮层（座位表 / 班干部 / 小组 / 请假 / 加分共用）。
    Teleport 到 body：跳出弹窗/表格的 backdrop-filter 包含块，fixed 才真正相对视口。
    进出场 + 逐条浮入动画沿用设置页搜索同款；逐条 key 带 rowKeyPrefix（通常是 keyword），
    每次输入整批重挂载 → 动画从头播，不会只更新个别行。
  -->
  <Teleport to="body">
    <Transition name="candidate-popup">
      <div
        v-if="visible && ready && !(hideWhenEmpty && !items.length)"
        class="candidate-popup fixed bg-surface border border-info shadow-lg rounded"
        :style="{
          left: pos.left + 'px',
          top: pos.top + 'px',
          width: pos.width + 'px',
          maxHeight: maxHeight + 'px',
          overflow: 'auto',
          zIndex: zIndex,
        }"
        @mousedown.stop
      >
        <slot name="header" />
        <template v-if="items.length">
          <div
            v-for="(item, idx) in items"
            :key="rowKeyPrefix + '_' + itemKey(item)"
            class="candidate-row px-3 py-2 text-sm cursor-pointer hover:bg-info/10 flex items-center gap-2"
            :class="{ 'bg-info/20': idx === highlightIndex }"
            :style="{ animationDelay: Math.min(idx, 10) * 30 + 'ms' }"
            @mousedown.prevent="$emit('select', item)"
            @mouseenter="$emit('update:highlightIndex', idx)"
          >
            <slot name="row" :item="item" :index="idx">
              <span class="flex-1 min-w-0 truncate">{{ item.姓名 }}</span>
              <span v-if="item.is_provisional" class="shrink-0 text-[10px] leading-4 px-1 rounded bg-warning/15 text-warning">临时</span>
            </slot>
          </div>
        </template>
        <div
          v-else-if="provisionalText"
          class="px-3 py-2 text-sm cursor-pointer hover:bg-info/10 text-info"
          @mousedown.prevent="$emit('create-provisional')"
        >{{ provisionalText }}</div>
        <div v-else class="px-3 py-2 text-sm text-text-muted">{{ emptyText }}</div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup vapor>
import { ref, watch, onBeforeUnmount } from 'vue'
import { positionCandidatePopup, afterDialogAnimations, CANDIDATE_POPUP_HEIGHT } from '../../utils/candidatePopupPosition.js'

defineOptions({ name: 'StudentCandidatePopup' })

const props = defineProps({
  visible: { type: Boolean, default: false },
  // 定位锚点 DOM（输入框 / td）。浮层在 visible 变 true 后量它的视口坐标。
  anchorEl: { type: Object, default: null },
  items: { type: Array, default: () => [] },
  highlightIndex: { type: Number, default: 0 },
  // 行 key 前缀：传 keyword，输入变化时整批重挂载重播逐条动画
  rowKeyPrefix: { type: String, default: '' },
  itemKey: { type: Function, default: (item) => item.id },
  maxHeight: { type: Number, default: CANDIDATE_POPUP_HEIGHT },
  zIndex: { type: Number, default: 10002 },
  emptyText: { type: String, default: '无匹配学生' },
  // 名册外姓名入口文案；空串表示不显示此入口
  provisionalText: { type: String, default: '' },
  // 空候选时整个浮层不显示（小组管理的输入行在打字中始终至少一条候选，不要闪空态）
  hideWhenEmpty: { type: Boolean, default: false },
  // 定位策略，透传给纯函数：widthMode / fixedWidth / minWidth / justify / overflowY
  position: { type: Object, default: () => ({}) },
})

defineEmits(['select', 'create-provisional', 'update:highlightIndex'])

const pos = ref({ left: 0, top: 0, width: 160 })
// 定位完成才挂 DOM：弹窗卡片回弹期间 rect 带 transform，若在旧坐标先显示一帧会闪一下。
const ready = ref(false)
// 序号守卫：连续 focus/input 时只有最后一次定位生效，避免弹窗动画结束后旧回调覆盖新位置。
let seq = 0
let cancelled = false
let closeObserver = null

/** 弹窗关闭一启动就收起浮层：浮层 Teleport 在 body，不会跟着 dialogCardOut 一起缩小，
 *  留在旧位置会和关闭动画打架。DialogShell 的 <Transition name="dialog"> 在离开时
 *  给遮罩加 dialog-leave-active/-to，检测到就立刻撤掉浮层并作废在途定位。 */
function watchDialogClosing(el) {
  if (closeObserver) { closeObserver.disconnect(); closeObserver = null }
  if (!el || typeof el.closest !== 'function' || typeof MutationObserver === 'undefined') return
  const overlay = el.closest('[role="dialog"]')
  if (!overlay) return
  closeObserver = new MutationObserver(() => {
    if (!overlay.className || !/dialog-leave/.test(overlay.className)) return
    seq++ // 作废在途定位，避免关闭中途又把它挂回来
    ready.value = false
  })
  closeObserver.observe(overlay, { attributes: true, attributeFilter: ['class'] })
}

async function relocate() {
  if (!props.visible || !props.anchorEl) { ready.value = false; return }
  const mine = ++seq
  watchDialogClosing(props.anchorEl)
  // 弹窗卡片回弹期间 rect 带 transform，等动画结束再量，位置才稳。
  await afterDialogAnimations(props.anchorEl)
  if (cancelled || mine !== seq || !props.visible || !props.anchorEl) return
  const next = positionCandidatePopup(props.anchorEl, props.position)
  if (next) {
    pos.value = next
    ready.value = true
  }
}

watch(() => [props.visible, props.anchorEl], () => { void relocate() })
onBeforeUnmount(() => {
  cancelled = true; seq++
  if (closeObserver) { closeObserver.disconnect(); closeObserver = null }
})
</script>

<style scoped>
/* 候选框进出场：与设置页搜索弹窗同款（淡入 + 轻微上浮），离开时不可点。
   Teleport 到 body 但仍在组件作用域内，scoped 属性会加在候选框根节点上。 */
.candidate-popup-enter-active {
  animation: candidatePopupIn 0.18s ease-out both;
}
.candidate-popup-leave-active {
  animation: candidatePopupOut 0.16s ease-in both;
  pointer-events: none;
}
@keyframes candidatePopupIn {
  from { opacity: 0; transform: translateY(10px); }
  to   { opacity: 1; transform: translateY(0); }
}
@keyframes candidatePopupOut {
  from { opacity: 1; transform: translateY(0); }
  to   { opacity: 0; transform: translateY(10px); }
}
/* 候选项逐条浮入：0.2s + idx*30ms 错开，封顶 10 条。 */
.candidate-row {
  animation: candidateRowIn 0.2s ease-out both;
}
@keyframes candidateRowIn {
  from { opacity: 0; transform: translateY(8px); }
  to   { opacity: 1; transform: translateY(0); }
}
</style>
