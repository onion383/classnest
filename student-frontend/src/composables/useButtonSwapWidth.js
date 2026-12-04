// 按钮文案切换时的宽度平滑过渡（公用）。
//
// 来源：ExportExcel 的「导出 ↔ 导出中 N%」按钮。文案长短不同时直接渲染会让按钮瞬间跳宽；
// CSS 又不能 transition width:auto —— 所以用 canvas 按实际字体量出两段文案的像素宽，
// 显式写 width 再配 transition，两个方向都能平滑展开/收起。
//
// 用法：
//   const btnRef = ref(null)
//   const { style } = useButtonSwapWidth(btnRef,
//     () => ['全部导出', `导出筛选的 ${filteredTables.value.length} 张`],
//     () => !!keyword.value.trim(),
//   )
//   <button ref="btnRef" :style="style">{{ 当前文案 }}</button>
//
// 要点：
// · labels() 必须返回 **按宽到窄稳定** 的两段文案；第二段（busy）量一次做上限，
//   这样 busy 文案里的百分比/计数变化时宽度不再抖。
// · transition 走内联：主题层给所有 button 写了 color/background 过渡，只靠工具类会被覆盖。
// · html.no-animations 的 !important 会把时长压到 0，不用在这里另判。
import { ref, computed, onMounted, nextTick, watch } from 'vue'

// 与 ExportExcel 原实现同款曲线：0.22s cubic-bezier(0.22, 0.61, 0.36, 1)。
// 另带的 opacity/background/color 过渡是沿用原实现，保证按钮自身状态变化不生硬。
export const SWAP_WIDTH_TRANSITION =
  'width 0.22s cubic-bezier(0.22, 0.61, 0.36, 1), opacity 0.2s ease, background-color 0.2s ease, color 0.2s ease'

/**
 * @param {import('vue').Ref<HTMLElement|null>} btnRef 按钮模板 ref
 * @param {() => [string, string]} labels 量宽用的 [idle, busy] 文案（busy 取最长那版）
 * @param {() => boolean} busy 当前是否 busy 态（true 取第二段宽）
 * @param {import('vue').WatchSource} [remeasureOn] 字体/主题/显隐变化后重新量的触发源
 */
export function useButtonSwapWidth(btnRef, labels, busy, remeasureOn) {
  const widths = ref({ idle: 0, busy: 0 })
  let canvas = null

  function measure() {
    const el = btnRef.value
    if (!el) return
    const cs = getComputedStyle(el)
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
    if (!canvas) canvas = document.createElement('canvas')
    const c2d = canvas.getContext('2d')
    if (!c2d) return
    c2d.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const [idle, busyLabel] = labels()
    widths.value = {
      idle: Math.ceil(c2d.measureText(idle).width + pad) + 2,
      busy: Math.ceil(c2d.measureText(busyLabel).width + pad) + 2,
    }
  }

  onMounted(() => { nextTick(measure) })
  // 传可见性当触发源时，隐藏那一次不用量（ExportExcel 原实现也是只在变可见时量）
  if (remeasureOn) watch(remeasureOn, (v) => { if (v !== false) nextTick(measure) })

  const style = computed(() => {
    const w = busy() ? widths.value.busy : widths.value.idle
    if (!w) return {}
    return { width: `${w}px`, transition: SWAP_WIDTH_TRANSITION }
  })

  return { style, measure }
}
