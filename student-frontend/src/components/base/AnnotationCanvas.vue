<template>
  <!-- 批注画布：三层（底图 / 荧光笔 / 画笔）+ 可拖拽工具栏。
       宿主只负责给底图 image、决定何时铺画（ready）、以及主按钮的出口（ok / close）；
       抓屏与导出后的去向都不在这里 —— 屏幕注释落盘、AI 截屏发附件共用这一份批注能力。 -->
  <div class="annotation-root" :class="{ 'is-overlay': overlayMode, 'tb-glass-host': overlayMode }">
    <div
      class="canvas-area"
      :style="{ pointerEvents: drawEnabled ? 'auto' : 'none', clipPath: clipRectStyle }"
      ref="canvasArea"
      @pointerdown="onCanvasPointerDown"
    >
      <canvas ref="bgCanvas" class="bg-canvas"></canvas>
      <canvas ref="hlCanvas" class="hl-canvas" :style="{ opacity: HL_OPACITY }"></canvas>
      <canvas
        ref="drawCanvas"
        class="draw-canvas"
        :style="{ cursor: eraserCursor }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @lostpointercapture="onPointerUp"
        @contextmenu.prevent
      ></canvas>
    </div>

    <div
      class="note-toolbar"
      ref="toolbarRef"
      :style="{ left: toolbarPos.x + 'px', top: toolbarPos.y + 'px' }"
    >
      <div class="tb-drag-bar" @pointerdown="onToolbarDragStart">
        <div class="tb-drag-dot"></div>
      </div>
      <div class="tb-body">
        <div class="tb-group">
          <button
            v-if="reselectLabel"
            class="tb-btn"
            :class="{ active: selecting }"
            @click.stop="subTool = null; $emit('reselect')"
          >
            <IconGlyph name="search" :size="16" class="tb-icon" glyph />
            <span class="tb-label">{{ reselectLabel }}</span>
          </button>
          <button
            class="tb-btn"
            :class="{ active: !isEraser && !isShape && !selecting }"
            @click.stop="toggleSub('brush'); $emit('tool-activate')"
          >
            <IconGlyph name="brush" :size="16" class="tb-icon" glyph />
            <span class="tb-label">画笔</span>
          </button>
          <button
            class="tb-btn"
            :class="{ active: isShape && !selecting }"
            @click.stop="toggleSub('shape'); $emit('tool-activate')"
          >
            <IconGlyph name="square" :size="16" class="tb-icon" glyph />
            <span class="tb-label">形状</span>
          </button>
          <button
            class="tb-btn"
            :class="{ active: isEraser && !selecting }"
            @click.stop="toggleSub('eraser'); $emit('tool-activate')"
          >
            <IconGlyph name="eraser" :size="16" class="tb-icon" glyph />
            <span class="tb-label">橡皮擦</span>
          </button>
          <button class="tb-btn" @click="$emit('ok')">
            <IconGlyph :name="okIcon" :size="16" class="tb-icon" glyph />
            <span class="tb-label">{{ okLabel }}</span>
          </button>
          <button class="tb-btn" @click="$emit('close')">
            <IconGlyph :name="closeIcon" :size="16" class="tb-icon" glyph />
            <span class="tb-label">{{ closeLabel }}</span>
          </button>
        </div>
      </div>
    </div>

    <Transition name="tb-sub-pop">
      <div
        v-if="subTool"
        :key="subTool"
        class="tb-sub-float"
        ref="subRef"
        :style="subStyle"
        @pointerdown.stop
      >
        <template v-if="subTool === 'brush'">
          <div class="tb-sub-row">
            <button
              v-for="t in brushTools"
              :key="t.id"
              class="tb-btn-sub"
              :class="{ active: currentTool === t.id }"
              @click="currentTool = t.id"
            >
              <IconGlyph :name="t.id" :size="14" class="tb-icon-sm" glyph />
              <span class="tb-label">{{ t.name }}</span>
            </button>
          </div>
          <div class="tb-sub-row">
            <span class="tb-sub-label">粗细</span>
            <input type="range" min="1" max="30" v-model.number="brushSize" class="tb-slider" aria-label="画笔粗细" />
            <span class="tb-size">{{ brushSize }}</span>
          </div>
          <div class="tb-sub-row">
            <ColorSwatch v-model="brushColor" :presetColors="['#ef4444', '#000000', '#3b82f6']" />
          </div>
        </template>
        <template v-if="subTool === 'shape'">
          <div class="tb-sub-row">
            <button
              v-for="t in shapeTools"
              :key="t.id"
              class="tb-btn-sub"
              :class="{ active: currentTool === t.id }"
              @click="currentTool = t.id"
            >
              <IconGlyph :name="t.icon" :size="14" class="tb-icon-sm" glyph />
              <span class="tb-label">{{ t.name }}</span>
            </button>
          </div>
          <div class="tb-sub-row">
            <span class="tb-sub-label">粗细</span>
            <input type="range" min="1" max="20" v-model.number="brushSize" class="tb-slider" aria-label="图形线宽" />
            <span class="tb-size">{{ brushSize }}</span>
          </div>
          <div class="tb-sub-row">
            <ColorSwatch v-model="brushColor" :presetColors="['#ef4444', '#000000', '#3b82f6']" />
          </div>
        </template>
        <template v-if="subTool === 'eraser'">
          <div class="tb-sub-row">
            <span class="tb-sub-label">大小</span>
            <input type="range" min="5" max="40" v-model.number="eraserSize" class="tb-slider" aria-label="橡皮大小" />
            <span class="tb-size">{{ eraserSize }}</span>
          </div>
        </template>
      </div>
    </Transition>
  </div>
</template>

<script setup vapor>
import { ref, reactive, computed, watch, onUnmounted, nextTick } from 'vue'
import ColorSwatch from './ColorSwatch.vue'
import IconGlyph from './IconGlyph.vue'
import { calcW, drawCurveSegment } from '../../subwindows/widget/Note.curve.js'
import { useDisposables } from '../../utils/disposables.js'

const props = defineProps({
  // 底图（已解码的 Image 对象）。公共组件不负责抓屏/解码，宿主给什么就画什么。
  image: { type: Object, default: null },
  // 宿主确认可以铺画的时机：Note 等整屏切换完成，AI 等框选动画就绪。
  ready: { type: Boolean, default: false },
  okLabel: { type: String, default: '保存' },
  closeLabel: { type: String, default: '关闭' },
  okIcon: { type: String, default: 'save' },
  closeIcon: { type: String, default: 'close' },
  // 选区矩形（视口 CSS 像素 {x,y,w,h}），提供时工具栏初始锚定到选区旁边；
  // Note 不传 → 维持左下角。这样 AI 框选后编辑栏直接出现在所选区域附近。
  anchorRect: { type: Object, default: null },
  // overlay 模式：画布 1:1 铺满视口、透明底、不画自己的底图（底图由宿主的冻结全屏截图提供），
  // 批注层与冻结图同坐标系对齐；导出时只导出批注层，由宿主按选区裁切合成。
  overlayMode: { type: Boolean, default: false },
  // 画布是否拦截指针：false 时事件穿透给下层（AI 选区态仍可拖动重选），
  // 选完区宿主自动置 true 进入画笔态。非 overlay 模式恒为 true。
  drawEnabled: { type: Boolean, default: true },
  // 提供时工具栏多一个「重选」按钮，点击 emit('reselect')（AI 选区用）。
  reselectLabel: { type: String, default: '' },
  // 选区态（AI）：重选按钮高亮、画笔不高亮；与 drawEnabled 反向，由宿主状态机驱动。
  selecting: { type: Boolean, default: false },
})
const emit = defineEmits(['painted', 'ok', 'close', 'reselect', 'tool-activate'])

// 荧光笔不透明度：屏幕用 CSS opacity（整层变淡，交叠处不越描越黑），
// 导出时按同值 globalAlpha 合成 —— 两处必须同一个值，否则导出图里高亮是不透明实色。
const HL_OPACITY = 0.35
const MAX_CANVAS_EDGE = 2200

const canvasArea = ref(null)
const bgCanvas = ref(null)
const hlCanvas = ref(null)
const drawCanvas = ref(null)
const toolbarRef = ref(null)
const subRef = ref(null)
const toolbarPos = reactive({ x: 20, y: Math.max(0, window.innerHeight - 60 - 20) })

const currentTool = ref('ballpoint')
const brushColor = ref('#ef4444')
const brushSize = ref(3)
const eraserSize = ref(20)
const subTool = ref(null) // null | 'brush' | 'shape' | 'eraser'
const isEraser = computed(() => currentTool.value === 'eraser')
const isShape = computed(() => ['rectangle', 'circle', 'line'].includes(currentTool.value))

// overlay 模式：批注层只显示/命中选区矩形，画笔不得超出暗罩挖洞范围（selecting 选区态不裁，
// 让整屏可见供框选）。导出时 exportCanvas(rect) 用同一矩形裁切，显示与产物一致。
const clipRectStyle = computed(() => {
  if (!props.overlayMode || !props.anchorRect || props.selecting) return 'none'
  const { x, y, w, h } = props.anchorRect
  return `inset(${Math.max(0, y)}px ${Math.max(0, window.innerWidth - x - w)}px ${Math.max(0, window.innerHeight - y - h)}px ${Math.max(0, x)}px)`
})

const eraserCursor = computed(() => {
  if (!isEraser.value) return 'crosshair'
  const s = Math.max(eraserSize.value, 12)
  const r = s / 2
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}"><circle cx="${r}" cy="${r}" r="${r - 1}" fill="rgba(128,128,128,0.2)" stroke="rgba(128,128,128,0.4)" stroke-width="1"/></svg>`
  return `url(data:image/svg+xml;base64,${btoa(svg)}) ${r} ${r}, auto`
})

const brushTools = [
  { id: 'ballpoint', name: '圆珠笔' },
  { id: 'pen', name: '钢笔' },
  { id: 'highlighter', name: '荧光笔' },
]
const shapeTools = [
  { id: 'rectangle', name: '矩形', icon: 'square' },
  { id: 'circle', name: '圆形', icon: 'circle' },
  { id: 'line', name: '直线', icon: 'line' },
]

const subStyle = computed(() => {
  if (!toolbarRef.value) return { display: 'none' }
  const tbW = toolbarRef.value.offsetWidth
  const gap = 8
  return {
    left: toolbarPos.x + 'px',
    bottom: (window.innerHeight - toolbarPos.y + gap) + 'px',
    minWidth: tbW + 'px',
  }
})

function toggleSub(tool) {
  if (tool === 'eraser') {
    currentTool.value = 'eraser'
  } else if (tool === 'shape') {
    // 从画笔/橡皮擦切到形状，默认选矩形；已在某个形状上则保持不变
    if (!isShape.value) currentTool.value = 'rectangle'
  } else if (currentTool.value === 'eraser' || isShape.value) {
    currentTool.value = 'ballpoint'
  }
  subTool.value = subTool.value === tool ? null : tool
}

// 多指书写：每根手指/笔各一套独立缓冲，按 pointerId 分桶。
// cfg=下笔瞬间的工具快照；buf=Catmull-Rom 点缓冲；widths=宽度平滑；
// target=荧光笔→hlCanvas，其余→drawCanvas；scale=canvas 内部分辨率/CSS 尺寸。
const strokes = new Map()
// 形状拖拽预览：下笔时给 drawCanvas 拍快照，拖动中先还原快照再画当前形状，
// 避免预览帧叠加；松手定稿。画在 drawCanvas 上，随 exportCanvas 一起发出，橡皮擦也能擦。
let shapeDraft = null
let canvasRect = null
let canvasW = 0, canvasH = 0

// 工具栏拖拽
let tbDragging = false, tbStart = { x: 0, y: 0 }, tbPosStart = { x: 0, y: 0 }
let toolbarPlaced = false
const disposables = useDisposables()

function onToolbarDragStart(e) {
  if (e.target.tagName === 'INPUT') return
  if (tbDragging) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  e.preventDefault()
  tbDragging = true
  const pid = e.pointerId
  tbStart = { x: e.clientX, y: e.clientY }
  tbPosStart = { x: toolbarPos.x, y: toolbarPos.y }
  let cancelMove = null, cancelUp = null, cancelCancel = null
  const onMove = (ev) => {
    if (!tbDragging || ev.pointerId !== pid || !toolbarRef.value) return
    const w = toolbarRef.value.offsetWidth
    const h = toolbarRef.value.offsetHeight
    let nx = tbPosStart.x + ev.clientX - tbStart.x
    let ny = tbPosStart.y + ev.clientY - tbStart.y
    nx = Math.max(0, Math.min(nx, window.innerWidth - w))
    ny = Math.max(0, Math.min(ny, window.innerHeight - h))
    toolbarPos.x = nx
    toolbarPos.y = ny
  }
  const onUp = (ev) => {
    if (ev && ev.pointerId !== pid) return
    tbDragging = false
    toolbarPlaced = true
    if (cancelMove) cancelMove()
    if (cancelUp) cancelUp()
    if (cancelCancel) cancelCancel()
    cancelMove = null; cancelUp = null; cancelCancel = null
  }
  cancelMove = disposables.listen(document, 'pointermove', onMove)
  cancelUp = disposables.listen(document, 'pointerup', onUp)
  cancelCancel = disposables.listen(document, 'pointercancel', onUp)
}

function toolCfg() {
  const s = eraserSize.value
  const b = brushSize.value
  switch (currentTool.value) {
    case 'ballpoint': return { w: b, minW: b, maxW: b, color: brushColor.value, alpha: 1 }
    case 'pen': return { w: b, minW: Math.max(1, b / 4), maxW: b, color: brushColor.value, alpha: 1 }
    case 'highlighter': return { w: b, minW: b, maxW: b, color: brushColor.value, alpha: 1 }
    case 'eraser': return { w: s, minW: s, maxW: s, color: '#000', alpha: 1, isEraser: true }
    default: return { w: 3, minW: 3, maxW: 3, color: '#000', alpha: 1 }
  }
}

function pos(e) {
  const r = canvasRect || drawCanvas.value.getBoundingClientRect()
  const sx = r.width > 0 ? canvasW / r.width : 1
  const sy = r.height > 0 ? canvasH / r.height : 1
  return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy }
}

function eraseAt(x, y, w) {
  ;[drawCanvas.value, hlCanvas.value].forEach(c => {
    const ec = c.getContext('2d')
    ec.globalCompositeOperation = 'destination-out'
    ec.beginPath()
    ec.arc(x, y, w / 2, 0, Math.PI * 2)
    ec.fill()
    ec.globalCompositeOperation = 'source-over'
  })
}

function drawSegment(st, p0, p1, p2, p3) {
  if (st.isEraser) {
    ;[drawCanvas.value, hlCanvas.value].forEach(c => {
      const ec = c.getContext('2d')
      ec.globalCompositeOperation = 'destination-out'
      ec.strokeStyle = 'rgba(0,0,0,1)'
      ec.lineCap = 'round'; ec.lineJoin = 'round'
      drawCurveSegment(ec, p0, p1, p2, p3)
      ec.globalCompositeOperation = 'source-over'
    })
    return
  }
  const ctx = st.target.getContext('2d')
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'
  ctx.strokeStyle = st.cfg.color
  ctx.globalAlpha = st.cfg.alpha
  drawCurveSegment(ctx, p0, p1, p2, p3)
  ctx.globalAlpha = 1
}

function drawShape(ctx, tool, a, b, color, width) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, width)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (tool === 'line') {
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
  } else if (tool === 'rectangle') {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
    ctx.rect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y))
  } else if (tool === 'circle') {
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2
    const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2)
  }
  ctx.stroke()
  ctx.restore()
}

function snapshotDrawCanvas() {
  const snap = document.createElement('canvas')
  snap.width = canvasW
  snap.height = canvasH
  snap.getContext('2d').drawImage(drawCanvas.value, 0, 0)
  return snap
}

function onPointerDown(e) {
  if (!props.overlayMode && !props.image) return
  if (strokes.has(e.pointerId) || shapeDraft) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  const r = drawCanvas.value.getBoundingClientRect()
  canvasRect = { left: r.left, top: r.top, width: r.width, height: r.height }
  const p = pos(e)
  // 形状工具：一次拖拽成形，走独立预览分支，不进连续笔迹缓冲
  if (isShape.value) {
    shapeDraft = {
      pointerId: e.pointerId,
      tool: currentTool.value,
      color: brushColor.value,
      width: brushSize.value,
      start: p,
      snapshot: snapshotDrawCanvas(),
    }
    try { drawCanvas.value.setPointerCapture(e.pointerId) } catch (_) { /* best-effort */ }
    return
  }
  const cfg = toolCfg()
  const st = {
    cfg,
    isEraser: !!cfg.isEraser,
    target: currentTool.value === 'highlighter' ? hlCanvas.value : drawCanvas.value,
    buf: [
      { x: p.x, y: p.y, w: cfg.w, time: e.timeStamp },
      { x: p.x, y: p.y, w: cfg.w, time: e.timeStamp },
    ],
    widths: [cfg.w],
    scale: r.width > 0 ? canvasW / r.width : 1,
  }
  strokes.set(e.pointerId, st)
  try { drawCanvas.value.setPointerCapture(e.pointerId) } catch (_) { /* best-effort */ }
  if (st.isEraser) {
    eraseAt(p.x, p.y, cfg.w)
  } else {
    const ctx = st.target.getContext('2d')
    ctx.beginPath()
    ctx.fillStyle = cfg.color
    ctx.arc(p.x, p.y, cfg.w / 2, 0, Math.PI * 2)
    ctx.fill()
  }
}

function onPointerMove(e) {
  if (shapeDraft && shapeDraft.pointerId === e.pointerId) {
    const ctx = drawCanvas.value.getContext('2d')
    ctx.clearRect(0, 0, canvasW, canvasH)
    ctx.drawImage(shapeDraft.snapshot, 0, 0)
    drawShape(ctx, shapeDraft.tool, shapeDraft.start, pos(e), shapeDraft.color, shapeDraft.width)
    return
  }
  const st = strokes.get(e.pointerId)
  if (!st) return
  const p = pos(e)
  const now = e.timeStamp
  const lastPt = st.buf[st.buf.length - 1]
  const dt = Math.max(now - lastPt.time, 1)
  const dist = Math.hypot(p.x - lastPt.x, p.y - lastPt.y) / st.scale
  let width = calcW(dist / dt, st.cfg)
  st.widths.push(width)
  if (st.widths.length > 4) st.widths.shift()
  width = st.widths.reduce((a, b) => a + b, 0) / st.widths.length
  st.buf.push({ x: p.x, y: p.y, w: width, time: now })
  if (st.buf.length > 5) st.buf.shift()
  if (st.buf.length >= 4) {
    const n = st.buf.length
    drawSegment(st, st.buf[n - 4], st.buf[n - 3], st.buf[n - 2], st.buf[n - 1])
  }
}

function onPointerUp(e) {
  if (shapeDraft && shapeDraft.pointerId === e.pointerId) {
    // 松手定稿：还原快照 + 画最终形状（拖动中最后一帧已是最终态，这里兜底一次单击不出图形的情况）
    const ctx = drawCanvas.value.getContext('2d')
    ctx.clearRect(0, 0, canvasW, canvasH)
    ctx.drawImage(shapeDraft.snapshot, 0, 0)
    drawShape(ctx, shapeDraft.tool, shapeDraft.start, pos(e), shapeDraft.color, shapeDraft.width)
    shapeDraft = null
    return
  }
  const st = strokes.get(e.pointerId)
  if (!st) return
  strokes.delete(e.pointerId)
  const n = st.buf.length
  if (n < 3) return
  drawSegment(st, st.buf[n - 3], st.buf[n - 2], st.buf[n - 1], st.buf[n - 1])
}

function onCanvasPointerDown(e) {
  if (toolbarRef.value && toolbarRef.value.contains(e.target)) return
  if (subRef.value && subRef.value.contains(e.target)) return
  subTool.value = null
}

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
      window.removeEventListener('resize', onResize)
      resolve()
    }
    const onResize = () => requestAnimationFrame(finish)
    timer = setTimeout(finish, 250)
    window.addEventListener('resize', onResize)
  })
}

function fitCanvas() {
  if (!canvasArea.value) return
  const area = canvasArea.value
  const aw = area.clientWidth, ah = area.clientHeight
  const dpr = window.devicePixelRatio || 1
  let displayW, displayH, ox, oy, targets
  if (props.overlayMode) {
    // overlay 模式：画布 1:1 对齐视口（与宿主的冻结全屏截图同坐标系），不画底图。
    // 这样批注坐标 = 视口 CSS 像素，选区矩形可直接用于裁切批注层。
    canvasW = Math.max(1, Math.round(aw * dpr))
    canvasH = Math.max(1, Math.round(ah * dpr))
    displayW = aw; displayH = ah; ox = 0; oy = 0
    targets = [hlCanvas.value, drawCanvas.value]
  } else {
    if (!props.image) return
    const iw = props.image.naturalWidth
    const ih = props.image.naturalHeight
    const longEdge = Math.max(iw, ih)
    const visibleLong = Math.max(aw, ah)
    const cap = visibleLong > 0 ? Math.round(visibleLong * dpr) : MAX_CANVAS_EDGE
    const targetLong = Math.max(1, Math.min(longEdge, cap, MAX_CANVAS_EDGE))
    const ratio = targetLong / longEdge
    canvasW = Math.max(1, Math.round(iw * ratio))
    canvasH = Math.max(1, Math.round(ih * ratio))
    const scale = Math.min(aw / iw, ah / ih)
    displayW = Math.floor(iw * scale)
    displayH = Math.floor(ih * scale)
    ox = Math.floor((aw - displayW) / 2)
    oy = Math.floor((ah - displayH) / 2)
    targets = [bgCanvas.value, hlCanvas.value, drawCanvas.value]
  }
  targets.forEach(c => {
    if (!c) return
    if (c.width !== canvasW || c.height !== canvasH) {
      c.width = canvasW
      c.height = canvasH
    }
    c.style.width = displayW + 'px'
    c.style.height = displayH + 'px'
    c.style.left = ox + 'px'
    c.style.top = oy + 'px'
  })
  if (!props.overlayMode) bgCanvas.value.getContext('2d').drawImage(props.image, 0, 0, canvasW, canvasH)
}

function placeToolbar() {
  if (toolbarPlaced || !toolbarRef.value) return
  const w = toolbarRef.value.offsetWidth
  const h = toolbarRef.value.offsetHeight
  const a = props.anchorRect
  if (a) {
    // 锚定到选区旁边：右缘对齐选区右缘，放选区正下方；下方放不下则翻到上方，再夹紧到视口内。
    const gap = 12
    let x = a.x + a.w - w
    let y = a.y + a.h + gap
    if (y + h > window.innerHeight - 8) y = a.y - h - gap
    x = Math.max(8, Math.min(x, window.innerWidth - w - 8))
    y = Math.max(8, Math.min(y, window.innerHeight - h - 8))
    toolbarPos.x = x
    toolbarPos.y = y
  } else {
    toolbarPos.x = 20
    toolbarPos.y = Math.max(0, window.innerHeight - h - 20)
  }
  toolbarPlaced = true
}

let ro = null
let disposed = false
disposables.add(() => { disposed = true; if (ro) { ro.disconnect(); ro = null } })

function observeCanvas() {
  if (ro || !canvasArea.value) return
  ro = new ResizeObserver(() => {
    if (props.overlayMode || props.image) fitCanvas()
    placeToolbar()
  })
  ro.observe(canvasArea.value)
}

watch(() => props.ready, async (ready) => {
  if (!ready) return
  if (!props.overlayMode && !props.image) return
  // AI 侧 ready 是常量 true，immediate 这次回调发生在 setup 阶段、模板 ref 还没挂载。
  // 必须等 nextTick 再取 canvasArea / toolbarRef，否则 observeCanvas/fitCanvas 直接 return，
  // 画布停在默认 300x150 左上角 —— 表现就是「选完区却画不出来」。
  await nextTick()
  if (disposed) return
  observeCanvas()
  if (!props.overlayMode) await waitForFullscreenViewport()
  fitCanvas()
  placeToolbar()
  // 等一帧让画布帧提交合成，再通知宿主淡入
  await new Promise((resolve) => requestAnimationFrame(resolve))
  if (disposed) return
  emit('painted')
}, { immediate: true })

// 重新选区后编辑栏跟着新选区重新锚定（只动工具栏，不碰已画的批注层）
watch(() => props.anchorRect, () => {
  if (!props.overlayMode || !toolbarRef.value) return
  toolbarPlaced = false
  placeToolbar()
})

// 导出合成：
// · 普通模式（Note）：底图 + 荧光笔层（按 HL_OPACITY）+ 画笔层，宿主自己决定去向。
// · overlay 模式（AI）：只导出批注层（透明底 + 荧光笔 + 画笔），可按选区 rect（视口 CSS 像素）
//   裁出对应区域；宿主把宿主的冻结图按同一 rect 裁出后叠上这层即为最终图片。
function exportCanvas(rect) {
  if (!canvasW) return null
  const tc = document.createElement('canvas')
  tc.width = canvasW
  tc.height = canvasH
  const ctx = tc.getContext('2d')
  if (!props.overlayMode) {
    if (!props.image) return null
    ctx.drawImage(props.image, 0, 0, canvasW, canvasH)
  }
  ctx.globalAlpha = HL_OPACITY
  ctx.drawImage(hlCanvas.value, 0, 0)
  ctx.globalAlpha = 1
  ctx.drawImage(drawCanvas.value, 0, 0)
  if (props.overlayMode && rect) {
    const sx = canvasW / (canvasArea.value ? canvasArea.value.clientWidth : window.innerWidth)
    const sy = canvasH / (canvasArea.value ? canvasArea.value.clientHeight : window.innerHeight)
    const out = document.createElement('canvas')
    out.width = Math.max(1, Math.round(rect.w * sx))
    out.height = Math.max(1, Math.round(rect.h * sy))
    out.getContext('2d').drawImage(
      tc, Math.round(rect.x * sx), Math.round(rect.y * sy), out.width, out.height,
      0, 0, out.width, out.height
    )
    return out
  }
  return tc
}

// 清空批注层（重选时调用：选区变了，旧笔迹不该留在新选区里）
function clearAnnotations() {
  ;[hlCanvas.value, drawCanvas.value].forEach(c => {
    if (!c) return
    c.getContext('2d').clearRect(0, 0, c.width, c.height)
  })
  strokes.clear()
  shapeDraft = null
}

onUnmounted(() => { /* 拖拽监听 / ResizeObserver 由资源表统一释放 */ })

defineExpose({ exportCanvas, clearAnnotations })
</script>

<style scoped>
.annotation-root { position: fixed; inset: 0; }
/* overlay 模式：根节点不拦指针，事件穿透给下层的选区遮罩；工具栏单独收指针 */
.annotation-root.is-overlay { pointer-events: none; }
.annotation-root.is-overlay .canvas-area { background: transparent; }
.canvas-area {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  overflow: hidden;
  background: #000;
  touch-action: none;
  user-select: none;
}
.bg-canvas, .hl-canvas, .draw-canvas { position: absolute; }
.hl-canvas { z-index: 2; pointer-events: none; }
.draw-canvas { z-index: 3; touch-action: none; }

.note-toolbar {
  position: fixed;
  z-index: 100;
  pointer-events: auto;
  background: var(--color-surface, #fff);
  border-radius: var(--radius-card);
  box-shadow: 0 4px 24px rgba(0,0,0,0.35);
  border: 1px solid var(--color-border, #e5e7eb);
  user-select: none;
}
.tb-drag-bar {
  height: 14px; display: flex; align-items: center; justify-content: center;
  cursor: grab; padding-top: 4px; touch-action: none;
}
.tb-drag-bar:active { cursor: grabbing; }
.tb-drag-dot {
  width: 28px; height: 3px; border-radius: var(--radius-xs);
  background: var(--color-text-muted, #d1d5db);
}
.tb-body { display: flex; align-items: center; gap: 4px; padding: 6px 10px; }
.tb-group { display: flex; align-items: center; gap: 4px; }
.tb-btn {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  min-height: 46px; padding: 7px 10px; border-radius: var(--radius-control);
  border: 1px solid transparent; background: transparent; cursor: pointer; min-width: 52px;
}
.tb-btn:hover { background: var(--color-bg, #f9fafb); }
.tb-btn.active { background: var(--color-primary, #22c55e); border-color: var(--color-primary, #22c55e); }
.tb-btn.active .tb-icon, .tb-btn.active .tb-label { color: #fff; }
.tb-icon { font-size: 18px; line-height: 1; }
.tb-label { font-size: 11px; color: var(--color-text-secondary, #6b7280); white-space: nowrap; }

.tb-sub-float {
  position: fixed; z-index: 101; pointer-events: auto;
  background: var(--color-surface, #fff);
  border-radius: var(--radius-card);
  box-shadow: 0 4px 24px rgba(0,0,0,0.35);
  border: 1px solid var(--color-border, #e5e7eb);
  padding: 8px 10px; display: flex; flex-direction: column; gap: 6px;
  user-select: none; transform-origin: bottom left;
}
.tb-sub-pop-enter-active { transition: transform 0.1s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.1s ease; }
.tb-sub-pop-leave-active { transition: transform 0.1s cubic-bezier(0.4, 0, 1, 1), opacity 0.1s ease; }
.tb-sub-pop-enter-from, .tb-sub-pop-leave-to { transform: scale(0.86); opacity: 0; }
.tb-sub-row { display: flex; align-items: center; gap: 4px; }
.tb-btn-sub {
  display: flex; flex-direction: column; align-items: center; gap: 3px;
  padding: 5px 8px; border-radius: var(--radius-control);
  border: 1px solid transparent; background: transparent; cursor: pointer; min-width: 40px;
}
.tb-btn-sub:hover { background: var(--color-bg, #f9fafb); }
.tb-btn-sub.active { background: var(--color-primary, #22c55e); border-color: var(--color-primary, #22c55e); }
.tb-btn-sub.active .tb-icon-sm, .tb-btn-sub.active .tb-label { color: #fff; }
.tb-icon-sm { font-size: 14px; line-height: 1; }
.tb-sub-label { font-size: 11px; color: var(--color-text-secondary, #6b7280); white-space: nowrap; }
.tb-size { font-size: 11px; color: var(--color-text-secondary, #6b7280); min-width: 20px; text-align: center; }
.tb-slider { width: 80px; height: 4px; accent-color: var(--color-primary, #22c55e); cursor: pointer; }
</style>
