<!-- 上下文占比环：输入框工具行里的一枚小圆环，点击展开「已用 / 估算上限」。
     放在工具行而不是标题栏，是因为它是「本轮还能装多少」的即时状态，和发送动作挨着才看得见。
     分母为什么是估算：OpenAI 兼容协议没有查询窗口的接口（详见 ai.contextWindow.js），
     已用是上游 usage 真值，上限只能按模型名估；气泡里必须说清这一点，不能装作是精确值。 -->
<template>
  <div class="ctx-ring-wrap">
    <!-- 用 div[role=button] 而不是 <button>：glass 主题有一条全局规则
         `:root:is([data-theme="glass"]) button { border + box-shadow + ::before 描边 }`，
         特权 (0,2,1) 高于 scoped 的 (0,2,0)，<button> 会被描出一圈外环，
         和里面的 SVG 圆环叠成「里外两个圈」。这个环只是状态指示，不需要按钮皮肤。 -->
    <div
      ref="btn"
      role="button"
      tabindex="0"
      class="ctx-ring"
      :class="tone"
      :aria-label="`上下文已用 ${usedText} / ${totalText}，点击查看详情`"
      :aria-expanded="open ? 'true' : 'false'"
      @click.stop="toggle"
      @keydown.enter.prevent="toggle"
      @keydown.space.prevent="toggle"
    >
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="3" opacity="0.28" />
        <circle
          cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="3"
          stroke-linecap="round" :stroke-dasharray="CIRC" :stroke-dashoffset="offset"
          transform="rotate(-90 10 10)"
        />
      </svg>
    </div>
    <Teleport to="body">
      <Transition name="ctx-pop">
        <div
          v-if="open"
          ref="pop"
          class="ctx-pop bg-surface border border-border text-text rounded-lg"
          :style="popStyle"
          role="dialog"
          :aria-label="`上下文用量：已用 ${usedText}，上限约 ${totalText}`"
        >
          <div class="ctx-pop-row">
            <span class="ctx-pop-strong">已用 {{ usedText }} / {{ totalText }}</span>
            <span class="ctx-pop-pct text-text-muted">{{ percent }}%</span>
          </div>
          <div class="ctx-pop-row ctx-pop-sub text-text-secondary">{{ compressText }}</div>
          <div class="ctx-pop-foot text-text-muted">
            {{ declared > 0
              ? `上限由服务商声明（${modelLabel || '当前模型'}）`
              : `上限按模型名估算（${modelLabel || '当前模型'}），实际以服务商为准` }}
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { useDisposables } from '../../utils/disposables.js'

const props = defineProps({
  // 最近一轮实际 prompt tokens（上游 usage 真值）
  used: { type: Number, default: 0 },
  // 估算的上下文窗口
  total: { type: Number, default: 0 },
  // 估算的压缩触发点（窗口 × 90%）
  compressAt: { type: Number, default: 0 },
  // 服务商在 GET /models 里声明的窗口（0 = 没采到，只能估算）
  declared: { type: Number, default: 0 },
  // 当前模型名（气泡里标出处）
  modelLabel: { type: String, default: '' },
  // 浮窗模式下气泡 teleport 到 body，必须盖过 z-[20001] 的 AI 浮窗面板
  floating: { type: Boolean, default: false },
})

// r = 8（viewBox 20×20 的中心圆）：周长用于 dasharray / dashoffset
const CIRC = 2 * Math.PI * 8
const open = ref(false)
const btn = ref(null)
const pop = ref(null)
// 浮窗里 AI 面板是 z-20001，普通页面 10010 足够；两处统一走一个函数，避免漏改。
const POP_Z = () => (props.floating ? 20100 : 10010)
// 初始值就用浮窗感知的层级：position() 在 nextTick 才跑，首帧不能露在面板底下。
const popStyle = ref({ position: 'fixed', left: '0px', top: '0px', zIndex: POP_Z() })

const ratio = computed(() => (props.total > 0 ? Math.max(0, Math.min(1, props.used / props.total)) : 0))
const percent = computed(() => Math.round(ratio.value * 100))
const offset = computed(() => (CIRC * (1 - ratio.value)).toFixed(2))
// 三档：正常（主题主色）/ 偏多（警示）/ 接近上限（危险）。颜色只是辅助，文案里始终有数字。
// 用项目已有的着色类而不是自造 CSS 变量：--status-* / --text-muted 在本项目主题里并不存在，
// 之前取到的只是兜底 hex，在深色玻璃面板上会显得发灰、几乎看不见。
const tone = computed(() => {
  if (ratio.value >= 0.85) return 'text-danger'
  if (ratio.value >= 0.6) return 'text-warning'
  return 'text-primary'
})

// 展示用缩写：1M 级窗口写「1M」而不是「977k」——token 计数习惯按 1M/1k 读，
// 但换算仍按 1024 一档（与后端上限值的量级一致，不额外造一套 1000 进制）。
function k(n) {
  if (!n || n <= 0) return '0'
  if (n >= 1000000) {
    const m = n / 1000000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  return n >= 1024 ? `${Math.round(n / 1024)}k` : String(n)
}
const usedText = computed(() => k(props.used))
const totalText = computed(() => k(props.total))
const compressText = computed(() => {
  if (!props.compressAt) return '达到估算上限的 90% 会自动压缩较早对话'
  const left = props.compressAt - props.used
  if (left > 0) return `再约 ${k(left)} 触发压缩：较早对话会并成摘要`
  return '已超过压缩点，较早对话正在并成摘要'
})

// 关闭：点击外部 / Esc。常驻监听 + open 判断（与 AppHelp 同一写法），挂摘交给 disposables。
const d = useDisposables()
d.listen(document, 'mousedown', (e) => {
  if (!open.value) return
  const el = e.target
  if (pop.value && pop.value.contains(el)) return
  if (btn.value && btn.value.contains(el)) return
  open.value = false
}, true)
d.listen(document, 'keydown', (e) => {
  if (e.key === 'Escape' && open.value) open.value = false
}, true)

function toggle() {
  open.value = !open.value
  if (!open.value) return
  // 先挂载再量尺寸，首帧就是最终位置，不会从左上角跳过来
  nextTick(position)
}

function position() {
  const trigger = btn.value
  const box = pop.value
  if (!trigger || !box) return
  const rect = trigger.getBoundingClientRect()
  const width = box.offsetWidth
  const height = box.offsetHeight
  const margin = 8
  let left = rect.right - width
  left = Math.min(Math.max(left, margin), window.innerWidth - width - margin)
  const top = Math.max(margin, rect.top - height - 8)
  popStyle.value = { position: 'fixed', left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, zIndex: POP_Z() }
}
</script>

<style scoped>
.ctx-ring-wrap { display: inline-flex; align-items: center; }
.ctx-ring {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; border: none; background: transparent;
  cursor: pointer; border-radius: 50%;
  transition: background-color 0.15s ease;
}
.ctx-ring:focus-visible { outline: 2px solid var(--primary, #3b82f6); outline-offset: 2px; }
.ctx-ring:hover { background: rgba(127, 127, 127, 0.14); }
.ctx-ring svg { display: block; }

.ctx-pop {
  width: max-content; max-width: min(260px, calc(100vw - 16px));
  padding: 8px 10px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.14);
  font-size: 12px; line-height: 1.5; text-align: left;
  white-space: nowrap;
}
.ctx-pop-row { display: flex; align-items: baseline; gap: 8px; }
.ctx-pop-strong { font-weight: 500; }
.ctx-pop-pct { margin-left: auto; }
.ctx-pop-sub { margin-top: 2px; }
.ctx-pop-foot { margin-top: 4px; font-size: 11px; white-space: normal; }

.ctx-pop-enter-active, .ctx-pop-leave-active { transition: opacity 0.12s ease, transform 0.12s ease; }
.ctx-pop-enter-from, .ctx-pop-leave-to { opacity: 0; transform: translateY(3px); }
</style>
