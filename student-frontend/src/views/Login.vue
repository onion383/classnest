<template>
  <div class="flex justify-center items-center h-screen login-bg">
    <!-- 卡片外壳（尺寸过渡的落点）：
         · 宽度挂在这一层 —— 各形态内容互换，元素一旦被替换就接不上旧宽度，改内容自身的宽只会瞬跳；
         · 玻璃描边 / 外发光 login-glow 也在这一层：内层卡片要 overflow:hidden 给高度过渡做裁剪，
           留在里面会把 inset:-2px 的描边一起剪掉；rounded-3xl 也必须在这层（::before 圆角是 inherit）；
         · 抄写密钥（mode==='recovery'）时**不卸载**：表单留在弹窗背后（见 cardMode），宽度收回 20rem。
           整块消失会让背景里的卡片硬切一下；收回宽度是连续变化，返回时也能平滑长回去。 -->
    <div class="login-card-sizer login-glow rounded-3xl" :style="{ width: cardWidth }">
      <!-- 常驻卡片盒：背景 / 圆角 / 阴影 + 高度过渡的裁剪层；四种形态只在内部互换，盒子本身始终存在。
           一个 form 承载所有形态（提交按 mode 分派），Enter 键行为与拆成四个 form 时一致。
           抄写密钥期间整块 inert：弹窗在前面，背后的表单既不该被点到，也不该被 Tab 键走进去。 -->
      <form
        ref="cardRef"
        class="login-card bg-surface p-8 rounded-3xl shadow-card w-full"
        :inert="mode === 'recovery'"
        :aria-hidden="mode === 'recovery' ? 'true' : null"
        @submit.prevent="onPageSubmit"
      >
        <!-- 全卡唯一的文件选择器：只收 .zip 账号备份包，选到就转去恢复专用页。
             本机库有专门入口（忘记密码 → 使用本机信息恢复，走 /api/db-recover + 账号列表），
             旧版 .json 包已下线；这里不再接受 .db/.json，避免「从数据库登录」和正常登录打架。 -->
        <input ref="fileInputRef" type="file" accept=".zip" class="hidden" @change="onPickFile" />
        <!-- 登录表单 -->
        <template v-if="cardMode === 'login'">
          <h2 class="text-xl font-bold mb-4">班集登录</h2>
          <p v-if="loginError" class="text-danger text-[15px] font-medium mb-2">{{ loginError }}</p>
          <input v-model="username" placeholder="账号" aria-label="账号" autocomplete="off" class="border border-border p-2 w-full mb-2 rounded-xl" />
          <input v-pwd v-model="password" type="password" placeholder="密码（留空则无密码登录）" aria-label="密码（留空则无密码登录）" autocomplete="new-password" class="border border-border p-2 w-full mb-4 rounded-xl" />
          <div class="flex gap-2">
            <button type="submit" :disabled="busy" class="bg-info text-text-inverse px-4 py-2 flex-1 rounded-xl disabled:opacity-50">
              {{ busy ? '登录中…' : '登录' }}
            </button>
            <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 flex-1 rounded-xl disabled:opacity-50" @click="switchMode('register')">
              注册
            </button>
          </div>
          <button type="button" :disabled="busy" class="mt-2 bg-surface-hover px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="fileInputRef && fileInputRef.click()">
            从备份包迁移
          </button>
          <p class="text-center mt-3">
            <a class="cursor-pointer underline text-xs text-text-muted" role="button" tabindex="0" @click="switchMode('recover')" @keydown.enter.prevent="switchMode('recover')" @keydown.space.prevent="switchMode('recover')">忘记密码？</a>
          </p>
        </template>

        <!-- 注册：单页（安全等级 + 账号 + 密码） -->
        <template v-else-if="cardMode === 'register'">
          <h2 class="text-xl font-bold mb-1">注册账号</h2>
          <p class="text-xs text-text-muted mb-4">
            <a class="cursor-pointer underline" role="button" tabindex="0" @click="switchMode('login')" @keydown.enter.prevent="switchMode('login')" @keydown.space.prevent="switchMode('login')">已有账号，去登录</a>
          </p>
          <AppSelect v-model="securityLevel" aria-label="安全等级" :options="securityLevelOptions" placeholder="请选择模式" class="w-full mb-2" />
          <input v-model="username" placeholder="账号" aria-label="账号" class="border border-border p-2 w-full mb-2 rounded-xl" autocomplete="off" />
          <template v-if="registerNeedsPassword">
            <input v-pwd v-model="password" type="password" placeholder="密码（至少 6 位）" aria-label="密码（至少 6 位）" autocomplete="new-password" class="border border-border p-2 w-full mb-2 rounded-xl" />
            <input v-pwd v-model="confirm" type="password" placeholder="确认密码" aria-label="确认密码" autocomplete="new-password" class="border border-border p-2 w-full mb-4 rounded-xl" />
          </template>
          <button type="submit" :disabled="busy" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50">
            {{ busy ? '创建中…' : '注册' }}
          </button>
        </template>

        <!-- 注册：恢复密钥由共用弹窗展示（与「切换安全等级 → 超级隐私」同一套交互） -->

        <!-- 忘记密码：统一入口（恢复词恢复 / 本机信息恢复） -->
        <template v-else-if="cardMode === 'recover'">
          <h2 class="text-xl font-bold mb-1">找回密码</h2>
          <p v-if="recoverStep !== 'setpass'" class="text-xs text-text-muted mb-4">
            <a class="cursor-pointer underline" role="button" tabindex="0" @click="recoverBack" @keydown.enter.prevent="recoverBack" @keydown.space.prevent="recoverBack">{{ recoverStep === 'menu' ? '返回登录' : '上一步' }}</a>
          </p>
          <p v-else class="mb-4"></p>

          <!-- 步骤 1：选择验证方式 -->
          <template v-if="recoverStep === 'menu'">
            <p class="text-xs text-text-muted mb-3">验明身份后即可设置新密码。</p>
            <div class="flex flex-col gap-2">
              <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="recoverStep = 'phrase'">
                使用恢复词恢复
              </button>
              <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="openLocalRecover">
                使用本机信息恢复
              </button>
              <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="openHistoryDirRecover">
                从其他历史目录恢复
              </button>
            </div>
          </template>

          <!-- 步骤 2c：从其他历史目录恢复（切到旧数据目录后用本机信息恢复） -->
          <template v-else-if="recoverStep === 'history-dir'">
            <p class="text-xs text-text-muted mb-2">选择一个曾用过的数据目录，切换后用原账号的本机信息恢复密码。</p>
            <div v-if="historyDirs.length" class="mb-2 max-h-44 overflow-auto rounded-xl border border-border">
              <button
                v-for="h in historyDirs"
                :key="h.path"
                type="button"
                class="w-full text-left px-3 py-2 text-sm border-b border-border"
                :class="selectedHistoryDir === h.path ? 'bg-surface-hover' : ''"
                @click="selectedHistoryDir = h.path"
              >
                <span class="font-medium">{{ h.name }}</span>
                <span class="block text-[11px] text-text-muted break-all">{{ h.path }}</span>
              </button>
            </div>
            <p v-else class="text-xs text-text-muted mb-2">没有历史目录记录，可以手动添加。</p>
            <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 rounded-xl w-full mb-2 disabled:opacity-50" @click="addHistoryDir">
              + 添加目录
            </button>
            <p v-if="historyDirError" class="text-xs text-danger mb-2">{{ historyDirError }}</p>
            <button type="submit" :disabled="busy || !selectedHistoryDir" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50">
              {{ busy ? '正在校验历史目录…' : '切换到该目录' }}
            </button>
          </template>

          <!-- 步骤 2a：恢复词恢复 -->
          <template v-else-if="recoverStep === 'phrase'">
            <p class="text-xs text-text-muted mb-2">不用记账号，系统会按恢复词在本机定位对应的账号。</p>
            <input v-model="recoverPhrase" placeholder="12 个恢复词" aria-label="12 个恢复词" autocomplete="off" class="border border-border p-2 w-full mb-2 rounded-xl" />
            <input v-pwd v-model="password" type="password" placeholder="新密码（至少 6 位）" aria-label="新密码（至少 6 位）" autocomplete="new-password" class="border border-border p-2 w-full mb-2 rounded-xl" />
            <input v-pwd v-model="confirm" type="password" placeholder="确认新密码" aria-label="确认新密码" autocomplete="new-password" class="border border-border p-2 w-full mb-4 rounded-xl" />
            <button type="submit" :disabled="busy" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50">
              {{ busy ? '重置中…' : '重置密码' }}
            </button>
          </template>

          <!-- 步骤 2b：本机信息恢复（点选本机已登记账号） -->
          <template v-else-if="recoverStep === 'local'">
            <p class="text-xs text-text-muted mb-2">选择一个本机账号。超级隐私模式的账号没有主密钥包裹，只能用恢复词恢复。</p>
            <p class="text-[11px] text-text-muted mb-2">提醒：同一 Windows 账号下，本机恢复等同于共用钥匙；重要账号请使用超级隐私模式。</p>
            <div v-if="recoverAccounts.length" class="mb-2 max-h-44 overflow-auto rounded-xl border border-border">
              <button
                v-for="a in recoverAccounts"
                :key="a.slug"
                type="button"
                class="w-full text-left px-3 py-2 text-sm border-b border-border"
                :class="recoverSlug === a.slug ? 'bg-surface-hover' : ''"
                @click="recoverSlug = a.slug"
              >
                <span class="font-medium">{{ a.username }}</span>
                <span class="block text-[11px] text-text-muted">{{ a.classLabel }}</span>
              </button>
            </div>
            <p v-else class="text-xs text-text-muted mb-2">
              {{ recoverLoading ? '正在读取本机账号…' : '本机没有可恢复的账号，请改用恢复词或从备份恢复。' }}
            </p>
            <button type="submit" :disabled="busy || !recoverSlug" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50">
              {{ busy ? '恢复中…' : '恢复' }}
            </button>
          </template>

          <!-- 步骤 3：本机恢复成功后强制设置新密码 -->
          <template v-else-if="recoverStep === 'setpass'">
            <p class="text-xs text-text-muted mb-2">已通过本机数据库验证身份，请设置新密码后进入系统。</p>
            <input :value="recoveredAccount" readonly placeholder="账号" aria-label="账号" class="border border-border p-2 w-full mb-2 rounded-xl" />
            <input v-pwd v-model="password" type="password" placeholder="新密码（至少 6 位）" aria-label="新密码（至少 6 位）" autocomplete="new-password" class="border border-border p-2 w-full mb-2 rounded-xl" />
            <input v-pwd v-model="confirm" type="password" placeholder="确认新密码" aria-label="确认新密码" autocomplete="new-password" class="border border-border p-2 w-full mb-4 rounded-xl" />
            <button type="submit" :disabled="busy" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50">
              {{ busy ? '保存中…' : '设置新密码' }}
            </button>
          </template>
        </template>

        <!-- 从备份包迁移：两个视觉阶段（选包/口令 → 新登录密码），后端仍是一次请求。
             分两步是为了不让三类密码同时出现 —— 一次只面对一种。 -->
        <template v-else-if="cardMode === 'restore'">
          <h2 class="text-xl font-bold mb-1">从备份恢复</h2>
          <p class="text-xs text-text-muted mb-4">
            <a class="cursor-pointer underline" role="button" tabindex="0" @click="switchMode('login')" @keydown.enter.prevent="switchMode('login')" @keydown.space.prevent="switchMode('login')">返回登录</a>
          </p>

          <!-- 第一步：选包 + 解包口令（明文包没有口令框）。
               明文/免密档包按包内档位直接恢复，不进第二步设密。 -->
          <template v-if="restoreStep === 'package'">
            <button type="button" :disabled="busy" class="bg-surface-hover px-4 py-2 rounded-xl w-full mb-2 disabled:opacity-50" @click="fileInputRef && fileInputRef.click()">
              {{ restoreZipName || (restoreZip ? '换一个备份包' : '选择账号备份包') }}
            </button>
            <div class="flex flex-col gap-2 mb-2">
              <input v-if="restoreAccountName" :value="restoreAccountName" readonly placeholder="账号" aria-label="账号" autocomplete="off" class="border border-border p-2 w-full rounded-xl" />
              <input v-pwd v-if="restoreFields.password" v-model="restorePassword" type="password" :placeholder="restoreFields.mnemonic ? '密码（与导出时一致）' : '导出密码'" aria-label="备份包密码" autocomplete="new-password" class="border border-border p-2 w-full rounded-xl" />
              <input v-if="restoreFields.mnemonic" v-model="restoreMnemonic" :placeholder="restoreFields.password ? '或助记词（12字）' : '助记词（12字）'" aria-label="助记词（12字）" autocomplete="off" class="border border-border p-2 w-full rounded-xl" />
            </div>
            <p v-if="restoreError" class="text-danger text-sm mb-2">{{ restoreError }}</p>
            <button v-if="!restoreConfirmMessage" type="button" :disabled="busy || !restoreZip" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50" @click="nextRestoreStep">
              {{ busy ? `${restoreNeedsPassword ? '校验中' : '恢复中'} ${restoreProgress}%` : (restoreNeedsPassword ? '下一步：设置登录密码' : '恢复并进入') }}
            </button>
          </template>

          <!-- 第二步：新登录密码（输两遍），提交时和第一步的口令一起发 -->
          <template v-else>
            <p class="text-xs text-text-muted mb-2">账号 {{ restoreAccountName || '—' }} · 设置新机登录密码</p>
            <div class="flex flex-col gap-2 mb-2">
              <input v-pwd v-model="restoreNewPassword" type="password" placeholder="新登录密码（至少 6 位）" aria-label="新登录密码" autocomplete="new-password" class="border border-border p-2 w-full rounded-xl" />
              <input v-pwd v-model="restoreNewConfirm" type="password" placeholder="再输一次新登录密码" aria-label="再输一次新登录密码" autocomplete="new-password" class="border border-border p-2 w-full rounded-xl" />
            </div>
            <p v-if="restoreError" class="text-danger text-sm mb-2">{{ restoreError }}</p>
            <template v-if="!restoreConfirmMessage">
              <button type="submit" :disabled="busy" class="bg-info text-text-inverse px-4 py-2 rounded-xl w-full disabled:opacity-50">
                {{ busy ? `恢复中 ${restoreProgress}%` : '解包并恢复' }}
              </button>
              <button type="button" class="bg-surface-hover px-4 py-2 rounded-xl w-full mt-2" @click="restoreStep = 'package'; restoreError = ''">
                返回上一步
              </button>
            </template>
          </template>

          <!-- 覆盖确认：两个步骤共用。免密档没有第二步，409 后按钮必须仍在这页出现。 -->
          <p v-if="restoreConfirmMessage" class="text-sm mb-2">{{ restoreConfirmMessage }}</p>
          <div v-if="restoreConfirmMessage" class="flex gap-2 mb-2">
            <button type="button" class="bg-surface-hover px-4 py-2 rounded-xl flex-1" @click="restoreConfirmMessage = ''">取消</button>
            <button type="button" :disabled="busy" class="bg-warning text-text-inverse px-4 py-2 rounded-xl flex-1 disabled:opacity-50" @click="doRestore(true)">确认覆盖</button>
          </div>
        </template>

      </form>
    </div>

    <!-- 注册（超级隐私）：恢复词展示 + 抄写确认，与设置页「切到超级隐私」共用同一组件 -->
    <RecoveryKeyDialog
      v-if="mode === 'recovery'"
      :visible="true"
      :phrase="recoveryPhrase"
      :username="restoredUsername"
      description="这是超级隐私模式的恢复词，也是忘记密码时的唯一凭证。请点击「下载文本」保存到安全的地方，然后抄写前 3 个词完成注册。"
      confirm-text="确认并完成注册"
      cancel-text="返回"
      @confirm="onRecoveryConfirm"
      @cancel="onPhraseCopyCancel"
    />

    <!-- 从备份恢复（超级隐私）：新恢复词只在这里出现一次，抄写确认后才落盘 -->
    <RecoveryKeyDialog
      v-if="mode === 'restore-phrase' && restoreRecovery"
      :visible="true"
      :phrase="restoreRecovery.formatted || restoreRecovery.phrase"
      :username="restoreAccountName"
      description="恢复后旧恢复词已失效，这是新机唯一的恢复词。请下载文本并抄写前 3 个词，确认后才会覆盖数据。"
      confirm-text="确认已抄写，继续恢复"
      cancel-text="返回"
      @confirm="onRestorePhraseConfirm"
      @cancel="mode = 'restore'"
    />

    <!-- 确认弹窗（覆盖恢复 / 注册完成确认） -->
    <ConfirmDialog
      v-if="confirmMounted"
      :visible="confirmVisible"
      :message="confirmMessage"
      :title="confirmTitle"
      :show-cancel="true"
      :confirm-text="confirmText"
      :cancel-text="cancelText"
      @confirm="onConfirmAction"
      @cancel="cancelConfirm"
    />

    <!-- 安全等级风险说明：普通密码只有「确定」，超级隐私「确认 / 取消」（取消回退默认档） -->
    <!-- 历史目录校验失败：确认是否从列表移除这条无效记录 -->
    <ConfirmDialog
      v-if="historyRemoveVisible"
      :visible="historyRemoveVisible"
      title="历史目录"
      message="没有找到有效的班级数据库目录，是否移除记录？"
      :show-cancel="true"
      confirm-text="确定"
      cancel-text="取消"
      @confirm="onHistoryRemoveConfirm"
      @cancel="historyRemoveVisible = false"
    />

    <ConfirmDialog
      v-if="levelTipVisible"
      :visible="levelTipVisible"
      title="安全等级说明"
      :message="levelTipMessage"
      :show-cancel="levelTipType === 'privacy'"
      :confirm-text="levelTipType === 'privacy' ? '确认' : '确定'"
      cancel-text="取消"
      @confirm="levelTipVisible = false"
      @cancel="onLevelTipCancel"
    />
  </div>
</template>

<script setup vapor>
import { prefetch } from '../utils/dialogPrefetch.js'
import { setToken, setCurrentUser } from '../utils/authStorage.js'
import axios from 'axios';
import { defineAsyncComponent, ref, computed, watch, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { useNotification } from '../composables/useNotification.js';
import { reportError } from '../utils/reportError.js';
import AppSelect from '../components/base/AppSelect.vue';
import '../styles/dialog-transition.css';
import { storeMediaToken, clearMediaToken } from '../utils/apiUrl';
import { clearAuth } from '../utils/authStorage.js';
import { fetchLocalAccounts, recoverFromLocalDb, submitRecoveredPassword } from '../utils/localRecover.js';
import { useDisposables } from '../utils/disposables.js';
import { createLatest } from '../utils/latestOnly.js';
import { peekBundleMeta, bundleSecretFields, bundleNeedsNewPassword } from '../utils/zipPeek.js';
import { applyAccountPrefs } from '../utils/accountPrefs.js';
import { clearRefs } from '../utils/clearSensitive.js';
import { setCloseGuard } from '../utils/closeGuard.js';
import { INVOKE } from '../electronChannels.js';

// 弹窗类组件懒加载：打开时才加载对应 chunk
// 悬停预取：ConfirmDialog 的 chunk 提前加载（供 @mouseenter → prefetch 使用）
const loadConfirmDialog = () => import('../components/base/ConfirmDialog.vue');
const ConfirmDialog = defineAsyncComponent(loadConfirmDialog);
// 恢复词弹窗：注册（超级隐私）与设置页切换等级共用同一个组件
const loadRecoveryKeyDialog = () => import('../components/dialogs/RecoveryKeyDialog.vue');
const RecoveryKeyDialog = defineAsyncComponent(loadRecoveryKeyDialog);

// 注册可选的四种安全等级（与引导页 / 系统设置共用同一套文案）
const SECURITY_LEVELS = [
  { value: 'plain', label: '明文模式（不加密）' },
  { value: 'nopass', label: '无密码模式（加密，免密码登录）' },
  { value: 'password', label: '普通密码模式（加密 + 登录密码）' },
  { value: 'privacy', label: '超级隐私模式（密码 + 恢复词才能解锁）' },
];

const router = useRouter();

const mode = ref('login');           // login | register | recovery | recover
// 模板渲染用的形态：抄写密钥（recovery）阶段表单不卸载，继续按「注册」渲染留在弹窗背后。
// 卸载会让背景里的卡片硬切一下；留着它 + 宽度收回 20rem，视觉上就是卡片自己缩了一下。
const cardMode = computed(() => (mode.value === 'recovery' ? 'register' : mode.value === 'restore-phrase' ? 'restore' : mode.value));
// 卡片宽度：只有注册页要放得下最长的安全等级文案（24rem），其余 20rem —— 抄写密钥阶段也算「其余」，
// 所以那一步是 24rem → 20rem 的连续收缩（宽度过渡见文件末尾样式），form 本身一律 w-full。
const cardWidth = computed(() => (mode.value === 'register' ? '24rem' : '20rem'));
// 注册安全等级：plain | nopass | password | privacy
// 默认留空（下拉显示「请选择模式」）：预选任何一档都会让人误以为已经选好了，
// 而安全等级直接决定加密方式与能否找回，必须由用户自己确认一次。
const securityLevel = ref('');
const levelTipVisible = ref(false);    // 安全等级风险说明弹窗
const levelTipType = ref('password');  // password | privacy
const levelTipSuppress = ref(false);   // 回退赋值时抑制再次弹窗
const username = ref('');
const password = ref('');
const confirm = ref('');
const loginError = ref('');            // 登录失败时内联显示在表单上方
// 忘记密码：menu=选择方式 | phrase=恢复词恢复 | local=本机信息恢复 | history-dir=从其他历史目录恢复 | setpass=强制设新密码
const recoverStep = ref('menu');
const historyDirs = ref([]);
const selectedHistoryDir = ref('');
const historyDirError = ref('');
const historyRemoveVisible = ref(false);
const historyRemoveDir = ref('');
const recoverPhrase = ref('');
const recoverAccounts = ref([]);       // 本机已登记且可恢复（非隐私）的账号列表
const recoverLoading = ref(false);
const recoverSlug = ref('');           // 本机恢复选中的库 slug
const recoveredAccount = ref('');      // 本机恢复成功后的账号（只读展示）
const recoveredUser = ref(null);       // 本机恢复签发的登录用户信息
// 注册成功后的恢复密钥展示（下载 / 抄写校验都在 RecoveryKeyDialog 内部完成）
const recoveryPhrase = ref('');
const draftId = ref('');             // 待确认注册草稿 id（抄写通过后真正建库）
const restoredUsername = ref('');
const busy = ref(false);
// 敏感 ref 的三组出口（v11 · I 类）：成功、失败、取消、换包都调同一个函数，
// 不再逐个 catch 手写 `.value = ''` —— 漏一处就把明文留在内存里。
const clearRestoreSecrets = () => clearRefs([restorePassword, restoreMnemonic, restoreNewPassword, restoreNewConfirm, restoreRecovery, restorePhraseConfirmed]);
const clearRegistrationSecrets = () => clearRefs([recoveryPhrase, draftId]);
const clearPhraseRecoverSecrets = () => clearRefs([recoverPhrase, password, confirm]);
// 文件选择器唯一入口：选 .zip 后在本页切到 restore 形态。
const fileInputRef = ref(null);
// 备份包迁移：File 只留句柄不读内容（几百 MB 的包读进 JS 堆会顶爆渲染进程）。
// 口令框由包内 bundle.json 探测决定显示哪些；解析失败一律显示，宁可多问一句。
const restoreZip = ref(null);
const restoreZipName = ref('');
const restoreAccountName = ref('');
const restoreFields = ref({ password: false, mnemonic: false });
// 明文/免密档包恢复后仍免密，不显示设密步骤；默认 true，读不到档位时保守多问一句。
const restoreNeedsPassword = ref(true);
const restorePassword = ref('');
const restoreMnemonic = ref('');
// V11-INCR-10：隐私档预检返回的新恢复词草稿；抄写确认后才随恢复请求提交。
const restoreRecovery = ref(null);
const restorePhraseConfirmed = ref(false);
// 新登录密码：与导出密码一起提交，服务端在临时目录验过才替换旧数据。
const restoreNewPassword = ref('');
const restoreNewConfirm = ref('');
const restoreError = ref('');
const restoreConfirmMessage = ref('');
// 大包上传进度：0~100 是真实字节进度；到 100 后后端还在解包/验钥匙，按钮改显示「校验中…」。
const restoreProgress = ref(0);
const restoreZipGuard = createLatest();
// 恢复表单两个视觉阶段：选包/解包口令 → 新登录密码。后端仍是一次请求。
const restoreStep = ref('package');
const confirmVisible = ref(false);
const confirmMounted = ref(false);
const confirmMessage = ref('');
const confirmTitle = ref('');
const confirmAction = ref('recovery');  // recovery=注册完成（备份恢复已移到专用页）
const confirmText = ref('确定');
const cancelText = ref('取消');

// 成功进入系统前统一清明文口令 ref：注册 / 确认注册 / 离线恢复 / 本机改密等
// 成功路径都要走它。以前只有登录那一路清了，其余路径把密码留在内存里（V9-F06-01）。
// 失败路径不清（用户要改了重试），模式切换有各自的清理语义，都不调用这里。
function clearPlainPassword() {
  password.value = '';
  confirm.value = '';
}

const registerNeedsPassword = computed(() => {
  return securityLevel.value === 'password' || securityLevel.value === 'privacy';
});
const securityLevelOptions = computed(() => SECURITY_LEVELS);
// 安全等级说明弹窗文案（超级隐私模式的「取消」会退回未选择状态）
const levelTipMessage = computed(() => {
  return levelTipType.value === 'privacy'
    ? '请您妥善保管好您的密钥，如果丢失，任何人将无法打开您的数据（包括开发者），若担心密码丢失，请使用其他模式'
    : '普通密码模式只能保证其他 Windows 用户无法访问，并且能保证自己复制数据库到其他电脑无法打开。同一个 Windows 用户仍然可以通过数据恢复打开，如果需要严格的保护隐私，请使用超级隐私模式';
});

// 懒加载弹窗保活：首次打开后保持挂载，关闭只降 visible，保留退出动画
watch(confirmVisible, (n) => { if (n) confirmMounted.value = true });
watch(securityLevel, (v) => {
  // 取消隐私模式后回退到普通密码是程序化赋值，不再弹一次普通密码说明
  if (levelTipSuppress.value) return;
  tipSecurityLevel(v);
});

// 抄写恢复词时取消：必须先清内存里的恢复词与草稿 id，再回注册页（V12-20）
function onPhraseCopyCancel() {
  clearRegistrationSecrets()
  switchMode('register')
}
function switchMode(m) {
  mode.value = m; loginError.value = ''; busy.value = false;
  // 注册页不再默认预选安全等级（进来没有选择 → 不弹任何说明），
  // 只有用户自己选到「普通密码 / 超级隐私」时由 watch(securityLevel) 弹一次说明。
  if (m === 'recover') {
    recoverStep.value = 'menu';
    clearPhraseRecoverSecrets();
    recoverAccounts.value = []; recoverSlug.value = '';
    recoveredAccount.value = '';
    recoveredUser.value = null;
  }
  // 进出备份恢复都把这一路的口令与包句柄清干净，别带到下一次登录/恢复。
  if (m !== 'restore') {
    restoreZip.value = null; restoreZipName.value = ''; restoreAccountName.value = '';
    clearRestoreSecrets();
    restoreError.value = '';
    restoreConfirmMessage.value = '';
    restoreProgress.value = 0;
    restoreNeedsPassword.value = true;
    restoreStep.value = 'package';
    restoreZipGuard.invalidate();
  }
}
// 所有形态共用同一个 <form>（模板里按 mode 分支），Enter / 提交都从这里分派。
function onPageSubmit() {
  if (mode.value === 'login') return login();
  if (mode.value === 'register') return register();
  if (mode.value === 'recover') return onRecoverSubmit();
  // 恢复形态：第一步 Enter 也只前进到第二步，不误触真正的恢复请求。
  if (mode.value === 'restore') {
    return restoreStep.value === 'password' ? doRestore(false) : nextRestoreStep();
  }
}
// 卡片高度过渡：高度是内容撑出来的 auto，光改宽度接不上旧高度，只能
// 「换内容前记旧高 → 换完量新高 → 播一段 height 动画 → 结束交还 auto」。
// 用 WAAPI 而不是 CSS transition：transition 要靠「先钉成 from、强制回流、再改成 to」起跳，
// 实测变矮那个方向两次赋值会被合并成一次、动画根本不播；WAAPI 直接给首尾关键帧，两个方向都稳。
// 过渡期间才加 .login-card--clip（overflow:hidden）：变矮的那一段旧内容会溢出卡片；
// 常驻则会把输入框聚焦光圈等溢出特效一起剪掉。
const cardRef = ref(null);
const d = useDisposables();
const HEIGHT_ANIM_MS = 260;             // 与 .login-card-sizer 的宽度过渡时长保持一致
let cardAnim = null;
let cardAnimSeq = 0;
// 凡是「字段数量会变」的开关都得过这一层，否则就是瞬跳：
// · mode —— 登录 / 注册 / 找回 / 从备份恢复，四态内容多寡完全不同；
// · securityLevel —— 只有 password / privacy 才多出两个密码框（见 registerNeedsPassword）；
// · recoverStep —— menu → phrase → local → setpass，每步字段数都不一样。
// 同一次切换里多个值一起变（例如改等级时顺带清空错误）由 Vue 合并成一次调用，只播一段动画。
async function animateCardHeight() {
  const seq = ++cardAnimSeq;
  const el = cardRef.value;
  // 视图卸载过（例如已跳去首页）时就没有可量的高度
  if (!el) return;
  // 上一次可能还没播完：先撤掉动画与裁剪，否则这里量到的是被动画覆盖的旧值
  if (cardAnim) { cardAnim.cancel(); cardAnim = null; }
  el.style.height = '';
  el.classList.remove('login-card--clip');
  const from = el.offsetHeight;           // pre flush：此刻还是旧形态
  await nextTick();
  const card = cardRef.value;
  if (seq !== cardAnimSeq || !card) return;
  const to = card.offsetHeight;
  if (!to || Math.abs(to - from) < 1) return;
  // 关闭动画效果时直接就位（WAAPI 不受 html.no-animations 的 CSS 兜底约束，得自己判）
  if (document.documentElement.classList.contains('no-animations')) return;
  card.classList.add('login-card--clip');
  const anim = card.animate(
    [{ height: from + 'px' }, { height: to + 'px' }],
    { duration: HEIGHT_ANIM_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }
  );
  cardAnim = anim;
  const done = () => {
    if (seq !== cardAnimSeq) return;      // 已被下一次切换接管
    card.style.height = '';
    card.classList.remove('login-card--clip');
    cardAnim = null;
  };
  anim.onfinish = done;
  d.timeout(done, HEIGHT_ANIM_MS + 80);   // onfinish 没派发（被打断 / 环境异常）时兜底
}
// restoreStep 也要进监听：恢复第一步→第二步 mode 没变，漏掉就会瞬跳；
// restoreFields 是选包后按包内内容显隐口令框，换包时同样要跟着长高/收矮。
watch([mode, securityLevel, recoverStep, restoreStep, restoreFields], () => { void animateCardHeight(); });
// 找回密码「本机账号列表」是异步到货的：列表撑高卡片那一刻也走同一段动画。
// 空数组要跳过 —— 打开该步骤时会先赋一次 []，那时高度没变，别白播一段。
watch(recoverAccounts, (list) => {
  if (!Array.isArray(list) || list.length === 0) return;
  void animateCardHeight();
});
// 登录失败的内联错误行同样是内容增减（出现 / 换行数变多），一并走动画。
// 空串之间赋值高度没变，animateCardHeight 自己会在 |Δ| < 1 时提前返回。
watch(loginError, () => { void animateCardHeight(); });
// 选择安全等级时的风险说明弹窗：普通密码只有「确定」，超级隐私「确认 / 取消」
function tipSecurityLevel(v) {
  if (v !== 'password' && v !== 'privacy') return;
  levelTipType.value = v;
  levelTipVisible.value = true;
}
// 超级隐私模式的「取消」：退回未选择状态（下拉重新显示「请选择模式」），且不再连锁弹出说明
function onLevelTipCancel() {
  levelTipVisible.value = false;
  levelTipSuppress.value = true;
  securityLevel.value = '';
  nextTick(() => { levelTipSuppress.value = false; });
}
// 「从备份包迁移」——只收 .zip 账号备份包，在本页切到恢复形态。
// 本机已有库文件走「忘记密码 → 使用本机信息恢复」（/api/db-recover + 账号列表），
// 不再从文件选择器进；旧版 v2 .json 整库包早已下线。
//
// 为什么用渲染层 <input type="file"> 而不是主进程的原生 dialog：
// 主进程那条只能给**路径**，而渲染层没有 fs —— .zip 这种几百 MB 的整包拿不到 File
// 就没法 multipart 上传。File 是惰性句柄，上传时由 Chromium 流式读盘，不进 JS 堆。
// 代价是丢了「记住上次目录」（那是原生 dialog 才有的），首次打开落在浏览器记的位置。
async function onPickFile(e) {
  const file = (e.target && e.target.files && e.target.files[0]) || null;
  // 不清空的话，同一个文件第二次选不会触发 change
  if (e.target) e.target.value = '';
  if (!file) return;
  const name = file.name || '';

  if (!/\.zip$/i.test(name)) {
    return useNotification().error('请选择 .zip 账号备份包；本机已有库请用「忘记密码 → 使用本机信息恢复」');
  }
  clearRestoreSecrets(); // 换包时上一轮口令不能留到新包
  restoreZip.value = file;
  restoreZipName.value = name;
  restoreError.value = '';
  restoreConfirmMessage.value = '';
  restoreProgress.value = 0;
  restoreStep.value = 'package'; // 换包一定回到第一步
  mode.value = 'restore';
  // 读包开头 64KB 判断「要不要输口令」+ 拿账号名；失败一律当 null，
  // 界面会退回「两个口令框都显示」，不会误藏该填的框（用户实测踩过的坑）。
  const token = restoreZipGuard.begin();
  const meta = await peekBundleMeta(file);
  if (!restoreZipGuard.isCurrent(token)) return; // 已经换了另一个包
  restoreAccountName.value = String((meta && meta.account && meta.account.username) || (meta && meta.username) || '');
  restoreFields.value = bundleSecretFields(meta);
  restoreNeedsPassword.value = bundleNeedsNewPassword(meta);
}

// 恢复：第一步把包交给后端预检（只验包/口令，不落盘），过了才进设密步；
// 明文/免密档没有设密步，第一步直接走 doRestore 的一次请求。
async function nextRestoreStep() {
  if (!restoreZip.value) return useNotification().warning('请选择账号备份包');
  const f = restoreFields.value;
  if ((f.password || f.mnemonic) && !restorePassword.value && !restoreMnemonic.value) {
    return useNotification().warning(f.mnemonic ? '请输入密码或助记词' : '请输入导出时设置的数据库密码');
  }
  restoreError.value = '';
  restoreConfirmMessage.value = '';
  // 明文/免密档保持原档位：没有新密码可设，第一步按钮直接触发恢复。
  if (!restoreNeedsPassword.value) return doRestore(false);
  // 口令对错只有后端那套解密实现说了算：预检失败就停在第一步，错误就地显示。
  busy.value = true;
  restoreProgress.value = 10; // 点下去就有数字，不用等第一次上传事件
  let ok = false;
  try {
    const fd = new FormData();
    fd.append('file', restoreZip.value);
    if (restorePassword.value) fd.append('password', restorePassword.value);
    if (restoreMnemonic.value) fd.append('mnemonic', restoreMnemonic.value);
    const res = await axios.post('/api/account/restore-zip-offline/precheck', fd, {
      onUploadProgress: (e) => {
        // 映射到 10~70：后端还在验钥匙，别让百分比提前顶到 100
        if (e.total) restoreProgress.value = Math.min(70, 10 + Math.round(e.loaded * 60 / e.total));
      },
    });
    const data = res.data || {};
    // 真正解包出来的档位比 peek 更准（整包加密时 peek 只读头部，可能降级）。
    if (data.account && data.account.username) restoreAccountName.value = data.account.username;
    if (data.account && data.account.level) {
      restoreNeedsPassword.value = bundleNeedsNewPassword({ account: data.account });
    }
    // 隐私档：新恢复词只在这里出现一次，抄写确认后随恢复请求提交；旧词换机后失效。
    restoreRecovery.value = data.recovery || null;
    restoreProgress.value = 100;
    ok = true;
  } catch (err) {
    const data = (err.response && err.response.data) || {};
    restoreError.value = data.error || '备份包校验失败';
    clearRestoreSecrets();
    if (!data.error) reportError(err, { action: '校验备份包' });
  } finally {
    busy.value = false;
  }
  if (ok) restoreStep.value = 'password';
}

async function doRestore(confirmed) {
  if (!restoreZip.value) return useNotification().warning('请选择账号备份包');
  const f = restoreFields.value;
  if ((f.password || f.mnemonic) && !restorePassword.value && !restoreMnemonic.value) {
    return useNotification().warning(f.mnemonic ? '请输入密码或助记词' : '请输入导出时设置的数据库密码');
  }
  // 新登录密码和导出密码是两件事：后者解包，前者写进新库。
  // 必须两遍一致才发请求 —— 写错就等于恢复出一个自己登不进去的库。
  // 明文/免密档没有这道密码，别把账号悄悄升级成密码模式。
  if (restoreNeedsPassword.value) {
    if (String(restoreNewPassword.value || '').length < 6) {
      return useNotification().warning('请设置新登录密码（至少 6 位）');
    }
    if (restoreNewPassword.value !== restoreNewConfirm.value) {
      return useNotification().warning('两次输入的新登录密码不一致');
    }
  }
  // V11-INCR-10：隐私档必须先抄写新恢复词才落盘。标记未置时打开抄写弹窗，
  // 确认回调置标记后重进本函数；旧数据在抄完前一根指头都不动。
  if (restoreRecovery.value && !restorePhraseConfirmed.value) {
    mode.value = 'restore-phrase';
    return;
  }
  busy.value = true;
  setCloseGuard(true);
  restoreProgress.value = 10;
  restoreError.value = '';
  // 重试（含「确认覆盖」）时先收起上一次的确认提示，否则失败后界面同时挂着
  // 「恢复失败」和「确认覆盖」两组按钮，看不出到底停在哪一步。
  restoreConfirmMessage.value = '';
  try {
    const fd = new FormData();
    fd.append('file', restoreZip.value);
    if (restorePassword.value) fd.append('password', restorePassword.value);
    if (restoreMnemonic.value) fd.append('mnemonic', restoreMnemonic.value);
    if (restoreNeedsPassword.value) fd.append('newPassword', restoreNewPassword.value);
    if (restoreRecovery.value) {
      fd.append('draftId', restoreRecovery.value.draftId);
      fd.append('phrase', restoreRecovery.value.phrase);
    }
    if (confirmed) fd.append('confirm', 'true');
    const res = await axios.post('/api/account/restore-zip-offline', fd, {
      onUploadProgress: (e) => {
        // 映射到 10~70：后端还要写临时库和落盘，别提前顶到 100
        if (e.total) restoreProgress.value = Math.min(70, 10 + Math.round(e.loaded * 60 / e.total));
      },
    });
    applyAccountPrefs(res.data.prefs);
    restoreProgress.value = 100;
    // 恢复 + 设密一次完成：后端用新密码写好库才签发登录态，前端直接进首页。
    // 清残留 token 放在成功后：上传前清会动到 multipart 的安全通道握手。
    clearAuth();
    clearMediaToken();
    setToken(res.data.token);
    storeMediaToken(res.data.mediaToken);
    setCurrentUser(res.data.user);
    clearRestoreSecrets();
    useNotification().success(confirmed ? '已覆盖本机数据，恢复完成' : '恢复成功');
    router.push('/');
  } catch (err) {
    const data = (err.response && err.response.data) || {};
    if (data.needConfirm) {
      restoreConfirmMessage.value = data.message || '本机已存在该账号的班级，是否确认覆盖？';
      useNotification().info('该账号在本机已存在，请确认后覆盖恢复');
    } else {
      restoreError.value = data.error || '恢复失败';
      clearRestoreSecrets();
      if (!data.error) reportError(err, { action: '恢复备份' });
    }
  } finally {
    busy.value = false;
    setCloseGuard(false);
  }
}

// 设初始密码：只带恢复时发的一次性凭据，成功后直接用刚设的密码走常规 login，
// 不再开第二条签发路径。
function login() {
  loginError.value = '';
  busy.value = true;
  // 返回 Promise：设密收尾要等它完成再解 busy，否则按钮会提前恢复可点。
  return axios.post('/api/login', { username: username.value, password: password.value }).then(res => {
    setToken(res.data.token);
    storeMediaToken(res.data.mediaToken);
    setCurrentUser(res.data.user);
    // 跳转前清掉明文口令（F06-08 → V9-F06-01 统一收口）
    clearPlainPassword();
    router.push('/');
  }).catch(err => {
    const data = (err.response && err.response.data) || {};
    // 账号/密码错误：内联显示在表单上方，不再弹提示条
    loginError.value = data.error || '登录失败';
    // 失败后清空密码：共享设备上不在内存/输入框里留明文（F06-08）
    password.value = '';
  }).finally(() => { busy.value = false; });
}
function register() {
  if (!securityLevel.value) return useNotification().warning('请先选择安全模式');
  if (!username.value) return useNotification().warning('请填写账号');
  if (registerNeedsPassword.value) {
    if (!password.value || password.value.length < 6) return useNotification().warning('密码长度至少 6 位');
    if (password.value !== confirm.value) return useNotification().warning('两次输入的密码不一致');
  }
  busy.value = true;
  // 隐私等级会跳到恢复词弹窗：先预取 chunk，避免展示前出现空白等待
  prefetch(loadRecoveryKeyDialog);
  const payload = { username: username.value, role: 'teacher', level: securityLevel.value };
  if (registerNeedsPassword.value) payload.password = password.value;
  axios.post('/api/register', payload).then(res => {
    restoredUsername.value = res.data.user.username;
    if (res.data.draftId) {
      // 仅超级隐私模式：先展示恢复词，抄写通过后再确认建库
      draftId.value = res.data.draftId;
      recoveryPhrase.value = res.data.recovery.phrase;
      mode.value = 'recovery';
    } else {
      // 其余等级：建库即签发登录态，直接进入系统
      setToken(res.data.token);
      storeMediaToken(res.data.mediaToken);
      setCurrentUser(res.data.user);
      clearRegistrationSecrets();
      clearPlainPassword();
      router.push('/');
    }
  }).catch(err => {
    reportError(err, { action: '注册' });
  }).finally(() => { busy.value = false; });
}
// 恢复词弹窗的下载 / 复制 / 抄写校验都在 RecoveryKeyDialog 内完成，
// 这里只接手「已确认保存」之后的动作：先弹一次「仅此一份」的警示，再真正建库。
function onRecoveryConfirm() {
  confirmAction.value = 'recovery';
  confirmTitle.value = '重要提醒';
  confirmText.value = '我已确认保存，继续注册';
  cancelText.value = '返回保存恢复密钥';
  // ConfirmDialog 按纯文本插值渲染（非 v-html），这里不能带 HTML 标签
  confirmMessage.value = '恢复密钥是忘记密码后唯一的恢复凭证，在这里只会出现一次，请仔细检查恢复密钥是否已经保存到安全的地方，如果密码和恢复密钥同时丢失，将会无法访问该账号';
  confirmVisible.value = true;
}
// 隐私档恢复：抄写确认后标记已确认，重进 doRestore 才真正发请求落盘。
// 弹窗内的下载 / 前 3 词校验由 RecoveryKeyDialog 完成，这里只接「已确认」信号。
function onRestorePhraseConfirm() {
  restorePhraseConfirmed.value = true;
  mode.value = 'restore';
  void doRestore(false);
}

async function confirmRecovery() {
  confirmVisible.value = false;
  busy.value = true;
  axios.post('/api/register/confirm', {
    draftId: draftId.value,
    password: password.value,
    phrase: recoveryPhrase.value,
  })
    .then(res => {
      // 注册成功即自动登录并进入首页
      setToken(res.data.token);
      storeMediaToken(res.data.mediaToken);
      setCurrentUser(res.data.user);
      clearRegistrationSecrets();
      clearPlainPassword();
      router.push('/');
    })
    .catch(err => {
      // 确认建库失败：恢复词弹窗已经关掉了，改用提示条，避免错误无处显示
      clearRegistrationSecrets();
      reportError(err, { action: '确认注册' });
    })
    .finally(() => { busy.value = false; });
}
function onConfirmAction() {
  if (confirmAction.value === 'recovery') confirmRecovery();
}
function cancelConfirm() {
  confirmVisible.value = false;
}
// 忘记密码：返回上一步（setpass 阶段已签发恢复 token，不提供返回，避免留下未改密的登录态）
function recoverBack() {
  if (recoverStep.value === 'menu') return switchMode('login');
  recoverStep.value = 'menu';
  clearPhraseRecoverSecrets();
  recoverAccounts.value = [];
  recoverSlug.value = '';
}
// 本机恢复：列出本机已登记账号（隐私库除外），由用户按账号名点选
// 请求层与「设置 → 修改密码 → 忘记密码」共用（utils/localRecover.js），别在这里另写一份
function openLocalRecover() {
  recoverStep.value = 'local';
  recoverSlug.value = '';
  recoverAccounts.value = [];
  recoverLoading.value = true;
  fetchLocalAccounts().then(list => {
    recoverAccounts.value = list;
  }).catch(err => {
    reportError(err, { action: '读取本机账号' });
  }).finally(() => { recoverLoading.value = false; });
}
function onRecoverSubmit() {
  if (recoverStep.value === 'phrase') return resetByPhrase();
  if (recoverStep.value === 'local') return recoverByLocalAccount();
  if (recoverStep.value === 'history-dir') return recoverByHistoryDir();
  if (recoverStep.value === 'setpass') return saveRecoveredPassword();
}
// 从其他历史目录恢复：读 app-config.json 里的历史列表，选中目录后走「校验→指向」通道。
// 成功后主进程会重建主窗口并弹提示条，用户回到登录页用原账号的本机信息恢复密码。
async function openHistoryDirRecover() {
  historyDirError.value = '';
  selectedHistoryDir.value = '';
  try {
    const info = await window.electron?.invoke?.(INVOKE.GET_DATA_DIRECTORIES);
    historyDirs.value = Array.isArray(info?.historyDirs) ? info.historyDirs : [];
  } catch (err) {
    historyDirs.value = [];
    reportError(err, { action: '读取历史目录' });
  }
  recoverStep.value = 'history-dir';
}
async function addHistoryDir() {
  try {
    const res = await window.electron?.invoke?.(INVOKE.SELECT_FOLDER);
    const picked = res?.filePaths?.[0];
    if (!picked) return;
    // 只有校验成功才加入列表（防乱指目录）；校验通过即切过去，和选中已有目录同一条路。
    selectedHistoryDir.value = picked;
    await recoverByHistoryDir();
  } catch (err) {
    historyDirError.value = err?.message || '选择目录失败';
  }
}
async function recoverByHistoryDir() {
  const target = selectedHistoryDir.value;
  if (!target || busy.value) return;
  historyDirError.value = '';
  busy.value = true;
  try {
    const v = await window.electron.invoke(INVOKE.VERIFY_HISTORY_DIR, target);
    if (!v?.ok) {
      // 校验不过：问用户是否把这条无效记录从列表移除（不碰目录文件本身）
      historyRemoveDir.value = target;
      historyRemoveVisible.value = true;
      return;
    }
    const r = await window.electron.invoke(INVOKE.POINT_TO_HISTORY_DIR, target);
    if (!r?.ok) { historyDirError.value = '切换失败，请重新选择'; return; }
    if (r.changed === false) { historyDirError.value = '这已经是当前正在使用的目录'; return; }
    // 主进程已重建主窗口并弹成功提示条，本登录页会被新窗口取代
  } catch (err) {
    historyDirError.value = err?.message || '校验失败，请重新选择';
  } finally {
    busy.value = false;
  }
}
// 确认移除无效的目录记录：只删列表里的那条，不碰磁盘上的目录/文件
async function onHistoryRemoveConfirm() {
  const target = historyRemoveDir.value;
  historyRemoveVisible.value = false;
  if (!target) return;
  try {
    const r = await window.electron.invoke(INVOKE.REMOVE_HISTORY_DIR, target);
    if (r?.ok) {
      // 后端返回的只是配置里的记录，不含动态并入的当前目录；
      // 直接用它覆盖会把当前目录那条也抹掉，看起来像「全移除了」。重新拉一次完整列表。
      const info = await window.electron?.invoke?.(INVOKE.GET_DATA_DIRECTORIES);
      historyDirs.value = Array.isArray(info?.historyDirs) ? info.historyDirs : historyDirs.value.filter((h) => h.path !== target);
      if (selectedHistoryDir.value === target) selectedHistoryDir.value = '';
      historyDirError.value = '';
    }
  } catch (err) {
    reportError(err, { action: '移除历史目录记录' });
  }
}
// 恢复词恢复：只凭恢复词定位账号 + 新密码重置（隐私库与非隐私库都由后端按恢复词校验）
function resetByPhrase() {
  if (!recoverPhrase.value) return useNotification().warning('请填写恢复词');
  if (!password.value || password.value.length < 6) return useNotification().warning('新密码至少 6 位');
  if (password.value !== confirm.value) return useNotification().warning('两次输入的新密码不一致');
  busy.value = true;
  axios.post('/api/recover-password', {
    phrase: recoverPhrase.value,
    newPassword: password.value,
  }).then(res => {
    // 后端按恢复词定位到账号后回传用户名，顺带填好登录框
    const name = res.data && res.data.username;
    if (name) username.value = name;
    useNotification().success(name ? '账号 ' + name + ' 的密码已重置，请用新密码登录' : '密码已重置，请使用新密码登录');
    clearPhraseRecoverSecrets();
    switchMode('login');
  }).catch(err => {
    clearPhraseRecoverSecrets();
    reportError(err, { action: '重置' });
  }).finally(() => { busy.value = false; });
}
// 本机信息恢复：选中的本机库即凭证。后端按账号的安全等级分流：
// 有登录密码（password）时签发的是 recover 态 token，只能先改密换正式 token；
// 明文 / 免密账号本来就没有登录密码，后端直接给常规 token —— 不该被迫设一个密码
// （强设会把免密档静默升级成普通密码、给明文库写进它不允许存在的密码哈希）。
// 请求与落 token 都在 utils/localRecover.js（设置页「忘记密码」共用同一份）。
function recoverByLocalAccount() {
  if (!recoverSlug.value) return useNotification().warning('请先选择要恢复的账号');
  busy.value = true;
  recoverFromLocalDb({ file: recoverSlug.value + '.db' }).then(data => {
    if (data.mustChangePassword === false) {
      setCurrentUser(data.user || {});
      useNotification().success('已通过本机数据库验证，正在进入系统');
      clearPlainPassword();
      return router.push('/');
    }
    recoveredUser.value = data.user;
    recoveredAccount.value = data.user.username;
    username.value = data.user.username;
    password.value = '';
    confirm.value = '';
    recoverStep.value = 'setpass';
    useNotification().info('已验证本机数据库，请设置新密码');
  }).catch(err => {
    reportError(err, { action: '恢复' });
  }).finally(() => { busy.value = false; });
}
function saveRecoveredPassword() {
  if (!password.value || password.value.length < 6) return useNotification().warning('新密码至少 6 位');
  if (password.value !== confirm.value) return useNotification().warning('两次输入的新密码不一致');
  busy.value = true;
  // 后端换发了不含 recover 标记的常规 token（token 落盘在 utils/localRecover.js 里）
  submitRecoveredPassword(password.value).then(() => {
    setCurrentUser(recoveredUser.value || {});
    useNotification().success('新密码已设置');
    clearPlainPassword();
    router.push('/');
  }).catch(err => {
    clearPlainPassword(); // setpass 失败也不能把明文密码留在内存（V12-20）
    reportError(err, { action: '设置新密码' });
  }).finally(() => { busy.value = false; });
}
</script>

<style>
/* 登录卡片宽度过渡：切换形态（登录 ↔ 注册 …）时从 20rem 平滑长到 24rem，而不是瞬跳。
   必须盯在「一直存在的」外壳上，form 是每次互换的新元素，改它自身的宽接不上旧宽度。
   关闭动画时全局 html.no-animations 会把时长压到 0，这里不用另外判断。 */
.login-card-sizer {
  transition: width 0.26s cubic-bezier(0.4, 0, 0.2, 1);
}
/* 卡片高度过渡的裁剪层：高度动画由 script 里的 watch(mode) 用 WAAPI 播，
   只有「变矮」那一小段旧内容会溢出卡片，所以只在过渡期间加这个类；
   常驻 overflow:hidden 会连带剪掉输入框聚焦光圈等溢出特效，不能常开。 */
.login-card--clip {
  overflow: hidden;
}
</style>