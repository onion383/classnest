// =========================================================================
// followScroll.js —— 流式文本块内部的滚动跟随（v-follow-scroll）
//
// 场景：AI 思考链 / 子助手轨迹这类「限高 + overflow:auto」的小窗口，
// 模型逐字输出时内容一直在长，但浏览器不会替你滚 —— 视口停在最上面，
// 用户只能看到思考的开头，后面的字全在可视区外（滚动条还被隐藏了，
// 连「下面还有」都看不出来）。
//
// 口径与消息列表的贴底跟随一致，判定逻辑抽在 utils/scrollFollow.js（可单测）：
//   · 跟随：内容长高时把视口带到最新一行；
//   · 用户一往上滑就停止跟随，绝不把人拽回底部；
//   · 滑回底部（距底 ≤ 16px）自动恢复跟随；
//   · 绑定值为 false（历史会话 / 本轮已结束）时永不自动滚 —— 打开就停在开头，
//     从头读，而不是给人看思考的结尾。
//
// 用法：
//   <span class="ai-inline-scroll max-h-40 overflow-auto" v-follow-scroll="!!m._live">{{ st.text }}</span>
// =========================================================================
import { createDisposables } from '../utils/disposables.js'
import { resolveStick } from '../utils/scrollFollow.js'

export const vFollowScroll = {
  mounted(el, binding) {
    if (el.__followScroll) return
    const d = createDisposables()
    const state = { stick: true, live: !!binding.value, raf: 0 }
    const metrics = () => ({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    })
    const flush = () => {
      state.raf = 0
      if (!resolveStick({ live: state.live, stick: state.stick, metrics: metrics(), source: 'grow' })) return
      // 没溢出（内容还没顶到限高）时不写 scrollTop：省一次无意义的布局
      if (el.scrollHeight <= el.clientHeight) return
      el.scrollTop = el.scrollHeight
    }
    // 流式输出一字一帧，同一帧内的多次增长合并成一次滚动
    const schedule = () => {
      if (state.raf) return
      state.raf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(flush)
        : setTimeout(flush, 16)
    }
    d.listen(el, 'scroll', () => {
      state.stick = resolveStick({ live: state.live, stick: state.stick, metrics: metrics(), source: 'scroll' })
    }, { passive: true })

    let mo = null
    if (typeof MutationObserver === 'function') {
      // 逐字追加改的是文本节点（characterData），新增步骤才是子元素，两个都要看
      mo = new MutationObserver(schedule)
      mo.observe(el, { childList: true, characterData: true, subtree: true })
      d.add(() => mo.disconnect())
    }
    d.add(() => {
      if (!state.raf) return
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.raf)
      else clearTimeout(state.raf)
      state.raf = 0
    })

    // 挂载时若已在溢出且仍在输出（步骤收尾换了 key、元素被重建）：直接贴到最新，
    // 否则会先闪一下「开头」再被推到结尾。
    if (state.live) schedule()
    el.__followScroll = { state, d }
  },

  updated(el, binding) {
    const s = el.__followScroll
    if (!s) return
    const next = !!binding.value
    if (next === s.state.live) return
    s.state.live = next
    // 本轮结束：停止跟随，但不动当前位置（读到一半不该被弹走）
    if (!next) s.state.stick = false
  },

  unmounted(el) {
    const s = el.__followScroll
    if (!s) return
    delete el.__followScroll
    s.d.dispose()
  },
}
