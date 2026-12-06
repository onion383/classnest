// =========================================================================
// ai-composer-input.test.js —— AI 输入框「1→4 行自动长高」+ 附件预览并进输入框
//
// A. 真跑 utils/composerHeight.js：四行上限公式、内容不足一行、超过四行要标 overflow；
//    变异反证 —— 上限写成 3 行 / 去掉 overflow 标记，用例必须红。
// B. 接线：输入框挂公共 .anim-height、量高度走镜像 textarea（**不能**把真元素设 height:auto
//    ——那样过渡起点也被改成内容高度，1→2 行根本不产生动画，且压到 0 量会把 scrollTop 打回顶部）；
//    高度变化时临时关滚动条；窗口变宽变窄要重算。
// C. 附件预览：行在输入框内（图标/缩略图 + 定宽文件名 + 删除），文件名前置省略号（…XXX.docx），
//    页面上不再有输入框外的那块旧预览。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const FE = abs('student-frontend/src')
const read = (rel) => fs.readFileSync(path.join(FE, rel), 'utf8')
const COMPOSER = 'components/ai/AiComposer/AiComposer.vue'
const ASSISTANT = 'views/AiAssistant.vue'

let mod
test.before(async () => {
  mod = await import(pathToFileURL(path.join(FE, 'utils/composerHeight.js')).href)
})

// 12px 字 + leading 1.6 → 行高 20px 的典型值；上下内边距 12、上下边框 2
const BOX = { lineHeight: 20, paddingV: 12, borderV: 2 }

test('[行为] 四行上限 = 行高×4 + 上下内边距 + 上下边框', () => {
  assert.equal(mod.INPUT_MAX_ROWS, 4)
  assert.equal(mod.composerMaxHeight(BOX), 20 * 4 + 12 + 2, '94px：换字号/主题时必须跟着算，不能写死')
})

test('[行为] 一行起步、四行封顶、超了标 overflow', () => {
  const max = mod.composerMaxHeight(BOX)
  const oneLine = 20 + 12 + 2
  assert.deepEqual(mod.fitComposerHeight(oneLine, max), { height: oneLine, overflow: false })
  // 两行 / 三行照常长高
  assert.deepEqual(mod.fitComposerHeight(20 * 2 + 12 + 2, max), { height: 54, overflow: false })
  // 正好四行：不到滚动
  assert.deepEqual(mod.fitComposerHeight(max, max), { height: max, overflow: false })
  // 第五行：高度不再长，改内部滚动
  assert.deepEqual(mod.fitComposerHeight(max + 20, max), { height: max, overflow: true })
})

test('[行为] 内容为空 / 量失败 → 回到一行上限，不能把输入框压没', () => {
  const max = mod.composerMaxHeight(BOX)
  assert.deepEqual(mod.fitComposerHeight(0, max), { height: max, overflow: false })
  assert.deepEqual(mod.fitComposerHeight(NaN, max), { height: max, overflow: false })
})

test('[变异反证] 上限改成 3 行、或丢掉 overflow 标记，判据必须红', () => {
  const threeRows = mod.composerMaxHeight(BOX, 3)
  assert.notEqual(threeRows, mod.composerMaxHeight(BOX), '上限行数必须真的参与计算')
  const fiveLines = threeRows + 40
  const fit = mod.fitComposerHeight(fiveLines, threeRows)
  assert.equal(fit.overflow, true, '超过上限必须标记内部滚动（否则内容被裁掉且滚不动）')
  assert.equal(fit.height, threeRows, '超过上限后高度固定在上限')
  // 不标 overflow 的写法：高度同样被夹住，但滚动开关不会打开 —— 两者必须可区分
  const naive = { height: Math.min(fiveLines, threeRows) }
  assert.equal(naive.height, fit.height)
  assert.equal('overflow' in naive, false, '只夹高度不返回 overflow 就等于没做滚动判定')
})

test('[接线] 输入框挂公共 anim-height，量高度用镜像而不动真元素', () => {
  const src = read(COMPOSER)
  assert.match(src, /class="composer-input anim-height[^"]*"[\s\S]{0,400}ref="textareaRef"|ref="textareaRef"[\s\S]{0,600}class="composer-input anim-height/,
    '输入框要同时挂 composer-input 与公共 .anim-height')
  assert.match(src, /fitComposerHeight\(/, '高度必须走 utils/composerHeight 的口径')
  assert.match(src, /ensureInputMirror/, '要有镜像 textarea 来量内容高度')
  assert.doesNotMatch(src, /style\.height = 'auto'|style\.height = `auto`/, '不能把真输入框设 height:auto 量高度（过渡失效且 scrollTop 被打回顶部）')
  assert.match(src, /\.composer-field \.composer-input\.is-resizing \{ overflow-y: hidden; \}/, '高度变化中要关掉滚动条，避免长高过程闪滑块')
  assert.match(src, /new ResizeObserver/, '窗口变宽变窄导致折行变化时必须重算高度')
  assert.match(read('styles/utilities.css'), /\.anim-height \{\s*transition: height 0\.14s cubic-bezier\(0\.32, 0\.72, 0\.24, 1\);/,
    '公共高度过渡要与 .anim-collapse 同一条曲线，改一处两边同步')
})

test('[接线] 镜像的隐藏样式必须内联：scoped 样式覆盖不到 JS 创建的节点', () => {
  const src = read(COMPOSER)
  // 实测踩坑：镜像写 class + <style scoped> 里的 .composer-mirror，界面上直接多出「第二个输入框」
  assert.match(src, /m\.style\.cssText = 'position:absolute;[\s\S]*?visibility:hidden;/, '镜像的定位与隐藏必须写在元素内联样式上')
  assert.doesNotMatch(src, /className = 'composer-mirror'/, '别指望 scoped 类名能命中 imperative 创建的节点')
  assert.doesNotMatch(src, /^\.composer-mirror \{/m, 'scoped 里的 .composer-mirror 规则既无效又误导人')
})

test('[接线] 附件块长在输入框内部（同一个边框里），不是框外单独一行', () => {
  const src = read(COMPOSER)
  const field = src.indexOf('class="composer-field"')
  const list = src.indexOf('class="attach-list"')
  const row = src.indexOf('class="attach-row"')
  const ta = src.indexOf('class="composer-input')
  assert.ok(field > 0, '要有 .composer-field 这层壳体承载边框')
  assert.ok(list > field && row > list && ta > row, '结构必须是 composer-field > attach-list > attach-row > textarea：附件在框内、文字在附件下方')
  // 内层 textarea 的皮肤让给外层：否则主题给 textarea 的边框会再套一层框。
  // 必须在**非 scoped** 块里写、且重复类名抬特异性 —— 实测 scoped 版特异性只有 (0,3,0)，
  // 压不过主题 `:root[data-mode][data-theme] textarea:focus`（0,4,1）的 !important，边框还在。
  assert.match(src, /<style>[\s\S]*?textarea\.composer-input\.composer-input[\s\S]*?border: none !important;/, '内层 textarea 必须在非 scoped 块里剥掉皮肤（scoped 的特异性压不过主题）')
  assert.match(src, /\.composer-field:focus-within \{[\s\S]{0,160}box-shadow:/, '聚焦发光要落在壳体上')
})

test('[接线] 附件行：缩略图/图标 + 定宽文件名 + 下载 + 删除，退格可删', () => {
  const src = read(COMPOSER)
  assert.match(src, /class="attach-thumb"/, '图片走缩略图')
  assert.match(src, /attach-thumb-icon[\s\S]{0,120}IconGlyph name="note"/, '非图片给文档图标')
  assert.match(src, /class="attach-name"[\s\S]{0,160}attach-name-text/, '文件名要分两层才能做前置省略号')
  assert.match(src, /class="attach-act"[\s\S]{0,60}>下载</, '要有「下载」按钮')
  assert.match(src, /attach-act--danger[\s\S]{0,60}>删除</, '要有「删除」按钮')
  assert.match(src, /@click="\$emit\('remove-attachment', f\.id\)"/, '删除要按 id 移除那一个附件')
  assert.match(src, /'remove-attachment'/, 'emit 清单里要有 remove-attachment')
  // 附件在文本框内 → 输入框空了还按退格，应该删掉最后一个，而不是没反应
  assert.match(src, /e\.key === 'Backspace' && props\.attachedFiles\.length && !props\.input/, '空输入框按退格要删除最后一个附件')
  // 前置省略号：外层 rtl 让省略号落在左边，内层强制 ltr 保住文件名顺序
  assert.match(src, /\.attach-name \{[^}]*direction: rtl;[^}]*text-overflow: ellipsis;/, '.attach-name 要用 direction:rtl 做前置省略号')
  assert.match(src, /\.attach-name \{[^}]*width: 9\.5rem;/, '文件名固定宽度，多行才对得齐')
  assert.match(src, /\.attach-name-text \{[^}]*direction: ltr;[^}]*unicode-bidi: bidi-override;/, '内层必须强制 LTR，否则中文/数字会被倒序')
})

test('[接线] 单击预览三档：图片走媒体查看器、PDF/文本走内置灯箱、Office 给提示条', () => {
  const src = read(COMPOSER)
  assert.match(src, /@click="openAttachPreview\(f\)"/, '单击附件行要能预览')
  assert.match(src, /if \(kind === 'image'\) \{[\s\S]{0,220}mediaOpen\.value = true/, '图片交给内部媒体查看器')
  assert.match(src, /defineAsyncComponent\(\(\) => import\('\.\.\/\.\.\/base\/MediaViewer\.vue'\)\)/, '媒体查看器要懒加载，别把相册查看器塞进聊天首屏')
  assert.match(src, /kind === 'pdf'[\s\S]{0,200}URL\.createObjectURL\(f\.sourceFile\)/, 'PDF 用 Chromium 原生 iframe 看，不引 pdf.js')
  assert.match(src, /if \(kind === 'office'\) \{ notifyNoPreview\(\); return \}/, 'Office 渲染不了，直接给「下载后查看」的提示')
  assert.match(src, /function notifyNoPreview\(\) \{[\s\S]{0,80}无法预览，请下载后查看/, '提示文案要说清下一步：下载')
  assert.match(src, /previewKind\.value = 'text'/, '文本类附件可以就地看文本')
  assert.match(src, /onBeforeUnmount\(closePreview\)/, 'objectURL 必须随卸载释放')
})

test('[接线] 下载走统一保存出口，优先原件、退回 dataURL', () => {
  const src = read(COMPOSER)
  assert.match(src, /import \{ saveBlobWithDialog \} from '\.\.\/\.\.\/\.\.\/utils\/saveFile\.js'/, '保存必须走统一出口（清洗文件名 + 三态判定）')
  assert.match(src, /const blob = f\.sourceFile \|\| \(f\.dataUrl \? dataUrlToBlob\(f\.dataUrl\) : null\)/, '有原件用原件，粘贴/截屏的图片退回 dataURL')
  // 原件要在读取阶段留下，否则 office/pdf 既不能下载也不能预览
  assert.match(read('composables/ai/aiFiles.js'), /return \{ name, isImage: true, dataUrl, textContent: '', sizeLabel, sourceFile: file \}/, '图片附件要留下原始 File')
})

test('[接线] 把文件拖进输入框就是附件（与粘贴同一条读取链路）', () => {
  const src = read(COMPOSER)
  assert.match(src, /@dragover="onDragOver"[\s\S]{0,80}@drop="onDrop"/, '输入框壳体要接拖放')
  assert.match(src, /async function onDrop\(e\) \{[\s\S]{0,320}emit\('attach', await readFile\(file\)\)/, '拖入的文件走 readFile，读失败要接住')
  assert.match(src, /\.composer-field\.is-drop \{/, '拖动悬停时要有可见反馈，否则用户不知道能放下')
})

test('[接线] 页面上那块输入框外的旧预览已删除，清空事件接回父侧', () => {
  const view = read(ASSISTANT)
  assert.doesNotMatch(view, /附件预览[\s\S]{0,200}<img :src="attachedFiles\.dataUrl"/, '输入框上方不该再渲染附件大图')
  assert.match(view, /@remove-attachment="removeAttachment"/, '删除按钮要接回父侧的 removeAttachment')
})

test('[接线] 支持多个附件：粘贴/拖入/多选全收，父侧去重名并封顶', () => {
  const src = read(COMPOSER)
  assert.match(src, /attachedFiles: \{ type: Array, default: \(\) => \[\] \}/, '附件槽必须是数组，不能再是单个对象')
  assert.match(src, /v-for="\(f, i\) in attachedFiles"/, '多个附件要逐个渲染')
  assert.match(src, /type="file"[\s\S]{0,40}multiple/, '文件选择框要允许多选')
  assert.match(src, /await Promise\.all\(accepted\.map\(async \(file\) =>/, '一次粘贴多个文件要全部收下，不能只取第一个')
  assert.match(src, /for \(const file of pickSupported\(dropped\)\)/, '拖入多个文件也要全部收下（先过滤类型）')
  assert.match(src, /const at = mediaItems\.value\.findIndex\(\(x\) => x\.id === f\.id\)/, '点第几张图就从第几张开始看（按 id 定位）')
  const view = read(ASSISTANT)
  assert.match(view, /function addAttachment\(file\)[\s\S]{0,260}MAX_ATTACHMENTS/, '父侧要有总数上限，别让一万张图把内存撑爆')
  assert.match(view, /_uniqueAttachName\(file\.name, attachedFiles\.value\)/, '重名自动加序号：连续截屏/粘贴都叫 image.png，重名会让人以为被覆盖')
  assert.match(view, /function removeAttachment\(id\)[\s\S]{0,140}filter\(\(f\) => f\.id !== id\)/, '按 id 移除，不能按下标（异步读取时下标会错位）')
})

test('[接线] 大图先压缩再进对话：长边 1600、失败退回原图', () => {
  const files = read('composables/ai/aiFiles.js')
  assert.match(files, /const IMG_MAX_EDGE = 1600/, '长边上限要写死并写明来由')
  assert.match(files, /const dataUrl = await shrinkImage\(await readAsDataURL\(file\)\)/, '选文件/拖放的图片分支要先压缩')
  assert.match(files, /catch \(_\) \{\s*return dataUrl\s*\}/, '压缩失败必须退回原图，不能因为省流量把图弄丢')
  assert.match(files, /ctx\.fillStyle = '#ffffff'/, 'PNG 透明区转 JPEG 前要铺白底，否则透明处变黑')
  assert.match(read(COMPOSER), /await shrinkImage\(await readAsDataURL\(file\)\)/, '粘贴进来的图同样要压')
  assert.match(read(ASSISTANT), /await shrinkImage\(canvas\.toDataURL\('image\/png'\)\)/, '截屏产物也要压（4K 屏一块 PNG 就几 MB）')
})
