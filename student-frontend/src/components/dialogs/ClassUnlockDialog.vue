<template>
  <!--
    切班解锁弹窗：切到「超级隐私模式」的班时，后端返回 CLASS_NEEDS_PASSWORD，
    这里就地收一次密码交给 resolveClass 解包（钥匙只进后端内存，不落盘）。

    只收密码，不收恢复词：恢复词是长期凭证、能解所有班，按安全口径只在登录页的
    「忘记密码 → 使用恢复词恢复」一处使用，不散到切班这条链上（忘记密码给方向提示）。

    挂载/显隐分离：父级用 v-if="mounted" 首次打开才挂、之后 :visible 控制显隐，
    和 ClassInfoDialog 同一套——关闭只切 visible，离场 Transition 才跑得完。
  -->
  <DialogShell :visible="visible" :z-index="10010" label="解锁班级" @overlay="cancel">
    <div class="bg-surface p-8 rounded-3xl shadow-card w-[24rem] max-w-[calc(100vw-2rem)] border border-border dialog-card">
      <h3 class="text-lg font-semibold text-text mb-1">需要解锁班级</h3>
      <p class="text-xs text-text-muted mb-4">该班级已开启超级隐私模式，请输入账号密码后切换。</p>

      <form @submit.prevent="submit">
        <input
          v-pwd
          v-model="password"
          type="password"
          placeholder="账号密码"
          aria-label="账号密码"
          autocomplete="current-password"
          class="border border-border bg-surface text-text p-2 w-full rounded-xl mb-2"
        />
        <p v-if="error" class="text-xs text-danger mb-2">{{ error }}</p>
        <p class="text-xs text-text-muted mb-4">
          忘记密码？到登录页用「忘记密码 → 使用恢复词恢复」找回。
        </p>
        <div class="flex gap-2">
          <button
            type="button"
            class="bg-surface-hover px-4 py-2 rounded-xl flex-1"
            @click="cancel"
          >取消</button>
          <button
            type="submit"
            :disabled="busy || !password"
            class="bg-info text-text-inverse px-4 py-2 rounded-xl flex-1 disabled:opacity-50"
          >解锁并切换</button>
        </div>
      </form>
    </div>
  </DialogShell>
</template>

<script setup vapor>
import { ref } from 'vue'
import DialogShell from '../base/DialogShell.vue'

defineProps({
  visible: { type: Boolean, default: false },
})
const emit = defineEmits(['unlock', 'cancel'])

const password = ref('')
const error = ref('')
const busy = ref(false)

function cancel() {
  if (busy.value) return
  password.value = ''
  error.value = ''
  emit('cancel')
}

function submit() {
  if (busy.value || !password.value) return
  error.value = ''
  busy.value = true
  // 密码原样交给父级去发 switch-class；错误/忙的收尾由父级回调后调 finish() 收口。
  emit('unlock', { password: password.value })
}

// 父级在请求返回后调用：成功会关闭弹窗（由父级切 visible），失败则解 busy、留在框内重试。
function finish(errMsg) {
  busy.value = false
  password.value = ''
  error.value = errMsg || ''
}

defineExpose({ finish })
</script>
