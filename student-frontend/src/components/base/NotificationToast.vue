<template>
  <Teleport to="body">
    <div class="nt-container">
      <TransitionGroup name="nt" @before-leave="onBeforeLeave">
        <div
          v-for="item in notifications"
          :key="item.id"
          :class="['nt-toast', `nt-${item.type}`]"
          :role="item.type === 'error' ? 'alert' : 'status'"
          aria-live="polite"
          @mouseenter="onHover(item)"
          @mouseleave="onLeave(item)"
        >
          <!-- 图标：纯装饰，读屏由标题 + 内容表达 -->
          <span class="nt-icon" aria-hidden="true">{{ icons[item.type] }}</span>

          <!-- 消息内容 -->
          <div class="nt-body">
            <div class="nt-head">
              <span class="nt-title">{{ titles[item.type] }}</span>
              <span v-if="item.count > 1" class="nt-badge">×{{ item.count }}</span>
            </div>
            <span class="nt-msg">{{ item.message }}</span>
          </div>

          <!-- 动作按钮（如「撤销」）：放在消息右侧而不是下方。
               配色**复用操作列「修改」按钮的那套类**（bg-info + text-text-inverse），
               不自己写 background —— glass 主题对 `button.bg-info.text-text-inverse`
               有 !important 覆盖（半透明淡蓝底 + 深蓝字），直写 var(--color-info) 会吃不到那层。 -->
          <button v-if="item.action" type="button" class="nt-action bg-info text-text-inverse" @click="onAction(item)">
            {{ item.action.label }}
          </button>

          <!-- 关闭按钮：方形毛玻璃外观统一走全局 .dlg-close -->
          <button class="dlg-close" aria-label="关闭提示" @click="remove(item.id)">&times;</button>

          <!-- 进度条（从左往右消失）；合并后通过 _barKey 重播 -->
          <span
            v-if="item._originalDuration > 0"
            :key="item._barKey"
            class="nt-bar"
            :class="{ 'nt-bar-paused': item._paused }"
            :style="{ animationDuration: item._originalDuration + 'ms' }"
          />
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup vapor>
import { useNotification } from '../../composables/useNotification'
import { reportError } from '../../utils/reportError.js'

const { notifications, remove } = useNotification()

const icons = {
  success: '\u2714',
  error:   '\u2716',
  warning: '\u26A0',
  info:    '\u2139'
}

const titles = {
  success: '操作成功',
  error:   '操作失败',
  warning: '请注意',
  info:    '提示信息'
}

// 退出中的提示条要脱离 flex 布局（见 .nt-leave-active 的 position: absolute），
// 后面的提示条才能用 TransitionGroup 的 FLIP 平滑补位。
// 脱离前先钉住它原来的位置和宽度，否则绝对定位会按容器左上角重排，视觉上「跳」一下。
function onBeforeLeave(el) {
  if (!el) return
  el.style.top = `${el.offsetTop}px`
  // 贴住容器右缘而不是左缘：容器宽度取最宽的一条，最宽的那条退出时容器会变窄、
  // 左缘向右移；钉 right 才能保证退出中的提示条原位不动。
  el.style.left = 'auto'
  el.style.right = '0'
  el.style.width = `${el.offsetWidth}px`
}

function onHover(item) {
  item._paused = true
  clearTimeout(item.timer)
  // 计算已用时间，保存剩余时间
  const elapsed = Date.now() - item._startTime
  item._remaining = Math.max(0, item._originalDuration - elapsed)
}

function onLeave(item) {
  item._paused = false
  // duration=0 是「常驻通知」（不自动消失），必须手动关。
  // 这时 _remaining 恒为 0，若照常排 setTimeout(remove, 0)，
  // 用户鼠标一移开就被立刻误杀 —— 常驻通知根本活不下来。
  if (!item._originalDuration) return
  // 用剩余时间重新开始计时器
  item._startTime = Date.now()
  item.timer = setTimeout(() => remove(item.id), item._remaining)
}

// 动作按钮（如「撤销」）：先收掉提示条再执行，避免用户连点撤两次
function onAction(item) {
  const action = item.action
  remove(item.id)
  if (!action || typeof action.onClick !== 'function') return
  // 失败必须说出来：提示条已经被收掉，若静默失败用户会以为「撤销成功了」。
  // 用按钮自己的文案当动作名（「撤销」→「撤销失败」）。
  const label = action.label || '操作'
  try {
    const ret = action.onClick()
    if (ret && typeof ret.catch === 'function') ret.catch((err) => reportError(err, { action: label }))
  } catch (err) {
    reportError(err, { action: label })
  }
}
</script>

<style>
.nt-container {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}

.nt-toast {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 300px;
  max-width: 420px;
  padding: 14px 16px;
  background: var(--color-surface, #fff);
  border-radius: var(--radius-surface);
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.12), 0 1px 4px rgba(0, 0, 0, 0.06);
  border: 1px solid var(--color-border, #e5e7eb);
  pointer-events: auto;
  overflow: hidden;
}

/* 类型着色（左侧边框）
   通知条属于「装饰性色块」，豁免 AAA 加深，走 vivid 档保留原有高饱和观感。 */
.nt-success { border-left: 4px solid var(--color-success-vivid, #22c55e); }
.nt-error   { border-left: 4px solid var(--color-danger-vivid, #ef4444);  }
.nt-warning { border-left: 4px solid var(--color-warning-vivid, #f59e0b); }
.nt-info    { border-left: 4px solid var(--color-info-vivid, #3b82f6);    }

/* 图标 */
.nt-icon {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  color: #fff;
}
.nt-success .nt-icon { background: var(--color-success-vivid, #22c55e); }
.nt-error   .nt-icon { background: var(--color-danger-vivid, #ef4444);  }
.nt-warning .nt-icon { background: var(--color-warning-vivid, #f59e0b); }
.nt-info    .nt-icon { background: var(--color-info-vivid, #3b82f6);    }

/* 消息体 */
.nt-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

/* 标题 + 计数徽标 */
.nt-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.nt-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--color-text, #111827);
}
.nt-badge {
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  padding: 2px 7px;
  border-radius: 999px;
  color: #fff;
  background: var(--color-primary-vivid, #3b82f6);
}

/* 消息内容 */
.nt-msg {
  font-size: 13px;
  line-height: 1.4;
  color: var(--color-text-secondary, #4b5563);
  word-break: break-word;
  white-space: pre-line;
}

/* 动作按钮（撤销）：只负责尺寸和排布，**底色/文字色交给 bg-info / text-text-inverse 类**，
   这样与表格操作列的「修改」按钮逐像素一致（包括 glass 主题对
   button.bg-info.text-text-inverse 的那层 !important 覆盖）。
   垂直居中而不是贴顶：它和两行文字的消息块并排，贴顶会显得吊在半空 */
.nt-action {
  flex-shrink: 0;
  align-self: center;
  /* 尺寸对齐操作列按钮的 py-0.5 px-2 rounded（2px / 8px / 4px），只有字号明确写死 13px ——
     它的父级是提示条（正文 13px），继承下来正好，不会比消息文字还大 */
  padding: 2px 8px;
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  line-height: 1.4;
  border: 0;
  border-radius: var(--radius-xs);
  cursor: pointer;
  transition: filter 0.15s ease;
}
.nt-action:hover { filter: brightness(1.08); }
.nt-action:active { filter: brightness(0.96); }
.nt-action:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-info, #3b82f6) 60%, transparent);
  outline-offset: 2px;
}

/* 关闭按钮：方形毛玻璃外观统一走全局 .dlg-close（见 styles/utilities.css），
   这里只按吐司的紧凑尺寸收小一档（22px，与左侧图标同高）。 */
.nt-toast .dlg-close {
  width: 22px;
  height: 22px;
  margin-top: 1px;
  font-size: 15px;
}

/* 进度条（从右定位，向左收缩 = 从左往右消失） */
.nt-bar {
  position: absolute;
  bottom: 0;
  right: 0;
  height: 3px;
  animation: nt-shrink linear forwards;
}
.nt-bar-paused {
  animation-play-state: paused;
}
.nt-success .nt-bar { background: var(--color-success-vivid, #22c55e); }
.nt-error   .nt-bar { background: var(--color-danger-vivid, #ef4444);  }
.nt-warning .nt-bar { background: var(--color-warning-vivid, #f59e0b); }
.nt-info    .nt-bar { background: var(--color-info-vivid, #3b82f6);    }

@keyframes nt-shrink {
  from { width: 100%; }
  to   { width: 0%;   }
}

/* ========== 进出动画（从右侧滑入/滑出）========== */
.nt-enter-active {
  transition: opacity 0.35s cubic-bezier(0.22, 1, 0.36, 1),
              transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}
/* 退出用 0.25s ease-in（第一版）：与进入共用 ease-out 曲线时，opacity 在头 100ms
   就掉到 0.18、150ms 剩 0.07，视觉上像「唰一下没了」，尽管名义时长有 0.35s。
   ease-in 前段慢、后段快，淡出过程反而更平缓。进入/补位仍保持 0.35s 平滑曲线。

   **选择器必须写两遍**：TransitionGroup 给离场项同时挂 nt-leave-active 与 nt-move，
   而 .nt-move 的 transition 简写定义在后面、特异性同为 0,1,0 —— 单类写法会被它盖掉，
   实际 transition-property 只剩 transform，opacity 第一帧直接跳到 0（看着就是没有淡出动画）。
   doubled 类把特异性提到 0,2,0，离场的 opacity/transform 才真正走 0.25s；
   全局 .no-animations 用 !important，仍能把时长压到 0，不受这里影响。 */
.nt-leave-active.nt-leave-active {
  transition: opacity 0.25s ease-in,
              transform 0.25s ease-in;
}

.nt-enter-from {
  opacity: 0;
  transform: translateX(60px) scale(0.92);
}
.nt-leave-to {
  opacity: 0;
  transform: translateX(60px) scale(0.92);
}

/* 退出中的提示条脱离 flex 布局，后面的提示条才能立刻开始补位；
   位置/宽度由 onBeforeLeave 在脱离前钉住，避免起点跳动。
   !important 必需：毛玻璃主题用 `:root:is([data-theme="glass"]) .nt-toast`
   强制了 position: relative（特异性 0,3,0，且在组件样式之后加载），
   不加会被覆盖成 relative，后续提示条就不会触发补位动画。 */
.nt-leave-active {
  position: absolute !important;
  z-index: 1;
}

/* TransitionGroup 的 FLIP 位移：上一条退出后，下一条从原位置平滑补上来 */
.nt-move {
  transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}
</style>