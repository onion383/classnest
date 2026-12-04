<template>
  <DialogShell
    :visible="visible"
    :z-index="10002"
    overlay-class="bg-black/50 pointer-events-auto no-dialog-pulse"
    @overlay="$emit('close')"
  >
        <div class="bg-surface p-5 rounded-xl w-[520px] max-w-[92vw] shadow-lg dialog-card">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg font-bold text-text flex items-center gap-2"><IconGlyph name="palette" tint="current" glyph :size="18" /> 切换主题</h3>
            <button class="dlg-close" @click="$emit('close')">✕</button>
          </div>

          <!-- 主题卡片：点卡片立即生效（无需保存），与引导页「主题选择」一致 -->
          <!-- 列表来自 store 的 allThemes -->
          <div class="theme-grid">
            <button
              v-for="t in themeStore.allThemes"
              :key="t.id"
              type="button"
              class="theme-card subpanel-glass"
              :class="{ 'is-active': themeStore.currentTheme === t.id }"
              @click="themeStore.setTheme(t.id)"
            >
              <span class="theme-preview" :style="previewStyle(t.id)">
                <span class="tp-side"></span>
                <span class="tp-bar"></span>
                <span class="tp-dot"></span>
              </span>
              <span class="theme-name">{{ t.name }}</span>
            </button>
          </div>

          <!-- 动画效果总开关：立即生效，与系统设置同一控件 -->
          <div class="anim-toggle subpanel-glass">
            <span class="anim-toggle-text">
              <span class="anim-toggle-label">启用动画效果</span>
              <span class="anim-toggle-desc">关闭后禁用全部过渡与动画（含窗口淡入淡出、弹窗与列表动效）</span>
            </span>
            <AppSwitch :model-value="themeStore.animationsEnabled" aria-label="启用动画效果" @change="onAnimationsChange" />
          </div>
        </div>
  </DialogShell>
</template>

<script setup vapor>
import { useThemeStore } from '../../stores/theme'
import AppSwitch from './AppSwitch.vue'
import IconGlyph from '../../components/base/IconGlyph.vue'
import DialogShell from './DialogShell.vue'

defineProps({ visible: { type: Boolean, default: false } })
defineEmits(['close'])

const themeStore = useThemeStore()

// 主题预览色：仅用于缩略示意（真实配色由各主题 CSS 变量驱动），与引导页保持一致
const PREVIEW = {
  base: { bg: '#f4f6f4', side: '#101713', bar: '#0e7a5f' },
  glass: { bg: '#dfe9f5', side: '#ffffff', bar: '#3b82f6' },
  glass2: { bg: '#e6ecff', side: '#ffffff', bar: '#5b7cfa' },
}

function previewStyle(id) {
  const p = PREVIEW[id] || PREVIEW.glass
  return { background: p.bg, '--tp-side': p.side, '--tp-bar': p.bar }
}

function onAnimationsChange(value) {
  themeStore.setAnimationsEnabled(!!value)
}
</script>

<style scoped>
.theme-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.theme-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
  /* 半透明底 + 二级模糊走 .subpanel-glass 公共类（模板上挂），避免两处配置漂移。 */
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.theme-card.is-active {
  border-color: var(--color-primary);
  background: var(--color-primary-light) !important;
}
/* glass / glass2：选中态不能直接用 --color-primary-light 当底 —— 它在 glass2 下只有
   0.14 实度（太透，blur 被淹没）。改成两层：固定 14% 半透明主色当标识 + 与未选中
   同档的 76% 玻璃底，二级模糊可见、蓝色标识也保留。base 主题不叠模糊，用上面的实色。 */
:root:is([data-theme="glass"], [data-theme="glass2"]) .theme-card.is-active {
  background:
    color-mix(in srgb, var(--color-primary) 14%, transparent),
    color-mix(in srgb, var(--color-bg) 76%, transparent) !important;
}
/* 同心嵌套链：预览窗内缩在主题卡片里 → 圆角 = 主题卡片圆角 − 内缩间距；
   窗内的小色块再内缩一层 → 圆角 = 预览窗圆角 − 内缩间距。
   三层圆弧因此共享圆心，视觉上是一条连续的弧，而非三条各自为政的错位弧。 */
.theme-preview {
  position: relative;
  display: block;
  height: 52px;
  border-radius: calc(var(--radius-control) - var(--radius-concentric-gap));
  border: 1px solid var(--color-border);
  overflow: hidden;
}
.tp-side {
  position: absolute;
  left: 5px;
  top: 5px;
  bottom: 5px;
  width: 26%;
  border-radius: var(--radius-xs);
  background: var(--tp-side, var(--color-surface));
  opacity: 0.95;
}
.tp-bar {
  position: absolute;
  left: 35%;
  right: 5px;
  top: 5px;
  height: 10px;
  border-radius: var(--radius-xs);
  background: var(--tp-bar, var(--color-primary));
  opacity: 0.9;
}
.tp-dot {
  position: absolute;
  left: 35%;
  right: 5px;
  top: 20px;
  bottom: 5px;
  border-radius: var(--radius-xs);
  background: var(--color-surface);
  opacity: 0.75;
}
.theme-name {
  font-size: 13px;
  text-align: center;
  color: var(--color-text-secondary);
}
.theme-card.is-active .theme-name {
  color: var(--color-primary-ink, var(--color-primary));
  font-weight: 600;
}

.anim-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
}
.anim-toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.anim-toggle-label {
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text);
}
.anim-toggle-desc {
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}
</style>
