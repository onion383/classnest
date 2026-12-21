<template>
  <div class="app-root flex flex-col h-screen overflow-hidden">
    <!-- 自绘标题栏（所有主题统一）：主窗口为无边框透明窗口，标题栏承载窗口控制，整条可拖动。
     应用名已放在侧边栏顶部，标题栏本身不再显示文字。 -->
    <div class="window-title-bar flex-shrink-0 select-none" style="height:44px;">
      <!-- 左侧：撤销 / 重做 / 全局搜索（登录页隐藏，保持干净） -->
      <div v-if="$route.path !== '/login'" class="titlebar-left flex items-center" style="gap:6px; padding-left:10px; height:100%;">
        <button class="tb-btn" :disabled="!undoState.canUndo || undoState.busy" :title="undoTitle" @mouseenter="onUndoHover" @click="onUndo">
          <IconGlyph name="undo" tint="current" glyph :size="15" :stroke-width="1.8" />
        </button>
        <button class="tb-btn" :disabled="!undoState.canRedo || undoState.busy" :title="redoTitle" @mouseenter="onUndoHover" @click="onRedo">
          <IconGlyph name="redo" tint="current" glyph :size="15" :stroke-width="1.8" />
        </button>
        <button class="tb-btn" title="搜索（页面 / 设置）" @mouseenter="preloadSearchDialog" @click="searchOpen = true">
          <IconGlyph name="search" tint="current" glyph :size="15" :stroke-width="2" />
        </button>
        <button class="tb-btn" title="切换主题" @mouseenter="preloadThemePickerDialog" @click="themeOpen = true">
          <IconGlyph name="palette" tint="current" glyph :size="15" :stroke-width="1.8" />
        </button>
        <button class="tb-btn" title="账户" @mouseenter="preloadAccountDialog" @click="accountOpen = true">
          <IconGlyph name="user" tint="current" glyph :size="15" :stroke-width="1.8" />
        </button>
        <button class="tb-btn" title="系统设置" @click="goToSettings">
          <IconGlyph name="settings" tint="current" glyph :size="15" :stroke-width="1.8" />
        </button>
        <button class="tb-btn" title="关于软件" @click="goToAbout">
          <IconGlyph name="about" tint="current" glyph :size="15" :stroke-width="1.8" />
        </button>
      </div>

      <div class="window-controls flex items-center" style="height:100%;">
        <!-- 待办胶囊：销假 + 临时学生。没有待办时组件自己不渲染，点开才看详情。
             放在 window-controls 内是为了复用它已有的 no-drag（标题栏整条是拖拽区）。 -->
        <TodoBell v-if="$route.path !== '/login'" :total="todoTotal" @open="todoOpen = true" />
        <button class="win-btn" title="最小化" @click="winMinimize">
          <IconGlyph name="minus" tint="current" glyph :size="14" :stroke-width="1.5" />
        </button>
        <button class="win-btn" title="最大化/还原" @click="winMaximizeToggle">
          <IconGlyph name="square" tint="current" glyph :size="12" :stroke-width="1.5" />
        </button>
        <button class="win-btn win-btn-close" title="关闭" @click="winClose">
          <IconGlyph name="close" tint="current" glyph :size="14" :stroke-width="1.5" />
        </button>
      </div>
    </div>

    <!-- 标题栏待办胶囊点开后的通知中心：与其他弹窗一样常驻挂载，显隐交给内部 Transition。
         不能在关窗时卸载组件，否则 dialog 过渡的离场动画来不及跑。 -->
    <TodoCenterDialog
      v-if="chromeReady"
      :visible="todoOpen"
      :items="todoItems"
      @close="todoOpen = false"
      @go="goToTodo"
      @ignore="onTodoIgnore"
    />

    <!-- 标题栏全局搜索弹窗（懒加载组件，自包含 Teleport/Transition） -->
    <SearchDialog v-if="chromeReady" :visible="searchOpen" @close="searchOpen = false" />

    <!-- 标题栏「切换主题」弹窗：复用引导页的主题卡片 + 动画开关，点主题即时生效 -->
    <ThemePickerDialog v-if="chromeReady" :visible="themeOpen" @close="themeOpen = false" />

    <!-- 标题栏「账户」弹窗：用户名 / 权限 + 退出登录（带二次确认） -->
    <AccountDialog v-if="chromeReady" :visible="accountOpen" @close="accountOpen = false" />

    <!-- 内容区：占满标题栏以下的剩余高度 -->
    <div class="flex-1 flex overflow-hidden">
      <!-- 登录页：全屏、无侧边栏 -->
      <div v-if="$route.path === '/login'" class="h-full flex-1 w-full">
        <router-view />
      </div>

      <!-- 其他页面：带侧边栏布局 -->
      <div v-else class="flex w-full min-w-0 relative">
        <Sidebar />
        <main ref="mainScrollRef" class="h-full flex-1 min-w-0 p-6 bg-bg overflow-auto app-custom-scroll">
          <router-view v-slot="{ Component }">
            <!-- 缓存全部业务页面：当前共 15 个（不含 /login 与 /account 重定向），取 16 留 1 个余量。
                 实测多缓存几个页面仅多几 MB，故不再按最近访问淘汰。

                 :key 绑 classScopeKey（班级作用域代次）：切班时递增它，这个 KeepAlive
                 会被当成「一个新组件」卸载重建，它内部缓存的 15 个视图实例随之全部销毁，
                 当前路由页重新 mount 并拉取新班的整套数据。
                 这是「切班不重启」的实现点 —— 单纯给 <component> 加 key 只会重建当前页，
                 其它被缓存的页面仍留着上一个班的 ref，切回去就是串班。 -->
            <KeepAlive :key="classScopeKey" :max="16">
              <component :is="Component" />
            </KeepAlive>
          </router-view>
        </main>
        <CustomScrollbar :target="mainScrollRef" />
      </div>
    </div>
  </div>

  <!-- 全局通知弹窗 -->
  <NotificationToast />

  <!-- 运行期后端异常：真挂了才全屏复用启动失败页（蓝字标题 + 蓝色感叹号三角 + 重试/退出）。
       重连过程静默进行，不占屏、不弹提示条。 -->
  <Teleport to="body">
    <div v-if="backendDead" class="backend-overlay">
      <svg class="warn-icon" width="36" height="36" viewBox="0 0 24 24" fill="none"
           stroke="#1e40af" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
        <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
      </svg>
      <span class="logo">班集</span>
      <div class="fail-box">
        <div class="fail-msg">{{ backendFailView.title }}</div>
        <div class="fail-hint">{{ backendFailView.hint }}</div>
        <div class="fail-row">
          <button class="fail-btn primary" :disabled="reconnectRetrying" @click="retryBackendFromDead">
            {{ reconnectRetrying ? '重启中…' : '重启后端' }}
          </button>
          <button class="fail-btn" @click="quitAppFromDead">退出应用</button>
        </div>
        <div class="fail-detail" :class="{ 'is-open': failDetailOpen }">
          <button
            type="button"
            class="fail-toggle"
            :aria-expanded="String(failDetailOpen)"
            @click="failDetailOpen = !failDetailOpen"
          >详细信息</button>
          <div class="fail-fold" :inert="!failDetailOpen">
            <div class="fail-fold-inner">
              <div class="fail-detail-body">
                <div v-for="row in backendFailView.detail" :key="row[0]" class="fail-line">
                  <span class="fail-k">{{ row[0] }}</span><span class="fail-v">{{ row[1] }}</span>
                </div>
              </div>
              <button type="button" class="fail-copy" @click="copyBackendFail">复制诊断信息</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 关闭选择弹窗：点主窗口关闭按钮时居中弹出（复用 dialog-transition 动画） -->
  <ShutdownMenuDialog
    v-if="chromeReady"
    :visible="shutdownMenuVisible"
    :has-toolbox="shutdownHasToolbox"
    :has-desktop="shutdownHasDesktop"
    @choose="onShutdownChoose"
    @cancel="onShutdownCancel"
  />

  <!-- 启动提示：存在智能排表草稿时弹一次，告知已恢复上次草稿（内容在打开智能排表时恢复） -->
  <ConfirmDialog
    :visible="seatDraftPromptVisible"
    title="草稿已恢复"
    message="已恢复上一次的草稿表"
    confirm-text="知道了"
    @confirm="seatDraftPromptVisible = false"
  />

  <!-- AI 助手：悬浮呼出按钮与浮窗（登录页不显示；AI 助手页面本身已有完整对话界面，也不再渲染悬浮按钮；
       AI 未启用或设置里关闭「在其他页面显示 AI 助手小窗」时同样不显示） -->
  <template v-if="$route.path !== '/login' && $route.path !== '/ai-assistant' && aiEnabled && aiFloatingEnabled && !aiIconHidden">
    <Teleport to="body">
      <button
        ref="aiIcon"
        @mousedown="startUnitDrag"
        @contextmenu.prevent="onAiContextMenu"
        @mouseenter="preloadAiAssistant"
        @click="onIconClick"
        class="fixed z-[20000] w-12 h-12 rounded-full bg-primary hover:bg-primary-hover text-text-inverse text-xl shadow-lg flex items-center justify-center cursor-move select-none transition-theme"
        :style="iconStyle"
        title="AI 助手（左键打开/关闭浮窗，右键菜单，可拖动）"
      ><IconGlyph name="ai" :size="24" tint="current" /></button>
    </Teleport>
    <Teleport to="body">
      <!-- 复用工具箱的浮现/收回动画：整块面板从贴合图标的一侧缩放浮现 -->
      <Transition name="ai-pop">
        <!-- ai-glass-panel：硬编码浅色玻璃的标记类，夜间模式由玻璃夜间层
             （theme-glass-night.css / theme-glass2-night.css 的共用块）统一覆盖为深色玻璃
             （与 AI 页面内的对话列表/聊天区等玻璃块保持一致） -->
        <div
          v-if="aiEverOpened"
          v-show="assistantOpen"
          ref="assistantPanel"
          class="ai-panel ai-glass-panel fixed z-[20001] border border-border rounded-card shadow-2xl flex flex-col overflow-hidden"
          :class="{ 'ai-panel-retracted': assistantRetracted }"
          style="background-color: rgba(255,255,255,0.72); backdrop-filter: blur(28px) saturate(1.5);"
          :style="{
            width: panelSize.width + 'px',
            maxWidth: 'calc(100vw - 2rem)',
            height: panelSize.height + 'px',
            maxHeight: 'calc(100vh - 6rem)',
            left: assistantPos.x != null ? assistantPos.x + 'px' : 'auto',
            right: assistantPos.x == null ? '1.5rem' : 'auto',
            top: assistantPos.y != null ? assistantPos.y + 'px' : '5rem',
            transformOrigin: assistantAttach === 'left' ? 'left center' : 'right center',
          }">
          <div
            @mousedown="startUnitDrag"
            @click.stop
            class="flex items-center justify-between px-4 py-2.5 border-b border-border bg-surface-hover flex-shrink-0 cursor-move select-none"
          >
            <span class="font-semibold text-text flex items-center gap-1.5"><IconGlyph name="ai" :size="16" /> AI 助手</span>
            <button
              type="button"
              @click.stop="closeAssistantByUser()"
              class="dlg-close"
              title="关闭"
            >✕</button>
          </div>
          <div class="flex-1 p-4 overflow-hidden">
            <AiAssistant :floating="true" @capture-start="onAssistantCaptureStart" @capture-end="onAssistantCaptureEnd" />
          </div>
          <!-- 边缘缩放手柄：四边调宽/高，四角同时调。absolute 贴面板内缘，
               .stop 防止被标题栏「整体拖动」或外部点击收起的逻辑抢走。 -->
          <div
            v-for="h in AI_PANEL_HANDLES"
            :key="h.dir"
            :data-resize="h.dir"
            class="ai-resize-handle"
            :style="{ ...h.style, cursor: h.cursor }"
            @mousedown.stop.prevent="startPanelResize($event, h.dir)"
          ></div>
        </div>
      </Transition>
    </Teleport>
  </template>
</template>

<script setup>
import { getToken } from './utils/authStorage.js'
import { readCloseAction, writeCloseAction, clearCloseAction } from './utils/closeBehavior.js'
import Sidebar from './components/layout/Sidebar.vue'
import NotificationToast from './components/base/NotificationToast.vue'
import ConfirmDialog from './components/base/ConfirmDialog.vue'
import { useThemeStore } from './stores/theme'
import { useNotification } from './composables/useNotification'
import { isUpdateToastShown, markUpdateToastShown } from './utils/updateToastOnce.js'
import {
  readAiHumanRequest, requestAiHumanReject,
} from './composables/ai/aiHumanRequest.js'
import { useSeatDraft } from './composables/useSeatDraft'
import { useAlbumTaskResume } from './composables/useAlbumTaskResume'
import { ref, computed, watch, onMounted, onBeforeMount, onBeforeUnmount, defineAsyncComponent, h } from 'vue'
import { mark } from './utils/perfMark'
import { describeBackendFail } from './utils/backendFail.js'
import { useDisposables } from './utils/disposables.js'
import { resizePanelRect, AI_PANEL_HANDLES, PANEL_MIN_W, PANEL_MIN_H } from './utils/aiFloatingResize.js'
import { useRoute, useRouter } from 'vue-router'
import { prefetchRoutes } from './router'
import { prefetch } from './utils/dialogPrefetch'
import { prefetchThemeStyles, warmNightMode, isNightWarmEnabled } from './styles/themeLoader'
import axios from 'axios'
import { undoState as undo, performUndo, refreshUndoStatus } from './composables/useUndo.js'
import './styles/dialog-transition.css'
import { SEND, INVOKE, RECEIVE } from './electronChannels.js'
// 切班后作废全部缓存的视图实例（见 utils/classScope.js 顶部说明）。
// 不重载页面，只换 KeepAlive 的 key：当前路由重新 mount 就会拉新班的数据。
import { classScopeKey } from './utils/classScope.js'
import { refreshOverdueLeaveBadge, startOverdueLeaveBadge } from './composables/useOverdueLeaveBadge.js'
import { useTodoCenter, startTodoCenter, refreshProvisionalStudents, setUpdateAvailable, ignoreUpdateVersion } from './composables/useTodoCenter.js'
import { requestProvisionalPanel, requestSeatSettings, requestDutySettings, requestGroupSettings, requestUpdateDialog } from './utils/todoNavigation.js'
import { isGlobalSearchShortcut } from './utils/searchShortcut.js'
import TodoBell from './components/base/TodoBell.vue'
import TodoCenterDialog from './components/dialogs/TodoCenterDialog.vue'
import IconGlyph from './components/base/IconGlyph.vue'
import CustomScrollbar from './components/base/CustomScrollbar.vue'

// AI 助手懒加载：loader 抽成命名函数，既给 defineAsyncComponent 用，也供悬浮图标 hover 预取（@mouseenter → prefetch）
const loadAiAssistant = () => import('./views/AiAssistant.vue')
// 异步组件：加载中/失败展示占位文案，避免浮窗点开就消失却毫无反馈
const AiAssistant = defineAsyncComponent({
  loader: loadAiAssistant,
  loadingComponent: {
    render() { return h('div', { class: 'h-full flex items-center justify-center text-sm text-text-muted' }, 'AI 助手加载中…') },
  },
  errorComponent: {
    render() { return h('div', { class: 'h-full flex items-center justify-center text-sm text-danger' }, 'AI 助手加载失败，请查看控制台') },
  },
  onError(retry, fail, attempts) { if (attempts < 3) retry() },
})

// 标题栏功能窗口懒加载：loader 抽成命名函数，既给 defineAsyncComponent 用，也供按钮 hover 预取（@mouseenter → prefetch）
const loadSearchDialog = () => import('./components/base/SearchDialog.vue')
const loadThemePickerDialog = () => import('./components/base/ThemePickerDialog.vue')
const loadAccountDialog = () => import('./components/base/AccountDialog.vue')
const SearchDialog = defineAsyncComponent(loadSearchDialog)
const ThemePickerDialog = defineAsyncComponent(loadThemePickerDialog)
const AccountDialog = defineAsyncComponent(loadAccountDialog)
// 关闭选择弹窗：只有点窗口关闭按钮/Alt+F4 才用得上。
// 组件在 App 挂载时就会被渲染，因此 chunk 在挂载那一刻就开始加载（不阻塞首帧），
// 只是不再计入入口 chunk 的同步解析；实际弹窗前必定已就绪。
const loadShutdownMenuDialog = () => import('./components/base/ShutdownMenuDialog.vue')
const ShutdownMenuDialog = defineAsyncComponent(loadShutdownMenuDialog)

const route = useRoute()
const router = useRouter()
const themeStore = useThemeStore()
// 根组件常驻到窗口关闭，但这些监听/兜底定时器仍按同一套规矩登记：
// 卸载时就地释放，不依赖「有人在 onBeforeUnmount 里记得 remove」。
const disposables = useDisposables()

// 彩色色块主题的「模块色」：每个页面一个主色，写进 <html data-page>，
// 由 theme-base.css 换算成该页的标题条、表头、行号与主按钮颜色。
// 其他主题不使用这个属性，保持原样。
const PAGE_KEYS = {
  '/': 'home',
  '/students': 'students',
  '/group-manage': 'group',
  '/schedule': 'schedule',
  '/fee': 'fee',
  '/seats': 'seats',
  '/duty': 'duty',
  '/leaves': 'leaves',
  '/scores': 'scores',
  '/album': 'album',
  '/activities': 'activities',
  '/ai-assistant': 'ai',
  '/settings': 'settings',
  '/about': 'about',
}
function syncPageKey() {
  document.documentElement.dataset.page = PAGE_KEYS[route.path] || 'home'
}
syncPageKey()

// 恢复「上次没跑完」的相册扫描任务：延后到小组件就绪 + 4 秒后才触发（见 mounted 的 reportWidgetsOnce）
const albumTaskResume = useAlbumTaskResume()

// 模板 ref
const aiIcon = ref(null)
const assistantPanel = ref(null)
const mainScrollRef = ref(null)

const assistantOpen = ref(false)
// 浮窗一旦首次打开就保持挂载（v-show 显隐），不再因关窗卸载 AiAssistant ——
// 否则 onUnmounted 里的 abort() 会把正在后台跑的任务掐断。AI 实例只挂载一次。
const aiEverOpened = ref(false)
// AI 助手是否已启用（null=尚未查到，先用隐藏态，避免图标闪一下又消失）
const aiEnabled = ref(null)
// 设置项：是否在其他页面显示 AI 助手小窗（默认显示，保持旧行为）
const aiFloatingEnabled = ref(true)
// 本次运行是否已从图标右键菜单「本次退出」隐藏悬浮图标（不持久化，重启恢复）
const aiIconHidden = ref(false)
const assistantPos = ref({ x: null, y: null })
// 浮窗尺寸：默认 36rem × min(520px, 视口高 − 6.5rem)，与改动前的 CSS 默认值一致；
// 边缘拖动后只在本次运行内记住（浮窗整段生命周期只挂载一次），不写用户偏好。
const panelSize = ref({
  width: Math.max(PANEL_MIN_W, Math.min(576, window.innerWidth - 32)),
  height: Math.max(PANEL_MIN_H, Math.min(520, window.innerHeight - 104)),
})
// 正在缩放：起手几何 + 监听器取消函数；拖动中直接写 DOM，松手才同步响应式。
const panelResize = ref(null)
// 浮窗打开中（异步等 AI 内容加载完成，避免连点重复触发）
const assistantOpening = ref(false)
// 浮窗贴合图标的一侧（'left'|'right'）：决定浮现动画的缩放锚点
const assistantAttach = ref('right')
// 截屏期间把浮窗收起到图标位置（保持挂载，不丢对话/附件状态），截屏结束再展开
const assistantRetracted = ref(false)
// 图标位置：用 CSS transform translate 做偏移，基准位置始终 right/bottom: 1.5rem
const iconTranslate = ref({ x: 0, y: 0 })
// 整体拖动状态：图标与浮窗作为一个整体一起移动
const unitDrag = ref(null)
// 关闭选择弹窗状态
const shutdownMenuVisible = ref(false)
const shutdownHasToolbox = ref(false)
const shutdownHasDesktop = ref(false)
// 运行期后端异常：真挂了才全屏显示启动失败页（蓝色三角 + 蓝字），重连过程静默
const backendDead = ref(false)
// 失败原因（主进程白名单字段 { kind, message, at, logPath }）；运行期异常同样要说清「为什么」
const backendFailReason = ref(null)
// 详情折叠态：默认收起（与首屏占位页一致），点「详细信息」用 grid 0fr↔1fr 展开
const failDetailOpen = ref(false)
// 文案映射与首屏占位页同一份（utils/backendFail.js），避免两处说法不一致
const backendFailView = computed(() => describeBackendFail(backendFailReason.value))
// 是否曾经就绪过：只有「启动成功后再异常」才由本页接管，
// 启动阶段的失败提示归首屏占位页负责，避免两层全屏遮罩叠在一起
const backendEverReady = ref(false)
const reconnectRetrying = ref(false)
// 启动期的非关键请求（排表草稿 / AI 开关 / 工具箱设置）不跟首屏抢资源：
// 等占位页移除（app-visible）且后端就绪后，再等浏览器空闲时才发。
let appVisible = false
let startupTasksRan = false
// 智能排表草稿：启动查到草稿时弹一次提示；draftChecked 保证只查一次（避免后端就绪事件重复触发）
const seatDraftPromptVisible = ref(false)
const seatDraftChecked = ref(false)
// 标题栏全局搜索弹窗开关（搜索逻辑在 SearchDialog.vue 内）
const searchOpen = ref(false)
// 标题栏「切换主题」弹窗开关
const themeOpen = ref(false)
// 标题栏「账户」弹窗开关
const accountOpen = ref(false)
// 首屏可交互标志：这四个异步弹窗都是「关闭态也要先渲染 wrapper 才会去下载 chunk」，
// 挪到占位页移除后（app-visible，见下方 reportWidgetsOnce）再挂载，
// 把约 14KB JS + 5.7KB CSS 移出首屏窗口；关闭态不渲染，观感无任何变化。
const chromeReady = ref(false)
// 标题栏待办胶囊：销假 + 临时学生两类，点开通知中心后再「去处理」
const { items: todoItems, total: todoTotal } = useTodoCenter()
const todoOpen = ref(false)
function goToTodo(key) {
  todoOpen.value = false
  if (key === 'provisional') {
    // 先发意图再跳：URL 已带 provisional=1 时重复点，router.push 是 duplicated、
    // query watch 不会触发，弹窗就出不来。意图序号每次递增，班级页 watch 一定响应。
    requestProvisionalPanel()
    router.push({ path: '/students', query: { provisional: '1' } }).catch(() => {}) // best-effort: 待办跳转失败不影响当前页
  } else if (key === 'seat_shortage') {
    // 先发意图再跳：补座位要改的是临时表（实行表）的行列数，直接弹它的设置最省事；
    // 已在座位页时 router.push 判 duplicated，靠序号照样能弹出来。
    requestSeatSettings()
    router.push({ path: '/seats' }).catch(() => {}) // best-effort: 跳转失败不影响当前页
  } else if (key === 'duty_shortage') {
    // 补值日槽位要改项目人数 / 天数，直接弹值日设置；已在值日页重复点也靠序号兜住
    requestDutySettings()
    router.push({ path: '/duty' }).catch(() => {}) // best-effort: 已在值日页重复点也靠序号兜住，跳转失败不影响当前页
  } else if (key === 'group_shortage') {
    // 补分组容量要改组数 / 每组人数，直接弹当前维度设置；已在分组页重复点靠序号兜住
    requestGroupSettings()
    router.push({ path: '/group-manage' }).catch(() => {}) // best-effort: 已在分组页重复点也靠序号兜住，跳转失败不影响当前页
  } else if (key === 'update') {
    // 先发意图再跳：AboutView 挂载时消费它，直接弹出更新窗口（更新日志 / 下载 / 安装）；
    // 已在关于页时 router.push 判 duplicated，靠序号照样能弹。
    requestUpdateDialog()
    router.push('/about').catch(() => {}) // best-effort: 已在关于页 / 路由未就绪时不打断待办流程
  } else router.push({ path: '/leaves', query: { overdue: '1' } }).catch(() => {}) // best-effort: 跳转失败不影响当前页，意图已发出
}

// 待办中心点「忽略此版本」：按版本记入 localStorage 并从待办移除，不再反复提示这版
function onTodoIgnore(key) {
  if (key === 'update') ignoreUpdateVersion()
}

// 非响应式实例状态
// 主进程消息监听（on 返回的 wrapper，供 beforeUnmount off）
let ipcFromMain = null
// 图标拖动超过阈值则不触发点击
let _iconMoved = false

// 标题栏撤销/重做：直接暴露共享的响应式状态供模板读取
const undoState = undo

// 图标用 right/bottom 基准 + transform 偏移，拖动时只改 transform，不触发布局，也不回弹
// 显式写 position: fixed，覆盖 theme-glass.css 中 button { position: relative }
const iconStyle = computed(() => {
  return {
    position: 'fixed',
    zIndex: 20000,
    right: '1.5rem',
    bottom: '1.5rem',
    // 关闭 theme-glass.css 里 button 的 transform 过渡，拖动"指哪打哪"
    transition: 'none',
    transform: `translate(${iconTranslate.value.x}px, ${iconTranslate.value.y}px)`,
  }
})
const undoTitle = computed(() => {
  if (!undo.key) return '当前页面不支持撤销'
  if (!undo.canUndo) return '当前页面没有可撤销的操作'
  return undo.undoLabel ? `撤销：${undo.undoLabel}` : '撤销'
})
const redoTitle = computed(() => {
  if (!undo.key) return '当前页面不支持重做'
  if (!undo.canRedo) return '当前页面没有可重做的操作'
  return undo.redoLabel ? `重做：${undo.redoLabel}` : '重做'
})

function onWindowResize() {
  const size = 48
  const m = 12
  const vw = window.innerWidth
  const vh = window.innerHeight
  // 图标以 right=1.5rem / bottom=1.5rem 锚定，窗口缩放时基准位置随边缘移动，
  // 故先按新尺寸钳制 translate，再把图标新位置换算回绝对坐标。
  const maxX = vw - size - 24 - m
  const maxY = vh - size - 24 - m
  const nx = Math.max(-maxX, Math.min(iconTranslate.value.x, 0))
  const ny = Math.max(-maxY, Math.min(iconTranslate.value.y, 0))
  if (nx !== iconTranslate.value.x || ny !== iconTranslate.value.y) {
    iconTranslate.value = { x: nx, y: ny }
  }
  // 浮窗与图标是一个整体：按图标钳制后的新屏幕位置重新贴合同一侧，使面板随图标一起移动
  if (!assistantOpen.value || assistantPos.value.x == null) return
  const left = vw - size - 24 + iconTranslate.value.x
  const top = vh - size - 24 + iconTranslate.value.y
  const pos = computeAssistantAttachPos(
    { left, top, right: left + size, bottom: top + size },
    true,
  )
  if (pos.x !== assistantPos.value.x || pos.y !== assistantPos.value.y) {
    assistantPos.value = { x: pos.x, y: pos.y }
  }
}

// ---- 悬浮按钮 + 浮窗整体拖动 ----
// 图标与浮窗视为一个整体（与工具箱一致）：拖动按钮或拖动面板标题栏，两者一起移动，相对位置保持不变。
// 拖动过程中直接改 DOM 样式，松手时再同步回响应式状态，避免每帧写响应式导致根组件重渲染。
function startUnitDrag(e) {
  if (e.button !== 0) return
  const iconEl = aiIcon.value
  const panelEl = assistantOpen.value ? assistantPanel.value : null
  const iconRect = iconEl ? iconEl.getBoundingClientRect() : { left: 0, top: 0, right: 0, bottom: 0 }
  const panelRect = panelEl ? panelEl.getBoundingClientRect() : null
  // 取「图标 + 面板」的联合包围盒作为整体，拖动时按整体钳制，保证两者都不出界
  const left = panelRect ? Math.min(iconRect.left, panelRect.left) : iconRect.left
  const top = panelRect ? Math.min(iconRect.top, panelRect.top) : iconRect.top
  const right = panelRect ? Math.max(iconRect.right, panelRect.right) : iconRect.right
  const bottom = panelRect ? Math.max(iconRect.bottom, panelRect.bottom) : iconRect.bottom
  unitDrag.value = {
    startX: e.clientX,
    startY: e.clientY,
    box: { left, top, w: right - left, h: bottom - top },
    icon: { left: iconRect.left, top: iconRect.top },
    panel: panelRect ? { left: panelRect.left, top: panelRect.top } : null,
    curIconX: iconTranslate.value.x,
    curIconY: iconTranslate.value.y,
    curPanelX: assistantPos.value.x,
    curPanelY: assistantPos.value.y,
  }
  _iconMoved = false
  document.addEventListener('mousemove', onUnitDrag, { capture: true })
  document.addEventListener('mouseup', stopUnitDrag, { capture: true })
  e.preventDefault()
  e.stopPropagation()
}
function onUnitDrag(e) {
  const d = unitDrag.value
  if (!d) return
  let dx = e.clientX - d.startX
  let dy = e.clientY - d.startY
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) _iconMoved = true
  // 整体包围盒钳制在可视区内（留 12px 边距）
  const m = 12
  const vw = window.innerWidth
  const vh = window.innerHeight
  const maxLeft = Math.max(m, vw - d.box.w - m)
  const maxTop = Math.max(m, vh - d.box.h - m)
  const newLeft = Math.max(m, Math.min(d.box.left + dx, maxLeft))
  const newTop = Math.max(m, Math.min(d.box.top + dy, maxTop))
  dx = newLeft - d.box.left
  dy = newTop - d.box.top
  // 图标：translate = 实际位置 - 基准位置（基准是 right=1.5rem/bottom=1.5rem 时的 left/top）
  const baseLeft = vw - 48 - 24
  const baseTop = vh - 48 - 24
  d.curIconX = d.icon.left + dx - baseLeft
  d.curIconY = d.icon.top + dy - baseTop
  const iconEl = aiIcon.value
  if (iconEl) iconEl.style.transform = `translate(${d.curIconX}px, ${d.curIconY}px)`
  // 面板：跟随同一位移
  const panelEl = assistantPanel.value
  if (panelEl && d.panel) {
    d.curPanelX = d.panel.left + dx
    d.curPanelY = d.panel.top + dy
    panelEl.style.left = d.curPanelX + 'px'
    panelEl.style.top = d.curPanelY + 'px'
    panelEl.style.right = 'auto'
  }
}
function stopUnitDrag() {
  document.removeEventListener('mousemove', onUnitDrag, { capture: true })
  document.removeEventListener('mouseup', stopUnitDrag, { capture: true })
  const d = unitDrag.value
  unitDrag.value = null
  if (!d) return
  // 松手后把最终位置同步回响应式状态，保持后续窗口缩放等逻辑一致
  iconTranslate.value = { x: d.curIconX, y: d.curIconY }
  if (d.panel) assistantPos.value = { x: d.curPanelX, y: d.curPanelY }
}

// ---- 浮窗边缘缩放 ----
// 与整体拖动分开：缩放只改变面板自己的尺寸，不移动悬浮图标。
// 起手读真实 DOM 几何（此时 CSS 宽度、响应式状态和实际显示一致），拖动中只写 style，
// 松手再落到响应式状态，避免每帧触发根组件重渲染。
function startPanelResize(e, dir) {
  if (e.button !== 0 || panelResize.value) return
  const el = assistantPanel.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const d = {
    dir,
    startX: e.clientX,
    startY: e.clientY,
    rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    current: null,
    stop: null,
  }
  const cancelMove = disposables.listen(document, 'mousemove', onPanelResize, { capture: true })
  const cancelUp = disposables.listen(document, 'mouseup', stopPanelResize, { capture: true })
  d.stop = () => { cancelMove(); cancelUp() }
  panelResize.value = d
}
function onPanelResize(e) {
  const d = panelResize.value
  const el = assistantPanel.value
  if (!d || !el) return
  const next = resizePanelRect({ dir: d.dir, ...d.rect }, e.clientX - d.startX, e.clientY - d.startY,
    { width: window.innerWidth, height: window.innerHeight })
  d.current = next
  el.style.width = next.width + 'px'
  el.style.height = next.height + 'px'
  el.style.left = next.left + 'px'
  el.style.top = next.top + 'px'
  el.style.right = 'auto'
}
function stopPanelResize() {
  const d = panelResize.value
  if (!d) return
  d.stop?.()
  panelResize.value = null
  if (d.current) {
    panelSize.value = { width: d.current.width, height: d.current.height }
    assistantPos.value = { x: d.current.left, y: d.current.top }
  }
}
// 图标点击：拖动超过阈值则不触发；否则切换浮窗打开/关闭
function onIconClick() {
  if (_iconMoved) { _iconMoved = false; return }
  if (assistantOpen.value) closeAssistantByUser()
  else openAssistant()
}
// 图标右键：呼出原生菜单（与工具箱一致，含「本次退出」）
function onAiContextMenu() {
  window.electron?.send(SEND.AI_CONTEXT_MENU)
}
// 点击浮窗/图标以外的区域自动收起（与工具箱一致）。AI 自身被 Teleport 到 body 的
// 弹出层（截屏遮罩、权限挡位菜单等）带 data-ai-float-keep，视为浮窗内部，不触发收起。
// DialogShell 系弹窗（回退/删除/权限确认）没有那个标记，但带 role="dialog" —— 点了
// 它们的按钮（如回退「确定」）同样不能收起浮窗，否则确认动作执行完浮窗就没了。
function onDocMouseDown(e) {
  if (!assistantOpen.value) return
  const t = e.target
  if (t && typeof t.closest === 'function' &&
      (t.closest('[data-ai-float-keep]') || t.closest('[role="dialog"]'))) return
  const panel = assistantPanel.value
  const icon = aiIcon.value
  if (panel && panel.contains(t)) return
  if (icon && icon.contains(t)) return
  // 任务在等人工决策时，点外部不关窗 —— 否则等于误点一次就把请求拒了。
  // 要拒绝走 × / 图标，那里有明确的「拒绝」语义。
  if (readAiHumanRequest()) {
    useNotification().warning('请先处理AI的请求')
    return
  }
  assistantOpen.value = false
}

// 用户主动关窗（× / 图标）：若当前有人工请求，视为拒绝，让后台任务继续跑而不是卡住。
function closeAssistantByUser() {
  if (!assistantOpen.value) return
  if (readAiHumanRequest()) requestAiHumanReject()
  assistantOpen.value = false
}
// 打开浮窗：先等 AI 内容加载完成，再定位、下一帧显示（对齐工具箱「内容就位后再出现」的延迟策略），
// 避免浮窗先露出「加载中…」占位再跳成正式内容
async function openAssistant() {
  if (assistantOpening.value || assistantOpen.value) return
  const scopeAtStart = classScopeKey.value
  assistantOpening.value = true
  aiEverOpened.value = true   // 首次挂载后再不卸载，关窗只是隐藏，保住进行中的流
  try { await loadAiAssistant() } catch (_) {} // best-effort: AI 助手加载失败不阻断启动，下面有班级切换守卫
  // 加载期间切了班：这份内容属于上一个班，不能在新班弹出来
  if (classScopeKey.value !== scopeAtStart) { assistantOpening.value = false; return }
  await new Promise((r) => requestAnimationFrame(r))
  if (classScopeKey.value !== scopeAtStart) { assistantOpening.value = false; return }
  const el = aiIcon.value
  if (el) assistantPos.value = computeAssistantAttachPos(el.getBoundingClientRect())
  assistantOpen.value = true
  assistantOpening.value = false
}
// 截屏开始：把浮窗收起到图标位置（用 CSS 过渡缩放淡出，保持组件挂载，不丢对话/附件状态），
// 让浮窗在截屏画面前先消失，避免被截进画面
function onAssistantCaptureStart() {
  assistantRetracted.value = true
}
// 截屏结束：把浮窗重新展开
function onAssistantCaptureEnd() {
  assistantRetracted.value = false
}
// 依据图标当前屏幕位置计算浮窗落点。尺寸与浮窗样式保持一致：
// 宽 36rem(576px)（maxWidth 100vw-2rem），高 min(520px, 100vh-6.5rem)
// keepSide=true 时保持当前贴合侧（窗口缩放用），避免面板在左右之间跳变。
function computeAssistantAttachPos(rect, keepSide = false) {
  const m = 12, gap = 8
  const vw = clientW()
  const vh = clientH()
  const w = Math.min(576, vw - 32)
  const h = Math.min(520, vh - 104)
  let x
  if (keepSide) {
    x = assistantAttach.value === 'left' ? rect.right + gap : rect.left - gap - w
    x = Math.max(m, Math.min(x, vw - w - m))
  } else if (rect.left - gap - w >= m) {
    x = rect.left - gap - w
    assistantAttach.value = 'right'
  } else if (rect.right + gap + w <= vw - m) {
    x = rect.right + gap
    assistantAttach.value = 'left'
  } else {
    x = Math.max(m, Math.min(rect.left - gap - w, vw - w - m))
    assistantAttach.value = 'right'
  }
  const y = Math.max(m, Math.min(rect.bottom - h, vh - h - m))
  return { x, y }
}
function clientW() { return document.documentElement.clientWidth || window.innerWidth || 800 }
function clientH() { return document.documentElement.clientHeight || window.innerHeight || 600 }

// ---- 无边框窗口控制（经 preload 白名单通道通知主进程） ----
function winMinimize() {
  window.electron?.send(SEND.WIN_MINIMIZE)
}
function winMaximizeToggle() {
  window.electron?.send(SEND.WIN_MAXIMIZE_TOGGLE)
}
function winClose() {
  window.electron?.send(SEND.WIN_CLOSE)
}

// 懒加载 loader 的悬停预取入口：模板 @mouseenter 直接调这些方法，
// 内部统一走 prefetch（32ms 防抖 + 同 loader 去重）。
// 不用自定义指令的原因见 utils/dialogPrefetch.js 顶部说明。
function preloadSearchDialog() { prefetch(loadSearchDialog) }
// 全局搜索快捷键 Ctrl/Cmd+K：再按一次收起（toggle）。
// 登录页不响应——那里搜索按钮本身也不渲染；打开时顺手预取，避免首按等 chunk。
function onGlobalSearchKeydown(e) {
  // 首屏占位期 chromeReady 未置真，SearchDialog 还没挂载（v-if）；
  // 这时置 searchOpen=true 会被记下，等占位页一消失弹窗就凭空弹出。直接不响应。
  if (!chromeReady.value) return
  if (route.path === '/login') return
  if (!isGlobalSearchShortcut(e)) return
  e.preventDefault()
  if (searchOpen.value) {
    searchOpen.value = false
    return
  }
  preloadSearchDialog()
  searchOpen.value = true
}
function preloadThemePickerDialog() { prefetch(loadThemePickerDialog) }
function preloadAccountDialog() { prefetch(loadAccountDialog) }
function preloadAiAssistant() { prefetch(loadAiAssistant) }

// ---- 标题栏：跳转系统设置（跳转后给一条 info 提示） ----
function goToSettings() {
  if (route.path !== '/settings') router.push('/settings')
  useNotification().info('已跳转到系统设置')
}

// ---- 标题栏：跳转关于软件（跳转后给一条 info 提示） ----
function goToAbout() {
  if (route.path !== '/about') router.push('/about')
  useNotification().info('已跳转到关于软件')
}

// ---- 标题栏：撤销 / 重做（与页面内 Ctrl+Z 共用同一套逻辑） ----
function onUndo() { refreshUndoStatus(); performUndo(false) }
function onRedo() { refreshUndoStatus(); performUndo(true) }
// 悬停时轻量刷新可用态（非 force，内部 400ms 节流），避免长时间停留后状态过期
function onUndoHover() { refreshUndoStatus() }

// ---- 运行期后端异常 ----
// 复用启动失败页的两个动作
async function retryBackendFromDead() {
  if (reconnectRetrying.value) return
  reconnectRetrying.value = true
  try { await window.electron?.invoke(INVOKE.RESTART_BACKEND) } catch (_) {} // best-effort: 重启后端失败仍走整页重载兜底
  // 后端已重新 fork：整页重载重走一遍启动流程（若仍起不来会再次显示失败提示）
  setTimeout(() => location.reload(), 400)
}
function quitAppFromDead() {
  window.electron?.send(SEND.QUIT_APP)
}
// 复制诊断：与首屏占位页同一段文本（时间/类型/错误/日志路径），用户直接贴给开发者
async function copyBackendFail() {
  try {
    await navigator.clipboard.writeText(backendFailView.value.copyText)
    useNotification().success('已复制')
  } catch (_) {
    useNotification().error('复制失败，请手动选中详细信息')
  }
}

// 取走主进程暂存的待展示提示（如数据库迁移完成）。迁移会重建主窗口，
// 提示无法在迁移时推送到尚未加载的渲染层，故由主窗口加载后主动取走再弹提示条。
async function fetchPendingNotification() {
  try {
    const res = await window.electron?.invoke(INVOKE.GET_PENDING_NOTIFICATION)
    if (res && res.message) {
      const notify = useNotification()
      const fn = { success: notify.success, error: notify.error, warning: notify.warning, info: notify.info }[res.type] || notify.info
      fn(res.message)
    }
  } catch (_) {} // best-effort: 拉取待办通知失败不影响主流程
}

// ---- 智能排表草稿：启动查到草稿就弹一次模态提示（内容待打开智能排表时恢复） ----
async function checkSeatDraft() {
  // 未登录（登录页）没有 token，接口会 401，直接跳过；查过就不再重复查（就绪事件可能多次到达）
  if (seatDraftChecked.value || !getToken()) return
  seatDraftChecked.value = true
  const scopeAtStart = classScopeKey.value
  // 临时表 / 模板表各有一份草稿：任一份存在都提示（内容在打开对应智能排表时恢复）
  const active = useSeatDraft('active')
  const master = useSeatDraft('master')
  await Promise.all([active.fetchDraft(), master.fetchDraft()])
  // 草稿属于发起查询时的班级：期间切班就别在新班弹「恢复草稿」
  if (classScopeKey.value !== scopeAtStart) return
  if (active.draft.exists || master.draft.exists) seatDraftPromptVisible.value = true
}

// 拉取 AI 助手启用状态：未启用时隐藏右下角悬浮按钮
async function loadAiEnabled() {
  // 未登录（登录页）没有 token，接口会 401，直接跳过
  if (!getToken()) return
  const scopeAtStart = classScopeKey.value
  try {
    const { data } = await axios.get('/api/ai/config')
    if (classScopeKey.value !== scopeAtStart) return
    const d = (data && data.success && data.data) || {}
    aiEnabled.value = !!d.enabled
    aiFloatingEnabled.value = d.floatingEnabled !== false
  } catch (_) {
    if (classScopeKey.value !== scopeAtStart) return
    aiEnabled.value = false
  }
  // 若浮窗正开着而此时 AI 已被停用或小窗已关闭，一并收起，避免留下一个打不开的窗口
  if (!aiEnabled.value || !aiFloatingEnabled.value) assistantOpen.value = false
}
function onAiConfigChanged() {
  loadAiEnabled()
}

// 工具箱浮窗由主进程「读到开启才建」（不再在 widgets-ready 里无条件创建）。
// 开关存在后端库里，这里登录后读一次再下发；未登录（登录页）不读 —— 那时接口 401，
// 而且登录前也没必要建浮窗。读不到就不建：多弹一个窗口比少弹一个更烦。
async function applyToolboxPreference() {
  if (!getToken()) return
  const scopeAtStart = classScopeKey.value
  try {
    const { data } = await axios.get('/api/widget-settings')
    if (classScopeKey.value !== scopeAtStart) return
    const on = !!(data && data.success && data.data && data.data.toolboxEnabled)
    window.electron?.send(SEND.WIDGET_SET_SESSION_VISIBLE, on)
  } catch (_) {} // best-effort: 工具箱显隐广播失败无副作用
}

// 首屏稳定后再补三项非关键请求：它们和 /api/dashboard、安全握手并发会抢后端与主线程，
// 但都不影响首屏内容，延后到 app-visible 之后、浏览器空闲时发。
// 条件三者同时满足才跑：首屏可见 + 后端就绪 + 已有登录态（登录页不发，避免 401）。
function runStartupTasks() {
  if (startupTasksRan) return
  startupTasksRan = true
  checkSeatDraft()
  loadAiEnabled()
  applyToolboxPreference()
}
function maybeRunStartupTasks() {
  if (startupTasksRan || !appVisible || !backendEverReady.value || !getToken()) return
  const run = () => runStartupTasks()
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 2000 })
  else setTimeout(run, 0)
}

// ---- 关闭选择弹窗（复用现有弹窗动画，替代主进程原生菜单） ----
// 工具箱右键「关闭工具箱」。
// 后端 PUT /api/widget-settings 已是**补丁式**（只更新传入的字段），所以这里直接传
// toolboxEnabled 即可。原先「先 GET 完整设置再整体写回」的写法是旧契约的遗留：
// 多一次请求，且中途设置被别人改动时会被这份旧快照覆盖（审查 v5 · V5-016）。
async function persistToolboxDisabled() {
  try {
    await axios.put('/api/widget-settings', { toolboxEnabled: false })
    // 通知浮窗按最新设置刷新（此时它已被主进程隐藏，这里只是同步状态）
    window.electron?.send(SEND.TO_WIDGET, { type: 'settings-changed' })
    useNotification().success('工具箱已关闭，可在「设置 → 工具设置」重新启用')
  } catch (_) {
    useNotification().error('关闭工具箱失败，请重试')
  }
}
function setupShutdownIpc() {
  // 告知主进程：渲染层已就绪，可接管关闭菜单（弹窗生命周期内有 IPC 时此标记生效）
  window.electron?.send(SEND.SHUTDOWN_ACTION, { type: 'ready' })
  ipcFromMain = window.electron?.on(RECEIVE.FROM_MAIN, (data) => {
    if (!data) return
    // 桌面小组件点击面板：主进程已唤醒主窗口，这里只负责切到对应页面
    if (data.type === 'navigate') {
      const path = typeof data.path === 'string' ? data.path : ''
      if (path.startsWith('/') && route.fullPath !== path) {
        router.push(path).catch(() => {}) // best-effort: 深链导航失败不影响当前页
      }
      return
    }
    // 版本更新：发现新版本 → 待办中心常驻 + 提示条按版本只弹一次；下载完成 → 常驻提示
    if (data.type === 'update-state') {
      const s = data.state || {}
      const latest = String(s.latestVersion || '').trim()
      if (s.status === 'available' && latest) {
        // 写入待办数据源（内部按「忽略此版本」挡掉）；即使提示条不再弹，待办仍常驻
        setUpdateAvailable(latest, s.releaseNotes)
        // 提示条按版本去重：同一版本只弹一次，换新版再弹。
        // 文案动态取版本号，不写死 —— 写死会让下一个版本显示旧号。
        if (!isUpdateToastShown(latest)) {
          markUpdateToastShown(latest)
          useNotification().show({
            type: 'info',
            message: `发现新版本 v${latest}，带来了新的功能和修复，建议更新`,
            action: { label: '去更新', onClick: () => router.push('/about').catch(() => {}) }, // best-effort: 已在关于页时跳转是 duplicated，忽略即可
          })
        }
      }
      if (s.status === 'downloaded') {
        useNotification().success(`新版本 ${latest ? 'v' + latest : ''} 已下载，可在「关于软件 → 版本更新」定位安装包`, 0)
      }
      return
    }
    // AI 网页抽屉里网页触发的下载被主进程拦截：提示改用本地浏览器打开
    if (data.type === 'link-download-blocked') {
      useNotification().info('下载文件请打开本地浏览器')
      return
    }
    // 工具箱浮窗右键菜单选了「关闭工具箱」：把持久化开关一并置 false
    if (data.type === 'toolbox-close-request') {
      persistToolboxDisabled()
      return
    }
    // AI 悬浮图标右键菜单选了「本次退出」：本次运行隐藏悬浮图标与浮窗（重启恢复）
    if (data.type === 'ai-widget-exit') {
      aiIconHidden.value = true
      assistantOpen.value = false
      return
    }
    // 运行期后端异常状态（心跳探测 / 进程退出后主进程发起的重连）
    if (data.type === 'backend-ready') {
      backendEverReady.value = true
      backendDead.value = false
      backendFailReason.value = null
      reconnectRetrying.value = false
      // 非关键请求延后到首屏可见 + 空闲（见 maybeRunStartupTasks）
      maybeRunStartupTasks()
      return
    }
    if (data.type === 'backend-failed') {
      // 启动阶段的失败默认由首屏占位页接管（避免两层全屏遮罩叠在一起）。
      // 但占位页可能已先移除（乐观退出方案下不再等后端就绪），那时它已无法承载失败提示，
      // 这时必须由本页接管，否则用户会卡在骨架屏上、没有任何「重启后端 / 退出」入口。
      if (!backendEverReady.value && document.querySelector('.app-splash')) return
      backendDead.value = !!data.failed
      backendFailReason.value = data.failed ? (data.reason || null) : null
      return
    }
    if (data.type === 'shutdown-menu') {
      // 若用户上次选了「下次不再提示」，则直接按上次的范围执行，不再弹窗。
      // 记住的值只能由 closeBehavior 的白名单解释；设置页的「关闭窗口时」写的是同一个 key。
      const rememberedAction = readCloseAction()
      if (rememberedAction) {
        window.electron?.send(SEND.SHUTDOWN_ACTION, { action: rememberedAction, remember: true })
        return
      }
      shutdownHasToolbox.value = !!data.hasToolbox
      shutdownHasDesktop.value = !!data.hasDesktop
      shutdownMenuVisible.value = true
    }
  })
}
function teardownShutdownIpc() {
  if (window.electron?.off && ipcFromMain) {
    window.electron.off(RECEIVE.FROM_MAIN, ipcFromMain)
    ipcFromMain = null
  }
}
function onShutdownChoose(payload) {
  const { action, remember } = payload || {}
  shutdownMenuVisible.value = false
  if (remember) writeCloseAction(action)
  else clearCloseAction()
  window.electron?.send(SEND.SHUTDOWN_ACTION, { action })
}
function onShutdownCancel() {
  shutdownMenuVisible.value = false
  window.electron?.send(SEND.SHUTDOWN_ACTION, { action: 'cancel' })
}

// created 等价：IPC 接管、待展示提示、后端就绪状态探测
setupShutdownIpc()
fetchPendingNotification()
// 兜住「就绪广播早于本组件创建」的竞态：查一次当前状态，确保之后运行期异常能接管提示。
// 后端确认就绪后顺带查一次智能排表草稿（此时接口才可用，避免启动瞬间静默失败）。
window.electron?.invoke(INVOKE.BACKEND_STATUS).then((ok) => { if (ok) { backendEverReady.value = true; maybeRunStartupTasks() } }).catch(() => {}) // best-effort: 启动状态查询失败，运行期异常监听仍会接管
// AI 设置变更（启用/停用、换模型）后刷新图标显隐
disposables.listen(window, 'ai-config-changed', onAiConfigChanged)

// 切班（classScopeKey +1）后整套内容都换了：滚动位置留着会让用户停在新班的半截处。
// 滚动容器 <main> 在 KeepAlive 外面，不随视图重建而重置，所以必须在这里手动归零。
// 用 pre flush（默认）即可：此时旧 DOM 还在，归零立即生效，随后内容整体替换。
watch(classScopeKey, () => {
  if (mainScrollRef.value) mainScrollRef.value.scrollTop = 0
  // 换班后待办数字必须按新库重算，别留着上一个班的人数
  refreshOverdueLeaveBadge()
  refreshProvisionalStudents()
})

// 后台任务跑到需要人工决策（提问 / 写提案）时，自动弹出浮窗 + 一次提示条。
// AI 助手页本身就有完整界面，用户就在那儿，不必弹浮窗（模板里那页也不渲染悬浮按钮）。
watch(readAiHumanRequest, (req) => {
  if (!req || !aiEnabled.value || !aiFloatingEnabled.value) return
  if (route.path === '/ai-assistant' || route.path === '/login') return
  if (!assistantOpen.value) openAssistant()
  useNotification().warning('请先处理AI的请求')
})

// 切页时保持浮窗状态（用户可边操作边问）；若切换到 AI 助手页则收起浮窗
watch(() => route.path, (to, from) => {
  syncPageKey()
  if (route.path === '/ai-assistant') assistantOpen.value = false
  // 切页时收起搜索弹窗
  searchOpen.value = false
  // 刚登录：登录页没有 token，上面几处都跳过了，这里补一次工具箱状态。
  if (from === '/login' && to !== '/login') {
    applyToolboxPreference()
    startOverdueLeaveBadge()
    startTodoCenter()
    refreshOverdueLeaveBadge()
    refreshProvisionalStudents()
  }
})

// 启动归因（默认组）：把「Vue 挂载 14~20ms」拆成两段 ——
// onBeforeMount 是 setup 已执行完、DOM 还没建；onMounted 是整棵组件树 patch 完。
// 这两条与 main.js 的「Vue 挂载完成: Nms」三点配对，能分开
// 「组件树构造」「patch + 子组件挂载」「mount 返回后的收尾」各占多少。
onBeforeMount(() => mark('App setup 完成'))

onMounted(() => {
  mark('App 挂载完成')
  disposables.listen(window, 'resize', onWindowResize)
  // 全局搜索快捷键：注册进 disposables，卸载自动摘
  disposables.listen(window, 'keydown', onGlobalSearchKeydown)
  // 点击浮窗/图标以外的区域自动收起（与工具箱一致）
  disposables.listen(document, 'mousedown', onDocMouseDown)
  // 启动回报「桌面小组件启用状态」：主进程据此按需创建工具箱浮窗与（如启用）桌面小组件。
  // 时机：推迟到占位页消失（首屏真正可用）之后 —— 主进程建这两个窗口有约 40ms 的同步开销，
  // 早于此前它会紧压在「后端就绪」的处理之前，占用启动关键路径的时间。
  const reportWidgetsReady = () => {
    try {
      const enabled = (localStorage.getItem('desktopWidgetEnabled') ?? '0') !== '0'
      if (window.electron?.send) window.electron.send(SEND.WIDGETS_READY, enabled)
    } catch (_) {} // best-effort: 桌面组件就绪广播失败不影响主窗口
  }
  // 占位页移除时由渲染层入口广播 app-visible（见 src/main.js 的 dropSplash）。
  // 兜底 5s：后端起不来时占位页会常驻（它是失败提示的载体），此时照旧把小组件建出来。
  let widgetsReported = false
  let cancelWidgetsFallback = null
  const reportWidgetsOnce = () => {
    if (widgetsReported) return
    widgetsReported = true
    if (cancelWidgetsFallback) { cancelWidgetsFallback(); cancelWidgetsFallback = null }
    // 首屏已可见（或走 5s 兜底）：这时才挂载标题栏那几个异步弹窗，
    // 让它们的 chunk 下载/解析落在首屏之后。
    chromeReady.value = true
    appVisible = true
    // 首屏可见、后端就绪后，空闲时才补排表草稿 / AI 开关 / 工具箱设置
    maybeRunStartupTasks()
    reportWidgetsReady()
    // 首屏可交互之后才起待办的 10 分钟检测，别压在启动关键路径上。
    // 登录页不启动：那时没凭据，请求只会白跑一趟并可能触发未登录提示；
    // 登录成功后由上面的 route watcher 补启动。
    if (route.path !== '/login') {
      startOverdueLeaveBadge()
      startTodoCenter()
    }
    // 小组件就绪之后再延迟 4 秒，才去恢复「上次没跑完」的相册扫描。
    // 恢复扫描是重活（读目录 + 生成缩略图），绝不能压在启动关键路径上。
    albumTaskResume.schedule()
  }
  disposables.listen(window, 'app-visible', reportWidgetsOnce)
  cancelWidgetsFallback = disposables.timeout(reportWidgetsOnce, 5000)  // 空闲预热其余页面路由 chunk：让侧边栏跳转不再等 chunk 下载/解析。
  // 未登录（登录页）时不预热业务页面，避免无谓的后台解析。
  const startIdlePrefetch = () => {
    if (route.path === '/login') return
    // AI 助手 chunk 排到预热末档；仅当 AI 未被明确禁用时才预热（未知/已启用都预热）
    prefetchRoutes({ warmDeferred: aiEnabled.value !== false })
    // 其余主题/日夜间 CSS 一并空闲预热：切换主题时不再有下载/解析间隙（见 styles/themeLoader.js）
    prefetchThemeStyles()
    // 预解码 glass 主题「另一张」内置底图：把首次切日/夜的图片解码挪到空闲期，
    // 否则快照交叉淡入会被解码拖住，观感是「切换按钮先变、界面后变」（见 stores/theme.js）
    themeStore.warmModeBackgrounds()
    // 夜间模式的「样式预热」：把首次切日/夜的那次性样式编译成本挪到空闲期。
    // 不预热的话，用户第一次点日/夜切换会有一次长任务（实测 ~160ms，见 themeLoader.js）。
    // 注意：applyTheme 里也会调度同一件事（覆盖「启动时是别的主题、之后才切到玻璃」的情况），
    //      两者靠 themeLoader 内部的 warmedThemes 去重，不会重复执行。
    // 开关已关（见 themeLoader.js 的 NIGHT_WARM_ENABLED）：预热会把整页日→夜→日跑一遍，
    // 用户反馈切主题时有可见闪动，故不再调用（判断放这里，模块也就不会被执行）。
    if (isNightWarmEnabled()) warmNightMode(themeStore.currentTheme, themeStore.mode)
  }
  // 预热锚点：等首屏占位页移除（app-visible）后再等「真正空闲」才预热。
  // 不设 timeout：宁可一直不预热，也不用兜底强制把 chunk 解析插进启动/交互的忙碌期。
  // app-visible 由渲染层入口在占位移除的下一帧派发（见 src/main.js 的 dropSplash），
  // 必定晚于本组件 mounted，故此处注册不会漏。
  let prefetchScheduled = false
  const onAppVisiblePrefetch = () => {
    // 只排一次：app-visible 之后不会再派发，但别把「只执行一次」押在别人的派发次数上
    if (prefetchScheduled) return
    prefetchScheduled = true
    window.requestIdleCallback(startIdlePrefetch)
  }
  disposables.listen(window, 'app-visible', onAppVisiblePrefetch)
})
onBeforeUnmount(() => {
  albumTaskResume?.cancel()
  stopUnitDrag()
  teardownShutdownIpc()
  // 监听器与兜底定时器由 disposables 统一释放（resize / mousedown / ai-config-changed / app-visible）
})
</script>

<style>
/* 运行期后端异常遮罩：完全复用启动失败页的观感（同底色、同蓝字标题、同按钮），
   仅在后端确实重启失败时显示，重连过程不占屏。 */
.backend-overlay {
  position: fixed; inset: 0; z-index: 2147483000;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 18px;
  background: linear-gradient(160deg, #eef2ff 0%, #e2e8ff 100%);
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
.backend-overlay .logo { font-size: 22px; font-weight: 600; color: #1e40af; letter-spacing: 1px; }
.backend-overlay .fail-box { display: flex; flex-direction: column; align-items: center; gap: 12px; max-width: 24rem; }
.backend-overlay .fail-msg { font-size: 14px; font-weight: 600; color: #b91c1c; text-align: center; }
.backend-overlay .fail-hint { font-size: 12px; line-height: 1.65; color: #6b7280; text-align: center; }
.backend-overlay .fail-row { display: flex; gap: 10px; }
.backend-overlay .fail-btn,
.backend-overlay .fail-copy {
  font-size: 13px; padding: 6px 16px; border-radius: var(--radius-control); cursor: pointer;
  border: 1px solid rgba(30, 64, 175, .35); background: #fff; color: #1e40af;
}
.backend-overlay .fail-btn.primary { background: #1e40af; border-color: #1e40af; color: #fff; }
.backend-overlay .fail-btn:disabled { opacity: .5; cursor: default; }
/* 折叠详情：与首屏占位页同款结构与动画（grid 0fr↔1fr，0.14s 同曲线），
   默认收起；圆角与按钮共用 --radius-control，避免信息块比按钮更「方」。 */
.backend-overlay .fail-detail { width: 100%; max-width: 24rem; font-size: 12px; color: #6b7280; text-align: left; }
/* 同 splash.css：主题的 `:root:is([data-theme]) button`（0,2,1）会给按钮加描边 + 荧光阴影，
   纯文字开关必须多带一层选择器（0,3,0）并把边框/背景/阴影/::before 全部清掉。 */
.backend-overlay .fail-detail .fail-toggle {
  display: block; width: 100%; padding: 2px 0; background: none; border: none; box-shadow: none;
  font: inherit; font-size: 12px; color: #1e40af; text-align: center; cursor: pointer; user-select: none;
}
.backend-overlay .fail-detail .fail-toggle::before { display: none; }
.backend-overlay .fail-detail .fail-toggle:active { transform: none; }
.backend-overlay .fail-toggle::after { content: ' ▾'; }
.backend-overlay .fail-detail.is-open .fail-toggle::after { content: ' ▴'; }
.backend-overlay .fail-fold {
  display: grid; grid-template-rows: 0fr;
  transition: grid-template-rows .14s cubic-bezier(.4, 0, .2, 1);
}
.backend-overlay .fail-detail.is-open .fail-fold { grid-template-rows: 1fr; }
.backend-overlay .fail-fold-inner { min-height: 0; overflow: hidden; }
.backend-overlay .fail-detail-body {
  margin-top: 8px; padding: 8px 10px; border-radius: var(--radius-control);
  background: rgba(30, 64, 175, .06); max-height: 8.5rem; overflow: auto;
}
.backend-overlay .fail-line { display: flex; gap: 6px; line-height: 1.7; }
.backend-overlay .fail-k { flex: 0 0 2.6em; color: #9ca3af; }
.backend-overlay .fail-v { flex: 1 1 auto; word-break: normal; overflow-wrap: anywhere; }
.backend-overlay .fail-copy { margin-top: 8px; width: 100%; padding: 5px 12px; font-size: 12px; }

/* 无边框自绘标题栏：拖拽区 + 右侧窗口控制按钮。
   用全局样式而非 scoped，确保对登录页与主体布局一致生效。 */
.window-title-bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between; /* 左侧功能区靠左、窗口控制按钮靠右，中间为可拖动空白 */
  background: transparent;
  -webkit-app-region: drag; /* 整条可拖动窗口 */
  user-select: none;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
/* 左侧功能区（撤销/重做/搜索）脱离拖拽区，可点击。app-region 不继承，须逐个子元素覆盖。 */
.titlebar-left,
.titlebar-left * {
  -webkit-app-region: no-drag;
}
/* 标题栏小按钮（撤销/重做）：26×26 圆角方块，配色随顶栏文字（currentColor）。
   必须清掉毛玻璃主题的按钮皮肤（边框、阴影、荧光描边 ::before）。 */
.tb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none !important;
  box-shadow: none !important;
  border-radius: var(--radius-control);
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0.85;
  transition: background-color 0.12s ease, opacity 0.12s ease;
}
.tb-btn::before { display: none !important; }
.tb-btn:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 14%, transparent);
  opacity: 1;
}
.tb-btn:disabled { opacity: 0.35; cursor: default; }
/* 搜索弹窗结果行：逐条错开浮入（新类名，避免与设置页搜索动画互相干扰） */
@keyframes titleSearchRowIn {
  from { opacity: 0; transform: translateX(-10px); }
  to { opacity: 1; transform: translateX(0); }
}
.tb-search-row { animation: titleSearchRowIn 0.18s ease-out both; }
/* 清掉毛玻璃主题给 button 加的皮肤：主题强制了 1px 实线边框而 Tailwind 默认边框色是
   currentColor，会让每行外面多出一圈近黑色框；box-shadow / ::before 荧光描边同理。
   圆角改回 8px，与上方搜索输入框的 rounded-lg 一致。 */
.tb-search-row {
  border: none !important;
  box-shadow: none !important;
  outline: none !important;
  border-radius: var(--radius-control) !important;
}
.tb-search-row::before { display: none !important; }
/* 标题栏待办胶囊的样式已随组件搬到 components/base/TodoBell.vue *//* 右侧三个控制按钮及其容器必须可点击（脱离拖拽区） */
.window-controls {
  -webkit-app-region: no-drag;
  /* 登录页隐藏了左侧功能区，标题栏只剩这一个子项，justify-content: space-between
     会把唯一子项排到最左边；用 margin-left:auto 恒定把它顶到最右。 */
  margin-left: auto;
}
.window-controls .win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 100%; /* 满高，与加高后的标题栏对齐 */
  border: none !important; /* 覆盖毛玻璃主题全局 button 边框（theme-glass.css） */
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.window-controls .win-btn:hover {
  background: rgba(0, 0, 0, 0.06);
}
.window-controls .win-btn-close:hover {
  /* 关闭钮 hover 红：Win11 官方关闭红 #c42b1c，比原来的 #e81123 深一档，不那么刺眼 */
  background: #c42b1c;
  color: #fff;
}

/* AI 助手浮窗：截屏时收起到图标位置（保持挂载，不丢对话/附件状态），截屏结束再展开。
   过渡放在基础类上，收起/展开共用；缩放锚点由浮窗 :style 的 transform-origin 动态指定。 */
.ai-panel {
  transition:
    transform 0.1s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.1s ease;
}
.ai-panel-retracted {
  transform: scale(0.86);
  opacity: 0;
  pointer-events: none;
}

/* AI 助手浮窗：复用工具箱的浮现/收回动画（整块面板从贴合图标的一侧缩放浮现）。
   缩放锚点由浮窗 :style 的 transform-origin 动态指定（图标在右则锚右侧，反之锚左侧）。 */
.ai-pop-enter-active {
  transition:
    transform 0.1s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.1s ease;
}
.ai-pop-leave-active {
  transition:
    transform 0.1s cubic-bezier(0.4, 0, 1, 1),
    opacity 0.1s ease;
}
.ai-pop-enter-from,
.ai-pop-leave-to {
  transform: scale(0.86);
  opacity: 0;
}

/* 彩色色块主题：页面标题是白底 + 深蓝左条，标题图标跟随主色。 */
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] h1 > svg.icon-color,
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] h1 > svg {
  color: var(--base-pagehead-icon, #3b82f6) !important;
}

/* 表头统一浅蓝底 + 深蓝字；夜间由 --base-app-grid-* 变量翻转。 */
:root[data-theme="base"] .grid-view-container table thead th:not(.grid-head-title):not(.bg-text-muted) {
  background-color: var(--base-app-grid-head-bg, #eff6ff) !important;
  border-color: var(--base-app-grid-head-border, #dbeafe) !important;
  color: var(--base-app-grid-head-text, #1e3a8a) !important;
}
:root[data-theme="base"] .dynamic-table table thead th {
  background-color: var(--base-app-grid-head-bg, #eff6ff) !important;
  border-color: var(--base-app-grid-head-border, #dbeafe) !important;
  color: var(--base-app-grid-head-text, #1e3a8a) !important;
}
:root[data-theme="base"] .dynamic-table table thead th.col-op {
  background-color: var(--base-app-grid-colop-bg, #dbeafe) !important;
}

/* 页头里的表单控件：夜间由 --base-input-* 变量翻转。 */
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] input,
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] select,
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] .av-select__trigger {
  color: var(--base-input-text, #0f172a) !important;
  background-color: var(--base-input-bg, #f8fafc) !important;
  border-color: var(--base-input-border, #e2e8f0) !important;
}
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] input::placeholder {
  color: var(--base-input-placeholder, #94a3b8) !important;
}
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] .av-select__value,
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] .av-select__arrow,
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] input ~ span.text-text-muted {
  color: var(--base-input-aux, #475569) !important;
}
:root[data-theme="base"] .bg-surface[class*="min-h-[4.5rem]"] input ~ span.text-text-muted svg {
  color: var(--base-input-aux, #475569) !important;
}

/* AI 浮窗边缘缩放手柄：透明命中区贴在面板内缘，不用可见控件破坏玻璃外观。
   touch-action:none 避免触控板/触屏拖动时页面跟着滚。 */
.ai-resize-handle {
  position: absolute;
  z-index: 5;
  touch-action: none;
  user-select: none;
}
</style>