<template>
  <!-- 输入区：整体是一块二级毛玻璃（上半无边框输入框，下半工具行） -->
  <div class="mt-0 flex-shrink-0 relative" ref="composerRoot">
    <!-- 提问悬浮窗：AI 通过 ask_user 提问时在输入框上方弹出，选完即关闭（不混入对话流） -->
    <div
      v-if="pendingAsk"
      class="absolute bottom-full left-0 right-0 mb-2 z-20 text-left rounded-lg border border-border shadow-lg p-4 bg-white/55 backdrop-blur-md ai-glass-panel"
    >
      <div class="flex items-center justify-between gap-2 mb-2.5">
        <span class="text-sm font-semibold text-primary">AI 想确认一下</span>
        <button
          @click="$emit('dismiss')"
          class="text-text-muted hover:text-text text-base leading-none cursor-pointer"
          title="关闭"
        >✕</button>
      </div>
      <div v-if="askQuestions.length">
        <!-- 多问题：分页呈现，一页一题，底部「取消 / 下一页」（末页为「完成」），不再全部堆在一页 -->
        <template v-if="askQuestions.length > 1">
          <div class="text-xs text-text-muted mb-1">
            第 {{ askPage + 1 }} / {{ askQuestions.length }} 题<template v-if="askCurrent && askCurrent.multiple">（可多选）</template>
          </div>
          <div v-if="askCurrent" class="text-base text-text mb-3 break-words">
            <span class="text-text-muted mr-1">{{ askPage + 1 }}.</span>{{ askCurrent.question }}
          </div>
          <div v-if="askCurrent && askOptions(askCurrent).length" class="space-y-2">
            <!-- 多选：每行前置复选框，点整行即勾选/取消 -->
            <template v-if="askCurrent.multiple">
              <label
                v-for="(o, oi) in askOptions(askCurrent)"
                :key="'m' + oi"
                :class="[optBase, 'flex items-center gap-2', isPicked(askCurrent, o) ? optOn : optOff]"
              >
                <input type="checkbox" :checked="isPicked(askCurrent, o)" @change="$emit('pick', askPage, o)" />
                <span class="min-w-0">{{ o }}</span>
              </label>
            </template>
            <!-- 单选：点选项即选中 -->
            <template v-else>
              <button
                v-for="(o, oi) in askOptions(askCurrent)"
                :key="'s' + oi"
                @click="$emit('pick', askPage, o)"
                :class="[optBase, isPicked(askCurrent, o) ? optOn : optOff]"
              >{{ o }}</button>
            </template>
            <label :class="[optBase, 'flex items-center gap-1.5', isPicked(askCurrent, OTHER_KEY) ? optOn : optOff]">
              <input
                v-if="askCurrent.multiple"
                type="checkbox"
                :checked="isPicked(askCurrent, OTHER_KEY)"
                @change="$emit('pick', askPage, OTHER_KEY)"
              />
              <span class="shrink-0">{{ OTHER_LABEL }}：</span>
              <input
                :value="askCurrent.other || ''"
                @input="$emit('other', askPage, $event.target.value)"
                @focus="$emit('pick', askPage, OTHER_KEY)"
                @keydown.enter.prevent="onOtherEnter"
                placeholder="请输入"
                class="flex-1 min-w-0 bg-transparent outline-none text-text placeholder:text-text-muted" aria-label="请输入"/>
            </label>
          </div>
          <div v-else class="text-sm text-text-muted">请直接在下方输入你的回答</div>
          <!-- 有选项的单选题：选中即自动跳下一题（末题即提交），无需再点按钮；
               未选择时提供「跳过」按钮；无选项（自由作答）、多选、或已选「其他」需先填内容时，保留按钮行 -->
          <div v-if="askNeedConfirm || askSkipMode" class="flex justify-end gap-2 mt-3">
            <button
              @click="$emit('dismiss')"
              class="text-sm px-3 py-1.5 rounded-sm border border-border bg-surface text-text-muted hover:text-text hover:bg-surface-hover transition-theme cursor-pointer"
            >取消</button>
            <button
              v-if="askSkipMode"
              @click="$emit('skip')"
              class="text-sm px-4 py-1.5 rounded-sm border border-transparent bg-primary text-text-inverse hover:bg-primary-hover transition-theme cursor-pointer"
            >跳过</button>
            <button
              v-else-if="askPage < askQuestions.length - 1"
              @click="$emit('next')"
              :disabled="!askCanAdvance"
              class="text-sm px-4 py-1.5 rounded-sm border border-transparent bg-primary text-text-inverse hover:bg-primary-hover transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-default"
            >下一页</button>
            <button
              v-else
              @click="$emit('submit')"
              :disabled="!askCanSubmit"
              class="text-sm px-4 py-1.5 rounded-sm border border-transparent bg-primary text-text-inverse hover:bg-primary-hover transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-default"
            >完成</button>
          </div>
        </template>

        <!-- 单问题：单选点一下即发；多选或选了「其他」时，填好后点「完成」；单选未选择时可「跳过」 -->
        <div v-else class="space-y-4">
          <div v-for="(q, qi) in askQuestions" :key="qi">
            <div class="text-base text-text mb-3 break-words">
              {{ q.question }}<span v-if="q.multiple" class="ml-1 text-xs text-text-muted">（可多选）</span>
            </div>
            <div v-if="askOptions(q).length" class="space-y-2">
              <!-- 多选：每行前置复选框，点整行即勾选/取消 -->
              <template v-if="q.multiple">
                <label
                  v-for="(o, oi) in askOptions(q)"
                  :key="'m' + oi"
                  :class="[optBase, 'flex items-center gap-2', isPicked(q, o) ? optOn : optOff]"
                >
                  <input type="checkbox" :checked="isPicked(q, o)" @change="$emit('pick', qi, o)" />
                  <span class="min-w-0">{{ o }}</span>
                </label>
              </template>
              <!-- 单选：点选项即选中 -->
              <template v-else>
                <button
                  v-for="(o, oi) in askOptions(q)"
                  :key="'s' + oi"
                  @click="$emit('pick', qi, o)"
                  :class="[optBase, isPicked(q, o) ? optOn : optOff]"
                >{{ o }}</button>
              </template>
              <label :class="[optBase, 'flex items-center gap-1.5', isPicked(q, OTHER_KEY) ? optOn : optOff]">
                <input
                  v-if="q.multiple"
                  type="checkbox"
                  :checked="isPicked(q, OTHER_KEY)"
                  @change="$emit('pick', qi, OTHER_KEY)"
                />
                <span class="shrink-0">{{ OTHER_LABEL }}：</span>
                <input
                  :value="q.other || ''"
                  @input="$emit('other', qi, $event.target.value)"
                  @focus="$emit('pick', qi, OTHER_KEY)"
                  @keydown.enter.prevent="$emit('submit')"
                  placeholder="请输入"
                  class="flex-1 min-w-0 bg-transparent outline-none text-text placeholder:text-text-muted" aria-label="请输入"/>
              </label>
            </div>
            <div v-else class="text-sm text-text-muted">请直接在下方输入你的回答</div>
          </div>
          <div v-if="singleNeedConfirm || singleSkipMode" class="flex justify-end gap-2">
            <button
              @click="$emit('dismiss')"
              class="text-sm px-3 py-1.5 rounded-sm border border-border bg-surface text-text-muted hover:text-text hover:bg-surface-hover transition-theme cursor-pointer"
            >取消</button>
            <button
              v-if="singleSkipMode"
              @click="$emit('skip')"
              class="text-sm px-4 py-1.5 rounded-sm border border-transparent bg-primary text-text-inverse hover:bg-primary-hover transition-theme cursor-pointer"
            >跳过</button>
            <button
              v-else
              @click="$emit('submit')"
              :disabled="!askCanSubmit"
              class="text-sm px-4 py-1.5 rounded-sm border border-transparent bg-primary text-text-inverse hover:bg-primary-hover transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-default"
            >完成</button>
          </div>
        </div>
      </div>
    </div>
    <!-- 写提案悬浮窗：AI 生成写入提案时在输入框上方弹出（与提问同款），确认执行或点 ✕ 关闭 -->
    <div
      v-if="pendingProposal"
      class="proposal-pop absolute bottom-full left-0 right-0 mb-2 z-20 text-left rounded-lg border border-border shadow-lg bg-white/55 backdrop-blur-md ai-glass-panel"
      :class="floating ? 'proposal-pop-float' : 'proposal-pop-page'"
    >
      <div class="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2 flex-shrink-0">
        <span class="text-sm font-semibold text-warning">{{ pendingProposal.label }}</span>
        <button
          @click="$emit('dismiss-proposal')"
          class="text-text-muted hover:text-text text-base leading-none cursor-pointer"
          title="取消"
        >✕</button>
      </div>
      <!-- 内容区独立滚动：行数再多也不会把确认按钮顶出可视区；
           悬浮窗比主页面矮，用单独的更紧限高。 -->
      <div class="proposal-pop-body min-h-0 flex-1 overflow-y-auto app-custom-scroll px-4">
        <div class="text-xs text-text-muted mb-2">{{ frontProposalHint(pendingProposal) }}</div>
        <!-- 量级闸门：完全权限下本会自动执行，改动过大时才退回这张卡。
             不写这句用户会以为权限设置坏了（明明开了完全权限却要确认）。 -->
        <div v-if="pendingProposal.needConfirm" class="text-xs text-danger mb-2">{{ bulkConfirmNote(pendingProposal) }}</div>
        <!-- 待写入数据用同款表格组件展示（新增/修改=待写入值，删除=将被删除的现有记录） -->
        <AiProposalTable :proposal="pendingProposal" />
      </div>
      <div class="flex-shrink-0 px-4 py-3 flex justify-end gap-2 border-t border-border">
        <button
          @click="$emit('dismiss-proposal')"
          :disabled="pendingProposal.executing"
          class="text-sm px-4 py-2 rounded-sm border border-border bg-surface text-text-muted hover:text-text hover:bg-surface-hover transition-theme cursor-pointer disabled:opacity-50 disabled:cursor-default"
        >取消</button>
        <button
          @click="$emit('confirm')"
          :disabled="pendingProposal.executing"
          class="bg-primary hover:bg-primary-hover text-text-inverse text-sm px-4 py-2 rounded-sm transition-theme disabled:opacity-50"
        >{{ pendingProposal.executing ? '执行中…' : '确认执行' }}</button>
      </div>
    </div>
    <!-- 待确认的导出：AI 生成的文件先挂在这里，点「保存…」才出系统保存框。
         与写提案同一位置/皮肤，但走的是前端存文件，不经过提案执行与撤销。
         v-if 里挡掉提案：两者都是 absolute bottom-full，同屏会叠在一起，
         提案优先，等它处理完（pendingProposal 变 null）这张卡再浮上来。 -->
    <div
      v-if="pendingExport && !pendingProposal"
      class="proposal-pop absolute bottom-full left-0 right-0 mb-2 z-20 text-left rounded-lg border border-border shadow-lg bg-white/55 backdrop-blur-md ai-glass-panel"
      :class="floating ? 'proposal-pop-float' : 'proposal-pop-page'"
    >
      <div class="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2 flex-shrink-0">
        <span class="text-sm font-semibold text-warning">{{ pendingExport.count > 1 ? `AI 想保存 ${pendingExport.count} 个文件` : 'AI 想保存一份文件' }}</span>
        <button
          @click="$emit('dismiss-export')"
          class="text-text-muted hover:text-text text-base leading-none cursor-pointer"
          title="取消"
        >✕</button>
      </div>
      <div class="px-4 pb-3">
        <!-- 多文件：列前 4 个名字（再多只报数量），保存时打成一个 zip；
             单文件：文件名 + 格式/行数，和以前一样 -->
        <template v-if="pendingExport.count > 1">
          <div v-for="(it, i) in pendingExport.items.slice(0, 4)" :key="i" class="text-sm text-text break-all">{{ it.name }}</div>
          <div v-if="pendingExport.count > 4" class="text-sm text-text-muted">另有 {{ pendingExport.count - 4 }} 个</div>
          <div class="text-xs text-text-muted mt-1.5">{{ pendingExport.meta }}</div>
        </template>
        <template v-else>
          <div class="text-sm text-text break-all">{{ pendingExport.name }}</div>
          <div class="text-xs text-text-muted mt-1">{{ pendingExport.meta }}</div>
        </template>
      </div>
      <div class="flex-shrink-0 px-4 py-3 flex justify-end gap-2 border-t border-border">
        <button
          @click="$emit('dismiss-export')"
          :disabled="pendingExport.saving"
          class="text-sm px-4 py-2 rounded-sm border border-border bg-surface text-text-muted hover:text-text hover:bg-surface-hover transition-theme cursor-pointer disabled:opacity-50 disabled:cursor-default"
        >取消</button>
        <button
          @click="$emit('save-export')"
          :disabled="pendingExport.saving"
          class="bg-primary hover:bg-primary-hover text-text-inverse text-sm px-4 py-2 rounded-sm transition-theme disabled:opacity-50"
        >{{ pendingExport.saving ? '保存中…' : (pendingExport.count > 1 ? '保存 ZIP…' : '保存…') }}</button>
      </div>
    </div>
    <!-- 技能候选：输入框打「/」时在输入区上方弹出，按技能 md 文件名匹配（点中即启用） -->
    <div
      v-if="skillMenuOpen"
      class="absolute bottom-full left-0 mb-2 z-30 w-72 max-w-[85%] text-left rounded-lg border border-border shadow-lg p-1.5 bg-white/55 backdrop-blur-md ai-glass-panel"
    >
      <div class="px-2 py-1 text-[11px] text-text-muted">
        技能{{ skillQuery ? `：匹配「${skillQuery}」` : '' }}
      </div>
      <!-- 用 div 而非 button：毛玻璃主题会给所有 button 加描边皮肤 -->
      <div
        v-for="(s, i) in skillList"
        :key="s"
        class="w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition-theme cursor-pointer"
        :class="i === skillIdx ? 'bg-surface-hover text-primary' : 'text-text'"
        @mouseenter="skillIdx = i"
        @mousedown.prevent="applySkill(s)"
      >
        <span class="truncate">{{ s }}</span>
      </div>
      <div v-if="!skillList.length" class="px-2 py-2 text-sm text-text-muted">
        {{ (skillOptions || []).length ? '没有匹配的技能' : '暂无技能文件，可在「数据管理」中新增文件' }}
      </div>
    </div>
    <!-- 权限挡位菜单：贴在「权限」按钮正上方（不是整个输入组件上方）。
         挡位用 Teleport 挂到 body：输入组件用的是 .bg-surface，毛玻璃主题给它带 contain:paint，
         面板内部的弹出层会被裁掉，所以必须挪到组件外面再按按钮位置定位。 -->
    <Teleport to="body">
      <Transition name="perm-menu">
        <div
          v-if="permMenuOpen"
          ref="permMenuRef"
          data-ai-float-keep
          class="perm-menu-card w-52 rounded-lg border border-border shadow-lg p-1.5 bg-white/55 backdrop-blur-md ai-glass-panel text-left z-[10005]"
          :style="permMenuStyle"
        >
          <div class="px-2 py-1 text-[11px] text-text-muted">AI 写入权限</div>
          <!-- 选项用 div 而非 button：毛玻璃主题会给所有 button 加描边皮肤 -->
          <div
            v-for="o in PERMISSION_OPTIONS"
            :key="o.value"
            class="w-full flex items-center justify-between gap-2 px-2 py-2 rounded-md text-sm transition-theme cursor-pointer hover:bg-surface-hover"
            :class="o.value === permissionMode ? 'text-primary' : 'text-text'"
            @click="pickPermission(o.value)"
          >
            <span>{{ o.label }}</span>
            <span v-if="o.value === permissionMode">✓</span>
          </div>
        </div>
      </Transition>
    </Teleport>
    <!-- 截屏方式小窗：贴在截图按钮正上方，点一项即按该方式开截。
         不做记忆，所以两项都不带选中态/勾勾 —— 每次弹出来都是让用户当场选。
         与权限菜单同款 Teleport + 按钮定位，原因相同（毛玻璃主题的 contain:paint 会裁掉内部弹出层）。 -->
    <Teleport to="body">
      <Transition name="shot-menu">
        <div
          v-if="shotMenuOpen"
          ref="shotMenuRef"
          data-ai-float-keep
          class="shot-menu-card w-44 rounded-lg border border-border shadow-lg p-1.5 bg-white/55 backdrop-blur-md ai-glass-panel text-left z-[10005]"
          :style="shotMenuStyle"
        >
          <div class="px-2 py-1 text-[11px] text-text-muted">截屏方式</div>
          <!-- 选项用 div 而非 button：毛玻璃主题会给所有 button 加描边皮肤 -->
          <div
            v-for="o in SHOT_OPTIONS"
            :key="o.label"
            class="w-full flex items-center px-2 py-2 rounded-md text-sm text-text transition-theme cursor-pointer hover:bg-surface-hover"
            :title="o.hint"
            @click="pickShotMode(o.hideMain)"
          >
            <span>{{ o.label }}</span>
          </div>
        </div>
      </Transition>
    </Teleport>
    <input
      ref="fileInput"
      type="file"
      multiple
      :accept="AI_ATTACHMENT_ACCEPT"
      class="hidden"
      @change="onFileSelected"
    />
    <!-- 二级毛玻璃容器：直接沿用主题卡片玻璃配方（.bg-surface），
         上半是标准输入框（带边框），下半工具行（左：截屏/附件/权限，右：模型/发送） -->
    <div class="composer-glass bg-surface">
      <!-- 输入框：沿用主题标准的输入框样式（边框 / 毛玻璃底 / 聚焦发光），
           外面再包一层内边距，让它和组件边界、下排按钮左对齐地留出边距。
           relative 是给「量高度用的镜像 textarea」定位的（见 syncInputHeight）。 -->
      <div class="px-2.5 pt-2.5 pb-1 relative">
        <!-- 已启用的技能（md 指令文件）：以小标签展示，可单个移除；随本轮请求注入系统提示 -->
        <div v-if="selectedSkills.length" class="flex flex-wrap gap-1.5 mb-1.5 px-0.5">
          <span v-for="s in selectedSkills" :key="s" class="skill-chip">
            <span class="truncate max-w-40">{{ s }}</span>
            <span class="skill-chip-x" title="移除技能" @click="$emit('remove-skill', s)">✕</span>
          </span>
        </div>
        <!-- 输入区：附件与文字同处一个带边框的输入框内（附件在文字上方、贴框顶），
             不是框外的独立一行。边框/底色/聚焦发光都从主题变量取，与其它输入框同一套观感；
             真正干活的 textarea 只负责输入，皮肤全部让给外层 .composer-field（否则框里套框）。 -->
        <div
          class="composer-field"
          :class="dragActive ? 'is-drop' : ''"
          @dragover="onDragOver"
          @dragleave="onDragLeave"
          @drop="onDrop"
        >
          <!-- 待发送附件：可以多个，缩略图/图标 + 定宽文件名 + 下载 + 删除，按框宽自动换行。
               文件名超长时**从前面截断**（…XXX.docx）：后缀最能说明这是什么文件，得留在可见处。
               删除按 id 定位而不是下标：连续的粘贴是异步读取，按下标删会删错人。 -->
          <div v-if="attachedFiles.length" class="attach-list">
            <div
              v-for="(f, i) in attachedFiles"
              :key="f.id || i"
              class="attach-row"
              title="单击预览 · 输入框为空时按退格键也能删除最后一个"
            >
              <!-- 单击预览：图片进媒体查看器、PDF/文本走内置灯箱、Office 给「下载后查看」提示 -->
              <div
                class="attach-main"
                role="button"
                tabindex="0"
                :aria-label="`预览 ${f.name || '附件'}`"
                @click="openAttachPreview(f)"
                @keydown.enter.prevent="openAttachPreview(f)"
              >
                <img
                  v-if="f.isImage"
                  :src="f.dataUrl"
                  :alt="f.name || '附件图片'"
                  class="attach-thumb"
                />
                <span v-else class="attach-thumb attach-thumb-icon">
                  <IconGlyph name="note" :size="15" tint="current" />
                </span>
                <span class="attach-name" :title="attachTitle(f)">
                  <span class="attach-name-text">{{ f.name }}</span>
                </span>
              </div>
              <button type="button" class="attach-act" title="另存附件" @click="downloadAttach(f)">下载</button>
              <button type="button" class="attach-act attach-act--danger" title="移除附件" @click="$emit('remove-attachment', f.id)">删除</button>
            </div>
          </div>
          <!-- 等待发送队列：AI 回复期间输入的下一句话，回复结束后自动依次发出 -->
          <div v-if="queued.length" class="mb-1.5 space-y-1 px-2.5">
            <div
              v-for="q in queued"
              :key="q.id"
              class="flex items-center gap-1.5 rounded-sm border border-border bg-black/5 px-2 py-1 text-xs text-text-secondary"
            >
              <span class="text-text-muted/70 flex-shrink-0">等待发送</span>
              <span class="min-w-0 flex-1 truncate">{{ q.text || queuedLabel(q) }}</span>
              <!-- ↑ 插队：提到队首，当前回复（含工具调用）结束后先发这条；复用 ✕ 的小图标样式 -->
              <span class="skill-chip-x inline-flex items-center" title="立即发给 AI 纠正" @click="$emit('promote-queued', q.id)">
                <IconGlyph name="arrowUp" :size="12" tint="current" />
              </span>
              <span class="skill-chip-x" title="从队列移除" @click="$emit('remove-queued', q.id)">✕</span>
            </div>
          </div>
          <textarea
            ref="textareaRef"
            v-model="inputModel"
            :placeholder="busy ? 'AI 正在回复，可继续输入下一句并排队发送…' : '输入问题，回车发送（Shift+Enter 换行）；打「/」选择技能'"
            rows="1"
            class="composer-input anim-height w-full resize-none text-sm text-text placeholder:text-text-muted px-2.5 py-1.5"
            @input="onComposerInput"
            @keydown="onComposerKeydown"
            @blur="skillMenuOpen = false"
            @paste="onPaste" :aria-label="busy ? 'AI 正在回复，可继续输入下一句并排队发送…' : '输入问题，回车发送（Shift+Enter 换行）；打「/」选择技能'"/>
        </div>
        <!-- 附件预览：图片交给相册那套媒体查看器（缩放/旋转都有）；PDF 用 Chromium 原生
             iframe 阅读器（不引 pdf.js）；文本类直接看文本。Office 二进制在应用里渲染不了，
             给「下载后查看」的提示条 —— 与收据预览同一套三档口径。 -->
        <Teleport to="body">
          <Transition name="preview">
            <div
              v-if="previewKind"
              class="fixed inset-0 z-[10006] flex flex-col bg-black/80"
              role="dialog"
              aria-modal="true"
              :aria-label="`附件预览：${previewFile && previewFile.name ? previewFile.name : ''}`"
              @click.self="closePreview"
            >
              <div class="flex items-center gap-3 px-4 py-3 text-sm text-white/90">
                <span class="min-w-0 truncate">{{ previewFile && previewFile.name }}</span>
                <button
                  type="button"
                  class="ml-auto flex-shrink-0 rounded-full bg-white/15 px-3 py-1 text-sm text-white hover:bg-white/25 cursor-pointer"
                  @click="closePreview"
                >关闭</button>
              </div>
              <div class="flex-1 min-h-0 px-4 pb-4 flex items-stretch justify-center">
                <iframe
                  v-if="previewKind === 'pdf'"
                  :src="previewUrl"
                  :title="`PDF 预览：${previewFile && previewFile.name ? previewFile.name : ''}`"
                  class="w-full h-full rounded-lg bg-white"
                ></iframe>
                <pre
                  v-else
                  class="app-custom-scroll w-full max-w-4xl overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface p-4 text-xs leading-6 text-text"
                >{{ previewText }}</pre>
              </div>
            </div>
          </Transition>
        </Teleport>
        <!-- 图片：相册同款媒体查看器（懒加载，只有真要预览时才拉这个 chunk） -->
        <PreviewMedia
          v-if="mediaViewerMounted"
          :visible="mediaOpen"
          :items="mediaItems"
          :index="mediaIndex"
          @update:visible="mediaOpen = false"
        />
      </div>
      <div class="flex items-center gap-1.5 px-2.5 pb-2.5 pt-1">
        <button
          v-if="!busy"
          ref="shotBtn"
          class="dlg-close"
          @click="toggleShotMenu"
          :disabled="capturing"
          title="截屏并作为图片发给 AI"
        ><IconGlyph :name="capturing ? 'loading' : 'camera'" :size="15" tint="current" /></button>
        <button
          v-if="!busy"
          class="dlg-close"
          @click="openFilePicker"
          title="上传图片/PDF/Word/PPT/Excel/文本（支持粘贴图片/文件）"
        ><IconGlyph name="paperclip" :size="15" tint="current" /></button>
        <button
          ref="permBtn"
          class="comp-perm"
          :class="permissionMode === aiPermissionFull ? 'is-full' : ''"
          :title="permissionMode === aiPermissionFull ? '当前：完全权限（AI 改数据不再逐次征求同意）' : '当前：全部审批（AI 每次改数据都要你确认）'"
          @click="togglePermMenu"
        >
          <IconGlyph name="shieldAlert" tint="current" glyph v-if="permissionMode === aiPermissionFull" :size="13" :stroke-width="1.8" />
          <IconGlyph name="shieldCheck" tint="current" glyph v-else :size="13" :stroke-width="1.8" />
          <span>{{ permissionMode === aiPermissionFull ? '完全权限' : '全部审批' }}</span>
        </button>
        <!-- 联网搜索开关：仅 DeepSeek 模式可用；其余模式下置灰禁用，避免隐藏造成入口不可发现 -->
        <button
          class="comp-perm comp-search"
          :class="searchAvailable && webSearch ? 'is-on' : ''"
          :disabled="!searchAvailable"
          :title="searchAvailable
            ? (webSearch ? '当前：已开启联网搜索（AI 可查最新网页信息）' : '当前：已关闭联网搜索（仅用已有知识回答）')
            : '联网搜索仅支持 DeepSeek 模型'"
          @click="searchAvailable && $emit('toggle-search')"
        >
          <IconGlyph name="globe" tint="current" glyph :size="13" :stroke-width="1.8" />
          <span>联网</span>
        </button>

        <div class="ml-auto flex items-center gap-1.5">
          <AppSelect
            aria-label="选择模型"
            v-if="modelOptions.length"
            :model-value="modelId"
            :options="modelOptions"
            :disabled="busy"
            compact
            class="!w-36 !text-xs"
            title="切换当前模型"
            @update:model-value="$emit('update:modelId', $event)"
          />
          <!-- 上下文占比环：紧挨发送按钮——「本轮还能装多少」和「发不发」是同一个决策。
               已用为 0（新会话/还没跑过）时不出现，避免一枚空环占位。 -->
          <AiContextRing
            v-if="contextWindow > 0 && contextUsed > 0"
            :used="contextUsed"
            :total="contextWindow"
            :compress-at="contextCompressAt"
            :declared="contextDeclared"
            :model-label="contextModelLabel"
            :floating="floating"
          />
          <!-- AI 回复中：输入框有内容 → 主按钮变「发送」（排队），空 → 仍是「中断」。
               排队后输入框清空，按钮自动变回「中断」，随时能停下当前回复。 -->
          <button
            v-if="busy && !input.trim() && !attachedFiles.length"
            class="comp-perm"
            @click="$emit('interrupt')"
            title="停止本次回复（已生成的内容会保留）"
          ><span class="stop-mark"></span>中断</button>
          <button
            v-else
            class="comp-send"
            :disabled="!input.trim() && !attachedFiles.length"
            :title="busy ? 'AI 正在回复，点击把这句排进等待队列，回复结束后自动发送' : '发送'"
            @click="$emit('send')"
          >发送</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 写入提案浮层：自适应高度 + 到上限后内部滚动，标题栏和确认按钮始终可见。
   主页面上限接近视口；悬浮窗本身只有 ~520px 高，收到 16rem，
   否则弹层会从浮窗顶部溢出被裁掉。 */
.proposal-pop {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
/* 主窗口提案：高度自适应内容，上限接近可用视口；一行表格也不会被拉高。 */
.proposal-pop-page { max-height: min(calc(100vh - 20rem), 30rem); }
.proposal-pop-float { max-height: 16rem; }
.proposal-pop-body {
  overscroll-behavior: contain;
}

/* 「中断」按钮与「已中断」标记共用的小方块停止图标 */
.stop-mark {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: var(--radius-xs);
  background: currentColor;
  flex-shrink: 0;
}

/* 输入组件整体：普通二级毛玻璃——直接沿用主题的 .bg-surface 卡片玻璃配方
   （底色 / 模糊 / 边框 / 顶部高光都跟主题走，不再额外叠 30% 白，避免和外层聊天卡片不是一套颜色），
   只把圆角和阴影收成输入框的尺度。 */
.bg-surface.composer-glass {
  border-radius: var(--radius-control) !important;
  box-shadow: none !important;
}

/* 工具行按钮：毛玻璃主题会给所有 button 硬编码 1px 描边 + 12px 圆角 + 荧光描边环，
   这里统一压掉，做成无边框的方形/胶囊毛玻璃块（与 .dlg-close 同款配方）。 */
.comp-perm,
.comp-send {
  border: none !important;
  box-shadow: none !important;
  border-radius: var(--radius-control) !important;
}
.comp-perm::before,
.comp-send::before {
  display: none !important;
  content: none !important;
}
.comp-perm {
  height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 9px;
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.comp-perm:hover {
  background: color-mix(in srgb, var(--color-text) 14%, transparent);
  color: var(--color-text);
}
/* 完全权限：用警示色标识当前处于高风险挡位 */
.comp-perm.is-full {
  background: color-mix(in srgb, var(--color-warning, #f59e0b) 16%, transparent);
  color: var(--color-warning, #f59e0b);
}
.comp-perm.is-full:hover {
  background: color-mix(in srgb, var(--color-warning, #f59e0b) 26%, transparent);
}
/* 联网搜索开启：用主题色标识已开启状态 */
.comp-search.is-on {
  background: color-mix(in srgb, var(--color-primary) 16%, transparent);
  color: var(--color-primary-ink, var(--color-primary));
}
.comp-search.is-on:hover {
  background: color-mix(in srgb, var(--color-primary) 26%, transparent);
}
/* 非 DeepSeek 模式：置灰禁用（不隐藏），hover 不变化，明确不可点 */
.comp-search:disabled {
  opacity: 0.4;
  cursor: default;
}
.comp-search:disabled:hover {
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  color: var(--color-text-secondary);
}
.comp-send {
  height: 28px;
  padding: 0 14px;
  background: var(--color-primary);
  color: var(--color-text-inverse);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s;
}
.comp-send:hover:not(:disabled) { background: var(--color-primary-hover, var(--color-primary)); }
.comp-send:disabled { opacity: 0.4; cursor: default; }

/* ===== 权限挡位菜单：淡入 + 从按钮上方轻微放大 =====
   定位用 inline transform: translateY(-100%)，这里用独立的 scale 属性做动画，
   两者叠加不冲突（scale/transform 是 CSS 的独立变换属性）。 */
.perm-menu-card { transform-origin: bottom center; }
.perm-menu-enter-active { transition: opacity 0.14s ease, scale 0.14s cubic-bezier(0.16, 1, 0.3, 1); }
.perm-menu-leave-active { transition: opacity 0.1s ease, scale 0.1s ease-in; }
.perm-menu-enter-from, .perm-menu-leave-to { opacity: 0; scale: 0.96; }

/* ===== 截屏方式小窗：与权限菜单同款淡入 + 从按钮上方轻微放大 ===== */
.shot-menu-card { transform-origin: bottom center; }
.shot-menu-enter-active { transition: opacity 0.14s ease, scale 0.14s cubic-bezier(0.16, 1, 0.3, 1); }
.shot-menu-leave-active { transition: opacity 0.1s ease, scale 0.1s ease-in; }
.shot-menu-enter-from, .shot-menu-leave-to { opacity: 0; scale: 0.96; }

/* ===== 输入框外壳：附件与文字共享这一个边框 =====
   边框/底色/聚焦发光全部走主题变量，与全站输入框同一套观感。
   之所以要这层壳：附件块必须“长在框里”，而 <textarea> 里插不了 DOM。
   内层 textarea 的皮肤剥离见文件末尾的非 scoped 样式块（要压过主题的 !important）。 */
.composer-field {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--color-surface) 66%, transparent);
  transition: border-color 0.2s, box-shadow 0.2s, background-color 0.2s;
}
.composer-field:focus-within {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-primary) 26%, transparent);
}
/* 拖着文件停在框上：给一条明显的虚线环，告诉用户「松手就挂上」 */
.composer-field.is-drop {
  border-color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
  outline: 2px dashed color-mix(in srgb, var(--color-primary) 55%, transparent);
  outline-offset: -4px;
}
/* 内层 textarea 只负责输入，皮肤交给外层壳体（否则出现「框里套框」+ 两层聚焦发光）。
   注意：真正的剥离规则放在文件末尾的非 scoped <style> 里 —— 写在这里 Vue 只会给最后一个
   选择器加 data-v，特异性压不过主题那批带 !important 的 textarea 规则（实测边框还在）。 */

/* ===== 输入框自动长高（1→4 行，超出内部滚动）=====
   高度由脚本写成具体像素，过渡由公共 .anim-height 提供。
   默认允许滚动（超过 4 行时才有滑块）；高度正在变的那 200ms 关掉滚动条，
   否则内容先到位、盒子还没长完，会闪一下滑块。 */
.composer-field .composer-input {
  overflow-y: auto;
  min-height: 0;
}
.composer-field .composer-input.is-resizing { overflow-y: hidden; }

/* ===== 待发送附件（在输入框内部、紧贴框顶）：多个时按可用宽度换行 ===== */
.attach-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 6px 0;
}
.attach-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: fit-content;
  max-width: 100%;
  padding: 3px 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
}
.attach-thumb {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: var(--radius-xs);
  background: var(--color-surface);
}
.attach-thumb-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
}
/* 文件名固定长度，超长时从**前面**截断（保留后缀，一眼看出是什么文件）。
   做法：容器 direction:rtl 让溢出发生在左侧、省略号落在开头；内层再强制 LTR，
   否则文件名里的中文/数字会被倒序排。 */
.attach-name {
  width: 9.5rem;
  min-width: 0;
  /* 允许被压缩：窄面板（悬浮窗）里一行放不下时，缩的是文件名而不是让整行溢出 */
  flex-shrink: 1;
  direction: rtl;
  text-align: left;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text);
}
.attach-name-text {
  direction: ltr;
  unicode-bidi: bidi-override;
}
/* 单击预览区（缩略图 + 文件名），右侧是两个动作按钮 */
.attach-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  cursor: pointer;
}
.attach-act {
  flex-shrink: 0;
  padding: 1px 3px;
  border: none !important;
  background: transparent !important;
  font-size: 11px;
  line-height: 1.4;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: color 0.15s;
}
.attach-act:hover { color: var(--color-primary); }
.attach-act--danger:hover { color: var(--color-danger, #ef4444); }

/* 已启用技能的小标签（毛玻璃胶囊）：主题色淡底 + 主题色文字，尾部 ✕ 可移除 */.skill-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  padding: 2px 4px 2px 8px;
  border-radius: var(--radius-control);
  border: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
  color: var(--color-primary-ink, var(--color-primary));
  font-size: 12px;
  line-height: 1.5;
}
.skill-chip-x {
  cursor: pointer;
  padding: 1px 3px;
  border-radius: var(--radius-xs);
  font-size: 10px;
  line-height: 1;
  opacity: 0.65;
}
.skill-chip-x:hover { opacity: 1; }
</style>

<script setup vapor>
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch, defineAsyncComponent } from 'vue'
import { useDisposables } from '../../../utils/disposables.js'
import AiProposalTable from '../../tables/AiProposalTable.vue'
import AiContextRing from '../AiContextRing.vue'
import AppSelect from '../../base/AppSelect.vue'
import { useNotification } from '../../../composables/useNotification.js'
import { readFile, readAsDataURL, shrinkImage } from '../../../composables/ai/aiFiles.js'
import { AI_ATTACHMENT_ACCEPT, isSupportedAiAttachment } from '../../../utils/aiFileTypes.js'
import { frontProposalHint } from '../../../composables/ai/aiMessages.js'
import { bulkConfirmNote } from '../../../composables/ai/aiProposalScale.js'
import { ASK_OTHER_KEY, ASK_OTHER_LABEL, AI_PERMISSION_FULL } from '../../../composables/ai/aiConstants.js'
import { _slashToken } from './AiComposer.skill.js'
import { isPicked, _isSingleUnpicked } from './AiComposer.ask.js'
import { composerMaxHeight, fitComposerHeight } from '../../../utils/composerHeight.js'
import { saveBlobWithDialog } from '../../../utils/saveFile.js'
import IconGlyph from '../../../components/base/IconGlyph.vue'

defineOptions({ name: 'AiComposer' })
const props = defineProps({
  input: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  capturing: { type: Boolean, default: false },
  // 待发送附件（可多个）：[{ id, name, isImage, dataUrl, textContent, sizeLabel, sourceFile }]
  attachedFiles: { type: Array, default: () => [] },
  pendingAsk: { type: Object, default: null },
  askCurrent: { type: Object, default: null },
  askPage: { type: Number, default: 0 },
  askCanSubmit: { type: Boolean, default: false },
  askCanAdvance: { type: Boolean, default: false },
  pendingProposal: { type: Object, default: null },
  // 待确认的导出（AI 生成的文件还没落盘）：{ kind, name, meta, spec }
  pendingExport: { type: Object, default: null },
  // 悬浮窗模式：提案浮层限高更紧，避免超出浮窗被裁掉
  floating: { type: Boolean, default: false },
  // 写入权限挡位（由父侧持久化）：'approve' 全部审批 / 'full' 完全权限
  permissionMode: { type: String, default: 'approve' },
  // 联网搜索开关：当前是否开启（父侧持久化）；searchAvailable 表示当前模式是否支持（仅 DeepSeek）
  webSearch: { type: Boolean, default: true },
  searchAvailable: { type: Boolean, default: false },
  // 模型快捷切换：当前模型 id 与可选项（父侧 aiConversations 的 modelOptions）
  modelId: { type: [Number, String], default: null },
  modelOptions: { type: Array, default: () => [] },
  // 可用技能名列表（来自「数据管理」页维护的 md 指令文件）
  skillOptions: { type: Array, default: () => [] },
  // 本轮已启用的技能名（打「/」选中后加入，展示为可移除的小标签）
  selectedSkills: { type: Array, default: () => [] },
  // AI 回复期间排队的下一句话：[{ id, text }]，显示在输入框上方，回复结束后自动依次发送
  queued: { type: Array, default: () => [] },
  // 上下文用量：已用（上游 usage 真值）/ 估算窗口 / 估算压缩点。窗口为 0 时不显示环。
  contextUsed: { type: Number, default: 0 },
  contextWindow: { type: Number, default: 0 },
  contextCompressAt: { type: Number, default: 0 },
  // 服务商声明值（0 = 没采到 → 环上标「估算」）
  contextDeclared: { type: Number, default: 0 },
  contextModelLabel: { type: String, default: '' },
})
const emit = defineEmits([
  'update:input', 'send', 'interrupt', 'screenshot', 'attach',
  'pick', 'other', 'next', 'submit', 'skip', 'dismiss', 'confirm', 'dismiss-proposal',
  'save-export', 'dismiss-export',
  'pick-permission', 'update:modelId', 'select-skill', 'remove-skill', 'toggle-search',
  'remove-queued', 'promote-queued', 'remove-attachment',
])

// 模板 ref（与模板 ref="xxx" 同名自动绑定）
const composerRoot = ref(null)
const permMenuRef = ref(null)
const fileInput = ref(null)
const textareaRef = ref(null)
const permBtn = ref(null)
const shotBtn = ref(null)
const shotMenuRef = ref(null)

const OTHER_KEY = ASK_OTHER_KEY
const OTHER_LABEL = ASK_OTHER_LABEL
const aiPermissionFull = AI_PERMISSION_FULL
const permMenuOpen = ref(false)
const permBtnRect = ref(null) // 「权限」按钮的视口位置（菜单按它定位，贴在按钮正上方）
// 截屏方式小窗：点截图按钮先弹它，选「隐藏/不隐藏主窗口」后立即开截
const shotMenuOpen = ref(false)
const shotBtnRect = ref(null) // 「截屏」按钮的视口位置（小窗按它定位）
// 技能候选菜单：输入框打「/」时展开，按「/」后的关键词过滤技能名
const skillMenuOpen = ref(false)
const skillQuery = ref('')
const skillIdx = ref(0)
// 权限挡位菜单项（默认挡位在前）
const PERMISSION_OPTIONS = [
  { value: 'approve', label: '全部审批' },
  { value: AI_PERMISSION_FULL, label: '完全权限' },
]
// 截屏方式选项：hideMain=true 截图里不含本应用界面，false 则带上（说明收进 title，不占行）。
// 不记忆上次选择，所以这两项没有「当前选中」概念，小窗里不画勾也不上主色。
const SHOT_OPTIONS = [
  { hideMain: true, label: '隐藏主窗口', hint: '截屏里不含本应用界面' },
  { hideMain: false, label: '不隐藏主窗口', hint: '截屏会带上本应用界面' },
]

// 点击输入区以外的任意位置关闭浮窗用的文档级监听：登记进 disposables，卸载自动摘
const d = useDisposables()
// 组件根 DOM（contains 判定用）：走 composerRoot 模板 ref，不再经实例代理

// ===== 输入框自动长高：1 行起步 → 最多 4 行 → 再多内部滚动 =====
// 高度由脚本按内容算成具体像素（公式在 utils/composerHeight.js），
// 过渡交给公共 .anim-height（与 .anim-collapse 同一时长/曲线）。
// 量高度用的镜像 textarea：与真实输入框同宽同字体，只用来量「这段内容需要多高」。
// ★ 为什么不直接把真输入框设 height:auto 再读 scrollHeight：那样过渡的起点也变成内容高度，
//   1 行→2 行时起止值相同，动画根本不发生；而且把高度压到 0 量会把 scrollTop 打回顶部
//   （超过 4 行时每按一个键视口就跳回开头）。镜像不碰真实元素，两个毛病都没有。
let inputMirror = null
let inputResizeTimer = 0
// 镜像要跟随的排版属性（宽度单独按 offsetWidth 给）
const MIRROR_PROPS = [
  'fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'letterSpacing', 'lineHeight', 'textIndent',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing',
]
// 文件大小的显示口径（粘贴/截屏的图片没有走 readFile，得自己算）
function fmtSize(bytes) {
  const n = Number(bytes) || 0
  if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB'
  if (n > 1024) return (n / 1024).toFixed(0) + ' KB'
  return n + ' B'
}
// 只带附件、没有正文的排队消息：显示附件个数，否则那一行是空的
function queuedLabel(q) {
  const n = q && Array.isArray(q.files) ? q.files.length : 0
  return n ? `（${n} 个附件）` : ''
}
// 附件行的悬浮提示：文件名可能被截断，补上大小
function attachTitle(f) {
  if (!f) return ''
  return f.sizeLabel ? `${f.name}（${f.sizeLabel}）` : (f.name || '')
}

// ===== 附件预览 / 下载（与收据同一套三档口径）=====
// · 图片：相册的媒体查看器（缩放、旋转都有）
// · PDF：Chromium 原生 iframe 阅读器；文本类：内置灯箱直接看文本
// · Office（docx/xlsx/pptx）：应用里渲染不了 → 提示条「无法预览，请下载后查看」
const PreviewMedia = defineAsyncComponent(() => import('../../base/MediaViewer.vue'))
const mediaOpen = ref(false)
// 懒加载保活：首次预览才挂载（chunk 仍按需拉），之后一直挂着，关闭只降 visible ——
// 查看器的 <Transition name="preview"> 才播得出离场动画；跟着 visible 用 v-if 会把它掐掉。
const mediaViewerMounted = ref(false)
watch(mediaOpen, (v) => { if (v) mediaViewerMounted.value = true })
const mediaIndex = ref(0)
// 媒体查看器一次拿到全部图片：点第三张时左右翻页才有上下文，而不是只看单张
const mediaItems = computed(() => props.attachedFiles
  .filter((f) => f && f.isImage && f.dataUrl)
  .map((f) => ({ id: f.id, src: f.dataUrl, name: f.name || '附件图片', isVideo: false })))
// '' | 'pdf' | 'text'
const previewKind = ref('')
const previewUrl = ref('')
// 当前正在预览的那一个（多附件下不能再读「唯一那一个」）
const previewFile = ref(null)
const previewText = computed(() => (previewFile.value && previewFile.value.textContent) || '')
const OFFICE_EXTS = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'wps', 'et', 'dps']

function attachKind(f) {
  if (!f) return ''
  if (f.isImage) return 'image'
  const ext = String(f.name || '').split('.').pop().toLowerCase()
  if (ext === 'pdf') return 'pdf'
  if (OFFICE_EXTS.includes(ext)) return 'office'
  // 其余按文本处理（前端能读到文本才预览，读不到会走下面的提示）
  return 'text'
}
function notifyNoPreview() {
  useNotification().warning('无法预览，请下载后查看')
}
function openAttachPreview(f) {
  if (!f) return
  const kind = attachKind(f)
  if (kind === 'image') {
    // 按 id 定位，不能按 dataUrl 或下标：多张同名图片时两者都可能指错
    const at = mediaItems.value.findIndex((x) => x.id === f.id)
    mediaIndex.value = at >= 0 ? at : 0
    mediaOpen.value = true
    return
  }
  if (kind === 'office') { notifyNoPreview(); return }
  if (kind === 'pdf') {
    if (!f.sourceFile) { notifyNoPreview(); return }
    closePreview()
    previewFile.value = f
    previewUrl.value = URL.createObjectURL(f.sourceFile)
    previewKind.value = 'pdf'
    return
  }
  if (!f.textContent) { notifyNoPreview(); return }
  previewFile.value = f
  previewKind.value = 'text'
}
function closePreview() {
  previewKind.value = ''
  previewFile.value = null
  if (previewUrl.value) {
    try { URL.revokeObjectURL(previewUrl.value) } catch (_) { /* best-effort: 已释放过 */ }
    previewUrl.value = ''
  }
}
async function downloadAttach(f) {
  if (!f) return
  const { success, error } = useNotification()
  // 优先存原件；只有 dataURL（截屏/粘贴图片）时退回用 dataURL 还原
  const blob = f.sourceFile || (f.dataUrl ? dataUrlToBlob(f.dataUrl) : null)
  if (!blob) { error('没有可保存的文件内容'); return }
  try {
    const saved = await saveBlobWithDialog(f.name || '附件', blob)
    if (saved) success('已保存')
  } catch (e) {
    error((e && e.message) || '保存失败')
  }
}
// dataURL → Blob（粘贴/截屏的图片没有原始 File）
function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,/.exec(String(dataUrl || ''))
  if (!m) return null
  const mime = m[1] || 'application/octet-stream'
  const body = String(dataUrl).slice(m[0].length)
  try {
    if (m[2]) {
      const bin = atob(body)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return new Blob([bytes], { type: mime })
    }
    return new Blob([decodeURIComponent(body)], { type: mime })
  } catch (_) {
    return null
  }
}

function ensureInputMirror(el) {
  if (inputMirror && inputMirror.isConnected) return inputMirror
  const m = document.createElement('textarea')
  // ★ 样式必须写成内联：<style scoped> 只作用于模板里的元素（靠 data-v 属性选择器），
  //   JS 创建再 append 的节点拿不到那层作用域，写在外面的 .composer-mirror 规则不生效
  //   —— 漏掉就会在界面上多出一个「第二个输入框」。
  m.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;min-height:0;padding:0;border:0;'
    + 'margin:0;overflow:hidden;visibility:hidden;pointer-events:none;z-index:-1;resize:none;'
  m.setAttribute('aria-hidden', 'true')
  m.tabIndex = -1
  m.readOnly = true
  el.parentElement.appendChild(m)
  inputMirror = m
  return m
}

// 按内容高度写回输入框高度：4 行以内长高，超出固定为 4 行并允许内部滚动
function syncInputHeight() {
  const el = textareaRef.value
  if (!el || !el.parentElement) return
  const cs = getComputedStyle(el)
  const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5
  const padV = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
  const borderV = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)
  const maxH = composerMaxHeight({ lineHeight: lineH, paddingV: padV, borderV })

  const m = ensureInputMirror(el)
  m.style.width = `${el.offsetWidth}px`
  for (const k of MIRROR_PROPS) m.style[k] = cs[k]
  // 空内容给一个空格：镜像高度至少一行，避免第一帧算出 0
  m.value = el.value || ' '
  // 镜像高度是 0，scrollHeight 就是内容+内边距；补上边框才是 border-box 的目标高度
  const fit = fitComposerHeight(m.scrollHeight + borderV, maxH)

  // 高度真的变了才临时关掉滚动条：长高过程中内容先到位、盒子还没长完，会闪一下滑块
  if (Math.abs(el.offsetHeight - fit.height) > 0.5) {
    el.classList.add('is-resizing')
    clearTimeout(inputResizeTimer)
    inputResizeTimer = setTimeout(() => el.classList.remove('is-resizing'), 200)
  }
  el.style.height = `${fit.height}px`
}



// v-model:input 的本组件内部双向绑定壳（父为唯一数据源）
const inputModel = computed({
  get: () => props.input,
  set: (v) => emit('update:input', v),
})
// 选项行样式：单选/多选、分页/单题两条分支共用同一套类名
const optBase = computed(() => 'w-full text-left text-sm px-3 py-2 rounded-sm border bg-surface text-text transition-theme cursor-pointer')
const optOn = computed(() => 'border-primary text-primary')
const optOff = computed(() => 'border-border hover:border-primary hover:text-primary')
// ask_user 结构兜底：缺 questions 时按「没有题目」渲染，模板里不再直接读 pendingAsk.questions.length
const askQuestions = computed(() => {
  const a = props.pendingAsk
  return a && Array.isArray(a.questions) ? a.questions : []
})
// 分页分支需显式点「下一页 / 完成」的情况：无选项（自由作答）、多选、或已选「其他」需先填内容
const askNeedConfirm = computed(() => {
  const q = props.askCurrent
  return !!q && (!askOptions(q).length || !!q.multiple || isPicked(q, ASK_OTHER_KEY))
})
// 单题分支：多选或已选「其他」时需要「完成」按钮
const singleNeedConfirm = computed(() => askQuestions.value.some((q) => !!q.multiple || isPicked(q, ASK_OTHER_KEY)))
// 分页分支当前题：单选、有选项且尚未选择 → 显示「跳过」
const askSkipMode = computed(() => {
  const q = props.askCurrent
  return _isSingleUnpicked(q)
})
// 单题分支：该题单选、有选项且尚未选择 → 显示「跳过」
const singleSkipMode = computed(() => {
  const qs = askQuestions.value
  return qs.length === 1 && _isSingleUnpicked(qs[0])
})
// 小菜单定位（权限挡位、截屏方式共用）：fixed 坐标由按钮 rect 推出，底边贴在按钮上方 6px 处。
// 浮窗模式下菜单 teleport 到 body，必须盖过 z-[20001] 的 AI 浮窗面板，否则被面板挡住看不到。
function popMenuStyle(rect) {
  if (!rect) return { display: 'none' }
  return {
    position: 'fixed', left: `${rect.left}px`, top: `${rect.top - 6}px`, transform: 'translateY(-100%)',
    zIndex: props.floating ? 20100 : 10005,
  }
}
const permMenuStyle = computed(() => popMenuStyle(permBtnRect.value))
// 技能候选：排除已选，按「/」后的关键词做大小写不敏感的子串匹配
const skillList = computed(() => {
  const q = (skillQuery.value || '').toLowerCase()
  const sel = props.selectedSkills || []
  return (props.skillOptions || [])
    .filter((s) => s && !sel.includes(s))
    .filter((s) => (q ? String(s).toLowerCase().includes(q) : true))
    .slice(0, 50)
})

onMounted(() => {
  // 点击输入区以外的任意位置关闭浮窗：提问浮窗（ask）、技能候选、权限挡位菜单。
  // 权限菜单被 Teleport 到 body，并不在组件根节点里，所以必须用 permMenuRef 单独判断：
  // 既要在点击菜单内部时放行（否则 mousedown 先把菜单关掉，随后的 click 落不到选项上），
  // 也要排除「权限」按钮本身（它自己用 @click 开合，否则会先关再开、点了没反应）。
  const _onDocMouseDown = (e) => {
    const t = e.target
    const root = composerRoot.value
    const inRoot = !!(root && root.contains(t))
    const menu = permMenuRef.value
    const inMenu = !!(menu && menu.contains(t))
    const btn = permBtn.value
    const inBtn = !!(btn && btn.contains(t))
    if (permMenuOpen.value && !inMenu && !inBtn) permMenuOpen.value = false
    // 截屏方式小窗同样被 teleport 到 body：菜单内点击要放行，按钮自己负责开合
    const shotMenu = shotMenuRef.value
    const inShotMenu = !!(shotMenu && shotMenu.contains(t))
    const shotButton = shotBtn.value
    const inShotBtn = !!(shotButton && shotButton.contains(t))
    if (shotMenuOpen.value && !inShotMenu && !inShotBtn) shotMenuOpen.value = false
    if (skillMenuOpen.value && !inRoot) skillMenuOpen.value = false
    if (!props.pendingAsk) return
    if (inRoot || inMenu || inShotMenu) return
    emit('dismiss')
  }
  // Esc 也收起权限菜单 / 截屏方式小窗（焦点通常停在输入框里，此时也要能关）；预览打开时先关预览
  const _onDocKeyDown = (e) => {
    if (e.key !== 'Escape') return
    if (previewKind.value) { closePreview(); return }
    if (permMenuOpen.value) permMenuOpen.value = false
    if (shotMenuOpen.value) shotMenuOpen.value = false
  }
  d.listen(document, 'mousedown', _onDocMouseDown, true)
  d.listen(document, 'keydown', _onDocKeyDown, true)
  // 清掉「高度变化中」的兜底定时器
  d.add(() => { if (inputResizeTimer) clearTimeout(inputResizeTimer); inputResizeTimer = 0 })
  // 首屏先按内容量一次（回退/切换会话会把已成稿的文字塞回输入框）
  nextTick(syncInputHeight)
  // 窗口变宽变窄 → 折行变化 → 需要重算高度。观察外层宽度，不观察输入框本身（它的高度由我们改，
  // 自观察会自己触发自己）。
  const box = textareaRef.value && textareaRef.value.parentElement
  if (box && typeof ResizeObserver === 'function') {
    let lastW = box.clientWidth
    const ro = new ResizeObserver(() => {
      const w = box.clientWidth
      if (w === lastW) return
      lastW = w
      syncInputHeight()
    })
    ro.observe(box)
    d.add(() => ro.disconnect())
  }
})
// 发送后父侧会清空 input、回退会把原提问写回来：都要重新量高度
watch(() => props.input, () => nextTick(syncInputHeight))

// 待确认提案的说明文案（顶层 import 直接供模板调用）
// 纯逻辑函数抽在同目录 ./AiComposer.skill.js 与 ./AiComposer.ask.js（原样搬运，命名与逻辑不变）

// 开合权限挡位菜单：打开时按「权限」按钮的位置定位，保证菜单贴在按钮正上方
function togglePermMenu() {
  if (permMenuOpen.value) { permMenuOpen.value = false; return }
  const r = permBtn.value && permBtn.value.getBoundingClientRect()
  if (!r || !r.width) return
  permBtnRect.value = { left: r.left, top: r.top }
  permMenuOpen.value = true
}
// 选中某个权限挡位：收起菜单并交给父侧处理（切到完全权限前父侧会先弹确认框）
function pickPermission(mode) {
  permMenuOpen.value = false
  emit('pick-permission', mode)
}
// 开合截屏方式小窗：与权限菜单同一套定位口径（贴在「截屏」按钮正上方）
const shotMenuStyle = computed(() => popMenuStyle(shotBtnRect.value))
function toggleShotMenu() {
  if (shotMenuOpen.value) { shotMenuOpen.value = false; return }
  const r = shotBtn.value && shotBtn.value.getBoundingClientRect()
  if (!r || !r.width) return
  shotBtnRect.value = { left: r.left, top: r.top }
  shotMenuOpen.value = true
}
// 选中某种截屏方式：收起小窗并立刻按该方式开截（只对这一次生效，父侧不记忆）
function pickShotMode(hideMain) {
  shotMenuOpen.value = false
  emit('screenshot', hideMain)
}
// 输入变化：命中「/触发词」则展开技能候选菜单，否则收起；顺带按内容重算输入框高度
function onComposerInput(e) {
  const el = e.target
  const t = _slashToken(el.value, el.selectionStart)
  if (t) {
    skillQuery.value = t.query
    skillIdx.value = 0
    skillMenuOpen.value = true
  } else {
    skillMenuOpen.value = false
  }
  syncInputHeight()
}
// 键盘：技能候选展开时接管上下键/回车/ESC；否则回车照常发送（Shift+Enter 换行）
function onComposerKeydown(e) {
  // 输入法组词状态下的回车是「上屏选字」，不是「发送」。
  // 不判的话中文打「今天」按回车选词，半截拼音就被当成提问发出去（审查 v4 · B09-01）。
  // keyCode 229 是老浏览器/部分输入法在组词期间给的值，两个都挡。
  if (e.isComposing || e.keyCode === 229) return
  // 输入框已经空了还按退格：删掉最后挂上的附件（附件块在文本框内，退格“吃”到它才符合直觉）
  if (e.key === 'Backspace' && props.attachedFiles.length && !props.input) {
    e.preventDefault()
    const last = props.attachedFiles[props.attachedFiles.length - 1]
    emit('remove-attachment', last && last.id)
    return
  }
  if (skillMenuOpen.value) {
    if (e.key === 'Escape') { e.preventDefault(); skillMenuOpen.value = false; return }
    if (skillList.value.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); skillIdx.value = (skillIdx.value + 1) % skillList.value.length; return }
      if (e.key === 'ArrowUp') { e.preventDefault(); skillIdx.value = (skillIdx.value - 1 + skillList.value.length) % skillList.value.length; return }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); applySkill(skillList.value[skillIdx.value]); return }
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault()
    emit('send')
  }
}
// 选中技能：去掉输入框里的「/触发词」，把技能名交给父侧加入已选，并保持焦点
function applySkill(name) {
  if (!name) return
  skillMenuOpen.value = false
  const el = textareaRef.value
  if (el) {
    const t = _slashToken(el.value, el.selectionStart)
    if (t) {
      const caret = el.selectionStart
      emit('update:input', el.value.slice(0, t.start) + el.value.slice(caret))
      nextTick(() => {
        try { el.focus(); el.setSelectionRange(t.start, t.start) } catch (_) { /* best-effort: 光标位置失效时设选区失败可忽略 */ }
      })
    }
  }
  emit('select-skill', name)
}
// 某题的选项数组（缺失/非数组时按空数组）：模板里的 v-for / v-if 统一走这里，
// 避免畸形 ask_user 结构让 q.options.length 直接抛 TypeError
function askOptions(q) {
  return q && Array.isArray(q.options) ? q.options : []
}
// 「其他」输入框回车：分页分支按当前位置前进，单题分支直接提交
function onOtherEnter() {
  const a = props.pendingAsk
  if (!a) return
  const n = askQuestions.value.length
  if (n > 1 && props.askPage < n - 1) {
    if (props.askCanAdvance) emit('next')
  } else {
    emit('submit')
  }
}
// 触发隐藏的 file input（供父侧 / 内部封装的按钮调用）
function openFilePicker() {
  fileInput.value.click()
}
// 聚焦输入框（回退到本轮提问前时把原提问带回并聚焦）
function focusInput() {
  if (textareaRef.value) textareaRef.value.focus()
}
// 三条入口共用：先滤掉不支持的类型，再读盘/上传（一批只提示一次）
function pickSupported(files) {
  const supported = []
  let rejected = 0
  for (const file of files) {
    if (isSupportedAiAttachment(file)) supported.push(file)
    else rejected++
  }
  if (rejected) useNotification().warning('文件暂不支持')
  return supported
}
async function onFileSelected(e) {
  const picked = e.target.files ? Array.from(e.target.files) : []
  if (!picked.length) return
  e.target.value = ''
  // 多选：逐个读，单个读失败不影响其它文件
  for (const file of pickSupported(picked)) {
    // readFile 在读盘失败时会 reject：不接住就是未处理的 Promise 拒绝，
    // 用户点了「选择文件」却什么都没发生（连报错都没有）。
    try {
      emit('attach', await readFile(file))
    } catch (err) {
      console.error('[composer] 读取附件失败', err)
      useNotification().error('读取文件失败，请重试')
    }
  }
}
// ===== 把文件拖进输入框 = 附件（与粘贴同一条链路）=====
// 只在真正拖文件时接管：拖选中的文字进来仍走浏览器默认行为。
const dragActive = ref(false)
function hasFiles(e) {
  const dt = e.dataTransfer
  if (!dt) return false
  if (dt.types && Array.prototype.indexOf.call(dt.types, 'Files') >= 0) return true
  return !!(dt.files && dt.files.length)
}
function onDragOver(e) {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragActive.value = true
}
function onDragLeave(e) {
  // 移到子元素上也会触发 dragleave：相关目标仍在框内就不算离开
  const next = e.relatedTarget
  if (next && e.currentTarget && e.currentTarget.contains(next)) return
  dragActive.value = false
}
async function onDrop(e) {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragActive.value = false
  const dropped = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : []
  // 拖进来几个就收几个（父侧统一限个数与重名处理）
  for (const file of pickSupported(dropped)) {
    try {
      emit('attach', await readFile(file))
    } catch (err) {
      console.error('[composer] 读取拖入的文件失败', err)
      useNotification().error('读取文件失败，请重试')
    }
  }
}

// 粘贴：剪贴板里的图片/文件都作为附件（图片直出 dataURL，其余文件复用既有上传解析链路）
async function onPaste(e) {
  const cd = e.clipboardData
  if (!cd) return
  // 先取 files（Chromium 直接给出 FileList），为空时再从 items 兜底（部分环境只暴露 items）
  const files = []
  if (cd.files && cd.files.length) {
    for (const f of cd.files) files.push(f)
  }
  if (!files.length && cd.items) {
    for (const it of cd.items) {
      if (it.kind === 'file') {
        const f = it.getAsFile()
        if (f) files.push(f)
      }
    }
  }
  // 非文件（纯文本等）→ 不拦截，走默认粘贴
  if (!files.length) return
  e.preventDefault()
  // 一次粘贴可能带多张图/多个文件：类型先过滤，个数上限与重名由父侧统一处理
  const accepted = pickSupported(files)
  if (!accepted.length) return
  await Promise.all(accepted.map(async (file) => {
    if ((file.type || '').startsWith('image/')) {
      // readAsDataURL 在读盘失败时会 reject：不接住就会变成未处理的 Promise 拒绝
      try {
        const dataUrl = await shrinkImage(await readAsDataURL(file))
        emit('attach', {
          name: file.name || '粘贴图片.png',
          isImage: true,
          dataUrl,
          textContent: '',
          sizeLabel: fmtSize(file.size),
          sourceFile: file,
        })
      } catch (err) {
        console.error('[composer] 读取粘贴图片失败', err)
        useNotification().error('读取剪贴板图片失败，请重试')
      }
    } else {
      // 同上：readFile 失败必须接住，否则用户粘贴了一个读不出来的文件，什么都不会发生
      try {
        emit('attach', await readFile(file))
      } catch (err) {
        console.error('[composer] 读取粘贴文件失败', err)
        useNotification().error('读取剪贴板文件失败，请重试')
      }
    }
  }))
}

// 与原 expose 一致：只对外暴露这两个方法
defineExpose({ openFilePicker, focusInput })

// 卸载时把预览用的 objectURL 还回去（PDF 的 blob 地址不释放会一直占着内存）
onBeforeUnmount(closePreview)
</script>

<style>
/* ==================== 输入框皮肤剥离（非 scoped，故意的）====================
   附件块要长在输入框的边框里，边框就只能挂在外层 .composer-field 上；
   内层 textarea 必须让出主题皮肤，否则出现「框里套框 + 两层聚焦发光」。

   为什么不能写在上面那个 scoped 块里：Vue 的 scoped 只给**最后一个**选择器加 data-v 属性，
   `.composer-field .composer-input` 只有 (0,3,0)，压不过主题那批带 !important 的
   `:root[data-mode="night"][data-theme="glass"] textarea:focus`（(0,4,1)）——
   实测边框还在。这里用「重复类名 + 聚焦态」把特异性抬到 (0,5,1)，各主题都盖得住。 */
.composer-glass .composer-field textarea.composer-input.composer-input,
.composer-glass .composer-field textarea.composer-input.composer-input:focus {
  border: none !important;
  background: transparent !important;
  box-shadow: none !important;
  backdrop-filter: none !important;
  border-radius: 0 !important;
  outline: none !important;
}
</style>
