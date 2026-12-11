'use strict'

// =========================================================================
// written-style.cjs —— 书面语守卫的唯一规则表
//
// 为什么要单独成文件：`docs:verify`（testjs/tools/docs-verify.mjs）与单元测试
// （testjs/units/meta/doc-written-style.test.js）必须用同一份词表。规则抄两份的
// 结局是「工具放过、测试报红」，然后有人去改测试。
//
// 设计约束：
//   · 每条规则必须**无歧义**。技术同形词一律不收 —— 「跳转」「死循环」「脏值」
//     「毛玻璃」「区别」里的字是术语，不是口语。收进来只会制造假红，假红多了
//     人就学会忽略守卫。
//   · 每条都要给出替代写法。只说「不许用」而不说「改成什么」，写的人只会换一个
//     同样口语的词。
//   · 命中行可以用 `<!-- 书面语守卫豁免 -->` 豁免。只给「规则说明本身」这种
//     必须原样引用词表的场合用，不要拿它当免死金牌。
// =========================================================================

// 全仓中文文档都适用的口语词（README / CHANGELOG / 用户手册 / 开发文档）
const COMMON = [
  // 泛动词：口语里什么都用「搞」「弄」，书面语要落到具体动作
  { term: '搞定', to: '完成' },
  { term: '搞成', to: '造成' },
  { term: '搞混', to: '混淆' },
  { term: '搞乱', to: '打乱' },
  { term: '搞好', to: '做好' },
  { term: '搞', to: '处理 / 实施' },
  { term: '弄成', to: '造成' },
  { term: '弄错', to: '误判' },
  { term: '弄乱', to: '打乱' },
  { term: '弄懂', to: '理解' },
  { term: '弄', to: '处理' },

  // 语气与程度
  { term: '其实', to: '实际上' },
  { term: '反正', to: '无论如何' },
  { term: '大概', to: '大致' },
  { term: '差不多', to: '大致' },
  { term: '老是', to: '总是' },

  // 评价性口语
  { term: '白做', to: '徒劳' },
  { term: '白干', to: '徒劳' },
  { term: '白搭', to: '无效' },
  { term: '折腾', to: '反复调整' },
  { term: '拍脑袋', to: '主观决定' },
  { term: '硬扛', to: '强行承担' },
  { term: '掰扯', to: '逐条核对' },
  { term: '拉倒', to: '放弃' },
  { term: '老半天', to: '长时间' },
  { term: '真香', to: '（删除该评价）' },
  { term: '一坨', to: '大量' },
  { term: '一大堆', to: '大量' },
  { term: '一堆', to: '多项' },

  // 指示与量词
  { term: '一句话', to: '结论 / 概述' },
  { term: '看一下', to: '查看' },
  { term: '试一下', to: '验证' },
  { term: '跑一下', to: '执行' },
  { term: '改一下', to: '修改' },
  { term: '查一下', to: '查询' },
  { term: '就行了', to: '即可' },

  // 方言与缩写
  { term: '咋', to: '如何' },
  { term: '啥', to: '何种' },
  { term: '咱', to: '我们' },

  // 祈使句的口语否定。notBefore：排除「分别用」「特别加」这类词内命中
  { term: '别忘', to: '不要忘记', notBefore: '分特级类性区告个识' },
  { term: '别把', to: '不要将', notBefore: '分特级类性区告个识' },
  { term: '别用', to: '不要使用', notBefore: '分特级类性区告个识' },
  { term: '别写', to: '不要书写', notBefore: '分特级类性区告个识' },
  { term: '别动', to: '不要改动', notBefore: '分特级类性区告个识' },
  { term: '别改', to: '不要修改', notBefore: '分特级类性区告个识' },
  { term: '别删', to: '不要删除', notBefore: '分特级类性区告个识' },
  { term: '别加', to: '不要添加', notBefore: '分特级类性区告个识' },

  // 含糊指代
  { term: '之类', to: '等' },
  { term: '约定', to: '（写明具体规则名称）' },
]

// 只在开发文档里禁的口语词（用户手册与 README 允许保留叙述口吻）
const DEV_ONLY = [
  { term: '卡死', to: '无响应' },
  { term: '坑', to: '风险点 / 易错点' },
  { term: '顺手', to: '附带' },
  { term: '抠', to: '逐条处理' },
  { term: '老库', to: '旧库' },
  { term: '红了', to: '校验失败' },
  { term: '绿了', to: '校验通过' },
  { term: '挂了', to: '失败 / 异常退出' },
  { term: '什么', to: '何 / 任何' },
  { term: '怎么做', to: '如何操作' },
  { term: '为什么', to: '原因' },
]

// 句尾语气词：只在开发文档里禁，且必须落在句末（避免「酒吧」「呢绒」这类词内命中）
const SENTENCE_TAIL = /[\u4e00-\u9fff](吧|呗|嘛|啦|哦|唉|咦)[。，、！？…]?\s*$/

// 豁免标记：写在命中行内，只给「必须原样引用词表的规则说明」用
const EXEMPT_MARK = '书面语守卫豁免'

// 开发文档的判定：相对仓库根的路径。
// 用户手册（doc/user）与 README 的叙述口吻可以保留，所以只认开发文档与仓库内说明。
function isDevDoc(rel) {
  const p = String(rel).replace(/\\/g, '/')
  return p.startsWith('doc/development/') ||
    p === 'testjs/README.md' ||
    p === 'student-frontend/README.md' ||
    p === 'student-backend/README.md' ||
    p === 'student-backend/migrations/README.md'
}

// 规则 → 正则。带 notBefore 的用反向断言排除词内命中（「分别用」不是「别用」）。
function compile(r) {
  const body = r.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return r.notBefore ? new RegExp(`(?<![${r.notBefore}])${body}`) : null
}

// 扫描一段文本，返回命中项。行号从 1 开始。
//   · 跳过 ``` 围栏内的代码块（示例里可能故意写口语）
//   · 跳过含豁免标记的行
//   · 同一行里长词优先：「搞定」命中后不再单独报「搞」
function scanText(text, { dev = false } = {}) {
  const rules = (dev ? COMMON.concat(DEV_ONLY) : COMMON).map(r => ({ ...r, re: compile(r) }))
  const hits = []
  let inFence = false
  const lines = String(text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*```/.test(line)) { inFence = !inFence; continue }
    if (inFence) continue
    if (line.includes(EXEMPT_MARK)) continue

    const matched = []
    for (const r of rules) {
      const hit = r.re ? r.re.test(line) : line.includes(r.term)
      if (hit) matched.push(r)
    }
    // 长词优先：被更长命中项包含的短词不重复报
    const kept = matched.filter(r => !matched.some(o => o !== r && o.term.length > r.term.length && o.term.includes(r.term)))
    for (const r of kept) hits.push({ line: i + 1, term: r.term, to: r.to, text: line.trim() })

    if (dev) {
      const m = SENTENCE_TAIL.exec(line)
      if (m) hits.push({ line: i + 1, term: `句尾语气词「${m[1]}」`, to: '改为陈述句收尾', text: line.trim() })
    }
  }
  return hits
}

// 把命中项格式化成一行报错文案（两个消费者共用同一措辞）
function formatHit(rel, h) {
  return `${rel}:${h.line} 「${h.term}」→ ${h.to}　｜ ${h.text.slice(0, 80)}`
}

module.exports = { COMMON, DEV_ONLY, SENTENCE_TAIL, EXEMPT_MARK, isDevDoc, scanText, formatHit }
