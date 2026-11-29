// =========================================================================
// source-scan-sfc.test.js —— SFC script 块切分必须用真解析器（V9-I-49 残留）
//
// 旧实现：/<script\b[^>]*>([\s\S]*?)<\/script>/g
//   「非贪婪 + 遇到第一个 </script> 就收」—— 脚本里出现字符串字面量 '</script>'
//   （拼 HTML 片段、给用户看模板文本时很常见）会把后半段代码整段截掉。
//   判据在截掉的那段上永远是「找不到」，于是静默假绿，且没有任何红灯提示。
//
// 判据：① 字符串里带 '</script>' 的 SFC，两个标签之间的代码必须**完整**取到；
//       ② script + script setup 双块都要取到；
//       ③ 反证：同一条断言喂给旧的正则实现必须失败（证明这条判据真的在区分实现）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')

const { scriptBlocks } = require('#testjs/source-scan')

// 字符串里出现闭合标签：正则版会在这里截断
const SFC = `<template><div>hi</div></template>
<script>
const snippet = '</script>'
export const afterSnippet = 1
</script>
`

test('script 块里出现字符串 "</script>" 时不能截断后续代码', () => {
  const code = scriptBlocks(SFC)
  // @pin testjs/_source-scan.cjs#scriptBlocks
  assert.ok(code.includes("const snippet = '</script>'"), '前半段应保留')
  // @pin testjs/_source-scan.cjs#scriptBlocks
  assert.ok(code.includes('export const afterSnippet = 1'), '截断后丢失的代码必须还在（正则版就丢在这里）')
})

test('script 与 script setup 两个块都要取到', () => {
  const sfc = `<template><div/></template>
<script>
export const plain = 1
</script>
<script setup>
const fromSetup = 2
</script>
`
  const code = scriptBlocks(sfc)
  // @pin testjs/_source-scan.cjs#scriptBlocks
  assert.ok(code.includes('export const plain = 1'), '普通 script 块')
  // @pin testjs/_source-scan.cjs#scriptBlocks
  assert.ok(code.includes('const fromSetup = 2'), 'script setup 块')
})

test('反证：旧的正则实现必须在这条判据上失败', () => {
  // 把旧实现原样搬过来当对照 oracle —— 它若能过，说明上面的断言根本没区分力。
  const oldImpl = (src) => {
    const out = []
    const re = /<script\b[^>]*>([\s\S]*?)<\/script>/g
    let m
    while ((m = re.exec(src))) out.push(m[1])
    return out.join('\n')
  }
  const legacy = oldImpl(SFC)
  // @pin testjs/_source-scan.cjs#scriptBlocks
  assert.ok(!legacy.includes('export const afterSnippet = 1'),
    '旧实现居然没截断？那这条用例就该重写，不能留一条谁也区分不出来的判据')
})
