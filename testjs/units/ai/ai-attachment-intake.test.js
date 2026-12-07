// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-attachment-intake.test.js —— AI 附件入口先过滤，不再上传完才被后端拒
//
// 行为测试：真 import 前端类型判定函数，喂真实 File 形状；
// 接线测试：选择/拖入/粘贴三条入口都必须经过同一个过滤器（源码变异反证）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { abs, read } = require('#testjs/paths')

const TYPES = 'student-frontend/src/utils/aiFileTypes.js'
const COMPOSER = 'student-frontend/src/components/ai/AiComposer/AiComposer.vue'
const VIEW = 'student-frontend/src/views/AiAssistant.vue'
const loadReal = () => import(pathToFileURL(abs(TYPES)).href)
const loadMutant = (src) => import('data:text/javascript,' + encodeURIComponent(src))
const f = (name, type = '') => ({ name, type })

test('入口过滤：图片按 MIME、可解析文本/Office/PDF 按扩展名，其它拒绝', async () => {
  const { isSupportedAiAttachment } = await loadReal()
  for (const file of [
    f('截图', 'image/png'), f('a.PDF'), f('成绩.DOCX'), f('a.pptx'),
    f('a.xls'), f('名单.csv'), f('笔记.md'), f('代码.js'), f('配置.yaml'),
  ]) assert.equal(isSupportedAiAttachment(file), true, `应放行 ${file.name}`)
  for (const file of [
    f('病毒.exe'), f('压缩包.zip'), f('幻灯片.ppt'), f('没有扩展名'), f('a.png', 'application/zip'), null,
  ]) assert.equal(isSupportedAiAttachment(file), false, `应拦住 ${file && file.name}`)
})

test('变异反证：删掉图片 MIME 分支后，粘贴截图会被误判为不支持', async () => {
  const src = read(TYPES)
  const line = "if (type.startsWith('image/')) return true"
  // @pin student-frontend/src/utils/aiFileTypes.js#isSupportedAiAttachment
  assert.ok(src.includes(line), '变异没匹配到 MIME 分支')
  const { isSupportedAiAttachment } = await loadMutant(src.replace(line, 'if (false) return true'))
  assert.equal(isSupportedAiAttachment(f('截图', 'image/png')), false, '删掉分支还能放行截图 = 假绿')
})

// 三条入口的接线判据。检测的是真源码字符串，变异时必须在 copy 上改，不动真文件。
function intakeWired(src) {
  return ['for (const file of pickSupported(picked))', 'for (const file of pickSupported(dropped))',
    'const accepted = pickSupported(files)']
    .every((call) => src.includes(call))
    && src.includes('if (isSupportedAiAttachment(file))')
    && src.includes(':accept="AI_ATTACHMENT_ACCEPT"')
}

test('选择/拖入/粘贴三条入口都在读盘前过过滤器，文件选择器也用同一份 accept', () => {
  const src = read(COMPOSER)
  assert.equal(intakeWired(src), true, '有入口绕过类型过滤')
})

test('变异反证：任一入口绕过过滤器，接线判据必须红', () => {
  const src = read(COMPOSER)
  for (const [call, bypass] of [
    ['for (const file of pickSupported(picked))', 'for (const file of picked)'],
    ['for (const file of pickSupported(dropped))', 'for (const file of dropped)'],
    ['const accepted = pickSupported(files)', 'const accepted = files'],
  ]) {
    const mutant = src.replace(call, bypass)
    assert.notEqual(mutant, src, `变异没匹配到 ${call}`)
    assert.equal(intakeWired(mutant), false, `${call} 绕过后判据仍绿 = 假绿`)
  }
})

test('多文件上限是 10；变异回 6 个必须被检出', () => {
  const src = read(VIEW)
  // @pin student-frontend/src/views/AiAssistant.vue#MAX_ATTACHMENTS
  assert.ok(src.includes('const MAX_ATTACHMENTS = 10'), '上限没有调到 10')
  assert.equal(src.includes('const MAX_ATTACHMENTS = 6'), false, '上限回到 6 的判据应红')
})
