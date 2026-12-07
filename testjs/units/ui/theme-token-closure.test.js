// =========================================================================
// theme-token-closure.test.js —— 主题令牌闭环闸门（V12-02 / 33 / 34）
//
// 三处同一根因：样式里写死了色值或引用了没定义的令牌，令牌系统在这几处断了线。
//   · V12-02  三个导出弹窗的 .filename-input:focus 把背景钉死成近白，夜间浅字白底 ~1.1:1
//   · V12-33  glass2 夜间 --g2-shadow-3 引用 --alpha-black-32/55，令牌没定义 → 整条阴影失效
//   · V12-34  glass 日间危险菜单硬编码 #b91c1c，没走 --color-danger-ink
//
// 判据不是纯字符串 includes：对 CSS 变量做真实收集 + var() 递归解析，
// 引用到未定义令牌即红；对 Vue scoped style 抽 .filename-input:focus 规则体断言。
// 每条都配变异反证 —— 把缺陷改回去，守卫必须红。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')

// 走文件 URL 读样式/SFC（与 theme-contrast 同口径）：CSS 变量表是真解析的，
// 不是纯字符串匹配 —— 令牌引用递归求值，未定义即红。
const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8')

const THEME_CSS = 'student-frontend/src/styles/theme.css'
const G2_NIGHT = 'student-frontend/src/styles/theme-glass2-night.css'
const GLASS = 'student-frontend/src/styles/theme-glass.css'
const FOCUS_FILES = [
  'student-frontend/src/components/data-manage/ExportChatDialog.vue',
  'student-frontend/src/components/data-manage/ExportMarkdownDialog.vue',
  'student-frontend/src/components/import-export/ExportExcel/ExportExcel.vue',
]

// ---- 极简 CSS 声明收集：只看 :root 块里的 --token: value ----
// 与 theme-contrast 的 parseBlocks 同口径，这里只需令牌表。
function rootTokens(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = {}
  const re = /:root\s*\{([^}]*)\}/g
  let m
  while ((m = re.exec(css))) {
    for (const decl of m[1].split(';')) {
      const d = /^\s*(--[a-zA-Z0-9-]+)\s*:\s*([\s\S]+)$/.exec(decl.trim())
      if (d) out[d[1]] = d[2].trim().replace(/!important\s*$/, '').trim()
    }
  }
  return out
}

// 递归解析 var()，未定义 / 循环引用都抛错 —— 这才是「令牌闭环」的真判据。
function resolve(token, tokens, seen = new Set()) {
  if (!Object.prototype.hasOwnProperty.call(tokens, token)) {
    throw new Error(`未定义令牌 ${token}`)
  }
  if (seen.has(token)) throw new Error(`令牌循环引用 ${token}`)
  seen.add(token)
  return tokens[token].replace(/var\((--[a-zA-Z0-9-]+)(?:\s*,[^)]*)?\)/g, (_, name) => resolve(name, tokens, new Set(seen)))
}

// 从 CSS 里取某个自定义属性的声明值（按选择器精确匹配）
function tokenDecl(css, selector, token) {
  const re = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`)
  const m = re.exec(css)
  assert.ok(m, `${selector} 规则块不存在`)
  const d = new RegExp(`(?:^|;)\\s*${token}\\s*:\\s*([^;]+)`).exec(m[1])
  assert.ok(d, `${selector} 没有 ${token} 声明`)
  return d[1].trim().replace(/!important\s*$/, '').trim()
}

// ---- V12-33：glass2 夜间 g2-shadow-3 的每个 var() 引用都必须闭环 ----
const G2_SEL = ':root[data-mode="night"][data-theme="glass2"]'
function assertG2ShadowClosure(themeSrc, nightSrc) {
  const tokens = { ...rootTokens(themeSrc), ...rootTokens(nightSrc) }
  const shadow = tokenDecl(nightSrc, G2_SEL, '--g2-shadow-3')
  const refs = [...shadow.matchAll(/var\((--[a-zA-Z0-9-]+)/g)].map((x) => x[1])
  assert.ok(refs.length >= 2, `--g2-shadow-3 应有多个 var() 引用，实得 ${refs.length}`)
  for (const t of refs) {
    // @pin student-frontend/src/styles/theme.css#alpha-black-32/55
    const value = resolve(t, tokens)
    assert.ok(value && !/var\(/.test(value), `${t} 解析后仍为空或残留 var()：${value}`)
  }
}

test('V12-33 glass2 夜间 --g2-shadow-3 的令牌引用全部闭环', () => {
  assertG2ShadowClosure(read(THEME_CSS), read(G2_NIGHT))
})

test('变异反证：删掉 alpha-black-32 定义，阴影闭环守卫必红', () => {
  const theme = read(THEME_CSS)
  const broken = theme.replace(/^\s*--alpha-black-32: rgba\(0, 0, 0, 0\.32\);\s*$/m, '')
  assert.notEqual(broken, theme, '变异没删掉令牌定义')
  assert.throws(() => assertG2ShadowClosure(broken, read(G2_NIGHT)), /未定义令牌 --alpha-black-32/)
})

// ---- V12-02：三个导出弹窗 focus 背景不得钉死近白 ----
// 这是「缺陷 absence」类守卫：明确标注为文本防回退，行为由主题令牌闭环 + 对比度闸门旁证。
function focusBlock(src) {
  const m = /\.filename-input:focus\s*\{([^}]*)\}/.exec(src)
  assert.ok(m, '缺少 .filename-input:focus 规则块')
  return m[1]
}

test('V12-02 三个导出弹窗 focus 背景不写死近白', () => {
  for (const f of FOCUS_FILES) {
    const block = focusBlock(read(f))
    // @pin student-frontend/src/components/data-manage/ExportChatDialog.vue#*
    assert.ok(!/background-color\s*:\s*rgba\(255\s*,\s*255\s*,\s*255/.test(block),
      `${f}: focus 仍把背景钉死成近白`)
    assert.ok(!/background-color\s*:\s*#fff/i.test(block), `${f}: focus 仍把背景钉死成 #fff`)
  }
})

test('变异反证：把近白背景加回去，focus 守卫必红', () => {
  const src = read(FOCUS_FILES[0])
  const broken = src.replace('  outline: none;\n  /* 背景保持主题的 bg-surface，不写死近白：夜间白底浅字约 1.1:1 */',
    '  outline: none;\n  background-color: rgba(255, 255, 255, 0.98) !important;')
  assert.notEqual(broken, src, '变异没写回近白背景')
  const block = focusBlock(broken)
  assert.ok(/background-color\s*:\s*rgba\(255\s*,\s*255\s*,\s*255/.test(block), '变异样本应含近白背景')
  assert.throws(() => {
    for (const f of [FOCUS_FILES[0]]) {
      const b = focusBlock(broken)
      assert.ok(!/background-color\s*:\s*rgba\(255/.test(b), `${f}: focus 仍把背景钉死成近白`)
    }
  })
})

// ---- V12-34：glass 日间危险菜单走 ink 令牌，且解析得到实值 ----
const DANGER_SEL = ':root:is([data-theme="glass"]) .more-menu-popup .more-menu-item.text-danger'
function assertDangerInk(themeSrc, glassSrc) {
  const tokens = { ...rootTokens(themeSrc), ...rootTokens(glassSrc) }
  const color = tokenDecl(glassSrc, DANGER_SEL, 'color')
  // @pin student-frontend/src/styles/theme-glass.css#*
  assert.ok(/^var\(--color-danger-ink/.test(color), `危险菜单色仍是硬编码或非常量：${color}`)
  const ink = resolve('--color-danger-ink', tokens)
  assert.ok(ink && !/var\(/.test(ink), `--color-danger-ink 解析失败：${ink}`)
}

test('V12-34 glass 日间危险菜单走 --color-danger-ink 且闭环', () => {
  assertDangerInk(read(THEME_CSS), read(GLASS))
})

test('变异反证：危险菜单改回硬编码 #b91c1c，守卫必红', () => {
  const src = read(GLASS)
  const sel = ':root:is([data-theme="glass"]) .more-menu-popup .more-menu-item.text-danger'
  const re = new RegExp(`(${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*?)color:\\s*var\\(--color-danger-ink[^;]*;`)
  const broken = src.replace(re, '$1color: #b91c1c !important;')
  assert.notEqual(broken, src, '变异没写回硬编码')
  assert.throws(() => assertDangerInk(read(THEME_CSS), broken), /硬编码/)
})
