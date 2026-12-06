// AI 附件类型单一真源：文件选择器、拖入、粘贴三条入口共用。
// 三者必须在「读盘 / 上传之前」拦掉不支持的文件——否则用户要等上传完才看到「不支持」。

// 文件选择器展示的类型（含图片与交给后端解析的 Office / PDF）。
export const AI_ATTACHMENT_ACCEPT = 'image/*,.pdf,.doc,.docx,.pptx,.xls,.xlsx,.csv,.txt,.md,.json,.xml,.html'

// 本地直接读文本、不上传后端的扩展名（aiFiles.js 用同一份清单）。
export const AI_LOCAL_TEXT_EXTS = [
  'txt', 'csv', 'md', 'json', 'xml', 'html', 'htm',
  'js', 'py', 'rb', 'php', 'java', 'ts', 'tsx', 'jsx',
  'css', 'scss', 'less', 'yaml', 'yml', 'log', 'sh', 'bat',
  'env', 'ini', 'cfg', 'conf', 'sql', 'r', 'go', 'rs',
  'swift', 'kt', 'toml',
]

const SUPPORTED_EXTS = new Set([
  ...AI_LOCAL_TEXT_EXTS,
  ...AI_ATTACHMENT_ACCEPT.split(',')
    .filter((item) => item.startsWith('.'))
    .map((ext) => ext.slice(1).toLowerCase()),
])

/** 图片按 MIME 认（粘贴的截图没有文件名），其余按扩展名认。 */
export function isSupportedAiAttachment(file) {
  if (!file) return false
  const type = typeof file.type === 'string' ? file.type.toLowerCase() : ''
  if (type.startsWith('image/')) return true
  const name = typeof file.name === 'string' ? file.name : ''
  const dot = name.lastIndexOf('.')
  return dot > 0 && SUPPORTED_EXTS.has(name.slice(dot + 1).toLowerCase())
}
