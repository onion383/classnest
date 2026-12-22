<template>
  <div class="color-swatch-wrap">
    <div class="color-swatch">
      <button
        v-for="color in presetColors"
        :key="color"
        class="swatch-btn"
        :class="{ active: modelValue === color }"
        :style="{ backgroundColor: color }"
        :title="color"
        @click="select(color)"
      ></button>
      <div class="custom-color-wrapper">
        <button
          class="swatch-btn add-btn"
          :class="{ active: isCustomActive || open }"
          @click.stop="open = !open"
          title="自定义颜色"
        >
          <span class="plus-icon">+</span>
        </button>

        <!-- 主题化取色弹层：替代原生 <input type="color"> 的系统弹窗（系统弹窗不受 CSS/主题控制）。
             用主题变量 + 公共玻璃规则（.tb-glass-host / .tool-panel），与批注工具栏同一质感。 -->
        <Transition name="picker-pop">
          <div v-if="open" class="color-picker-pop" @pointerdown.stop>
            <div class="sv-panel" :style="svPanelStyle" ref="svPanel" @pointerdown="onSvDown">
              <div class="sv-cursor" :style="svCursorStyle"></div>
            </div>
            <div class="hue-bar" ref="hueBar" @pointerdown="onHueDown">
              <div class="hue-cursor" :style="hueCursorStyle"></div>
            </div>
            <div class="picker-hex-row">
              <span class="picker-label">HEX</span>
              <input class="picker-input" :value="hexText" @input="onHexInput" aria-label="HEX 颜色" />
            </div>
            <div class="picker-rgb-row">
              <label v-for="ch in ['r', 'g', 'b']" :key="ch" class="picker-rgb-cell">
                <span>{{ ch.toUpperCase() }}</span>
                <input type="number" min="0" max="255" :value="rgb[ch]" @input="onRgbInput(ch, $event)" :aria-label="ch.toUpperCase() + ' 通道'" />
              </label>
            </div>
          </div>
        </Transition>
      </div>
    </div>
  </div>
</template>

<script setup vapor>
import { ref, computed, watch } from 'vue'
import { useDisposables } from '../../utils/disposables.js'

const props = defineProps({
  modelValue: { type: String, default: '#000000' },
  presetColors: {
    type: Array,
    default: () => ['#ef4444', '#000000', '#3b82f6']
  }
})

const emit = defineEmits(['update:modelValue'])
const disposables = useDisposables()

const open = ref(false)
const svPanel = ref(null)
const hueBar = ref(null)
const hexText = ref('#000000')
const hue = ref(0) // 0..360
const sat = ref(1) // 0..1
const val = ref(1) // 0..1
let syncing = false

const isCustomActive = computed(() => !props.presetColors.includes(props.modelValue))

function hsvToRgb(h, s, v) {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let r = 0, g = 0, b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  }
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h = (h * 60 + 360) % 360
  }
  return { h, s: max === 0 ? 0 : d / max, v: max }
}

function toHex(r, g, b) {
  return '#' + [r, g, b].map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')
}

function parseHex(str) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(str).trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

const rgb = computed(() => hsvToRgb(hue.value, sat.value, val.value))
const hex = computed(() => toHex(rgb.value.r, rgb.value.g, rgb.value.b))

const svPanelStyle = computed(() => ({
  background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hue.value}, 100%, 50%))`,
}))
const svCursorStyle = computed(() => ({
  left: (sat.value * 100) + '%',
  top: ((1 - val.value) * 100) + '%',
  backgroundColor: hex.value,
}))
const hueCursorStyle = computed(() => ({ left: (hue.value / 360 * 100) + '%' }))

// 外部把值改成任何颜色时同步取色器状态；syncing 标志避免 emit→watch→emit 回环。
watch(() => props.modelValue, (v) => {
  const c = parseHex(v)
  if (!c) return
  const hsv = rgbToHsv(c.r, c.g, c.b)
  syncing = true
  hue.value = hsv.h; sat.value = hsv.s; val.value = hsv.v
  hexText.value = toHex(c.r, c.g, c.b)
  syncing = false
}, { immediate: true })

watch(hex, (v) => { if (!syncing) hexText.value = v })

function emitHsv() {
  if (!syncing) emit('update:modelValue', hex.value)
}

function updateSv(e) {
  const el = svPanel.value
  if (!el) return
  const r = el.getBoundingClientRect()
  sat.value = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
  val.value = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))
  emitHsv()
}

function onSvDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  e.preventDefault()
  updateSv(e)
  const offMove = disposables.listen(document, 'pointermove', updateSv)
  const offUp = disposables.listen(document, 'pointerup', () => { offMove(); offUp() })
}

function updateHue(e) {
  const el = hueBar.value
  if (!el) return
  const r = el.getBoundingClientRect()
  hue.value = Math.max(0, Math.min(360, ((e.clientX - r.left) / r.width) * 360))
  emitHsv()
}

function onHueDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  e.preventDefault()
  updateHue(e)
  const offMove = disposables.listen(document, 'pointermove', updateHue)
  const offUp = disposables.listen(document, 'pointerup', () => { offMove(); offUp() })
}

function onHexInput(e) {
  hexText.value = e.target.value
  const c = parseHex(e.target.value)
  if (!c) return
  const hsv = rgbToHsv(c.r, c.g, c.b)
  syncing = true
  hue.value = hsv.h; sat.value = hsv.s; val.value = hsv.v
  syncing = false
  emit('update:modelValue', toHex(c.r, c.g, c.b))
}

function onRgbInput(ch, e) {
  const n = Math.max(0, Math.min(255, Number(e.target.value) || 0))
  const c = { ...rgb.value, [ch]: n }
  const hsv = rgbToHsv(c.r, c.g, c.b)
  syncing = true
  hue.value = hsv.h; sat.value = hsv.s; val.value = hsv.v
  syncing = false
  emit('update:modelValue', toHex(c.r, c.g, c.b))
}

function select(color) {
  open.value = false
  emit('update:modelValue', color)
}
</script>

<style scoped>
.color-swatch-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

.color-swatch {
  display: flex;
  align-items: center;
  gap: 6px;
}

.swatch-btn {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  transition: border-color 0.15s, transform 0.15s;
}

.swatch-btn:hover {
  transform: scale(1.15);
}

.swatch-btn.active {
  border-color: var(--color-text, #111827);
  transform: scale(1.1);
}

.add-btn {
  background: var(--color-bg, #f9fafb);
  border: 2px dashed var(--color-border, #d1d5db);
  display: flex;
  align-items: center;
  justify-content: center;
}

.add-btn.active {
  border-style: solid;
  border-color: var(--color-text, #111827);
}

.plus-icon {
  font-size: 14px;
  font-weight: 700;
  color: var(--color-text-secondary, #6b7280);
  line-height: 1;
}

.custom-color-wrapper {
  position: relative;
  display: flex;
}

/* 主题化取色弹层：定位在「+」上方，避免被工具栏/二级菜单遮挡 */
.color-picker-pop {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  width: 208px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 110;
  pointer-events: auto;
  background: var(--color-surface, #fff);
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: var(--radius-card, 10px);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
  user-select: none;
}
.picker-pop-enter-active { transition: transform 0.1s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.1s ease; }
.picker-pop-leave-active { transition: transform 0.1s cubic-bezier(0.4, 0, 1, 1), opacity 0.1s ease; }
.picker-pop-enter-from, .picker-pop-leave-to { transform: scale(0.92) translateY(4px); opacity: 0; }

.sv-panel {
  position: relative;
  width: 100%;
  height: 120px;
  border-radius: var(--radius-control, 6px);
  cursor: crosshair;
  touch-action: none;
}
.sv-cursor {
  position: absolute;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5);
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.hue-bar {
  position: relative;
  width: 100%;
  height: 12px;
  border-radius: 6px;
  background: linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%);
  cursor: pointer;
  touch-action: none;
}
.hue-cursor {
  position: absolute;
  top: -2px;
  width: 6px;
  height: 16px;
  border-radius: 3px;
  border: 1px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5);
  transform: translateX(-50%);
  pointer-events: none;
}
.picker-hex-row, .picker-rgb-row { display: flex; align-items: center; gap: 6px; }
.picker-label { font-size: 10px; color: var(--color-text-secondary, #6b7280); }
.picker-input, .picker-rgb-cell input {
  background: var(--color-bg, #f9fafb);
  color: var(--color-text, #111827);
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: var(--radius-control, 6px);
  padding: 2px 5px;
  font-size: 11px;
  min-width: 0;
}
.picker-input { flex: 1; }
.picker-rgb-row { justify-content: space-between; }
.picker-rgb-cell { display: flex; align-items: center; gap: 3px; font-size: 10px; color: var(--color-text-secondary, #6b7280); }
.picker-rgb-cell input { width: 42px; }
</style>
