<template>
  <div class="note-root">
    <!-- ====== 加载界面 ====== -->
    <div v-if="noteState === 'loading'" class="screenshot">
      <div class="header">
        <IconGlyph name="note" :size="16" />
        <span>屏幕注释</span>
      </div>
      <div class="content">
        <div class="result-area">
          <div class="icon-wrapper">
            <div class="spinner"></div>
          </div>
          <div class="status-text">注释加载中...</div>
        </div>
      </div>
      <div class="actions">
        <button class="btn-primary" @click="close">取消</button>
      </div>
    </div>

    <!-- ====== 保存中 / 已保存 ====== -->
    <div v-else-if="noteState === 'saving' || noteState === 'saved' || noteState === 'saveError'" class="screenshot">
      <div class="header">
        <IconGlyph name="note" :size="16" />
        <span>屏幕注释</span>
      </div>
      <div class="content">
        <div class="result-area">
          <div class="icon-wrapper">
            <div v-if="noteState === 'saving'" class="spinner"></div>
            <svg v-else-if="noteState === 'saved'" class="status-icon flat-check" viewBox="0 0 24 24" width="36" height="36">
              <path fill="none" stroke="var(--color-primary, #22c55e)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="M4 12.5l5 5L20 6.5" />
            </svg>
            <IconGlyph v-else name="error" :size="36" class="status-icon" />
          </div>
          <div class="status-text">{{ saveStatusText }}</div>
          <div class="file-path" :title="saveFilePath">{{ saveDisplayPath }}</div>
        </div>
      </div>
      <div class="actions">
        <button
          class="btn-primary"
          :disabled="noteState === 'saving'"
          @click="confirmSave"
        >完成</button>
      </div>
    </div>

    <!-- ====== 编辑界面：批注画布复用公共组件，这里只保留抓屏/全屏/保存状态机 ====== -->
    <AnnotationCanvas
      v-else
      ref="annotator"
      :image="bgImageRef"
      :ready="noteState === 'editing'"
      ok-label="保存"
      close-label="关闭"
      @painted="onPainted"
      @ok="startSave"
      @close="close"
    />
  </div>
</template>

<script setup vapor>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import AnnotationCanvas from '../../components/base/AnnotationCanvas.vue'
import IconGlyph from '../../components/base/IconGlyph.vue'
import axios from 'axios'
import { INVOKE } from '../../electronChannels.js'
import { hideForCapture, restoreAfterCapture } from './captureHide.js'
import { noteTiming } from './noteTiming.js'
import { useDisposables } from '../../utils/disposables.js'

const emit = defineEmits(['close', 'ready', 'painted', 'failed', 'shrink'])
// 父组件完成整屏切换后置 true：此时公共批注组件才铺画（见 :ready）。
// 在这之前整扇浮窗保持隐藏，避免「小窗加载卡片 → 闪烁 → 全屏」的闪跳观感。
const props = defineProps({
  present: { type: Boolean, default: false },
})

const annotator = ref(null)
// 底图（已解码的 Image）。公共批注组件只读它，不负责抓屏/解码。
const bgImageRef = ref(null)

const noteState = ref('loading')
const saveFilePath = ref('')
const saveError = ref('')
let autoCloseTimer = null

// 资源登记表：收尾定时器登记在这里，组件卸载时统一释放。
const disposables = useDisposables()
// 卸载标志：截屏/保存是异步链，卸载后仍会往下走；每一步 await 之后都要先看它。
let disposed = false

const saveStatusText = computed(() => {
  if (noteState.value === 'saving') return '正在保存...'
  if (noteState.value === 'saveError') return saveError.value || '保存失败'
  return '注释已保存'
})

const saveDisplayPath = computed(() => {
  if (saveFilePath.value) {
    const parts = saveFilePath.value.split(/[\\/]/)
    if (parts.length <= 3) return saveFilePath.value
    return '...' + parts.slice(-2).join('/')
  }
  return '保存至：图片/screenshots/'
})

// 公共批注组件画好首帧后通知父组件淡入
function onPainted() {
  if (disposed) return
  emit('painted')
}

// 保存流程：导出合成交给公共组件，这里只管落盘去向。
async function startSave() {
  const bg = bgImageRef.value
  if (!bg || !annotator.value) return
  const tc = annotator.value.exportCanvas()
  if (!tc) {
    saveError.value = '保存失败：画布未初始化'
    noteState.value = 'saveError'
    return
  }

  // 切换到保存界面（白色），再收缩窗口，避免黑色 canvas 闪现
  noteState.value = 'saving'
  emit('shrink')
  await new Promise(r => setTimeout(r, 200))
  if (disposed) return

  try {
    const blob = await new Promise(r => tc.toBlob(r, 'image/png'))
    if (disposed) return
    if (!blob) {
      saveError.value = '保存失败：画布未初始化'
      noteState.value = 'saveError'
      return
    }
    const buf = await blob.arrayBuffer()
    const arr = new Uint8Array(buf)

    // 获取自定义保存路径
    let saveDir = ''
    try {
      const settingsRes = await axios.get('/api/widget-settings')
      if (disposed) return
      if (settingsRes.data.success) {
        saveDir = settingsRes.data.data.noteSavePath
      }
    } catch (_) { /* best-effort: 读取设置失败则使用默认路径 */ }

    // 直接传 Uint8Array：IPC 走结构化克隆的二进制路径（内存紧凑），
    // 避免 Array.from 将每个字节装箱成 Number（全屏 PNG 会膨胀 8~16 倍）。
    const res = await window.electron.invoke(INVOKE.NOTE_SAVE, arr, { saveDir })
    if (disposed) return
    if (res.success) {
      saveFilePath.value = res.filePath
      noteState.value = 'saved'
      // 收尾定时器登记到资源表：卸载时自动清掉，不必再各自 clearTimeout
      autoCloseTimer = disposables.timeout(() => emit('close'), 3000)
    } else {
      saveError.value = '保存失败，请重试'
      noteState.value = 'saveError'
    }
  } catch (err) {
    if (disposed) return
    saveError.value = err.message || '保存失败'
    noteState.value = 'saveError'
  }
}

function confirmSave() {
  if (autoCloseTimer) {
    autoCloseTimer()
    autoCloseTimer = null
  }
  emit('close')
}

function close() {
  if (autoCloseTimer) {
    autoCloseTimer()
    autoCloseTimer = null
  }
  emit('close')
}

function failLoad(msg) {
  saveError.value = msg
  noteState.value = 'saveError'
  emit('failed')
}

// 加载截图：抓屏 + 解码，底图交给公共批注组件。
async function loadScreenshot() {
  // 原先这里硬等 500ms。它既不能保证画面干净（真正的保证是下面的 hideForCapture），
  // 又让「注释加载中」这张小卡片多挂半秒 —— 用户感知就是点下去先卡一下。
  // 改成只等一帧：让组件挂载完成，紧接着隐藏 + 抓屏。
  // 注意：此阶段父窗口整体处于隐藏态（见 WidgetApp 的 openTool），小窗不会露出来。
  await new Promise((resolve) => requestAnimationFrame(resolve))
  if (disposed) return
  // 自己先藏好再抓屏：浮窗是 transparent 窗口，Windows 上 setOpacity(0) 对它不生效，
  // 抓出来的图会带上本窗口的卡片（见 captureHide.js）。
  await hideForCapture()
  noteTiming('内容已隐藏')
  let res
  try {
    // timing：仅开发模式让主进程回报分段耗时，用于定位耗时分布
    res = await window.electron.invoke(INVOKE.SCREENSHOT_CAPTURE, {
      hideWidget: false,
      timing: import.meta.env.DEV,
    })
  } finally {
    restoreAfterCapture()
  }
  const cap = res && res.timing
  noteTiming(cap
    ? `抓屏返回(主进程${cap.total} 抓图${cap.getSources} 编码${cap.toJPEG} 写盘base64${cap.post} 尺寸${cap.thumb})`
    : '抓屏返回')
  if (disposed) return
  if (!res || !res.success || !res.dataUrl) {
    failLoad('截屏失败，请重试')
    return
  }
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      if (disposed) return
      bgImageRef.value = img
      noteTiming('图片解码完成')
      // 不在小窗里进入编辑态：等父组件铺满整屏（:present）后再按全屏尺寸绘制，
      // 画好后才淡入 —— 否则会先闪一张小窗里的编辑画面再跳到全屏。
      emit('ready')
      resolve()
    }
    img.onerror = () => {
      if (disposed) return
      failLoad('图片加载失败')
      reject(new Error('Image load failed'))
    }
    img.src = res.dataUrl
  })
}

// 父组件完成整屏切换后（:present）才进入编辑态；真正铺画/等视口/淡入由公共组件处理。
watch(() => props.present, (present) => {
  if (!present || !bgImageRef.value || disposed) return
  noteTiming('开始铺画')
  noteState.value = 'editing'
})

onMounted(async () => {
  noteTiming('Note 挂载')
  // onMounted 的 async 回调返回值无人接收：loadScreenshot 一旦抛错就是未处理的 Promise 拒绝。
  // 这里显式捕获并留日志；异常路径也要退出隐藏态，否则父窗口会把错误一直挡在隐藏里。
  try {
    await loadScreenshot()
  } catch (e) {
    console.error('[note] 加载截屏失败', e)
    if (!disposed && noteState.value === 'loading') {
      failLoad('截屏失败，请重试')
    }
  }
})
onUnmounted(() => {
  // 先置位：异步链每一步 await 之后都要先看它，避免卸载后继续写 ref / emit / 动 DOM
  disposed = true
  // 截屏隐藏途中被卸载（切页/关窗）时，document 上会残留 visibility:hidden，
  // 下次打开浮窗整块内容都看不见。这里补一次恢复兜底（restoreAfterCapture 幂等）。
  restoreAfterCapture()
  // 收尾定时器由资源表统一释放
})
</script>

<style scoped>
/* 作为 .tool-panel（纵向 flex）的弹性子项：加载/保存卡片（.screenshot）因此被限制在
   面板内，与其它小工具一致——能透出面板的背景图/模糊与白色薄纱，圆角随面板一起裁切。
   编辑态的画布与工具栏由公共组件 AnnotationCanvas 提供（position:fixed 相对视口），不依赖这里的定位。 */
.note-root {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

/* ====== 和截屏一模一样的加载 / 保存界面 ====== */
.screenshot {
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  /* 与截屏窗口保持一致：标题贴顶、按钮贴底，各与毛玻璃上下边界留出固定内边距 */
  justify-content: space-between;
  /* 撑满面板剩余高度（父级 .tool-panel 已是纵向 flex），避免 height:100% 把拖动条算进去 */
  flex: 1 1 auto;
  min-height: 0;
  padding: 16px;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--color-surface, #ffffff);
}

.header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text, #111827);
  margin-bottom: 10px;
}

.content {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 10px;
  width: 100%;
}

.result-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.icon-wrapper {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.spinner {
  width: 28px;
  height: 28px;
  border: 3px solid var(--color-border, #e5e7eb);
  border-top-color: var(--color-primary, #22c55e);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.status-icon {
  font-size: 36px;
  line-height: 44px;
}

.status-text {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text, #111827);
  height: 20px;
  line-height: 20px;
}

.file-path {
  font-size: 11px;
  color: var(--color-text-muted, #9ca3af);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: var(--color-bg, #f9fafb);
  padding: 4px 8px;
  border-radius: var(--radius-control);
  height: 24px;
  line-height: 16px;
  box-sizing: border-box;
}

.actions {
  display: flex;
  justify-content: center;
}

.btn-primary {
  padding: 6px 20px;
  border-radius: var(--radius-control);
  border: none;
  background: var(--color-primary, #22c55e);
  color: white;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.btn-primary:disabled {
  background: var(--color-text-muted, #9ca3af);
  cursor: not-allowed;
  opacity: 0.7;
}

.btn-primary:hover:not(:disabled) {
  opacity: 0.9;
}

</style>
