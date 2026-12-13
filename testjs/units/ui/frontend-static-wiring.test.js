// =========================================================================
// frontend-static-wiring.test.js —— 前端静态接线守卫（聚合父测试）
//
// 由 4 个纯静态单测合并而来，事故面说明与断言原样保留：
//   import-template-save-toast.test.js —— 下载标准导入表保存成功后弹提示条
//   classinfo-dialog-animation.test.js —— 班级设置弹窗必须走通用 dialog 动画
//   export-dialog-animation.test.js     —— 数据导出弹窗必须保活挂载，离场动画才跑得完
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
const fs = require('node:fs')
const path = require('node:path')

const SRC = 'student-frontend/src'
// 按目录收 .vue：遍历顺序稳定（readdirSync 按文件名序），报错信息里的路径统一用正斜杠
function vueFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) vueFiles(p, out)
    else if (e.name.endsWith('.vue')) out.push(p.split(path.sep).join('/'))
  }
  return out
}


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

// ---------- export-dialog-animation ----------
// 事故面：数据导出面板把两个弹窗都写成 v-if="…visible"，关弹窗那一瞬父级就把子组件卸了，
// DialogShell 里的 <Transition name="dialog"> 没机会播离场 —— 遮罩与卡片「啪」地消失，
// 没有公共的淡出 + 缩落（2026-12-13 用户报「导出按钮弹窗没有用公共的关闭动画」；
// 与 2026-12-11 回收站两个窗口同一个根因，见 account/account-data-dialog.test.js ⑭）。
// 正确形态：首次打开才挂（懒加载不变），之后一直挂着，关闭只把 visible 降成 false。
const exportPanel = read('student-frontend/src/components/data-manage/DataExportPanel.vue')

test('数据导出弹窗的挂载与显隐分开，离场动画跑得完', () => {
  const excel = (exportPanel.match(/<ExportExcel[^>]*>/) || [])[0] || ''
  assert.ok(excel, '面板里必须仍挂 ExportExcel')
  assert.match(excel, /v-if="dlgMounted"/, '首次打开才挂载（异步组件仍懒加载），关闭时不能被卸载')
  assert.match(excel, /:is-visible="dlg\.visible"/, '显隐交给 :is-visible，关闭动画才跑得出来')
  assert.doesNotMatch(excel, /v-if="dlg\.visible"/, 'v-if 跟着 visible 走会连 DialogShell 一起卸掉，动画无从谈起')
})

test('对话导出弹窗同样保活挂载', () => {
  const chat = (exportPanel.match(/<ExportChatDialog[^>]*>/) || [])[0] || ''
  assert.ok(chat, '面板里必须仍挂 ExportChatDialog')
  assert.match(chat, /v-if="chatDlgMounted"/, '同样要「首次打开才挂、之后只降 visible」')
  assert.doesNotMatch(chat, /v-if="chatDlg\.visible"/, '不能再用 visible 直接当 v-if')
})

test('DialogShell 的 Transition 带 appear：懒挂载弹窗首次打开也有进入动画', () => {
  // 懒挂载是「visible 已为 true 时挂上来」的，Transition 默认不对初始渲染跑 enter，
  // 遮罩会直接跳出来（只有卡片的 dialogCardIn 在动）。
  const shell = read('student-frontend/src/components/base/DialogShell.vue')
  assert.match(shell, /<Transition name="dialog" appear>/, '必须带 appear，否则首次打开没有遮罩淡入')
})

test('全库扫一遍：没有弹窗把 v-if 和显隐 prop 绑到同一个表达式上', () => {
  // 同一个根因的通用形态：v-if="X" 与 :visible="X" 同源时，关闭那一瞬 v-if 先变 false，
  // 整块被卸载 —— DialogShell 的 dialog 过渡、MediaViewer / 灯箱的 preview 过渡都来不及播。
  // 这个 bug 已经踩过三次（2026-12-11 回收站两窗、2026-12-11 收据预览、2026-12-13 导出弹窗），
  // 所以这里按目录扫，而不是再写第 N 个定点断言。
  // 正确形态：首次打开才挂（懒加载照旧），之后一直挂着，关闭只把 visible 降成 false。
  const offenders = []
  for (const file of vueFiles(SRC)) {
    // 注释里举例写的标签不算数（本文件自己也写着这种反例）
    const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '')
    const tagRe = /<([A-Z][A-Za-z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/g
    let m
    while ((m = tagRe.exec(src))) {
      const attrs = m[2]
      const cond = attrs.match(/\bv-if="([^"]*)"/)
      if (!cond) continue
      for (const prop of ['visible', 'show', 'is-visible', 'isVisible', 'open']) {
        const bound = attrs.match(new RegExp(`:${prop}="([^"]*)"`))
        if (bound && bound[1].trim() === cond[1].trim()) {
          const line = src.slice(0, m.index).split('\n').length
          offenders.push(`${file}:${line} <${m[1]}> v-if 与 :${prop} 同为「${cond[1]}」`)
        }
      }
    }
  }
  assert.deepEqual(offenders, [], '这些弹窗关闭时会被整块卸载，离场动画播不出来')
})

// ---------- empty-action-button-unify ----------
// 事故面：分组管理空态按钮是 bg-info text-text-inverse（颜色随主题走），
// 但表格/搜索/设置页各自存了 #d9e5f8 硬编码 + 主题单独覆盖，glass 下被压成深灰 ——
// 同是空态引导按钮，各页颜色不一致。2026-12-13 统一：全库照抄 EmptySnapshot 那串 class，
// 颜色交给各主题的 button.bg-info.text-text-inverse 规则（主题间本就不同，这是设计）。
const EMPTY_BTN_CLASS = 'bg-info text-text-inverse px-4 py-2 rounded flex items-center gap-1.5'
const emptyBtnSources = [
  'components/base/EmptySnapshot.vue',
  'components/base/LeaveTimeline.vue',
  'components/base/SearchDialog.vue',
  'components/data-manage/DataExportPanel.vue',
  'components/tables/DynamicTable/DynamicTable.vue',
  'components/tables/GridView/GridView.vue',
  'views/SettingsView/SettingsView.vue',
]

test('空态主按钮全库同款：统一 class + 旧私有类清除', () => {
  const dead = /dt-empty-btn|grid-empty-btn|sd-empty-btn|settings-search-empty-btn|empty-action-btn/
  for (const rel of emptyBtnSources) {
    // @pin student-frontend/src/components/base/EmptySnapshot.vue#*
    assert.ok(read(`${SRC}/${rel}`).includes(EMPTY_BTN_CLASS), `${rel} 缺统一空态按钮 class`)
    // @pin student-frontend/src/components/base/EmptySnapshot.vue#*
    assert.doesNotMatch(read(`${SRC}/${rel}`), dead, `${rel} 不应再留私有空态按钮类`)
  }
  for (const css of ['utilities.css', 'theme-base.css', 'theme-base-accent.css', 'theme-base-night.css', 'theme-glass.css', 'theme-glass2.css']) {
    // @pin student-frontend/src/components/base/EmptySnapshot.vue#*
    assert.doesNotMatch(read(`${SRC}/styles/${css}`), dead, `${css} 不应再留旧空态按钮配色`)
  }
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
