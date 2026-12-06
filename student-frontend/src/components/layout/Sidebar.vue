<template>
  <div
    class="bg-sidebar text-text-inverse h-full p-4 flex flex-col sidebar-root"
    :class="collapsed ? 'w-16 sidebar-collapsed' : 'w-60'"
  >
    <h2
      class="app-name text-lg font-bold mb-6 flex items-center gap-2"
      :class="{ 'flex-col sidebar-header-collapsed': collapsed }"
    >
      <img src="/logo.webp" alt="logo" class="w-7 h-7 object-contain shrink-0" />
      <span v-if="!collapsed" class="truncate">班集</span>
      <button
        class="mode-toggle-btn mode-toggle-theme"
        :disabled="!nightSupported"
        :title="!nightSupported ? '当前主题暂不支持夜间模式' : (isNightPending ? '切换到日间模式' : '切换到夜间模式')"
        @click="toggleMode"
      >
        <IconGlyph name="sun" tint="current" glyph v-if="isNightPending" :size="15" :stroke-width="1.8" />
        <IconGlyph name="moon" tint="current" glyph v-else :size="15" :stroke-width="1.8" />
      </button>
      <button
        class="mode-toggle-btn"
        :title="collapsed ? '展开侧边栏' : '折叠侧边栏'"
        @click="toggleCollapsed"
      >
        <IconGlyph name="panelLeftOpen" tint="current" glyph v-if="collapsed" :size="15" :stroke-width="1.8" />
        <IconGlyph name="panelLeftClose" tint="current" glyph v-else :size="15" :stroke-width="1.8" />
      </button>
    </h2>
    <div class="sidebar-scroll-wrap flex-1 min-h-0">
      <nav ref="navRef" class="space-y-1 h-full overflow-y-auto sidebar-scroll app-custom-scroll" @pointerover="onNavOver">
        <template v-for="group in navGroups" :key="group.title">
        <div v-if="!collapsed" class="text-[11px] sidebar-group-title uppercase tracking-wider px-3 pt-1 pb-0.5">{{ group.title }}</div>
        <router-link
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          class="nav-item hover:bg-sidebar-hover transition-theme"
          :class="{ 'bg-sidebar-active': isSelected(item.to) }"
          :title="collapsed ? item.label : null"
          @pointerdown="onNavPointerDown($event, item.to)"
        >
          <!-- 图标走 IconGlyph 的名字查找：原来这里是 <component :is="item.lucide">，
               把 lucide 组件当数据塞在 config/searchIndex.js 里，等于每个导航项都是一个
               interop 边界。改成名字后，nav 数据里只留 icon: 'students' 这种字符串。 -->
          <IconGlyph
            v-if="iconStyle === 'color'"
            :name="item.icon"
            :size="16"
            :stroke-width="2"
            tint="current"
            glyph
            class="icon-color"
            :style="{ color: item.color }"
          />
          <span v-else class="nav-emoji">{{ item.emoji }}</span>
          <span v-if="!collapsed" class="nav-label">{{ item.label }}</span>
        </router-link>
        <div class="border-t border-white/10 my-2"></div>
      </template>
      </nav>
      <CustomScrollbar :target="navRef" />
    </div>
  </div>
</template>

<script setup vapor>
import { ref, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { storeToRefs } from 'pinia'
import { PAGE_GROUPS as navGroups } from '../../config/searchIndex.js'
import { useThemeStore } from '../../stores/theme'
import { prefetchRoute } from '../../utils/routePrefetch.js'
import IconGlyph from '../../components/base/IconGlyph.vue'
import CustomScrollbar from '../../components/base/CustomScrollbar.vue'
import { useDisposables } from '../../utils/disposables.js'

const router = useRouter()
const route = useRoute()

/* 选中态：按下即高亮（乐观更新），不等路由切换完成才移动。
   router-link 的 active-class 要等导航 resolve（懒加载挂载/数据请求）后才生效，
   在大页面上会明显「点了没反应」，故这里自己判定：
   有按下目标时以它为准（保证同时只有一个高亮），路由真正切换后再交回 route.path。 */
const pendingPath = ref(null)
function onNavPointerDown(e, to) {
  if (e.button !== 0) return // 仅左键
  pendingPath.value = to === route.path ? null : to
}
watch(() => route.path, () => { pendingPath.value = null })
function isSelected(to) {
  return (pendingPath.value ?? route.path) === to
}

// 图标样式跟随主题设置：'lucide' 线性图标 | 'emoji' 表情
const themeStore = useThemeStore()
const { iconStyle, isNightPending, nightSupported } = storeToRefs(themeStore)
// 全局日/夜切换（base / glass / glass2 支持）
const { toggleMode } = themeStore

function onNavOver(e) {
  const link = e.target.closest('a[href]')
  if (!link) return
  prefetchRoute(router, link.getAttribute('href'))
}

/* 侧边栏折叠：折叠后仅保留图标，状态写入 localStorage 记忆 */
const COLLAPSE_KEY = 'app-sidebar-collapsed'
const collapsed = ref(localStorage.getItem(COLLAPSE_KEY) === '1')

/* 内容区宽度逐帧变化有两个来源：侧栏折叠、拖窗口改大小。两者都会让表格文字
   每帧重新换行重排，所以 styles/index.css 在「布局变动窗口」里把 <table> 钉在
   起始宽度、并让表格内容淡出（露出外层容器现成的那块玻璃），结束按终态一次性排布。
   列表型 / 网格型表格通用。这里只负责发/收 <html> 上的窗口标记与起始宽度变量，
   不碰任何表格组件，也不动布局。 */
const MASK_CLASS = 'sidebar-collapsing'
const MASK_DIR_COLLAPSED = 'sidebar-to-collapsed'
const MASK_DIR_EXPANDED = 'sidebar-to-expanded'
const MASK_MS = 170            // 侧栏 width 过渡 150ms + 20ms 余量
const WINDOW_CLASS = 'window-resizing'
const WINDOW_IDLE_MS = 180     // 与 usePhotoTimeline 的 RESIZE_IDLE_MS 同口径
const d = useDisposables()
const endCollapseMask = d.defer()
const endWindowResize = d.defer()
function clearMask() {
  document.documentElement.classList.remove(MASK_CLASS, MASK_DIR_COLLAPSED, MASK_DIR_EXPANDED)
}
function toggleCollapsed() {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0')
  if (document.documentElement.classList.contains('no-animations')) {
    clearMask()
    endCollapseMask.cancel()
    return
  }
  // 连点折叠/展开：defer 每次自动取消上一次排期，class 保持到最后一轮的尾巴。
  // 方向 class 让 CSS 知道起始侧栏宽是 240 还是 64，好把表格宽度钉在起始值。
  const root = document.documentElement
  root.classList.remove(MASK_DIR_COLLAPSED, MASK_DIR_EXPANDED)
  root.classList.add(MASK_CLASS, collapsed.value ? MASK_DIR_COLLAPSED : MASK_DIR_EXPANDED)
  endCollapseMask(clearMask, MASK_MS)
}

/* 拖窗口改大小：与折叠共用同一套 CSS 冻结规则，但有三点不同：
   ① resize 没有明确终点，用「最后一次事件后静默 180ms」判定松手（折叠是 150ms 定时）；
   ② **不能跳过 no-animations** —— 关动画只压 CSS 过渡，拖窗口照样逐帧发 resize 事件；
   ③ 起始宽度是实时值，纯 CSS 算不出：只在**进入窗口的第一帧**量一次当前表格宽度，
      之后每帧只重排期、不再读 DOM（避免每帧 getBoundingClientRect 强制同步布局）。 */
function onWindowResize() {
  const root = document.documentElement
  if (!root.classList.contains(WINDOW_CLASS)) {
    const table = document.querySelector('.table-scroll-wrapper table, .grid-view-container table')
    if (table) root.style.setProperty('--win-freeze-w', Math.round(table.getBoundingClientRect().width) + 'px')
  }
  root.classList.add(WINDOW_CLASS)
  endWindowResize(() => {
    root.classList.remove(WINDOW_CLASS)
    root.style.removeProperty('--win-freeze-w')
  }, WINDOW_IDLE_MS)
}
d.listen(window, 'resize', onWindowResize, { passive: true })

const navRef = ref(null)
</script>

<style scoped>
/* 隐藏原生滚动条：Chromium 里它的悬停颜色无法过渡，改用下面的 DOM 滚动条。
   各主题文件在 :root / `*` 上声明了非 auto 的 scrollbar-width、scrollbar-color，
   Chromium 会因此忽略 ::-webkit-scrollbar 皮肤；这里用 !important 把两轴一起收掉
   （导航区没有横向滚动，收掉没有副作用）。 */
.sidebar-scroll {
  scrollbar-width: none !important;
  scrollbar-color: transparent transparent !important;
  -ms-overflow-style: none;
}
.sidebar-scroll::-webkit-scrollbar {
  width: 0 !important;
  height: 0 !important;
}
/* 展开态给滚动条留内边距：12px 让位给轨道，另外 8px 是真空隙，
   导航项和选中块都不会贴着滑块。 */
.sidebar-root:not(.sidebar-collapsed) .sidebar-scroll {
  padding-right: 20px;
}
.sidebar-scroll-wrap {
  position: relative;
}
/* 导航项：图标 + 文字垂直居中，图标与文字间距固定，去掉链接下划线。
   过渡覆盖 background/border/color/box-shadow/border-radius/transform（Tailwind transition-theme
   不含 transform，若无则 active 的 translateY 会硬跳）。backdrop-filter 逐帧重绘代价高，
   不加入过渡（避免顿挫），仅让颜色/阴影/位移平滑。 */
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  text-decoration: none;
  /* padding 也纳入过渡：折叠/展开时图标靠 padding-left 平滑移动，避免瞬跳 */
  transition-property: background-color, border-color, color, box-shadow, border-radius, transform, padding-left, padding-right;
  transition-duration: 100ms;
  transition-timing-function: ease-out;
  /* 原常驻 will-change: background-color, color, box-shadow, transform 已移除：
     它会让 13 个导航项长期各占一个合成层，而 100ms 的颜色/阴影过渡无需 GPU 提升。 */
}
.nav-item svg,
.nav-item .nav-emoji {
  flex-shrink: 0;
}
/* 命中区补缝：手型光标只跟着每个导航项自己的盒子走，而 nav 上的 space-y-1 在
   相邻两项之间留了 4px 间距 —— 那 4px 不属于任何 <a>，鼠标沿列表缓慢移动时
   光标就在这条细缝里掉回默认箭头，挪回来又变手型。
   这里用一层不画背景、不改盒模型的伪元素把命中区向下多撑 5px（4px 缝隙 + 1px
   亚像素余量）：相邻两项的手型区在缝里接上，点击也落到上一项，视觉与布局不变。
   伪元素超出到下一项顶部的那 1px 无害：后面的导航项在绘制顺序上更靠前，
   命中判定仍归下一项。::before 已被选中态左色条占用（theme-base / base-accent），故用 ::after。
   注意左右不外扩：手型区必须与高亮块的左右边缘重合，否则会在留白里多出一条看不见的切换线。 */
.nav-item {
  position: relative;
  cursor: pointer;
}
.nav-item::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: -5px;
}
/* Emoji 图标：与 :size="16" 的 IconGlyph **物理等宽**。
   原来写 20px，而 .nav-item 是 flex + gap:10px，切换图标样式时
   文字会横向跳 4px；改成 16px 后两档盒子一致。
   font-size 保留 14px 是视觉取舍（emoji 字形比线框图标饱满），不影响布局宽度。 */
.nav-emoji {
  width: 16px;
  text-align: center;
  font-size: 14px;
  line-height: 1;
}

/* ==================== 折叠 ====================
   要让「宽度 240↔64」与「内部布局 行排↔竖排」两件事同步，否则布局瞬变会
   形成跳动。做法：
   1) 根节点宽度平滑过渡，并 overflow:hidden —— 展开时文字以 nowrap 溢出，
      被容器裁掉后随宽度增长逐步「揭示」，不再换行撑高；
   2) 头部固定高度并过渡：展开 28px（一行）、折叠 96px（logo 28 + 按钮 26×2
       + 间距 8×2），高度变化平滑带动下方导航区平稳移动；
   3) 导航项图标靠 padding-left 过渡平移，取代无过渡的 justify-content 居中。 */
.sidebar-root {
  transition: width 0.15s ease;
  overflow: hidden;
}
.sidebar-root > h2 {
  transition: height 0.15s ease;
  overflow: hidden;
}
.sidebar-root:not(.sidebar-collapsed) > h2 {
  height: 28px;
}
.sidebar-collapsed > h2 {
  height: 96px;
}
/* 文字一律不换行（配合根节点裁剪，形成平滑揭示），避免换行把行高撑大 */
.sidebar-group-title,
.nav-label {
  white-space: nowrap;
}
/* 折叠后导航项只留图标：左右内边距收窄到 8px，使 16px 图标在 64px 栏内居中；
   展开态为 12px，两者之间的差值由上面的 padding 过渡平滑衔接。 */
.sidebar-collapsed .nav-item {
  padding-left: 8px;
  padding-right: 8px;
}
/* 顶部两个按钮：展开态下第一个占满左侧剩余空间（沿用全局 margin-left:auto），
   第二个紧跟其后不再撑开；折叠态为竖排，两个按钮都取消 auto 边距以居中。
   这两条选择器特异性均高于 theme-*-night.css 的 `:root .bg-sidebar .mode-toggle-btn`(0,3,0)，
   确保覆盖生效。 */
.sidebar-root .mode-toggle-btn + .mode-toggle-btn {
  margin-left: 0;
}
.sidebar-header-collapsed button.mode-toggle-btn {
  margin-left: 0;
}
</style>