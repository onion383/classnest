// =========================================================================
// passwordReveal.js —— 密码框的「小眼睛」（v-pwd 指令）
//
// 用法：给任意密码输入框加一个 v-pwd，例如
//   <input v-model="password" type="password" v-pwd />
// 点一下明文，再点一下还原。input 自身的属性 / 事件 / v-model 全不动。
//
// ⚠️ 绝对不能改动 DOM 结构（不要包一层容器）。这里踩过实打实的坑：
// 最初把 input 包进 <span class="pwd-reveal"> 再放按钮，v-if 切换表单形态后
// 整块输入框再也回不来 —— Vapor 的条件渲染记的是元素原来的父级与兄弟位置，
// 一旦换父级，卸载/重建的锚点就落到已脱链的节点上（对照实验：去掉指令后
// v-if 一切正常）。所以现在只在 input 的父级里追加一个绝对定位按钮，
// input 自己的父子关系一概不动。
//
// 由此带来的定位方式：按钮不靠 CSS 的 right 贴边（限宽输入框会跑到框外），
// 而是按 input 与父级的实际矩形算偏移（eyeOffset），父级尺寸变化时由
// ResizeObserver 重算。
//
// 交互细节（都是有原因的）：
//   · mousedown 上 preventDefault：点眼睛时 input 不失焦，输到一半点一下不会断。
//   · 按钮是 type="button"：表单里按回车提交时不会误触。
//   · 不记忆展开状态：重渲染/换页一律回到隐藏。
// =========================================================================

const ICON_EYE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 6.2A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17.4 17.4 0 0 1-3.3 3.9"/><path d="M6.7 7.7A16.8 16.8 0 0 0 2 12s3.6 6 10 6a9.7 9.7 0 0 0 4.2-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/></svg>'

const BTN_SIZE = 26
const BTN_GAP = 6

/* 显示态用「闭眼」（提示点击后隐藏），隐藏态用「睁眼」—— 与班费卡片的金额切换同一套语义。 */
export const PWD_HIDDEN = { type: 'password', icon: ICON_EYE, label: '显示密码', pressed: 'false' }
export const PWD_SHOWN = { type: 'text', icon: ICON_EYE_OFF, label: '隐藏密码', pressed: 'true' }

export function nextPwdState(currentlyRevealed) {
  return currentlyRevealed ? PWD_HIDDEN : PWD_SHOWN
}

/* 按钮在父级坐标系里的偏移。
   用 offsetTop/offsetLeft/clientWidth 这些**布局值**，不用 getBoundingClientRect：
   弹窗入场动画是 transform: scale(0.96) → 1.015 → 1（见 styles/dialog-transition.css），
   而 transform 不改 border-box 尺寸，ResizeObserver 不会回调 —— 用 rect 会在动画首帧
   量到缩小后的数值，并永久偏上 8~10px（base / glass2 主题的弹窗就这样，实测）。
   布局值不受 transform 影响，且在父级就是 offsetParent 时与绝对定位同一坐标系。 */
export function eyeOffset({ offsetTop, offsetLeft, offsetWidth, offsetHeight, boxWidth }, size = BTN_SIZE, gap = BTN_GAP) {
  return {
    top: offsetTop + (offsetHeight - size) / 2,
    right: boxWidth - (offsetLeft + offsetWidth) + gap,
  }
}

export const vPwd = {
  mounted(el) {
    if (typeof HTMLInputElement === 'undefined' || !(el instanceof HTMLInputElement)) return
    if (el.type !== 'password') return
    if (el.__pwdReveal) return
    const parent = el.parentElement
    if (!parent) return

    // 父级必须是定位上下文，按钮的 absolute 才有正确参照；static 时补一个（只改样式，不改结构）
    const parentPosition = window.getComputedStyle(parent).position
    if (parentPosition === 'static') {
      parent.style.position = 'relative'
      parent.dataset.pwdParent = '1'   // 卸载时还原，别的逻辑依赖 static 时不留下副作用
    }

    const prevPaddingRight = el.style.paddingRight
    el.style.paddingRight = '2.25rem'

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'pwd-eye-btn'
    applyState(btn, el, PWD_HIDDEN)
    btn.addEventListener('mousedown', (e) => e.preventDefault())
    btn.addEventListener('click', () => {
      const revealed = el.type === 'text'
      applyState(btn, el, nextPwdState(revealed))
      el.focus({ preventScroll: true })
    })

    const place = () => {
      if (!el.isConnected || !btn.isConnected) return
      const off = el.offsetParent === parent
        ? eyeOffset({
          offsetTop: el.offsetTop,
          offsetLeft: el.offsetLeft,
          offsetWidth: el.offsetWidth,
          offsetHeight: el.offsetHeight,
          boxWidth: parent.clientWidth,
        })
        // 兜底：父级不是 offsetParent（中间又冒出一层定位元素）时按矩形算，
        // 会被弹窗动画的 scale 带偏，但至少不会错到父级外
        : eyeOffset((() => {
          const ir = el.getBoundingClientRect()
          const pr = parent.getBoundingClientRect()
          return {
            offsetTop: ir.top - (pr.top + parent.clientTop),
            offsetLeft: ir.left - (pr.left + parent.clientLeft),
            offsetWidth: ir.width,
            offsetHeight: ir.height,
            boxWidth: parent.clientWidth,
          }
        })())
      btn.style.top = `${Math.round(off.top)}px`
      btn.style.right = `${Math.round(off.right)}px`
    }

    // 贴到 body 下的临时层？不 —— 按钮必须留在父级内，才能跟着弹窗一起滚动/裁剪。
    parent.appendChild(btn)
    place()

    // 输入框高度随字号/缩放进阶变化、父级宽度随窗口变化，都要重算
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null
    if (ro) {
      ro.observe(el)
      ro.observe(parent)
    }
    el.__pwdReveal = { btn, ro, parent, prevPaddingRight }
  },

  unmounted(el) {
    const state = el.__pwdReveal
    if (!state) return
    delete el.__pwdReveal
    const { btn, ro, parent, prevPaddingRight } = state
    if (ro) ro.disconnect()
    btn.remove()
    el.style.paddingRight = prevPaddingRight
    if (parent && parent.dataset.pwdParent === '1' && !parent.querySelector('.pwd-eye-btn')) {
      parent.style.position = ''
      delete parent.dataset.pwdParent
    }
  },
}

function applyState(btn, el, state) {
  el.type = state.type
  btn.innerHTML = state.icon
  btn.title = state.label
  btn.setAttribute('aria-label', state.label)
  btn.setAttribute('aria-pressed', state.pressed)
}
