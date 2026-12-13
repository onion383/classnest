<template>
  <div class="restore-backup" :class="compact ? 'restore-backup--compact' : ''">
    <h2 class="text-xl font-bold mb-1">从备份恢复</h2>
    <p v-if="!hideTitleLink" class="text-xs text-text-muted mb-4">
      <a class="cursor-pointer underline" role="button" tabindex="0" @click="$emit('back')" @keydown.enter.prevent="$emit('back')" @keydown.space.prevent="$emit('back')">{{ backLabel }}</a>
    </p>

    <!-- 文件选择器留在组件内：File 只留句柄不读内容（几百 MB 的包读进 JS 堆会顶爆渲染进程）。 -->
    <input ref="fileInputRef" type="file" accept=".zip" class="hidden" @change="onPickFile" />

    <!-- 第一步：选包 + 解包口令（明文包没有口令框）。 -->
    <template v-if="step === 'package'">
      <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 rounded-xl w-full mb-2 disabled:opacity-50" @click="pickFile">
        {{ zipName || (zip ? '换一个备份包' : '选择账号备份包') }}
      </button>
      <div class="flex flex-col gap-2 mb-2">
        <input v-if="accountName" :value="accountName" readonly placeholder="账号" aria-label="账号" autocomplete="off" class="border border-border p-2 w-full rounded-xl" />
        <input v-pwd v-if="fields.password" v-model="password" type="password" :placeholder="fields.mnemonic ? '密码（与导出时一致）' : '导出密码'" aria-label="备份包密码" autocomplete="new-password" class="border border-border p-2 w-full rounded-xl" />
        <input v-if="fields.mnemonic" v-model="mnemonic" :placeholder="fields.password ? '或助记词（12字）' : '助记词（12字）'" aria-label="助记词（12字）" autocomplete="off" class="border border-border p-2 w-full rounded-xl" />
      </div>
      <p v-if="error" class="text-danger text-sm mb-2">{{ error }}</p>
      <button v-if="!confirmMessage && !externalNav" type="button" :disabled="busy || !zip" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="nextStep">
        {{ busy ? `${needsPassword ? '校验中' : '恢复中'} ${progress}%` : (needsPassword ? '下一步：设置登录密码' : '恢复并进入') }}
      </button>
    </template>

    <!-- 第二步：新登录密码（输两遍），提交时和第一步的口令一起发 -->
    <template v-else>
      <p class="text-xs text-text-muted mb-2">账号 {{ accountName || '—' }} · 设置新机登录密码</p>
      <div class="flex flex-col gap-2 mb-2">
        <input v-pwd v-model="newPassword" type="password" placeholder="新登录密码（至少 6 位）" aria-label="新登录密码" autocomplete="new-password" class="border border-border p-2 w-full rounded-xl" />
        <input v-pwd v-model="newConfirm" type="password" placeholder="再输一次新登录密码" aria-label="再输一次新登录密码" autocomplete="new-password" class="border border-border p-2 w-full rounded-xl" />
      </div>
      <p v-if="error" class="text-danger text-sm mb-2">{{ error }}</p>
      <template v-if="!confirmMessage && !externalNav">
        <button type="button" :disabled="busy" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="doRestore(false)">
          {{ busy ? `恢复中 ${progress}%` : '解包并恢复' }}
        </button>
        <button type="button" class="bg-surface-hover px-4 py-2 rounded-xl w-full mt-2" @click="backToPackage">返回上一步</button>
      </template>
    </template>

    <!-- 覆盖确认：两个步骤共用。免密档没有第二步，409 后按钮必须仍在这页出现。 -->
    <p v-if="confirmMessage" class="text-sm mb-2">{{ confirmMessage }}</p>
    <div v-if="confirmMessage" class="flex gap-2 mb-2">
      <button type="button" class="bg-surface-hover px-4 py-2 rounded-xl flex-1" @click="confirmMessage = ''">取消</button>
      <button type="button" :disabled="busy" class="bg-warning text-text-inverse px-4 py-2 rounded-xl flex-1 disabled:opacity-50" @click="doRestore(true)">确认覆盖</button>
    </div>

    <!-- 隐私档：新恢复词只在这里出现一次，抄写确认后才随恢复请求落盘 -->
    <RecoveryKeyDialog
      v-if="phraseDialogMounted && recovery"
      :visible="phraseDialogVisible"
      :phrase="recovery.formatted || recovery.phrase"
      :username="accountName"
      description="恢复后旧恢复词已失效，这是新机唯一的恢复词。请下载文本并抄写前 3 个词，确认后才会覆盖数据。"
      confirm-text="确认已抄写，继续恢复"
      cancel-text="返回"
      @confirm="onPhraseConfirm"
      @cancel="phraseDialogVisible = false"
    />
  </div>
</template>

<script setup vapor>
import { defineAsyncComponent, ref, watch } from 'vue'
import axios from 'axios'
import { useNotification } from '../../composables/useNotification.js'
import { reportError } from '../../utils/reportError.js'
import { peekBundleMeta, bundleSecretFields, bundleNeedsNewPassword } from '../../utils/zipPeek.js'
import { applyAccountPrefs } from '../../utils/accountPrefs.js'
import { clearRefs } from '../../utils/clearSensitive.js'
import { setCloseGuard } from '../../utils/closeGuard.js'
import { createLatest } from '../../utils/latestOnly.js'
import { useDisposables } from '../../utils/disposables.js'

defineProps({
  // 引导页里嵌在窄卡片中，收窄上下间距；登录页走标准间距
  compact: { type: Boolean, default: false },
  hideTitleLink: { type: Boolean, default: false },
  backLabel: { type: String, default: '返回登录' },
  // 引导页用外层底栏的「上一步 / 下一步」驱动流程，隐藏组件内部按钮，避免两套入口。
  // 登录页不传，保留内部按钮原样。
  externalNav: { type: Boolean, default: false },
})
const emit = defineEmits(['back', 'restored', 'state'])

// 把「当前阶段 / 是否需要导出口令」报给宿主，供外层步骤条高亮。
// 只报状态、不改流程；登录页不消费就没有任何影响。
function reportState() {
  emit('state', {
    step: step.value,
    needsExportSecret: !!(fields.value.password || fields.value.mnemonic),
    hasZip: !!zip.value,
    busy: busy.value,
    progress: progress.value,
    canAdvance: !!zip.value && !busy.value && !confirmMessage.value,
    advanceLabel: step.value === 'package'
      ? (needsPassword.value ? '下一步：设置登录密码' : '恢复并进入')
      : '解包并恢复',
    canBack: step.value === 'password',
  })
}

const loadRecoveryKeyDialog = () => import('./RecoveryKeyDialog.vue')
const RecoveryKeyDialog = defineAsyncComponent(loadRecoveryKeyDialog)

// 文件选择器：选 .zip 账号备份包。本机已有库走「忘记密码 → 本机信息恢复」，
// 旧版 v2 .json 整库包已下线；这里不接受 .db/.json。
const fileInputRef = ref(null)
function pickFile() { if (fileInputRef.value) fileInputRef.value.click() }

const step = ref('package')          // package | password
const busy = ref(false)
const zip = ref(null)
const zipName = ref('')
const accountName = ref('')
const fields = ref({ password: false, mnemonic: false })
// 明文/免密档包恢复后仍免密，不显示设密步骤；默认 true，读不到档位时保守多问一句。
const needsPassword = ref(true)
const password = ref('')
const mnemonic = ref('')
const recovery = ref(null)           // 隐私档预检返回的新恢复词草稿
const phraseConfirmed = ref(false)
const phraseDialogVisible = ref(false)
// 挂载与显隐分开：恢复词弹窗以前是 v-if 跟着 phraseDialogVisible 走，
// 「返回」那一瞬整块被卸载，DialogShell 的离场动画跑不出来（与导出弹窗同一根因）。
const phraseDialogMounted = ref(false)
watch(phraseDialogVisible, (v) => { if (v) phraseDialogMounted.value = true })
const newPassword = ref('')
const newConfirm = ref('')
const error = ref('')
const confirmMessage = ref('')
const progress = ref(0)
const zipGuard = createLatest()
const d = useDisposables()

const clearSecrets = () => clearRefs([password, mnemonic, newPassword, newConfirm, recovery, phraseConfirmed])

// 阶段或字段变化就报一次：外层步骤条据此插入「验证口令」步并高亮当前步。
// 用 watch 而非各处手工 emit，避免漏掉换包/返回上一步这类分支。
watch([step, fields, zip, busy, progress, confirmMessage], reportState)

// 卸载即释放关窗锁：恢复途中被外部关掉（切窗口/退出）时不能把主窗口锁死。
// closeGuard 是计数锁，正常成功/失败路径 finally 里已 release；这里只兜异常卸载。
// 用 d.add 登记清理，随组件作用域自动释放；配 guardHeld 避免重复 release 把别人的锁放掉。
let guardHeld = false
const releaseGuard = () => { if (guardHeld) { setCloseGuard(false); guardHeld = false } }
d.add(releaseGuard)

function reset() {
  step.value = 'package'
  zip.value = null
  zipName.value = ''
  accountName.value = ''
  fields.value = { password: false, mnemonic: false }
  needsPassword.value = true
  error.value = ''
  confirmMessage.value = ''
  progress.value = 0
  phraseConfirmed.value = false
  phraseDialogVisible.value = false
  recovery.value = null
  zipGuard.invalidate()
  clearSecrets()
}
// 外层底栏驱动：advance 按当前阶段走预检或恢复，back 只在设密阶段退回选包。
// 和内部按钮调的是同一套函数，不另开分支。
function advance() {
  if (busy.value || confirmMessage.value) return
  return step.value === 'package' ? nextStep() : doRestore(false)
}
function back() { if (step.value === 'password') backToPackage() }

defineExpose({ reset, advance, back })

async function onPickFile(e) {
  const file = (e.target && e.target.files && e.target.files[0]) || null
  // 不清空的话，同一个文件第二次选不会触发 change
  if (e.target) e.target.value = ''
  if (!file) return
  const name = file.name || ''
  if (!/\.zip$/i.test(name)) {
    return useNotification().error('请选择 .zip 账号备份包；本机已有库请用「忘记密码 → 使用本机信息恢复」')
  }
  clearSecrets()
  zip.value = file
  zipName.value = name
  error.value = ''
  confirmMessage.value = ''
  progress.value = 0
  step.value = 'package'
  // 读包开头 64KB 判断「要不要输口令」+ 拿账号名；失败一律当 null，界面退回全显示。
  const token = zipGuard.begin()
  const meta = await peekBundleMeta(file)
  if (!zipGuard.isCurrent(token)) return // 已经换了另一个包
  accountName.value = String((meta && meta.account && meta.account.username) || (meta && meta.username) || '')
  fields.value = bundleSecretFields(meta)
  needsPassword.value = bundleNeedsNewPassword(meta)
}

async function nextStep() {
  if (!zip.value) return useNotification().warning('请选择账号备份包')
  const f = fields.value
  if ((f.password || f.mnemonic) && !password.value && !mnemonic.value) {
    return useNotification().warning(f.mnemonic ? '请输入密码或助记词' : '请输入导出时设置的数据库密码')
  }
  error.value = ''
  confirmMessage.value = ''
  // 明文/免密档保持原档位：没有新密码可设，第一步按钮直接触发恢复。
  if (!needsPassword.value) return doRestore(false)
  // 口令对错只有后端那套解密实现说了算：预检失败就停在第一步。
  busy.value = true
  progress.value = 10
  let ok = false
  try {
    const fd = new FormData()
    fd.append('file', zip.value)
    if (password.value) fd.append('password', password.value)
    if (mnemonic.value) fd.append('mnemonic', mnemonic.value)
    const res = await axios.post('/api/account/restore-zip-offline/precheck', fd, {
      onUploadProgress: (e) => {
        if (e.total) progress.value = Math.min(70, 10 + Math.round(e.loaded * 60 / e.total))
      },
    })
    const data = res.data || {}
    // 真正解包出来的档位比 peek 更准（整包加密时 peek 只读头部，可能降级）。
    if (data.account && data.account.username) accountName.value = data.account.username
    if (data.account && data.account.level) needsPassword.value = bundleNeedsNewPassword({ account: data.account })
    recovery.value = data.recovery || null
    progress.value = 100
    ok = true
  } catch (err) {
    const data = (err.response && err.response.data) || {}
    error.value = data.error || '备份包校验失败'
    clearSecrets()
    if (!data.error) reportError(err, { action: '校验备份包' })
  } finally {
    busy.value = false
  }
  if (ok) step.value = 'password'
}

function backToPackage() {
  step.value = 'package'
  error.value = ''
}

async function doRestore(confirmed) {
  if (!zip.value) return useNotification().warning('请选择账号备份包')
  const f = fields.value
  if ((f.password || f.mnemonic) && !password.value && !mnemonic.value) {
    return useNotification().warning(f.mnemonic ? '请输入密码或助记词' : '请输入导出时设置的数据库密码')
  }
  // 新登录密码和导出密码是两件事：后者解包，前者写进新库。必须两遍一致才发请求。
  if (needsPassword.value) {
    if (String(newPassword.value || '').length < 6) return useNotification().warning('请设置新登录密码（至少 6 位）')
    if (newPassword.value !== newConfirm.value) return useNotification().warning('两次输入的新登录密码不一致')
  }
  // 隐私档必须先抄写新恢复词才落盘；旧数据在抄完前一根指头都不动。
  if (recovery.value && !phraseConfirmed.value) {
    phraseDialogVisible.value = true
    return
  }
  busy.value = true
  if (!guardHeld) { setCloseGuard(true); guardHeld = true }
  progress.value = 10
  error.value = ''
  confirmMessage.value = ''
  try {
    const fd = new FormData()
    fd.append('file', zip.value)
    if (password.value) fd.append('password', password.value)
    if (mnemonic.value) fd.append('mnemonic', mnemonic.value)
    if (needsPassword.value) fd.append('newPassword', newPassword.value)
    if (recovery.value) {
      fd.append('draftId', recovery.value.draftId)
      fd.append('phrase', recovery.value.phrase)
    }
    if (confirmed) fd.append('confirm', 'true')
    const res = await axios.post('/api/account/restore-zip-offline', fd, {
      onUploadProgress: (e) => {
        if (e.total) progress.value = Math.min(70, 10 + Math.round(e.loaded * 60 / e.total))
      },
    })
    applyAccountPrefs(res.data.prefs)
    progress.value = 100
    clearSecrets()
    // 落点交还宿主：登录页据此 setToken + 进首页；引导页据此建主窗 + 关引导窗。
    // 组件不碰路由/窗口，也不写 account-ever-created 标记（宿主按自己路径补写）。
    emit('restored', {
      token: res.data.token,
      mediaToken: res.data.mediaToken,
      user: res.data.user,
      prefs: res.data.prefs,
      confirmed,
    })
  } catch (err) {
    const data = (err.response && err.response.data) || {}
    if (data.needConfirm) {
      confirmMessage.value = data.message || '本机已存在该账号的班级，是否确认覆盖？'
      useNotification().info('该账号在本机已存在，请确认后覆盖恢复')
    } else {
      error.value = data.error || '恢复失败'
      clearSecrets()
      if (!data.error) reportError(err, { action: '恢复备份' })
    }
  } finally {
    busy.value = false
    releaseGuard()
  }
}

function onPhraseConfirm() {
  phraseDialogVisible.value = false
  phraseConfirmed.value = true
  void doRestore(false)
}
</script>

<style scoped>
/* 引导页窄卡片：只收上下留白，不动配色（两处共用主题变量与 Tailwind 语义类）。 */
.restore-backup--compact h2 { margin-bottom: 0.25rem; }
.restore-backup--compact > p.mb-4 { margin-bottom: 0.5rem; }
</style>
