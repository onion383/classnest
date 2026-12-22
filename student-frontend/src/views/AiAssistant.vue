<template>
  <div class="h-full flex flex-col" :class="floating ? 'rounded-card overflow-hidden' : ''">
    <!-- 顶部（页面模式显示标题） -->
    <div v-if="!floating" class="w-full bg-surface shadow-md rounded-card mb-4 px-5 py-3 border border-border min-h-[4.5rem] flex items-center justify-between">
      <h1 class="text-2xl font-bold text-text flex items-center gap-2"><IconGlyph name="ai" /> AI 助手</h1>
      <div class="flex items-center gap-3">
        <span v-if="!enabled" class="text-xs text-text-muted">{{ enabled ? '' : '未启用' }}</span>
        <button
          @click="openPrivacy"
          class="bg-surface-hover hover:bg-primary hover:text-text-inverse text-text px-4 py-2 rounded-sm transition-theme flex items-center gap-1.5"
          title="发给第三方模型前的脱敏与按表关闭"
        ><IconGlyph name="shieldCheck" tint="current" glyph :size="14" :stroke-width="1.8" /> 数据保护</button>
        <button
          @click="openDataManage"
          class="bg-surface-hover hover:bg-primary hover:text-text-inverse text-text px-4 py-2 rounded-sm transition-theme flex items-center gap-1.5"
          title="管理聊天记录与 Markdown 技能文件"
        ><IconGlyph name="database" tint="current" glyph :size="14" :stroke-width="1.8" /> 数据管理</button>
        <button
          @click="showSettings = true"
          class="bg-surface-hover hover:bg-primary hover:text-text-inverse text-text px-4 py-2 rounded-sm transition-theme flex items-center gap-1.5"
          title="AI 助手设置"
        ><IconGlyph name="settings" :size="14" tint="current" /> 设置</button>
      </div>
    </div>

    <!-- 加载中骨架 -->
    <div v-if="enabled === null" class="flex-1 flex items-center justify-center text-sm text-text-muted chat-surface border border-border bg-white/55 backdrop-blur-md ai-glass-panel">
      <div class="text-center space-y-2">
        <div class="animate-pulse">加载中…</div>
      </div>
    </div>

    <!-- 配置未就绪提示：直接复用统一空态组件 -->
    <EmptySnapshot
      v-else-if="!enabled"
      class="flex-1"
      icon="ai"
      text="AI 助手尚未启用"
      min-height="320px"
      action-text="去设置"
      action-icon="settings"
      @action="showSettings = true"
    />

    <template v-else-if="enabled">
      <!-- 外层容器同时是抽屉的定位父级：抽屉作为聊天卡片的「兄弟」而非后代，
           以避开聊天卡片 backdrop-blur-md 形成的 backdrop root（否则抽屉的 backdrop-filter
           无法模糊同为聊天卡片后代的消息文字，字会原样透出来）。 -->
      <div class="relative flex-1 flex gap-3 min-h-0">
        <!-- 聊天区 -->
        <div class="flex-1 flex flex-col min-h-0 bg-white/55 backdrop-blur-md ai-glass-panel border border-border chat-surface p-4 relative">
          <!-- 左上角工具条：卡片上沿一整条「第二层毛玻璃」。
               顶角沿用外层卡片的圆角、底角为 0，像圆角矩形被一条水平线砍一刀的上半部。
               负外边距必须与卡片 p-4 相等，才能铺满卡片上沿 -->
          <div class="chat-toolbar -mx-4 -mt-4 mb-1.5 flex items-center gap-1.5 flex-shrink-0 px-4 py-2">
            <button class="dlg-close" title="对话列表" @click="convDrawerOpen = true">
              <IconGlyph name="panelLeft" tint="current" glyph :size="15" :stroke-width="1.8" />
            </button>
            <button class="dlg-close" title="新建对话" :disabled="busy" @click="newConversation">
              <IconGlyph name="plus" tint="current" glyph :size="15" :stroke-width="1.8" />
            </button>
            <span class="chat-tb-divider"></span>
            <span class="chat-tb-title">{{ activeConvTitle || '新对话' }}</span>
          </div>

          <!-- 消息区：左右/上下都留出较宽松的内边距，让对话块与卡片边缘有呼吸感 -->
          <!-- ai-msg-list：见 styles/utilities.css —— 关掉列表内元素的 backdrop-filter，
               避免滚动时每帧重新模糊（气泡/头像/按钮都带模糊层，长对话会明显掉帧） -->
          <div ref="msgBox" class="ai-msg-list flex-1 overflow-auto space-y-4 px-3 py-3 app-custom-scroll" @scroll="onMsgScroll" @click="onMsgClick">
            <AiChatMessages
              :messages="messages"
              :busy="busy"
              :active-reasoning-on="activeReasoningOn"
              :floating="floating"
              :is-retryable="isRetryable"
              :is-rollbackable="isRollbackable"
              @copy="copyMessage"
              @retry="retryMessage"
              @rollback="askRollback"
              @open-changes="openChangeDrawer"
              @open-settings="showSettings = true"
              @goto="gotoTable"
            />
          </div>
          <!-- 消息区滚动条：细滑块 + 淡入（长对话里不抢视觉，靠右缘悬停/滚动时出现） -->
          <CustomScrollbar :target="msgBox" compact :arrows="false" auto-hide :min-thumb="24" />

          <!-- 回退后悔药：一次回退可在「已回退 / 已复原」之间来回切，关掉即丢弃记录 -->
          <div
            v-if="rollbackSnapshot && rollbackSnapshot.conversationId === conversationId"
            class="mb-2 flex items-center gap-2 rounded-md border border-border bg-surface/70 px-2.5 py-1.5 text-xs text-text-secondary"
          >
            <span class="min-w-0 flex-1 truncate">
              {{ rollbackUndone ? '已撤销回退' : '已回退' }}：{{ rollbackSnapshot.messages.length }} 条消息 · {{ rollbackSnapshot.undoIds.length + rollbackSnapshot.frontUndos.length }} 处改动<template v-if="rollbackSnapshot.skipped.length"> · {{ rollbackSnapshot.skipped.length }} 项无法回退</template>
            </span>
            <button
              class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2 py-0.5 text-text-muted hover:text-primary transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              :disabled="busy || rollbackUndone"
              title="把回退掉的消息和数据改动全部复原"
              @click="undoRollback"
            >撤销回退</button>
            <button
              class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2 py-0.5 text-text-muted hover:text-warning transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              :disabled="busy || !rollbackUndone"
              title="再回退一次"
              @click="redoRollback"
            >重做回退</button>
            <button
              class="px-1 text-text-muted hover:text-text cursor-pointer"
              title="关闭（之后不能再撤销 / 重做这次回退）"
              @click="dismissRollback"
            >×</button>
          </div>

          <!-- 附件预览已并进输入框内（AiComposer）：图标/缩略图 + 定宽文件名 + 删除，
               不再单独占输入框上方一行 -->

          <!-- 输入区（模型快捷切换已并入输入框右下角工具行） -->
          <AiComposer
            ref="composer"
            v-model:input="input"
            :floating="floating"
            :busy="busy"
            :capturing="capturing"
            :attached-files="attachedFiles"
            :pending-ask="pendingAsk"
            :ask-current="askCurrent"
            :ask-page="askPage"
            :ask-can-submit="askCanSubmit"
            :ask-can-advance="askCanAdvance"
            :pending-proposal="pendingProposal"
            :pending-export="pendingExport"
            :permission-mode="permissionMode"
            :web-search="webSearchOn"
            :search-available="searchAvailable"
            :model-id="activeModelId"
            :model-options="modelOptions"
            :skill-options="skillOptions"
            :selected-skills="selectedSkills"
            :queued="queuedMessages"
            :context-used="contextUsed"
            :context-window="contextWindow"
            :context-compress-at="contextCompressAt"
            :context-declared="contextDeclared"
            :context-model-label="contextModelLabel"
            @remove-queued="removeQueued"
            @promote-queued="promoteQueued"
            @remove-attachment="removeAttachment"
            @pick-permission="onPickPermission"
            @toggle-search="onToggleSearch"
            @select-skill="onSelectSkill"
            @remove-skill="onRemoveSkill"
            @update:modelId="activeModelId = $event"
            @send="send"
            @interrupt="interrupt"
            @screenshot="captureScreenshot"
            @attach="addAttachment"
            @pick="pickAsk"
            @other="setAskOther"
            @next="askNext"
            @submit="submitAsk"
            @skip="skipAsk"
            @dismiss="dismissAsk"
            @confirm="confirmProposal"
            @dismiss-proposal="dismissProposal"
            @save-export="saveExport"
            @dismiss-export="dismissExport"
          />

        </div>

        <!-- 对话列表抽屉：聊天卡片的兄弟（不嵌在其内部），从左侧滑入覆盖聊天区；
             点遮罩 / 关闭按钮 / 选中会话即收起。
             时长用 :duration 显式给出，避免外层容器声明 transition——
             外层一旦真的改变 opacity/transform 就会形成 backdrop-filter 的 backdrop root，
             抽屉玻璃在移动时会采样不到背后内容、模糊被丢掉。 -->
        <Transition name="conv-drawer" :duration="{ enter: 220, leave: 160 }">
          <div v-if="convDrawerOpen" class="absolute inset-0 z-30 chat-surface overflow-hidden">
            <div class="conv-drawer-mask absolute inset-0" @click="convDrawerOpen = false"></div>
            <AiConversationPanel
              :conversations="visibleConversations"
              :active-id="conversationId"
              :busy="busy"
              :hidden-count="hiddenConvCount"
              @new="onConvNew"
              @select="onConvSelect"
              @delete="deleteConversation"
              @close="convDrawerOpen = false"
              @load-more="loadMoreConversations"
            />
          </div>
        </Transition>

        <!-- 网页抽屉：与对话列表抽屉同为聊天卡片的「兄弟」，从右侧滑入覆盖聊天区，
             用于把消息里的链接内嵌打开（点遮罩以外区域 / 关闭按钮即收起，也可「在浏览器打开」）。
             与左侧抽屉不同：外层面板以外的区域「可穿透点击」（pointer-events-none），
             这样抽屉已打开时再点消息里的其它链接会直达消息区、由 onMsgClick 直接切换地址，
             无需先关掉抽屉再点一次；「点外部关闭」改由 document 监听实现。
             动画只作用在 .link-panel（承载 backdrop-filter 的那层），理由同左侧抽屉。 -->
        <Transition name="link-drawer" :duration="{ enter: 220, leave: 160 }">
          <div v-if="linkDrawerOpen" class="absolute inset-0 z-30 chat-surface overflow-hidden pointer-events-none">
            <AiLinkPanel
              :url="linkDrawerUrl"
              @close="linkDrawerOpen = false"
              @open-external="openLinkExternal"
            />
          </div>
        </Transition>

        <!-- 改动明细抽屉：与网页抽屉同为聊天卡片「兄弟」，从右侧滑入。
             同样「面板以外可穿透点击」+ document 监听点外部关闭，动画只作用在 .change-panel。 -->
        <Transition name="change-drawer" :duration="{ enter: 220, leave: 160 }">
          <div v-if="changeDrawerOpen" class="absolute inset-0 z-30 chat-surface overflow-hidden pointer-events-none">
            <AiChangePanel
              :proposal="changeDrawerProposal"
              @close="changeDrawerOpen = false"
              @goto="gotoTable"
            />
          </div>
        </Transition>
      </div>
    </template>

    <!-- 删除确认弹窗：浮窗内必须盖过浮窗本身（z 20001），否则确认框被压在后面点不到 -->
    <ConfirmDialog
      :visible="confirmDeleteShow"
      message="确定删除该对话？删除后无法恢复。"
      :show-cancel="true"
      :z-index="floating ? 20100 : undefined"
      @confirm="onDeleteConfirm"
      @cancel="confirmDeleteShow = false"
    />

    <!-- 回退确认弹窗：以点中的那条为界，之后的聊天记录与 AI 数据改动一起失效（可撤销） -->
    <ConfirmDialog
      :visible="rollbackConfirmShow"
      message="确定回退吗？这条及其后的消息、以及这些消息里 AI 改的数据会一起失效；下方提示条可撤销或重做。"
      :show-cancel="true"
      :z-index="floating ? 20100 : undefined"
      @confirm="onRollbackConfirm"
      @cancel="rollbackConfirmShow = false"
    />

    <!-- 回退结果弹窗：只在有改动被跳过时出现（已手动撤销 / 数据已被后续改动覆盖），说明哪些没还原 -->
    <ConfirmDialog
      :visible="!!rollbackResult"
      :title="`${rollbackResult?.action || '回退'}结果`"
      :message="rollbackResultMessage"
      confirm-text="知道了"
      :show-cancel="false"
      :z-index="floating ? 20100 : undefined"
      @confirm="rollbackResult = null"
    />

    <!-- 完全权限确认弹窗：高风险挡位，必须显式确认才切换 -->
    <ConfirmDialog
      :visible="permConfirmShow"
      title="开启完全权限"
      message="开启完全权限可能会导致数据被AI意外删除，损坏，甚至攻击，确认开启吗"
      confirm-text="确认开启"
      :show-cancel="true"
      :z-index="floating ? 20100 : undefined"
      @confirm="onPermConfirm"
      @cancel="permConfirmShow = false"
    />

    <!-- AI 助手设置弹窗 -->
    <AiSettingsDialog :show="showSettings" @close="showSettings = false" @saved="onSettingsSaved" />

    <!-- 数据保护弹窗（标题栏「数据管理」左侧的按钮启动）：首次打开才异步加载 -->
    <AiPrivacyDialog v-if="privacyOpened" :show="privacyOpen" @close="privacyOpen = false" />

    <!-- 数据管理弹窗（标题栏「设置」旁的按钮启动）：首次打开才异步加载 -->
    <DataManageDialog v-if="dataManageOpened" v-model:visible="dataManageOpen" />

    <!-- 截屏选区：主窗口临时铺满整屏，冻结画面铺底 + 框选；松手出现编辑栏，画面始终不动 -->
    <Teleport to="body">
      <div
        v-if="regionShot"
        data-ai-float-keep
        class="region-overlay"
        @mousedown="onRegionDown"
        @mousemove="onRegionMove"
        @mouseup="onRegionUp"
        @contextmenu.prevent
      >
        <img class="region-shot" :src="regionShot" alt="" draggable="false" />
        <div class="region-dim" :style="regionDimStyle"></div>
        <div v-if="regionRect" class="region-rect" :style="regionRectStyle">
          <span class="region-size">{{ Math.round(regionRect.w) }} × {{ Math.round(regionRect.h) }}</span>
        </div>
        <div v-if="!regionRect" class="region-hint">按住鼠标左键拖动，框选要发给 AI 的区域</div>
      </div>

      <!-- 选区定住后的编辑栏：复用公共批注组件 overlay 模式，1:1 叠在冻结图上、锚定选区旁边。
           默认拖动穿透到下层仍可重新框选；点画笔/橡皮擦才接管指针进入批注。 -->
      <div v-if="annotating" data-ai-float-keep class="annotate-overlay">
        <AnnotationCanvas
          ref="annotator"
          overlay-mode
          :draw-enabled="annotationDrawing"
          :selecting="annotating && !annotationDrawing"
          :anchor-rect="regionRect"
          :ready="true"
          ok-label="确定"
          close-label="取消"
          ok-icon="check"
          reselect-label="重选"
          @ok="onAnnotateOk"
          @close="onAnnotateCancel"
          @reselect="onAnnotateReselect"
          @tool-activate="onAnnotateToolActivate"
        />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ==================== 截屏选区遮罩 ====================
   主窗口此时已被主进程铺满整屏，这里用冻结的画面铺底 + 暗色遮罩挖出选区 */
.region-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  cursor: crosshair;
  user-select: none;
  overflow: hidden;
  /* 主窗口是无边框自绘标题栏，顶栏整条是 -webkit-app-region: drag 的拖拽区
     （App.vue .window-title-bar）。Electron 的拖拽区按布局树计算，盖在上面的遮罩挡不住它：
     工具条压在拖拽条里，按钮上半截的点击会被当成「拖动窗口」吞掉（所以只有字的下半截点得动），
     双击拖拽条还会触发系统的双击最大化 → 表现为「退出全屏冒出任务栏」。
     这里整层显式 no-drag 把拖拽区抠掉；app-region 不继承，遮罩与其子元素都要覆盖
     （同 App.vue .titlebar-left 的处理）。 */
  -webkit-app-region: no-drag;
}
.region-overlay * { -webkit-app-region: no-drag; }
/* 编辑栏层：叠在选区遮罩之上，容器本身穿透指针（保证下层仍可拖动重选），
   只有公共批注组件的工具栏显式收指针；批注模式下画布再由 drawEnabled 接管。 */
.annotate-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483001;
  pointer-events: none;
  -webkit-app-region: no-drag;
}
.annotate-overlay * { -webkit-app-region: no-drag; }
/* 选区期间隐藏主应用根节点（遮罩 Teleport 到 body，不在 #app 内） */
:global(html.ai-region-capturing #app) { visibility: hidden; }
.region-shot {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: fill;
}
.region-dim { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.45); }
.region-rect {
  position: absolute;
  border: 1px solid var(--color-primary, #22c55e);
}
.region-size {
  position: absolute;
  top: -22px;
  left: 0;
  padding: 1px 6px;
  border-radius: var(--radius-control);
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.region-hint {
  position: absolute;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 12px;
  border-radius: var(--radius-control);
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 12px;
}

/* ==================== 对话列表抽屉 ====================
   遮罩只做「点击关闭」的透明层，不带背景模糊（不虚化下层聊天内容）；
   面板毛玻璃由 .conv-panel 自身的 .bg-surface 提供，从左滑出/滑入，缓动走 easeOutExpo，收尾柔和、不生硬。
   【关键】滑入的 transform 只作用在 .conv-panel（它就是带 backdrop-filter 的那一层），
   外层容器与遮罩都不做 opacity/transform 过渡——父级的 opacity<1 / transform 会形成
   backdrop-filter 的 backdrop root，让玻璃在移动时采样不到背后内容、模糊被丢掉。 */
.conv-drawer-mask {
  background: transparent;
}
.conv-drawer-enter-active .conv-panel {
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.conv-drawer-leave-active .conv-panel {
  transition: transform 0.16s cubic-bezier(0.4, 0, 0.7, 0.2);
}
.conv-drawer-enter-from .conv-panel,
.conv-drawer-leave-to .conv-panel {
  transform: translateX(calc(-100% - 12px)); /* 额外让出左上角 12px 内边距，确保完全滑出不可见 */
}

/* ==================== 网页抽屉（右侧） ====================
   从右向左滑入/滑出；transform 只作用在承载 backdrop-filter 的 .link-panel 上。
   无遮罩层：外层面板以外的区域设为可穿透点击，抽屉已打开时再点消息里的其它链接
   可直达消息区直接切换地址，不必先关抽屉；「点外部关闭」由 document 监听处理。 */
.link-drawer-enter-active .link-panel {
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.link-drawer-leave-active .link-panel {
  transition: transform 0.16s cubic-bezier(0.4, 0, 0.7, 0.2);
}
.link-drawer-enter-from .link-panel,
.link-drawer-leave-to .link-panel {
  transform: translateX(calc(100% + 12px)); /* 从右侧完全滑出（含右上角 12px 内边距） */
}

/* ==================== 改动明细抽屉（右侧） ====================
   与网页抽屉同款：从右向左滑入/滑出，transform 只作用在承载 backdrop-filter 的 .change-panel，
   无遮罩层（面板以外可穿透点击），「点外部关闭」由 document 监听处理。 */
.change-drawer-enter-active .change-panel {
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.change-drawer-leave-active .change-panel {
  transition: transform 0.16s cubic-bezier(0.4, 0, 0.7, 0.2);
}
.change-drawer-enter-from .change-panel,
.change-drawer-leave-to .change-panel {
  transform: translateX(calc(100% + 12px));
}

/* 标题下方的大框（聊天区 / 加载态 / 未启用态）统一到主题卡片圆角，
   与抽屉、弹窗一致。--radius-surface 现已在所有主题都有定义（不再需要 fallback 链）。 */
.chat-surface {
  border-radius: var(--radius-surface);
}

/* 聊天区顶部工具条：卡片上沿一整条第二层毛玻璃。
   顶角沿用外层卡片圆角、底角 0，由底部 1px 主题边框色横线切开，
   形成「圆角矩形被水平线砍一刀」的上半部。
   同心：工具条贴住 .chat-surface 的上沿（间距 0），故圆角须与外层完全一致，
   否则工具条两角与外框两角错开，能看见两条不衔接的弧。 */
.chat-toolbar {
  border-bottom: 1px solid var(--color-border);
  border-top-left-radius: var(--radius-surface);
  border-top-right-radius: var(--radius-surface);
}
/* 只在日间给工具条提亮（白 30%，不发黑）；
   夜间不叠白：卡片底本是深蓝，叠白会把整条工具条冲淡发白。 */
:root:not([data-mode="night"]) .chat-toolbar {
  background-color: color-mix(in srgb, #fff 30%, transparent);
}
.chat-toolbar button:disabled { opacity: 0.45; cursor: not-allowed; }
/* 分隔线：1px 竖线，用主题边框色 */
.chat-tb-divider {
  width: 1px;
  height: 16px;
  flex-shrink: 0;
  background: var(--color-border);
}
/* 当前对话名称：占满剩余宽度，过长时省略；字号偏大、加粗，作为聊天区的标题 */
.chat-tb-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text);
}
</style>

<script setup vapor>
import { ref, computed, watch, onMounted, onActivated, onUnmounted, defineAsyncComponent, nextTick, toRef } from 'vue'
import { useDisposables } from '../utils/disposables.js'
import { useRouter, useRoute } from 'vue-router'
import axios from 'axios'
import { useNotification } from '../composables/useNotification.js'
import ConfirmDialog from '../components/base/ConfirmDialog.vue'
import AiConversationPanel from '../components/ai/AiConversationPanel.vue'
import AiLinkPanel from '../components/ai/AiLinkPanel.vue'
import AiChangePanel from '../components/ai/AiChangePanel.vue'
import AiChatMessages from '../components/ai/AiChatMessages.vue'
import CustomScrollbar from '../components/base/CustomScrollbar.vue'
import EmptySnapshot from '../components/base/EmptySnapshot.vue'
import AiComposer from '../components/ai/AiComposer/AiComposer.vue'
import { ensureMarkdown, buildBlocks, updateLiveRender } from '../composables/ai/aiMarkdown.js'
import {
  parseMessages, lastAssistant, lastAssistantIndex, buildProc, isAutoMessage,
  isRetryable as isRetryableInList, isRollbackable as isRollbackableInList,
} from '../composables/ai/aiMessages.js'
import { savePendingExport, dismissPendingExport, shrinkImage } from '../composables/ai/aiFiles.js'
import { AI_PERMISSION_KEY, AI_PERMISSION_FULL, AI_WEB_SEARCH_KEY, tableJumpTarget } from '../composables/ai/aiConstants.js'
import { useAiConversations } from '../composables/ai/aiConversations.js'
import { useAiChat } from '../composables/ai/aiChat.js'
import { useAiExec } from '../composables/ai/aiExec.js'
import { publishAiLive, retireAiLive, readAiLive } from '../composables/ai/aiLiveMirror.js'
import {
  publishAiHumanRequest, readAiHumanRequest, readAiHumanReject, clearAiHumanRequest,
} from '../composables/ai/aiHumanRequest.js'
import { INVOKE } from '../electronChannels.js'
import IconGlyph from '../components/base/IconGlyph.vue'
import AnnotationCanvas from '../components/base/AnnotationCanvas.vue'

// 读取本地保存的写入权限挡位（只有 'full' 视为完全权限，其余一律回落到默认的「全部审批」）
function readPermissionMode() {
  try {
    return localStorage.getItem(AI_PERMISSION_KEY) === AI_PERMISSION_FULL ? AI_PERMISSION_FULL : 'approve'
  } catch (_) { return 'approve' }
}

// 读取本地保存的联网搜索开关：默认开启，仅当显式存 '0' 时视为关闭
function readWebSearchOn() {
  try { return localStorage.getItem(AI_WEB_SEARCH_KEY) !== '0' } catch (_) { return true }
}

// 截屏方式不做记忆：每次点截图都要在小窗里当场选一次，所以这里没有本地持久化。

// 弹窗按需异步加载（首屏不带这份代码）。defineAsyncComponent 在动态 import 失败后
// 不会自动重试，组件会永久卡在"点了没反应"（HMR/依赖重优化期间的瞬时不稳就会触发）。
// 这里包一层重试：最多 3 次、间隔 300ms，让偶发加载失败能自愈，不必整页刷新。
function lazyDialog(loader) {
  return defineAsyncComponent(() => new Promise((resolve, reject) => {
    let tries = 0
    const attempt = () => {
      loader().then(resolve).catch((err) => {
        if (++tries >= 3) return reject(err)
        // 重试定时器要能随组件卸载取消：否则回调仍会去 resolve/reject 已销毁实例（F06-09）
        const timer = setTimeout(() => {
          _lazyTimers.delete(timer)
          if (_unmounted.value) return
          attempt()
        }, 300)
        _lazyTimers.add(timer)
      })
    }
    attempt()
  }))
}
// 懒加载重试定时器（卸载时统一取消）
const _lazyTimers = new Set()

// AI 设置弹窗异步化：只在点设置时渲染，无已渲染路径（P2）
const AiSettingsDialog = lazyDialog(() => import('../components/dialogs/AiSettingsDialog.vue'))
// 数据管理弹窗异步化：只在首次点「数据管理」时加载，避免进入 AI 助手就带上这份代码
const DataManageDialog = lazyDialog(() => import('../components/data-manage/DataManageDialog.vue'))
// 数据保护弹窗异步化：同上，只在首次点「数据保护」时加载
const AiPrivacyDialog = lazyDialog(() => import('../components/dialogs/AiPrivacyDialog.vue'))

defineOptions({ name: 'AiAssistant' })

const props = defineProps({
  // 页面模式 / 悬浮呼出模式（紧凑）
  floating: { type: Boolean, default: false },
})
const emit = defineEmits(['close', 'capture-start', 'capture-end'])

const router = useRouter()
// 当前页面：随每轮请求带给后端，让它知道老师是在哪一页问的（浮窗常驻，所以必须是
// 发送那一刻现读 —— 读成 ref 会在打开浮窗那一刻冻结，之后切页就不更新了）。
const route = useRoute()

// 模板 ref
const msgBox = ref(null)
const composer = ref(null)

// ===== 状态 =====
// document 级监听（选区截屏的 Esc、抽屉外点击）登记进 disposables：
// 两处都是「按需挂、条件满足才摘」，自己持有取消函数，漏摘由作用域兜底。
const d = useDisposables()
let cancelRegionKey = null
let cancelOutside = null
let captureRetracted = false // 本次截屏是否把 AI 浮窗收起了（收起才需要在结束时重新展开）
const _unmounted = ref(false) // 卸载后异步回调（markdown 预加载）不再写组件状态
const enabled = ref(null) // null=加载中, false=未启用, true=已启用
const busy = ref(false)
const messages = ref([])
const hasEarlier = ref(false) // 是否还有更早的历史消息可补载（滚动到顶部时触发）
const loadingEarlier = ref(false) // 更早历史补载中（防重入）
const earliestMsgId = ref(null) // 已加载消息中最早一条的落库 id（上翻分页游标）
const input = ref('')
const conversationId = ref(null) // 当前会话 id（持久化用），null 表示尚未创建
const conversationList = ref([]) // 会话列表
const showSettings = ref(false) // AI 设置弹窗
const dataManageOpen = ref(false) // 数据管理弹窗是否显示
const dataManageOpened = ref(false) // 是否已首次打开过（首次打开才异步加载弹窗代码）
const privacyOpen = ref(false) // 数据保护弹窗是否显示
const privacyOpened = ref(false) // 同上：首次打开才异步加载
const confirmDeleteShow = ref(false) // 删除确认弹窗
const confirmDeleteId = ref(null) // 待删除的会话 id
const rollbackConfirmShow = ref(false) // 回退确认弹窗
const rollbackTarget = ref(-1)        // 以第几条助手消息为界回退
const rollbackSnapshot = ref(null)    // 后悔药记录：回退前的消息 / 数据快照
const rollbackUndone = ref(false)     // 已「撤销回退」→ 提示条改给「重做回退」
const rollbackResult = ref(null)      // 批量回退结果：有跳过项时弹窗告知（{action, undone, skipped:[]}）
const queuedMessages = ref([])        // AI 回复期间排队的下一句话（输入框上方「等待发送」）
const pendingCorrections = ref([])    // 已点 ↑ 插入、但当前流还没确认消费的纠正（{ id, q }）
const streamDepth = ref(0)            // _streamReply 嵌套层数（全权限自动执行提案会嵌套续跑）
const attachedFiles = ref([])     // 待发送附件（可多个）：[{ id, name, isImage, dataUrl, textContent, sizeLabel, sourceFile }]
const capturing = ref(false)      // 截屏进行中（按钮转圈并禁用，避免重复触发）
const abortCtrl = ref(null)       // 当前流式请求的 AbortController（供「中断」按钮停止响应）
const regionShot = ref(null)      // 选区截屏的冻结画面（Blob URL），非空时显示全屏选区遮罩
const regionRect = ref(null)      // 已框选区域（视口 CSS 像素）：{x, y, w, h}
const regionDragging = ref(false)
const regionStart = ref(null)
// 框选定住后的编辑栏态：全屏冻结图不动，公共批注组件以 overlay 模式 1:1 叠加。
const annotating = ref(false)
const annotationDrawing = ref(false) // 批注画布是否接管指针：选完区自动置 true；选区态为 false（拖动穿透去重选）
const annotator = ref(null)         // 公共批注组件实例，导出批注层走它
const models = ref([])            // 已配置的模型列表（供输入区快捷切换）
const activeModelId = ref(null)   // 当前选中的模型 id
const convDrawerOpen = ref(false) // 对话列表抽屉是否展开
const linkDrawerOpen = ref(false) // 网页抽屉是否展开（点击消息里的链接时打开）
const linkDrawerUrl = ref('')     // 网页抽屉当前打开的地址
const changeDrawerOpen = ref(false) // 改动明细抽屉是否展开（点击改动总结条的「↗」时打开）
const changeDrawerProposal = ref(null) // 改动明细抽屉展示的提案
const visibleConvCount = ref(3) // 会话列表默认只渲染最近 3 条，其余点「加载更多」再显示
const askPage = ref(0) // 多问题提问的分页索引（一页一题，从 0 开始）
// AI 写入权限挡位：'approve' 全部审批（每次写入都要确认）/ 'full' 完全权限（写入提案自动执行）
const permissionMode = ref(readPermissionMode())
const webSearchOn = ref(readWebSearchOn()) // 联网搜索开关（仅 DeepSeek 模式可用，本地持久化）
const permConfirmShow = ref(false) // 切到完全权限前的风险确认弹窗
// 技能（md 指令文件）：可选列表来自「数据管理」页；输入框打「/」选中后加入已选，随本轮请求注入系统提示
const skillOptions = ref([])
const selectedSkills = ref([])

// ===== 组件 computed =====
// 当前选中的模型是否为 DeepSeek：联网搜索仅在该模式下可用，据此决定开关是否显示
const searchAvailable = computed(() => {
  const m = models.value.find((x) => x.is_active)
  return !!(m && m.provider === 'deepseek')
})
// 上下文占比环（输入框工具行那枚小圆环）：
//   「已用」= 最近一条助手消息的 promptTokens，是上游 usage 真值，刷新后由过程块恢复；
//   「上限 / 压缩点」= 后端按当前模型估算下发（ai.contextWindow.js），换模型自动跟着变。
// 不用前端再猜一份窗口表，否则和真正触发压缩的阈值会各说各话。
const activeModelInfo = computed(() => models.value.find((x) => x.is_active) || null)
const contextWindow = computed(() => (activeModelInfo.value && activeModelInfo.value.context_window) || 0)
const contextCompressAt = computed(() => (activeModelInfo.value && activeModelInfo.value.compress_at) || 0)
// 服务商在 /models 里声明的原始窗口（0 = 没采到，环上标「估算」而不是「声明」）
const contextDeclared = computed(() => (activeModelInfo.value && activeModelInfo.value.context_declared) || 0)
const contextModelLabel = computed(() => {
  const m = activeModelInfo.value
  return m ? (m.model || m.name || '') : ''
})
const contextUsed = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const t = messages.value[i] && messages.value[i].promptTokens
    if (t > 0) return t
  }
  return 0
})
const regionRectReady = computed(() => {
  const r = regionRect.value
  return !!(r && r.w >= 4 && r.h >= 4)
})
// 当前会话标题（聊天区工具条上显示；未匹配到时为空）
const activeConvTitle = computed(() => {
  const c = conversationList.value.find((x) => x.id === conversationId.value)
  return c ? c.title : ''
})
// 回退结果弹窗正文：只列事实——还原了几处、哪几处被跳过及原因
const rollbackResultMessage = computed(() => {
  const r = rollbackResult.value
  if (!r) return ''
  const head = `已还原 ${r.undone} 处改动。`
  const lines = (r.skipped || []).map((s) => `${s.label}：${s.reason}`)
  return lines.length ? `${head}\n${lines.length} 处未还原：\n${lines.join('\n')}` : head
})

// 暗色遮罩上按选区挖洞：用 clip-path 多边形留出选区，拖动时只改这一个属性
const regionDimStyle = computed(() => {
  const r = regionRect.value
  if (!r) return {}
  const { x, y, w, h } = r
  return { clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x}px ${y}px, ${x}px ${y + h}px, ${x + w}px ${y + h}px, ${x + w}px ${y}px, ${x}px ${y}px)` }
})
const regionRectStyle = computed(() => {
  const r = regionRect.value
  return r ? { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' } : {}
})

// 非响应式实例状态
let _scrollRaf = null

// ===== ctx 袋：三个逻辑模块（原 Options mixin）经它互调 =====
const ctx = {
  // 状态 ref（.value 访问）
  _unmounted, enabled, busy, messages, hasEarlier, loadingEarlier, earliestMsgId, input,
  conversationId, conversationList, showSettings, dataManageOpen, dataManageOpened,
  privacyOpen, privacyOpened,
  confirmDeleteShow, confirmDeleteId, rollbackConfirmShow, rollbackTarget, rollbackSnapshot, rollbackUndone, rollbackResult,
  attachedFiles, capturing, abortCtrl, queuedMessages, pendingCorrections, streamDepth,
  regionShot, regionRect, regionDragging, regionStart, models, activeModelId, convDrawerOpen,
  linkDrawerOpen, linkDrawerUrl, changeDrawerOpen, changeDrawerProposal, visibleConvCount,
  askPage, permissionMode, webSearchOn, permConfirmShow, skillOptions, selectedSkills,
  // props（toRef，供模块经 ctx.floating.value 读）
  floating: toRef(props, 'floating'),
  // 当前页面名（函数而非值：发送时才读，切页后下一轮自动跟着变）
  pageKey: () => (route.name ? String(route.name) : ''),
  // 模板 ref
  msgBox, composer,
  // 事件
  emit,
}

// ===== 薄转发：把纯函数模块桥接为函数，供本组件与方法组内的 ctx.xxx 调用 =====
function _buildBlocks(content) { return buildBlocks(content) }
function _updateLiveRender(m) { return updateLiveRender(m) }
function _parseMessages(rows) { return parseMessages(rows) }
function _lastAssistantIndex() { return lastAssistantIndex(messages.value) }
function _lastAssistant() { return lastAssistant(messages.value) }
function _buildProc(m) { return buildProc(m) }
function _isAutoMessage(m) { return isAutoMessage(m) }
function isRetryable(i) { return isRetryableInList(messages.value, i, busy.value) }
function isRollbackable(i) { return isRollbackableInList(messages.value, i, busy.value) }
// AI 导出：卡片上的「保存…」/「取消」。写法与提案的 confirm/dismiss 对齐，
// 但导出没有后端待办，取消就只是收掉卡片，不需要给模型发反馈续跑。
async function saveExport() { await savePendingExport(_lastAssistant()) }
function dismissExport() { dismissPendingExport(_lastAssistant()) }
// 附件：由 AiComposer 读取/粘贴后回填到父状态。可以多个（连拍截屏、一次粘贴多张图都要留住），
// 顺序即加入顺序，输入框里按这个顺序铺开。
const MAX_ATTACHMENTS = 10
let _attachSeq = 0
// 重名去重：连续截屏/粘贴常常都叫「image.png」，两个一样的文件名会让人以为被覆盖了
function _uniqueAttachName(name, list) {
  const base = name || '附件'
  if (!list.some((f) => f.name === base)) return base
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  let n = 2
  while (list.some((f) => f.name === `${stem} (${n})${ext}`)) n++
  return `${stem} (${n})${ext}`
}
function addAttachment(file) {
  if (!file) return
  if (attachedFiles.value.length >= MAX_ATTACHMENTS) {
    useNotification().warning(`最多同时携带 ${MAX_ATTACHMENTS} 个附件`)
    return
  }
  attachedFiles.value.push({
    ...file,
    name: _uniqueAttachName(file.name, attachedFiles.value),
    id: `af${++_attachSeq}`,
  })
}
function removeAttachment(id) {
  attachedFiles.value = attachedFiles.value.filter((f) => f.id !== id)
}
// ===== 技能（md 指令文件）：输入框打「/」按文件名匹配，选中即随本轮请求启用 =====
// 拉取可选技能名（失败静默，不影响聊天）
async function loadSkillOptions() {
  try {
    const { data } = await axios.get('/api/ai/skills')
    const list = (data && data.data) || []
    skillOptions.value = list.map((s) => s && s.name).filter(Boolean)
    // 已选技能若已被删除，从已选里清掉
    selectedSkills.value = selectedSkills.value.filter((n) => skillOptions.value.includes(n))
  } catch (_) { skillOptions.value = [] }
}
// 选中一个技能：加入已选（去重）
function onSelectSkill(name) {
  if (!name || selectedSkills.value.includes(name)) return
  selectedSkills.value.push(name)
}
// 移除已选技能
function onRemoveSkill(name) {
  selectedSkills.value = selectedSkills.value.filter((n) => n !== name)
}
// 打开数据管理弹窗（标题栏「设置」旁的按钮）：首次打开时才异步加载弹窗组件
function openDataManage() {
  dataManageOpened.value = true
  dataManageOpen.value = true
}
// 打开数据保护弹窗（标题栏「数据管理」左侧）：同一套懒加载口径
function openPrivacy() {
  privacyOpened.value = true
  privacyOpen.value = true
}
// ===== 写入权限挡位（输入框工具行左下的「全部审批 / 完全权限」）=====
// 选挡位：切到完全权限前先弹风险确认（高风险，必须显式确认）；切回全部审批立即生效
function onPickPermission(mode) {
  if (mode === permissionMode.value) return
  if (mode === AI_PERMISSION_FULL) { permConfirmShow.value = true; return }
  setPermissionMode('approve')
}
// 确认开启完全权限
function onPermConfirm() {
  permConfirmShow.value = false
  setPermissionMode(AI_PERMISSION_FULL)
}
// 写入挡位并持久化（下次打开沿用）
function setPermissionMode(mode) {
  permissionMode.value = mode
  try { localStorage.setItem(AI_PERMISSION_KEY, mode) } catch (_) { /* best-effort: 本地存储不可用时权限模式不持久 */ }
}
// 切换联网搜索开关并持久化（下次打开沿用）
function onToggleSearch() {
  webSearchOn.value = !webSearchOn.value
  try { localStorage.setItem(AI_WEB_SEARCH_KEY, webSearchOn.value ? '1' : '0') } catch (_) { /* best-effort: 本地存储不可用时联网开关不持久 */ }
}
// 抽屉内新建 / 切换会话后自动收起抽屉
function onConvNew() {
  ctx.newConversation()
  convDrawerOpen.value = false
}
function onConvSelect(id) {
  ctx.switchConversation(id)
  convDrawerOpen.value = false
}
// 主进程抓到图后会在不可见状态下把窗口铺满整屏；渲染层的视口尺寸与 resize 事件是异步到达的。
// 若此时就按旧视口排版遮罩，遮罩会先按旧窗口大小画在左上角，等 resize 生效后再撑满 ——
// 看起来就是从左上角向右下角「铺开」的过渡动画。
// 这里等视口真的变成整屏尺寸再排版遮罩：resize 事件触发时视口尺寸已更新，直接 resolve
//（不再额外等一帧，那会让窗口透明期多闪一帧桌面）；兜底 250ms。
function waitForFullscreenViewport() {
  const isFull = () => window.innerWidth === window.screen.width && window.innerHeight === window.screen.height
  if (isFull()) return Promise.resolve()
  return new Promise((resolve) => {
    let done = false
    let timer = null
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      window.removeEventListener('resize', finish)
      resolve()
    }
    timer = setTimeout(finish, 250)
    window.addEventListener('resize', finish)
  })
}
// 截屏：主进程截取整屏返回冻结画面，本组件铺满整屏显示冻结画面供框选，确定后作为图片附件交给 AI
// hideMain：截图里是否隐藏主窗口 —— 由截图按钮上方的小窗当场选择，不记忆（每次都要重新选）。
// 不传（如别处直接触发）时按模式取默认：主页面模式隐藏主窗口、浮窗模式不隐藏。
async function captureScreenshot(hideMain) {
  const { error: notifyError } = useNotification()
  if (capturing.value || regionShot.value) return
  const hide = typeof hideMain === 'boolean' ? hideMain : !props.floating
  capturing.value = true
  try {
    // 浮窗模式「不隐藏主窗口」：主窗口保持可见（画面带上应用界面），先把 AI 浮窗收起到图标位置，
    // 等收起动画走完再截，避免浮窗被截进画面；截屏结束后由 endRegionSelect 通知宿主重新展开。
    // 选「隐藏主窗口」时主窗口整块透明，浮窗跟着一起看不见，不用再收起这一步。
    if (props.floating && !hide) {
      emit('capture-start')
      captureRetracted = true
      await new Promise((r) => setTimeout(r, 160))
    }
    const res = await window.electron.invoke(INVOKE.SCREENSHOT_REGION, { hideMain: hide })
    if (!res || !res.success) throw new Error((res && res.error) || '截屏失败')
    // 主进程返回的是 JPEG 字节（不再是 base64 字符串）：转成 Blob URL 交给 <img>，
    // 省掉 +33% 体积和一次大字符串的结构化克隆。dataUrl 只在真正需要发出去时才生成。
    const shotUrl = URL.createObjectURL(new Blob([res.bytes], { type: res.mime || 'image/jpeg' }))
    // 解码与「等视口变成整屏尺寸」互不依赖，并行做：
    //   · 先解码完成再铺遮罩 —— region-show 会把窗口一次性显示成整屏，图像必须已经可画，
    //     否则全屏首帧可能露出暗罩或原界面（闪一下）；decode 失败不阻断，交给 <img> 自己加载。
    //   · 等视口全屏 —— 否则遮罩会先按旧窗口尺寸画一小块再撑满，看起来像从左上角铺开。
    const decodeTask = (async () => {
      try {
        const probe = new Image()
        probe.src = shotUrl
        if (typeof probe.decode === 'function') await probe.decode()
      } catch (_) { /* best-effort: 解码失败交给 <img> 加载 */ }
    })()
    await Promise.all([decodeTask, waitForFullscreenViewport()])
    // 选区显示期间隐藏主应用根节点（遮罩经 Teleport 挂在 body，不在 #app 内）：
    // 主进程已把窗口在不可见状态下铺满整屏，隐藏整页后只需排版遮罩这一层，
    // 既省掉毛玻璃/复杂布局在整屏尺寸下的重排，也避免整页被拉伸的过渡观感。
    document.documentElement.classList.add('ai-region-capturing')
    regionShot.value = shotUrl
    regionRect.value = null
    // 等渲染层把冻结画面画好，再让窗口显示遮罩，避免露出原界面闪一下
    await nextTick()
    await new Promise((r) => requestAnimationFrame(r))
    await window.electron.invoke(INVOKE.SCREENSHOT_REGION_SHOW)
    if (!cancelRegionKey) cancelRegionKey = d.listen(document, 'keydown', onRegionKey)
  } catch (err) {
    await endRegionSelect()
    notifyError('截屏失败：' + (err.message || '未知错误'))
  } finally {
    capturing.value = false
  }
}
// 选区开始：记录起点并初始化零尺寸选区
function onRegionDown(e) {
  if (e.button !== 0) return
  if (annotationDrawing.value) return // 批注模式：指针由画布接管，不得触发重选
  regionDragging.value = true
  regionStart.value = { x: e.clientX, y: e.clientY }
  regionRect.value = { x: e.clientX, y: e.clientY, w: 0, h: 0 }
}
function onRegionMove(e) {
  if (!regionDragging.value || !regionStart.value) return
  const s = regionStart.value
  regionRect.value = {
    x: Math.min(s.x, e.clientX),
    y: Math.min(s.y, e.clientY),
    w: Math.abs(e.clientX - s.x),
    h: Math.abs(e.clientY - s.y),
  }
}
function onRegionUp() {
  if (!regionDragging.value) return
  regionDragging.value = false
  // 误点（几乎没拖动）视为未框选，避免出现 1px 的选区
  if (regionRect.value && (regionRect.value.w < 4 || regionRect.value.h < 4)) regionRect.value = null
  // 选定即浮出编辑栏并自动进入画笔态：全屏冻结图不动、不裁切不放大。
  // 要重选需手动点「重选」（onAnnotateReselect 把 annotationDrawing 置回 false），
  // 重新框选完成后这里又自动回到画笔态。
  if (regionRectReady.value) {
    annotationDrawing.value = true
    annotating.value = true
  } else {
    annotating.value = false
  }
}
function onRegionKey(e) {
  // 编辑栏态与选区态：Esc = 取消（放弃整张截图）
  if (e.key === 'Escape') {
    e.preventDefault()
    if (annotating.value) onAnnotateCancel()
    else cancelRegion()
  }
}
// 点画笔/橡皮擦：切到批注模式，画布接管指针（拖动=画画，不再重选）
function onAnnotateToolActivate() {
  annotationDrawing.value = true
}
// 点「重选」：画布交还指针给下层，拖动即可重新框选；清掉旧笔迹（选区要变了），编辑栏跟着新选区移动
function onAnnotateReselect() {
  annotationDrawing.value = false
  if (annotator.value) annotator.value.clearAnnotations()
}
// 确定：按「视口尺寸 ↔ 原图尺寸」裁出冻结图选区，叠上选区内的批注层，压到长边 1600 后作附件
async function onAnnotateOk() {
  const rect = regionRect.value
  const shot = regionShot.value
  if (!rect || !shot || !regionRectReady.value) return
  const { error: notifyError } = useNotification()
  try {
    const img = new Image()
    await new Promise((resolve, reject) => {
      img.onload = resolve
      img.onerror = () => reject(new Error('图片加载失败'))
      img.src = shot
    })
    const scaleX = img.naturalWidth / window.innerWidth
    const scaleY = img.naturalHeight / window.innerHeight
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(rect.w * scaleX))
    canvas.height = Math.max(1, Math.round(rect.h * scaleY))
    const c2d = canvas.getContext('2d')
    c2d.drawImage(
      img,
      Math.round(rect.x * scaleX), Math.round(rect.y * scaleY), canvas.width, canvas.height,
      0, 0, canvas.width, canvas.height
    )
    // 叠上选区对应的批注层（公共组件按视口 CSS 矩形裁出，拉伸到与底图裁片同尺寸）
    const ann = annotator.value && annotator.value.exportCanvas(rect)
    if (ann) c2d.drawImage(ann, 0, 0, canvas.width, canvas.height)
    // 大图先压到长边 1600：截屏可能是 4K 屏的一块，PNG 轻松几 MB，
    // 既拖慢视觉接口，也可能撞上消息长度上限（落库失败 → 下一轮模型看不到图）
    const dataUrl = await shrinkImage(canvas.toDataURL('image/png'))
    _attachShot(dataUrl)
  } catch (err) {
    await endRegionSelect()
    notifyError('截屏失败：' + (err.message || '未知错误'))
  }
}
// 取消：放弃整张截图，不发附件；Esc 也走这里。
function onAnnotateCancel() {
  annotationDrawing.value = false
  annotating.value = false
  endRegionSelect()
}

function _attachShot(dataUrl) {
  const bytes = Math.round((dataUrl.split(',')[1] || '').length * 0.75)
  const sizeLabel = bytes > 1048576
    ? (bytes / 1048576).toFixed(1) + ' MB'
    : (bytes / 1024).toFixed(0) + ' KB'
  addAttachment({ name: '截屏.png', isImage: true, dataUrl, textContent: '', sizeLabel })
  // 收掉编辑栏与选区：先还原主窗口，再清引用
  annotationDrawing.value = false
  annotating.value = false
  endRegionSelect()
}
function cancelRegion() {
  endRegionSelect()
}
// 结束选区：先让主进程把窗口还原到截屏前状态，再清掉遮罩（顺序反了会露出铺满整屏的界面）
async function endRegionSelect() {
  if (cancelRegionKey) { cancelRegionKey(); cancelRegionKey = null }
  try {
    if (window.electron && window.electron.invoke) await window.electron.invoke(INVOKE.SCREENSHOT_REGION_END)
  } catch (_) { /* best-effort: 截图结束通道调用失败可忽略 */ }
  // Blob URL 是手动创建的对象 URL，清掉遮罩时必须显式释放，否则整屏图的字节会被一直持有
  const prevShot = regionShot.value
  regionShot.value = null
  if (typeof prevShot === 'string' && prevShot.startsWith('blob:')) URL.revokeObjectURL(prevShot)
  document.documentElement.classList.remove('ai-region-capturing')
  regionRect.value = null
  regionDragging.value = false
  regionStart.value = null
  // 窗口模式：本次真的收起过浮窗才需要通知宿主重新展开（「隐藏主窗口」时它没被收起）
  if (captureRetracted) { captureRetracted = false; emit('capture-end') }
}
// 聊天区滚动到接近顶部时补载更早的历史消息（贴底由 scrollBottom 负责）
function onMsgScroll() {
  const box = msgBox.value
  if (!box) return
  // 只有滚动事件才改跟随状态：内容长高并不触发 scroll，所以不能在 scrollBottom 里
  // 拿「此刻距离底部」实时判定 —— 新内容一撑高就会被误判成用户翻历史，跟随就此断掉。
  // 用户上滑 → 关掉跟随；滑回底部 → 自动恢复，期间绝不把人拽回来。
  _stickOn = box.scrollHeight - box.scrollTop - box.clientHeight <= 48
  if (box.scrollTop > 60) return
  if (!hasEarlier.value || loadingEarlier.value) return
  ctx.loadEarlier()
}
// 点击消息里的网页链接：拦下 <a href>，默认在右侧网页抽屉内打开（不再跳转 Electron 窗口）
function onMsgClick(e) {
  if (!isHttpLink(e.target)) return
  const a = e.target.closest('a[href]')
  e.preventDefault()
  openLinkInDrawer(a.getAttribute('href') || '')
}
// 事件目标是否落在消息里「可内嵌打开」的 http(s) 链接内（onMsgClick 与 onDocMouseDown 共用）
function isHttpLink(t) {
  const a = t && t.closest ? t.closest('a[href]') : null
  if (!a) return false
  return /^https?:\/\//i.test(a.getAttribute('href') || '')
}
// 任一侧抽屉打开时挂 document 级监听，两扇都收起后摘除（同一函数引用，重复 add 为幂等）
function updateOutsideListener() {
  if (linkDrawerOpen.value || changeDrawerOpen.value) {
    if (!cancelOutside) cancelOutside = d.listen(document, 'mousedown', onDocMouseDown, true)
  } else if (cancelOutside) {
    cancelOutside(); cancelOutside = null
  }
}
// 点抽屉外部关闭：命中面板内、或点击的是消息链接 / 改动总结条上的「↗」时都不关闭
// （后两者分别交给 onMsgClick / openChangeDrawer 直接切换，实现「抽屉已打开时无需先关掉」）
function onDocMouseDown(e) {
  const t = e.target
  const inLink = t && t.closest && (t.closest('.link-panel') || isHttpLink(t))
  if (!inLink) linkDrawerOpen.value = false
  const inChange = t && t.closest && (t.closest('.change-panel') || t.closest('.open-changes-btn'))
  if (!inChange) changeDrawerOpen.value = false
}
// 打开改动明细抽屉（已有抽屉则复用，仅切换展示的提案；同一提案重复点则收起，避免无反应）
function openChangeDrawer(m) {
  // 浮窗（窗口）模式精简：不提供改动明细抽屉
  if (props.floating) return
  const p = m && m.proposal
  if (!p) return
  if (changeDrawerOpen.value && changeDrawerProposal.value === p) { changeDrawerOpen.value = false; return }
  changeDrawerProposal.value = p
  changeDrawerOpen.value = true
}
// 从改动明细抽屉跳转到对应业务表：带 ?focus=<id> 时目标页会滚动到该行并闪动高亮
// （复用 useRowFocus），跳转前先收起抽屉。
function gotoTable({ table, id, focus }) {
  const target = tableJumpTarget(table, id)
  if (!target) return
  changeDrawerOpen.value = false
  // focus 优先：网格表（课表/座位/权重）改动明细可带「精确到格子」的定位串
  const query = focus ? { focus } : target.query
  router.push(query ? { path: target.path, query } : { path: target.path })
}
// 在右侧抽屉里打开某个地址（已有抽屉则复用，仅切换地址）
function openLinkInDrawer(url) {
  linkDrawerUrl.value = url
  linkDrawerOpen.value = true
}
// 用系统默认浏览器打开当前抽屉里的地址
function openLinkExternal(url) {
  if (!url) return
  if (window.electron && window.electron.invoke) window.electron.invoke(INVOKE.OPEN_EXTERNAL, url)
}
// 置底：合并到下一帧执行。流式输出时每个 chunk 都会请求置底，
// 若每次都同步读写 scrollTop / scrollHeight 会反复触发强制布局；
// 用 rAF 去重，把同一帧内的多次请求合并为一次。
// 只在视口本来就贴底时跟随：用户翻历史时后续 chunk 不再抢滚动。
function scrollBottom() {
  nextTick(() => {
    if (_scrollRaf) return
    _scrollRaf = requestAnimationFrame(() => {
      _scrollRaf = null
      const box = msgBox.value
      if (box && _stickOn) box.scrollTop = box.scrollHeight
    })
  })
}

// ===== 贴底跟随 =====
// 打开会话时消息是分批长高的：markdown 库懒加载完成后才重算 _blocks、AiRecordTable 还要异步
// 取数（先是一行「正在读取数据…」再变成整张表）、图片是 lazy 加载、图表要绘制。
// 一次性 scrollBottom 只贴到「那一刻」的底部，高度长出来后视口就留在上面，用户得自己往下滑。
// _stickOn = 「视口贴底 / 用户想跟随」：初始贴底，上滑即关、滑回底部即开。
// 流式 chunk、ResizeObserver 都只在它为 true 时跟随，绝不把翻历史的人拽回底部。
let _stickOn = true
let _stickRo = null
let _stickMo = null
const _stickTargets = new Set()

// AiChatMessages 是 fragment（多个根节点），消息节点是 msgBox 的直接子元素，没有单一容器可观察，
// 所以逐个观察直接子元素；增删时用 MutationObserver 增量同步，不做全量重挂。
function _syncStickTargets(box) {
  if (!_stickRo) return
  const kids = new Set(box.children)
  for (const el of _stickTargets) {
    if (!kids.has(el)) {
      _stickRo.unobserve(el)
      _stickTargets.delete(el)
    }
  }
  for (const el of kids) {
    if (!_stickTargets.has(el)) {
      _stickRo.observe(el)
      _stickTargets.add(el)
    }
  }
}

// msgBox 只在 AI 已启用时才渲染，故跟着模板 ref 挂载 / 卸载观察器
watch(msgBox, (box) => {
  if (_stickRo) { _stickRo.disconnect(); _stickRo = null }
  if (_stickMo) { _stickMo.disconnect(); _stickMo = null }
  _stickTargets.clear()
  if (!box) return
  // 由渲染引擎在布局后回调，不主动读 scrollHeight，避免每帧强制布局
  _stickRo = new ResizeObserver(() => {
    if (_stickOn) box.scrollTop = box.scrollHeight
  })
  _stickMo = new MutationObserver(() => _syncStickTargets(box))
  _stickMo.observe(box, { childList: true })
  _syncStickTargets(box)
})

// 打开 / 切换 / 新建会话：强制回到贴底并开启后续跟随（新会话不管之前停在哪）。
// 流结束不调它 —— 那时用户可能正在翻历史，强制置底等于抢滚动。
function stickBottom() {
  _stickOn = true
  scrollBottom()
}

// 组件自身方法挂上 ctx（供三个逻辑模块经 ctx.xxx 互调）
Object.assign(ctx, {
  _buildBlocks, _updateLiveRender, _parseMessages, _lastAssistantIndex, _lastAssistant,
  _buildProc, _isAutoMessage, isRetryable, isRollbackable, saveExport, dismissExport,
  addAttachment, removeAttachment, loadSkillOptions, onSelectSkill, onRemoveSkill,
  openDataManage, onPickPermission, onPermConfirm, setPermissionMode, onToggleSearch,
  onConvNew, onConvSelect, captureScreenshot, onRegionDown, onRegionMove, onRegionUp, onRegionKey,
  onAnnotateToolActivate, onAnnotateReselect, onAnnotateOk, onAnnotateCancel,
  cancelRegion, endRegionSelect, onMsgScroll, onMsgClick, isHttpLink,
  updateOutsideListener, onDocMouseDown, openChangeDrawer, gotoTable, openLinkInDrawer,
  openLinkExternal, scrollBottom, stickBottom,
})
// 迟绑定：三个逻辑模块（原 Options mixin）的方法/computed 回填进 ctx。
// 模块间互相调用、以及对上面组件方法的调用，都在运行时经 ctx 解析，故必须在组件方法挂完后再填。
Object.assign(ctx, useAiConversations(ctx), useAiChat(ctx), useAiExec(ctx))

// ===== 模板顶层绑定：由逻辑模块提供的 computed / 方法 =====
const {
  // computed（aiConversations）
  visibleConversations, hiddenConvCount, modelOptions, activeReasoningOn,
  pendingAsk, askCurrent, askCanAdvance, askCanSubmit, pendingProposal, pendingExport,
  // 方法（aiConversations）
  loadMoreConversations, deleteConversation, onDeleteConfirm, onSettingsSaved, newConversation,
  // 方法（aiChat）
  pickAsk, skipAsk, setAskOther, askNext, submitAsk, dismissAsk, copyMessage, retryMessage,
  askRollback, onRollbackConfirm, undoRollback, redoRollback, dismissRollback, removeQueued, promoteQueued, send, interrupt,
  // 方法（aiExec）
  confirmProposal, dismissProposal,
} = ctx

// 冒出新的待回答提问时，分页回到第一题
watch(pendingAsk, (a) => {
  if (a) askPage.value = 0
})

// ===== 人工请求信号：关窗后任务在后台继续，跑到需要决策时通知宿主弹窗 =====
// 两个实例（AI 页 / 浮窗）谁先看到 pending 谁发布；模块内按 msgId+kind 去重。
watch([pendingAsk, pendingProposal], ([a, p]) => {
  const kind = a ? 'ask' : p ? 'proposal' : null
  const owner = props.floating ? 'floating' : 'page'
  // 请求已被处理（回答/执行/取消）：清掉信号，免得之后关窗又把它当拒绝
  if (!kind) {
    const req = readAiHumanRequest()
    if (req && req.owner === owner && req.conversationId === conversationId.value) clearAiHumanRequest(req.token)
    return
  }
  if (!conversationId.value) return
  const last = _lastAssistant()
  const msgId = last && (last._id != null ? last._id : _lastAssistantIndex())
  publishAiHumanRequest({ conversationId: conversationId.value, kind, msgId, owner })
})
// 用户关窗 = 拒绝当前请求：只有展示这条请求的实例执行 dismiss，避免两个实例各发一轮反馈。
// 按 token 比对请求来源会话，防止切班/切会话后误拒别的会话。
watch(readAiHumanReject, (seq) => {
  if (!seq) return
  const req = readAiHumanRequest()
  if (!req || req.conversationId !== conversationId.value) return
  // 只有发布请求的那个实例响应，避免两个实例各发一轮拒绝反馈
  if (req.owner !== (props.floating ? 'floating' : 'page')) return
  const last = _lastAssistant()
  const msgId = last && (last._id != null ? last._id : _lastAssistantIndex())
  if (msgId !== req.msgId) return
  const token = req.token
  const kind = req.kind
  const doDismiss = () => {
    // ask/proposal 可能在本轮输出中就被写入，此时 busy=true 会让 dismiss 被守卫挡掉。
    // 等流结束再拒绝，保证「关窗 = 拒绝」在任何时序都生效。
    if (busy.value) return false
    if (kind === 'ask') dismissAsk()
    else dismissProposal()
    clearAiHumanRequest(token)
    return true
  }
  if (!doDismiss()) {
    const stop = watch(busy, (v) => {
      if (v || !doDismiss()) return
      stop()
    })
  }
})
// 切换 / 新建会话：等待队列属于上一个会话，不能带到新会话里发出去
watch(conversationId, () => { queuedMessages.value = [] })

// ===== 进行中任务镜像：主页面发布，悬浮窗只读接管 =====
// 用户消息落库立即、助手答复要等流收尾才落库；悬浮窗从后端 REST 拉到的只有用户那句。
// 主页面把正在跑的那份 messages 发布到模块级，悬浮窗挂载时用它替换后端结果。
if (!props.floating) {
  watch(busy, (v) => {
    if (v) publishAiLive(conversationId.value, messages.value)
    else retireAiLive()
  })
  // 同一轮里新 push 的消息（自动反馈 / 续写）引用会变，重新发布一次
  watch(() => messages.value.length, () => {
    if (busy.value) publishAiLive(conversationId.value, messages.value)
  })
} else {
  // 悬浮窗：会话确定后接管镜像。REST 加载是异步的，镜像可能先到也可能后到，
  // 所以两处都试：挂载时 + messages 被后端替换后。
  const adoptLive = () => {
    const mirrored = readAiLive(conversationId.value)
    if (mirrored && mirrored !== messages.value) messages.value = mirrored
  }
  watch(conversationId, adoptLive)
  watch(() => messages.value, adoptLive)
}
// 网页抽屉打开时挂 document 级监听：点击「抽屉面板以外、且不是消息链接」的地方即收起。
// 之所以不在模板里放遮罩层：遮罩会盖住消息区，导致抽屉已打开时再点其它链接被遮罩吃掉，
// 变成「先关抽屉、还要再点一次」；改用面板穿透 + document 监听后，点链接直达 onMsgClick 直接切换。
watch(linkDrawerOpen, () => updateOutsideListener())
watch(changeDrawerOpen, () => updateOutsideListener())

onMounted(() => {
  _unmounted.value = false
  // 后台预加载 markdown 库（不阻塞首次渲染）
  ensureMarkdown()
    .then(() => { if (!_unmounted.value) ctx._computeAllHtml() })
    .catch((e) => console.warn('[ai] markdown 预加载失败：', e && e.message))
  ctx.loadEnabled()
  loadSkillOptions()
})
// AI 页在 KeepAlive 里：切走再切回不会重新 onMounted，浮窗期间新发的消息看不到。
// 激活时增量拉一次（只追加新消息，不动上翻历史与滚动位置）；悬浮窗实例不参与 ——
// 它自己就是发消息的一方，且会被 KeepAlive 之外的 v-if 反复挂载。
onActivated(() => {
  if (!props.floating) ctx.pullNewMessages()
})

onUnmounted(() => {
  _unmounted.value = true
  // 懒加载重试与置底 rAF 都要随卸载取消（F06-09）
  for (const t of _lazyTimers) clearTimeout(t)
  _lazyTimers.clear()
  if (_scrollRaf) { cancelAnimationFrame(_scrollRaf); _scrollRaf = null }
  // 切班会销毁本组件；若流还在跑，必须 abort —— 否则旧流在 finally 里用换发的新 token
  // 执行旧班的提案，把数据写进新班（#39）。abort 后 aiChat 会标 interrupted，提案不执行。
  // 代次校验（classScopeKey）是第二道防线，防 abort 与提案执行之间的窗口。
  if (abortCtrl.value) { try { abortCtrl.value.abort() } catch (_) { /* best-effort: 已结束 */ } }
  // 贴底跟随的观察器必须断开，否则销毁后回调仍持有已卸载的 msgBox 引用
  _stickOn = false
  if (_stickRo) { _stickRo.disconnect(); _stickRo = null }
  if (_stickMo) { _stickMo.disconnect(); _stickMo = null }
  _stickTargets.clear()
  // 卸载时若仍在选区截屏，先把窗口还原，避免主窗口停在铺满整屏的状态
  if (regionShot.value) endRegionSelect()
  document.documentElement.classList.remove('ai-region-capturing')
})
</script>
