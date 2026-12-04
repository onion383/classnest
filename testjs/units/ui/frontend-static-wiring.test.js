// =========================================================================
// frontend-static-wiring.test.js —— 前端静态接线守卫（聚合父测试）
//
// 由 4 个纯静态单测合并而来，事故面说明与断言原样保留：
//   import-template-save-toast.test.js —— 下载标准导入表保存成功后弹提示条
//   classinfo-dialog-animation.test.js —— 班级设置弹窗必须走通用 dialog 动画
//   splash-ring-shadow.test.js         —— 占位页圈圈不能被 Tailwind .ring 套黑框
//   media-viewer-video-error.test.js   —— 视频加载失败不能停在骨架无限等
//   about-libs-no-smooth-scroll        —— 关于页依赖列表不得挂 scroll-smooth（拖动滑块会脱节）
//
// 这里只放「源码接线形态」断言：不跑内存库、不改产物、不碰进程。
// 带行为验证或变异反证的守卫继续留在各自独立文件里，别往这里塞。
// 新增静态守卫按分节追加，并在头部索引补一行来源。
// =========================================================================
const { test } = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')


// ---------- import-template-save-toast ----------
// saveBlobWithDialog 语义：非空路径=成功、空串=用户取消、抛异常=失败。
// 只有成功才该提示；取消不打扰，失败走既有 parseError。
const importExcel = read('student-frontend/src/components/import-export/ImportExcel.vue')

test('引入并初始化 useNotification 的 success', () => {
  assert.match(importExcel, /import \{ useNotification \} from '\.\.\/\.\.\/composables\/useNotification'/, '缺少 useNotification 引入')
  assert.match(importExcel, /const \{ success: notifySuccess \} = useNotification\(\)/, '缺少 notifySuccess 初始化')
})

test('保存成功的返回值被接住，且只在非空（真保存）时弹提示', () => {
  const fn = importExcel.match(/async function downloadTemplate\(\)[\s\S]*?\n\}/)
  assert.ok(fn, '找不到 downloadTemplate')
  const body = fn[0]
  assert.match(body, /const saved = await saveBlobWithDialog\(/, '必须接住 saveBlobWithDialog 的返回值')
  assert.match(body, /if \(saved\) notifySuccess\('标准导入表已保存'\)/, '只在成功时弹「标准导入表已保存」')
  // 提示必须在 try 内、catch 之前 —— 失败时不该报成功
  const tryAt = body.indexOf('try {')
  const catchAt = body.indexOf('} catch')
  const toastAt = body.indexOf('notifySuccess(')
  assert.ok(tryAt < toastAt && toastAt < catchAt, '提示应位于 try 内、catch 之前')
})

// ---------- classinfo-dialog-animation ----------
// 事故面：该弹窗曾自写 scale(0.985) 的 scoped 动画盖掉通用 dialogCardIn，
// 进场近乎看不出，且各主题观感不一致。判据盯住「不自建覆盖 + 仍挂通用类」。
const classInfoDialog = read('student-frontend/src/components/dialogs/ClassInfoDialog.vue')

test('班级设置弹窗挂通用 dialog-card，由 DialogShell 的 Transition 驱动', () => {
  const root = classInfoDialog.match(/<div class="([^"]*dialog-card[^"]*)"/)
  assert.ok(root, '弹窗卡片必须带 dialog-card 才有通用进/离场动画')
  assert.doesNotMatch(root[1], /class-switch-card/, '私有的 class-switch-card 已删，不应残留')
})

test('不再用 scoped 动画覆盖通用动画', () => {
  assert.doesNotMatch(classInfoDialog, /classSwitchCardIn|classSwitchCardOut/, '自写的极轻微动画必须删掉')
  assert.doesNotMatch(classInfoDialog, /@keyframes[^{]*classSwitch/, '不该再留自定义关键帧')
  const style = classInfoDialog.slice(classInfoDialog.indexOf('<style scoped>'))
  assert.doesNotMatch(style, /\.dialog-card\s*\{[^}]*animation/, '不能给 dialog-card 再写 animation 覆盖通用规则')
})

test('仍引入通用动画样式并提供通用卡片动画所需的类', () => {
  assert.match(classInfoDialog, /import '\.\.\/\.\.\/styles\/dialog-transition\.css'/, '必须引入通用动画样式')
  assert.match(classInfoDialog, /<DialogShell[\s\S]*?visible="visible"/, '外层仍由 DialogShell 的 Transition 统一驱动')
})

// ---------- splash-ring-shadow ----------
// 事故面：占位页 <svg class="ring"> 的 ring 撞上 Tailwind .ring 工具类，
// 主 CSS 加载完成那一刻会给圈圈画一圈 currentcolor 黑框。
const splashCss = read('student-frontend/splash/splash.css')
const splashHtml = read('student-frontend/splash/splash.html')

test('占位页圈圈仍用 class="ring"（撞名前提成立）', () => {
  assert.match(splashHtml, /<svg class="ring"/, '圈圈标记变了则本判据失效，需重新评估')
})

test('splash.css 用更高特异性显式关掉 .ring 的 box-shadow', () => {
  // Tailwind .ring 是 0-1-0；守卫必须 0-2-0（.app-splash .ring）才压得住
  assert.match(
    splashCss,
    /\.app-splash \.ring\s*\{[^}]*box-shadow:\s*none/,
    '缺少 .app-splash .ring { box-shadow: none } 守卫，Tailwind .ring 会给圈圈画黑框',
  )
})

test('切到夜间后圈圈的描边规则还在，守卫没误伤主题配色', () => {
  assert.match(splashCss, /:root\[data-mode="night"\][^{]*\.app-splash \.ring circle:not\(\.spin\)/)
  assert.match(splashCss, /:root\[data-mode="night"\][^{]*\.app-splash \.ring \.spin/)
})

// ---------- media-viewer-video-error ----------
// 事故面：<img> 有 @error 兜底，<video> 没有；视频失效时 loadeddata 永不触发，
// 界面一直停在 media-waiting 骨架，用户既没内容也没错误提示（复核 A4-03）。
const mediaViewer = read('student-frontend/src/components/base/MediaViewer.vue')

// 切出 `<video ...>` / `<img ...>` 这类自闭合标签的属性段
function tagAttrs(src, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>`, 'g')
  const all = [...src.matchAll(re)].map((m) => m[0])
  assert.ok(all.length > 0, `找不到 <${tag}> 标签`)
  return all
}

test('视频标签必须有 @error，且失败时同样解除骨架', () => {
  const [video] = tagAttrs(mediaViewer, 'video')
  assert.match(video, /@error="mediaReady = true"/,
    '视频加载失败必须也置 mediaReady，否则一直停在 media-waiting 骨架')
  assert.match(video, /@loadeddata="mediaReady = true"/, '成功路径不能被改坏')
})

test('图片的兜底保持原样（别在修视频时删掉）', () => {
  const [img] = tagAttrs(mediaViewer, 'img')
  assert.match(img, /@load="mediaReady = true"/)
  assert.match(img, /@error="mediaReady = true"/)
})

test('骨架类名只由 mediaReady 决定（失败置真后必能切到 media-in）', () => {
  const seg = mediaViewer.slice(mediaViewer.indexOf('<!-- 视频 -->'), mediaViewer.indexOf('<!-- 图片'))
  assert.match(seg, /mediaReady \? 'media-in' : 'media-waiting'/)
})

// ---------- about-libs-no-smooth-scroll ----------
// 关于页「使用的开源项目」列表曾挂 scroll-smooth：自绘滚动条拖动时每一帧都在
// `el.scrollTop = x`，而 scroll-behavior:smooth 会把它接管成一段平滑动画，
// 内容几乎不跟手（Electron 45 端到端探针：拖 80px，内容只走 4px；去掉后 856px）。
// 上下箭头的平滑滚动由 CustomScrollbar 里 scrollBy(..., behavior:'smooth') 显式指定，
// 不依赖这个类，所以这里不需要它。
const aboutView = read('student-frontend/src/views/AboutView.vue')

test('依赖列表容器不得挂 scroll-smooth（会吃掉滚动条拖动的即时性）', () => {
  const at = aboutView.indexOf('ref="libListRef"')
  assert.ok(at > 0, '找不到依赖列表容器（ref 改名了？）')
  const tag = aboutView.slice(aboutView.lastIndexOf('<div', at), aboutView.indexOf('>', at) + 1)
  assert.ok(!/scroll-smooth/.test(tag), `依赖列表容器不要再加 scroll-smooth：${tag}`)
})


// ---------------------------------------------------------------------------
// V11.2-20：原「保存成功提示」判据是读 ImportExcel.vue 后正则钉 notifySuccess 调用 +
// tryAt<toastAt<catchAt 的 indexOf 位置比较。函数体被掏空但文本形态还在就假绿。
// 改为抽 downloadTemplate 函数体真跑，注入假 ExcelJS / saveBlobWithDialog / notifySuccess：
//   · 真保存（saved 非空）→ notifySuccess 被调；
//   · 用户取消（saved=''）→ 不打扰；
//   · 生成异常 → parseError 被设，且不误报成功。
// 断言对象是真跑的副作用，不是源码文本位置。
// ---------------------------------------------------------------------------
const { read: readRaw, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

function runDownloadTemplate({ saved = 'x.xlsx', throwAt = null, bodyOverride = null } = {}) {
  const src = readRaw('student-frontend/src/components/import-export/ImportExcel.vue').replace(/\r\n/g, '\n')
  // async function downloadTemplate() { ... } —— extractFunctionInner 返回函数体内部
  let body = bodyOverride || extractFunctionInner(src, 'downloadTemplate')
  // 真跑时不加载 exceljs：把动态 import 换成注入的假模块（其余函数体原样执行）
  body = body.replace(/const \{ default: ExcelJS \} = await import\('exceljs'\)/, 'const ExcelJS = __ExcelJS')
  const events = []
  const cell = { value: null, font: null, alignment: null, border: null }
  const makeSheet = {
    getCell: () => ({ ...cell }), getRow: () => ({ height: 0 }), getColumn: () => ({ width: 0 }),
    mergeCells: (...a) => events.push(['merge', a]),
  }
  const ExcelJS = { Workbook: class {
    addWorksheet() { return makeSheet }
    xlsx = { writeBuffer: async () => { if (throwAt === 'write') throw new Error('写入失败'); return Buffer.from('x') } }
  } }
  const deps = {
    templateHeaders: { value: ['列A'] },
    props: { templateName: '测试表' },
    parseError: { value: '' },
    Blob: class { constructor() {} },
    saveBlobWithDialog: async () => saved,
    notifySuccess: (m) => events.push(['notify', m]),
    __ExcelJS: ExcelJS,
  }
  const fn = new Function(...Object.keys(deps),
    `return async function downloadTemplate() {\n${body}\n};`)(...Object.values(deps))
  return { fn, events, deps }
}

test('V11.2-20 真跑：保存成功才弹提示', async () => {
  const r = runDownloadTemplate({ saved: 'x.xlsx' })
  await r.fn()
  assert.ok(r.events.some((e) => e[0] === 'notify' && /已保存/.test(e[1])), '真保存后必须弹成功提示')
})

test('V11.2-20 变异反证：用户取消不弹提示、生成异常不误报成功', async () => {
  const cancel = runDownloadTemplate({ saved: '' })
  await cancel.fn()
  assert.ok(!cancel.events.some((e) => e[0] === 'notify'), '点取消不该打扰用户')

  const fail = runDownloadTemplate({ throwAt: 'write' })
  await fail.fn()
  assert.ok(!fail.events.some((e) => e[0] === 'notify'), '生成失败不能报成功')
  assert.match(fail.deps.parseError.value, /失败/, '失败要写进 parseError')
})
