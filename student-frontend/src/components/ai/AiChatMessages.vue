<template>
  <EmptySnapshot
    v-if="!messages.length"
    bare
    class="h-full"
    icon="ai"
    text="你可以问我班级数据，例如："
    min-height="0"
  >
    <div class="space-y-1 text-xs text-text-muted text-center">
      <div>「这个月班费支出了多少」</div>
      <div>「有多少同学在请病假」</div>
      <div>「新增一个学生 张三」</div>
    </div>
  </EmptySnapshot>

  <template v-for="(m, i) in messages" :key="i">
  <!-- 自动反馈消息（回答提问 / 执行或取消提案）不作为用户气泡展示：其内容已写入原助手消息的思维链 -->
  <div v-if="!m._auto" class="flex" :class="m.role === 'user' ? 'justify-end' : 'justify-start'">
    <!-- 用户消息整块靠右，但气泡内文字左对齐：自适应宽度下右对齐会让短行贴右边、
         第一行从左边开始，读起来像两处起点；左对齐后换行各行都从同一处起。 -->
    <div :class="m.role === 'user' ? 'max-w-[80%] text-left' : 'w-full min-w-0'">
      <!-- 头像 + 名字放在正文上方同一行，正文占满整行宽度 -->
      <div v-if="m.role !== 'user'" class="mb-1.5 flex items-center gap-2.5 text-sm text-text">
        <span class="flex-shrink-0 w-7 h-7 rounded-full ai-glass-panel bg-white/55 backdrop-blur-md border border-border flex items-center justify-center text-primary">
          <IconGlyph name="ai" :size="16" tint="current" />
        </span>
        <span>AI小助手</span>
      </div>
      <div v-else class="mb-1.5 flex items-center justify-end">
        <span class="flex-shrink-0 w-7 h-7 rounded-full ai-glass-panel bg-white/55 backdrop-blur-md border border-border flex items-center justify-center text-text-muted">
          <IconGlyph name="user" :size="16" tint="current" />
        </span>
      </div>
      <!-- 用户消息中的图片 -->
      <div v-if="m.role === 'user' && m.images && m.images.length" class="mb-1.5 flex flex-wrap gap-1.5 justify-end">
        <img
          v-for="(img, idx) in m.images"
          :key="idx"
          :src="img"
          :alt="`消息附件图片 ${idx + 1}`"
          loading="lazy"
          class="max-w-48 max-h-36 rounded-lg border border-border object-cover"
        />
      </div>
      <div
        class="px-5 py-3.5 text-sm border"
        :class="m.role === 'user'
          ? 'user-bubble bg-primary text-text-inverse border-transparent whitespace-pre-wrap break-words'
          : 'assistant-bubble bg-surface text-text border-border whitespace-pre-wrap break-words'"
      >
        <!-- 处理过程（工具调用步骤 / 中间草稿 / 思维链）：流式展开，回答出现后自动收起。
             整块的出现/消失也走公共折叠原语 anim-collapse；appear 只给流式中的消息 ——
             打开历史会话时十几条过程块一起铺开，逐条长出来的动画反而像闪屏。 -->
        <Transition name="anim-collapse" :appear="!!m._live">
          <div v-if="hasProcess(m)" class="anim-collapse">
            <div class="anim-collapse-inner">
              <div class="mb-2.5 rounded-md bg-black/5 overflow-hidden">
                <button
                  type="button"
                  @click="toggleProcess(m)"
                  class="w-full flex items-center gap-2 px-2.5 py-1.5 text-[13px] text-text-muted hover:text-text cursor-pointer"
                >
                  <span
                    class="inline-block w-1.5 h-1.5 rounded-full flex-shrink-0"
                    :class="m._live && !m.processDone ? 'bg-primary animate-pulse' : 'bg-text-muted/40'"
                  ></span>
                  <span class="min-w-0 truncate">{{ processTitle(m) }}</span>
                  <span class="ml-auto flex-shrink-0 transition-transform duration-150" :class="m.processOpen ? 'rotate-180' : ''">▾</span>
                </button>
                <Transition name="anim-collapse">
                  <div v-if="m.processOpen" class="anim-collapse">
                    <div class="anim-collapse-inner">
                      <div class="px-2.5 pb-2 space-y-1.5">
                        <!-- 时间轴只认 steps：思考 / 过程草稿 / 工具都按发生顺序往下追加。
                             旧的「顶部思维链 blob」会让新一轮思考插到所有历史步骤之上，已不再作为主展示；
                             仅老会话只有 reasoning、没有 reason 步骤时兜底显示，避免丢内容。
                             两个限高小窗都挂 v-follow-scroll：输出时自动贴到最新一行，用户上滑即停。 -->
                        <div v-if="m.reasoning && !hasReasonStep(m)" v-follow-scroll="!!m._live" class="ai-inline-scroll text-[13px] text-text-secondary whitespace-pre-wrap break-words max-h-40 overflow-auto">{{ m.reasoning }}</div>
                        <div v-for="st in (m.steps || [])" :key="st.id" class="text-[13px] leading-6">
                          <!-- 一级：思考 / 使用工具 / 中间草稿，统一带分类标签；有结果明细的可点开二级展开 -->
                          <div
                            class="flex items-start gap-1.5"
                            :class="st.detail ? 'cursor-pointer hover:text-text' : ''"
                            @click="st.detail && toggleStepDetail(st)"
                          >
                            <span class="flex-shrink-0 w-3.5 text-center" :class="stepClass(st)">{{ stepIcon(st) }}</span>
                            <span v-if="st.kind === 'text' || st.kind === 'reason'" class="flex-1 min-w-0 flex items-start gap-1.5">
                              <span class="step-tag">{{ stepLabel(st) }}</span>
                              <span
                                class="min-w-0 whitespace-pre-wrap break-words"
                                :class="st.kind === 'reason' ? 'text-text-secondary max-h-40 overflow-auto ai-inline-scroll' : 'text-text-muted'"
                                v-follow-scroll="st.kind === 'reason' && !!m._live && !m.processDone"
                              >{{ st.text }}</span>
                            </span>
                            <span v-else class="flex-1 min-w-0 text-text-muted">
                              <span class="step-tag mr-1">{{ stepLabel(st) }}</span><span :class="st.status === 'running' ? 'text-text-secondary' : ''">{{ st.title }}</span>
                              <span v-if="st.summary"> · {{ st.summary }}</span>
                              <span v-if="st.ms != null && st.status !== 'running'" class="text-text-muted/60"> · {{ stepSeconds(st) }}</span>
                            </span>
                            <span v-if="st.detail" class="flex-shrink-0 text-text-muted/60 transition-transform duration-150" :class="st._open ? 'rotate-180' : ''">▾</span>
                          </div>
                          <!-- 子助手轨迹：按子任务分组，步骤沿用同一套分类标签。
                               与主过程一样带「思考 / 使用工具」，默认可见，不需要再点开二级明细。
                               整块出现时也走公共折叠动画（同样是流式中才有）。 -->
                          <Transition name="anim-collapse" :appear="!!m._live">
                            <div v-if="st.subSteps && st.subSteps.length" class="anim-collapse">
                              <div class="anim-collapse-inner">
                                <div class="mt-1 ml-6 space-y-1">
                                  <div v-for="(g, gi) in st.subSteps" :key="gi" class="space-y-0.5">
                                    <div class="text-[11px] text-text-muted/80">子助手 · {{ g.name }}</div>
                                    <div v-for="(s, si) in (g.steps || [])" :key="si" class="flex items-start gap-1.5 pl-2 text-[12px] leading-5">
                                      <span class="step-tag">{{ stepLabel(s) }}</span>
                                      <span
                                        class="min-w-0 whitespace-pre-wrap break-words text-text-muted"
                                        :class="s.kind === 'reason' ? 'max-h-40 overflow-auto ai-inline-scroll' : ''"
                                        v-follow-scroll="s.kind === 'reason' && !!m._live && !m.processDone"
                                      >{{ s.text || s.title }}</span>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </Transition>
                          <!-- 二级展开：工具返回的结果明细（公共 collapse 过渡） -->
                          <Transition name="anim-collapse">
                            <div v-if="st.detail && st._open" class="anim-collapse">
                              <div class="anim-collapse-inner">
                                <pre
                                  class="ai-inline-scroll mt-1 ml-5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs leading-5 text-text-secondary"
                                >{{ st.detail }}</pre>
                              </div>
                            </div>
                          </Transition>
                        </div>
                      </div>
                    </div>
                  </div>
                </Transition>
              </div>
            </div>
          </div>
        </Transition>
        <span v-if="m.loading">{{ loadingLabel(m) }}</span>
        <template v-else-if="m.role === 'user'">
          <!-- 含文件内容的消息：显示文件标签 + 用户文字 -->
          <template v-if="m.content && m.content.startsWith('文件「')">
            <div class="flex items-center gap-1 text-primary/80 text-xs mb-1">
              <IconGlyph name="paperclip" :size="12" tint="current" />
              <span class="font-medium truncate max-w-40">{{ extractFileName(m.content) }}</span>
            </div>
            <span>{{ extractUserText(m.content) || '（无内容）' }}</span>
          </template>
          <span v-else>{{ m.content || '（无内容）' }}</span>
        </template>
        <!-- 助手消息：拆成 markdown 片段（DOMPurify 清洗后渲染）、record 数据块（表格组件）与 chart 图表块 -->
        <template v-else-if="m._blocks">
          <template v-for="(b, bi) in m._blocks" :key="bi">
            <div v-if="b.type === 'md'" class="markdown-body whitespace-normal break-words" v-html="b.html"></div>
            <AiChart v-else-if="b.type === 'chart'" :data="b.data" />
            <AiRecordTable v-else :table="b.table" :ids="b.ids" />
          </template>
        </template>
        <!-- 流式输出中：已输出完的行即时按 markdown 渲染，未输出完的行先按纯文本占位 -->
        <template v-else-if="m._live">
          <div v-if="m._liveHtml" class="markdown-body whitespace-normal break-words" v-html="m._liveHtml"></div>
          <div v-if="m._liveTail" class="markdown-body whitespace-pre-wrap break-words"><AiStreamTail :text="m._liveTail" /></div>
        </template>
        <div v-else class="markdown-body whitespace-pre-wrap break-words">{{ m.content }}</div>
        <!-- 已开启推理但本次没收到思考内容 → 说明该模型/接口不返回思维链 -->
        <p
          v-if="m._live && m.role !== 'user' && !m.loading && activeReasoningOn && !m.reasoning && !hasReasonStep(m) && !m.proposal && m.content && !m.isError"
          class="mt-1 text-[10px] text-text-muted"
        >未返回思考内容 · 当前模型可能不支持思考模式</p>
      </div>
      <!-- 本轮数据/文件改动总结：折叠显示「改动了 N 个文件 +A -R」，点开逐项列出各表/各 md；
           右侧「↗」进右侧抽屉看明细（表格 / 网格 / 行级 diff）。撤回后整条消失。 -->
      <div v-if="changeSummary(m)" class="mt-2 rounded-lg border border-border overflow-hidden">
        <div
          class="flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer select-none transition-theme hover:bg-surface-hover"
          :title="m._changeOpen ? '收起明细' : '展开明细'"
          @click="toggleChangeOpen(m)"
        >
          <IconGlyph name="folder" :size="12" tint="current" class="text-text-muted flex-shrink-0" />
          <span class="text-text whitespace-nowrap">改动了 {{ changeSummary(m).total }} 个文件</span>
          <span class="text-success whitespace-nowrap">+{{ changeSummary(m).added }}</span>
          <span class="text-danger whitespace-nowrap">-{{ changeSummary(m).removed }}</span>
          <span class="ml-auto flex-shrink-0 text-text-muted transition-transform duration-150" :class="m._changeOpen ? 'rotate-180' : ''">▾</span>
          <button
            v-if="!floating"
            class="open-changes-btn ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2 py-1 text-text-muted hover:text-primary transition-theme cursor-pointer flex-shrink-0 leading-none"
            title="在右侧查看改动明细"
            @click.stop="$emit('open-changes', m)"
          >↗</button>
        </div>
        <Transition name="anim-collapse">
          <div v-if="m._changeOpen" class="anim-collapse">
            <div class="anim-collapse-inner">
              <div class="border-t border-border divide-y divide-border">
                <div v-for="it in changeSummary(m).items" :key="it.key" class="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                  <IconGlyph name="folder" :size="11" tint="current" class="text-text-muted flex-shrink-0" />
                  <span class="text-text min-w-0 truncate" :title="it.label">{{ it.label }}</span>
                  <span class="ml-auto text-success flex-shrink-0">+{{ it.added }}</span>
                  <span class="text-danger flex-shrink-0">-{{ it.removed }}</span>
                  <button
                    v-if="canJumpItem(it)"
                    class="text-[11px] leading-none px-2 py-1 flex-shrink-0 border border-border rounded-sm cursor-pointer text-text-muted hover:text-primary hover:border-primary transition-theme"
                    title="跳转到该表"
                    @click="$emit('goto', { table: tableOfItem(it), id: null })"
                  >跳转</button>
                </div>
              </div>
            </div>
          </div>
        </Transition>
      </div>
      <!-- 回复操作：复制 / 重试 / 回退（数据改动与聊天记录一起回退，可撤销）；右侧统计用时与 token -->
      <div v-if="m.role !== 'user' && !m.loading" class="mt-2 flex items-center gap-2 text-xs">
        <button
          @click="$emit('copy', m)"
          :disabled="!m.content"
          class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2.5 py-1 text-text-muted hover:text-primary transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1"
          title="复制这条回复"
        ><IconGlyph name="clipboard" :size="12" tint="current" /> 复制</button>
        <!-- 账户级错误（余额不足 / 密钥失效）：把「下一步去哪儿」做成按钮，别让人自己找设置 -->
        <button
          v-if="needAccountFix(m)"
          @click="$emit('open-settings')"
          class="ai-glass-panel bg-primary/12 border border-primary/45 rounded-sm px-2.5 py-1 text-primary hover:bg-primary/20 transition-theme cursor-pointer inline-flex items-center gap-1"
          title="打开 AI 助手设置：更换模型或 API Key"
        ><IconGlyph name="settings" :size="12" tint="current" /> 打开设置更换密钥</button>
        <button
          v-if="isRetryable(i)"
          @click="$emit('retry', i)"
          :disabled="busy"
          class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2.5 py-1 text-text-muted hover:text-primary transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1"
          title="用上一条提问重新生成"
        ><IconGlyph name="refresh" :size="12" tint="current" /> 重试</button>
        <!-- 「撤回更改」已并入「回退」：一个按钮同时还原数据改动与聊天记录，不再拆成两个 -->
        <button
          v-if="isRollbackable(i)"
          @click="$emit('rollback', i)"
          :disabled="busy"
          class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2.5 py-1 text-text-muted hover:text-warning transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1"
          title="回退到这条之前：这条及其后的消息、以及这些消息里 AI 改的数据一起失效（可在提示条上撤销）"
        ><IconGlyph name="rollback" :size="12" tint="current" /> 回退</button>
        <span v-if="m.interrupted" class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2 py-0.5 text-text-muted inline-flex items-center gap-1.5">
          <span class="stop-mark"></span> 已中断
        </span>
        <span v-if="m.compressed" class="ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-sm px-2 py-0.5 text-text-muted inline-flex items-center gap-1.5" :title="compressTip(m.compressed)">
          <IconGlyph name="about" :size="11" tint="current" glyph /> {{ compressNote(m.compressed) }}
        </span>
        <span v-if="!floating && (m.processMs || m.tokens)" class="ml-auto text-text-muted/80 flex items-center gap-3 whitespace-nowrap">
          <span v-if="m.processMs">用时 {{ (m.processMs / 1000).toFixed(1) }}s</span>
          <span v-if="tokenSpeed(m) != null" title="生成速度：输出 tokens ÷ 耗时">{{ tokenSpeed(m).toFixed(1) }} tokens/s</span>
          <span v-if="m.tokens" :title="`输入 ${m.promptTokens} · 输出 ${m.completionTokens}`">{{ m.tokens }} tokens</span>
        </span>
      </div>
    </div>
  </div>
  </template>
</template>

<style scoped>
/* 对话气泡圆角：提问框右下角小圆，回答框左下角小圆（镜像对称）。
   主体走 --radius-surface（气泡是浮层角色）；尾巴那一角取「主体 − 间距」的同心值，
   保证尾巴收口与主体圆弧同源，改主题时二者一起缩放、不会脱节。
   用固定值确保生效（!important 压过主题的 button/div 皮肤）。 */
.user-bubble { border-radius: var(--radius-surface) var(--radius-surface) var(--radius-control) var(--radius-surface) !important; }
.assistant-bubble { border-radius: var(--radius-surface) var(--radius-surface) var(--radius-surface) var(--radius-control) !important; }

/* 全局「去网页感」把 html/body 设成 user-select:none（禁止选中文本），
   但 AI 回复与用户提问必须能选中复制：只豁免这两种气泡（含过程块、markdown 正文、结果明细），
   输入框仍走 index.css 里 input/textarea/contenteditable 的既有例外，其余界面保持禁止选择。
   选中文本后 main.js 的全局右键监听会按 hasSelection 弹出带「复制」的原生菜单。 */
.user-bubble,
.assistant-bubble {
  user-select: text;
  -webkit-user-select: text;
}

/* 助手消息的 markdown 排版（加粗/斜体/表格/列表/代码） */
.markdown-body :deep(p) { margin: 0 0 0.5em; }
.markdown-body :deep(p:last-child) { margin-bottom: 0; }
.markdown-body :deep(strong) { font-weight: 700; }
.markdown-body :deep(em) { font-style: italic; }
.markdown-body :deep(code) {
  background: var(--color-surface-hover, #f1f5f9);
  padding: 0.1em 0.35em;
  border-radius: var(--radius-xs);
  font-size: 0.9em;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.markdown-body :deep(pre) {
  background: var(--color-surface-hover, #f1f5f9);
  padding: 0.6em 0.8em;
  border-radius: var(--radius-control);
  overflow-x: auto;
  margin: 0.35em 0;
}
.markdown-body :deep(pre code) { background: transparent; padding: 0; }
.markdown-body :deep(ul), .markdown-body :deep(ol) { margin: 0.25em 0 0.4em; padding-left: 1.3em; }
.markdown-body :deep(li) { margin: 0.1em 0; }
.markdown-body :deep(a) { color: var(--color-info, #2563eb); text-decoration: underline; }
.markdown-body :deep(table) {
  border-collapse: collapse;
  margin: 0.4em 0;
  width: 100%;
  font-size: 0.95em;
  display: block;
  overflow-x: auto;
}
.markdown-body :deep(th), .markdown-body :deep(td) {
  border: 1px solid var(--color-border, #e2e8f0);
  padding: 0.25em 0.6em;
}
.markdown-body :deep(th) {
  background: var(--color-surface-hover, #f1f5f9);
  font-weight: 600;
}
.markdown-body :deep(h1), .markdown-body :deep(h2), .markdown-body :deep(h3),
.markdown-body :deep(h4) { margin: 0.4em 0 0.25em; font-weight: 700; }
.markdown-body :deep(blockquote) {
  border-left: 3px solid var(--color-border, #e2e8f0);
  padding-left: 0.7em;
  color: var(--color-text-muted, #64748b);
  margin: 0.4em 0;
}
/* 过程块步骤的分类标签：中性描边小胶囊，四套主题统一靠 CSS 变量取色。
   主过程与子助手轨迹共用，避免再各写一套配色。 */
.step-tag {
  display: inline-block;
  flex-shrink: 0;
  font-size: 10px;
  line-height: 16px;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-surface, #fff);
  color: var(--color-text-muted, #6b7280);
  white-space: nowrap;
  vertical-align: 1px;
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

/* 内嵌限高块（思考 / 工具明细）：滚动条直接隐藏，滚轮仍可滚。
   用户嫌那几根随流式输出漂移的滑块碍事——不画滚动条，也不留槽位占宽。
   两条都要写：标准属性 scrollbar-width:none 压过 glass2 在 `*` 上的 thin，
   Chromium 仍认 ::-webkit-scrollbar，display:none 才彻底不画。

   滚动跟随由 v-follow-scroll 负责（流式输出时贴到最新一行，用户上滑即停）。
   overflow-anchor:none 关掉浏览器的滚动锚定：否则逐字追加内容时引擎会自己
   微调 scrollTop 去「稳住头部」，和指令写的 scrollTop 互相打架，表现为抖动。 */
.ai-inline-scroll {
  /* 思考/子助手轨迹是 flex 行里的 span：默认 width 按内容撑。flex:1 + min-width:0
     让它占满行内剩余宽度，内容换行宽度不随文字长短变。块级 div/pre 非 flex item，无副作用。 */
  flex: 1 1 0%;
  min-width: 0;
  overflow-x: hidden;
  overflow-anchor: none;
  scrollbar-width: none !important;
}
.ai-inline-scroll::-webkit-scrollbar { display: none !important; }
</style>

<script setup vapor>
import AiChart from '../AiChart.vue'
import AiRecordTable from '../tables/AiRecordTable.vue'
import EmptySnapshot from '../base/EmptySnapshot.vue'
import AiStreamTail from './AiStreamTail.vue'
import {
  hasProcess, processTitle, stepIcon, stepClass, stepSeconds, stepLabel, toggleStepDetail,
  hasReasonStep, tokenSpeed, extractFileName, extractUserText, summarizeProposalChanges,
  compressNote, compressTip,
} from '../../composables/ai/aiMessages.js'
import { TABLE_ROUTE } from '../../composables/ai/aiConstants.js'

defineOptions({ name: 'AiChatMessages' })
defineProps({
  messages: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
  activeReasoningOn: { type: Boolean, default: false },
  // 浮窗（窗口）模式：精简掉用时 / token 统计与改动明细抽屉入口
  floating: { type: Boolean, default: false },
  // 父预计算的判定函数（保持与原渲染判定一致）
  isRetryable: { type: Function, required: true },
  isRollbackable: { type: Function, required: true },
})
defineEmits(['copy', 'retry', 'rollback', 'open-changes', 'goto', 'open-settings'])

// 等待中的状态文案：连接（含第几次重试）与「模型在想」是两件事。
// 一直显示「思考中…」会让人误以为已经在等模型回答，实际可能还没连上后端。
function loadingLabel(m) {
  if (m && m.phase === 'connecting') {
    const total = m.connectTotal || 0
    const at = m.connectAttempt || 1
    return at > 1 && total ? `连接重试中… ${at}/${total}` : '正在连接…'
  }
  return '思考中…'
}

// 这条错误是不是「去设置里改一下才能继续」：余额不足 / 密钥失效 / 根本没启用。
// 5xx、网络故障不给这个入口（该做的是重试），给了反而误导。
function needAccountFix(m) {
  const code = m && m.errorCode
  return code === 'insufficient_balance' || code === 'auth_failed' || code === 'ai_disabled'
}

// 点标题栏展开 / 收起处理过程：同时记下「这是用户自己的意图」。
// 流式事件（思考 / 步骤 / 子助手轨迹）会自动展开过程块，但用户手动收起后就不能再弹开，
// 否则每条新步骤都把刚收起的块重新顶开，用户最后看到的是「展开又关闭」的闪动。
function toggleProcess(m) {
  m.processOpen = !m.processOpen
  m._procUserClosed = !m.processOpen
}

// 本轮数据/文件改动的汇总：仅在提案已执行且未撤回时返回非空（空则整条不渲染）。
// 结果缓存到消息上，避免长列表滚动时每帧重算；撤回后由 reverted 判断直接返回 null。
function changeSummary(m) {
  const p = m && m.proposal
  if (!p || !p.executed || p.reverted) return null
  if (!m._changeSummary) m._changeSummary = summarizeProposalChanges(p)
  return m._changeSummary.total ? m._changeSummary : null
}
function toggleChangeOpen(m) { m._changeOpen = !m._changeOpen }
// 项的 key 形如 grid:schedule / table:students / skill:xxx，取回原始表名（技能 md 无对应表）
function tableOfItem(it) { return (it.key || '').split(':')[1] || '' }
function canJumpItem(it) { return !!TABLE_ROUTE[tableOfItem(it)] }
</script>
