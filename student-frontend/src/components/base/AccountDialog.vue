<template>
  <DialogShell
    :visible="visible"
    :z-index="10002"
    overlay-class="bg-black/50 pointer-events-auto no-dialog-pulse"
    @overlay="$emit('close')"
  >
        <div class="bg-surface p-5 rounded-xl w-[340px] max-w-[92vw] shadow-lg dialog-card">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg font-bold text-text flex items-center gap-2"><IconGlyph name="user" tint="current" glyph :size="18" /> 账户</h3>
            <button class="dlg-close" aria-label="关闭账户弹窗" @click="$emit('close')">✕</button>
          </div>

          <div class="space-y-2 text-sm text-text-secondary">
            <p><span class="text-text-muted">用户名：</span>{{ user.username || '—' }}</p>
            <p><span class="text-text-muted">权限：</span>{{ roleText }}</p>
          </div>

          <!-- 会话已失效却停在内部页（热更新 / token 被清但页面没跳走）：给一条能走的出路 -->
          <p v-if="!hasSession" class="text-xs text-text-muted mt-3">会话已失效，请重新登录。</p>
          <button
            class="mt-5 w-full bg-danger hover:bg-danger-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer"
            @click="hasSession ? (confirmOpen = true) : forceLogout()"
          >{{ hasSession ? '退出登录' : '去登录' }}</button>
        </div>
  </DialogShell>

  <!-- 二次确认：确认后才退出 -->
  <ConfirmDialog
    :visible="confirmOpen"
    title="退出登录"
    message="确认退出登录？"
    :show-cancel="true"
    confirm-text="确认"
    cancel-text="取消"
    @confirm="doLogout"
    @cancel="confirmOpen = false"
  />
</template>

<script setup vapor>
import { getCurrentUser, getToken, clearAuth, markLoggingOut } from '../../utils/authStorage.js'
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import axios from 'axios'
import ConfirmDialog from './ConfirmDialog.vue'
import DialogShell from './DialogShell.vue'
import { clearMediaToken } from '../../utils/apiUrl'
import { AUTH_API } from '../../utils/apiPaths.js'
import { useNotification } from '../../composables/useNotification.js'
import IconGlyph from '../../components/base/IconGlyph.vue'

const props = defineProps({ visible: { type: Boolean, default: false } })
const emit = defineEmits(['close'])

const router = useRouter()
const confirmOpen = ref(false)
const user = ref({})

// 每次打开时重新读取登录态（localStorage 非响应式，用 watch 保证用户名/权限是最新的）
watch(() => props.visible, (v) => {
  if (!v) return
  // 本地数据可能被手工改坏（非 JSON）：解析失败时退回空对象，不能让弹窗打不开
  try {
    user.value = getCurrentUser() || {}
  } catch (_) {
    user.value = {}
  }
}, { immediate: true })

const roleText = computed(() => (user.value.role === 'teacher' ? '班主任' : '科任老师'))
// 无 token 却停在内部页时，退出确认框走不通（loggingOut 可能已卡在旧实例里），
// 直接给一条不依赖防重入标志的出路。
const hasSession = ref(false)
watch(() => props.visible, (v) => {
  if (!v) return
  try { hasSession.value = !!getToken() } catch (_) { hasSession.value = false }
}, { immediate: true })
function forceLogout() {
  try { clearAuth(); clearMediaToken() } catch (_) { /* best-effort */ }
  confirmOpen.value = false
  emit('close')
  router.replace('/login')
}

// 防重入：确认框连点两下会发两次 logout、两次 clearAuth + 两次 router.push。
// 第二次请求带着已清掉的 token 必 401，还会把「登出成功」的提示盖成失败（审查 v4 · B08-11）。
let loggingOut = false
function doLogout() {
  if (loggingOut) return
  loggingOut = true
  try {
    // 先标记「正在主动登出」：这一瞬间在途请求会 401（token 就要被吊销），
    // 让全局 401 处理静默，不要把已退出说成「登录已过期」。
    markLoggingOut()
    // 通知后端吊销本次会话（原 token 立即失效），再清本地登录态
    axios.post(AUTH_API.logout).catch(() => {}) // best-effort: 后端吊销失败无妨，本地 token 已清即视为登出
    clearAuth()
    clearMediaToken() // 媒体凭据与登录同 sid，登出即失效；本地也清掉，避免死 token 继续拼进图片 URL
    confirmOpen.value = false
    emit('close')
    router.push('/login')
    // 主动登出给一句确认，而不是只剩一个静默跳转
    useNotification().success('已退出登录')
  } finally {
    // 防重入标志必须复位：以前只在函数开头置 true，任何一步抛错（router.push 被中断、
    // localStorage 异常）都会让这个弹窗从此再也退不出去 —— 用户实测踩到过。
    // 复位不影响防连点：同步执行期间连点两次仍被挡住。
    loggingOut = false
  }
}
</script>
