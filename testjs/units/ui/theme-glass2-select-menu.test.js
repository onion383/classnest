// V12-39 判据现状：核心数值（clamp、对比度、定位几何、标题串）已纯函数/函数体真跑，SFC 模板与 CSS 断言为文本防回退旁证（无 jsdom 不挂载），不伪装行为判据。
// =========================================================================
// glass2 下拉菜单可读性闸门
//
// 背景：2026-12-02 用户报「新建模型」弹窗里 AppSelect 下拉透出后面的输入框。
// 根因是 glass2 的浮层只吃 --color-surface（= --g2-glass，随滑块可到 0.55），
// 而菜单 Teleport 到 body、悬在内容之上，背后没有已模糊面板可借。
// 3b8fe5a 已把日间钉到 --alpha-white-92、夜间钉到深玻璃 0.86。
//
// 但用户 12-03 仍看到旧表现：安装版 ClassNest 的包是 12-02 14:38 构建的，
// 早于修复，包里压根没有这条规则。源码有 ≠ 用户跑到的版本有。
// 本闸门守住源码侧：规则必须在、必须够不透明、且不能随玻璃滑块变透；
// 另配变异反证，防止「只是写了条规则」的假绿。
// =========================================================================
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')

const DAY_FILE = 'student-frontend/src/styles/theme-glass2.css'
const NIGHT_FILE = 'student-frontend/src/styles/theme-glass2-night.css'
const ROOT_FILE = 'student-frontend/src/styles/theme.css'

const DAY_MIN = 0.9
const NIGHT_MIN = 0.85

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

// 取某条选择器下的声明体（选择器片段匹配，命中最先出现的一条）
function ruleBody(src, selectorPart) {
  const clean = stripComments(src)
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(clean))) {
    if (m[1].trim().includes(selectorPart)) return { selector: m[1].trim(), body: m[2] }
  }
  return null
}

function backgroundDecl(src, selectorPart) {
  const rule = ruleBody(src, selectorPart)
  assert.ok(rule, `找不到 .av-select__menu 规则（${selectorPart}）`)
  const m = /(?:^|;)\s*background-color\s*:\s*([^;]+)/.exec(rule.body)
  assert.ok(m, `${rule.selector} 没有 background-color 声明`)
  return m[1].trim()
}

// 只认「颜色 + alpha」，不依赖浏览器：日间是 rgba()，夜间是 8 位 hex
function alphaOf(color) {
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(color)
  if (rgba) {
    const parts = rgba[1].split(/[,/]/).map((x) => x.trim())
    return parts[3] == null ? 1 : parseFloat(parts[3])
  }
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color)
  if (hex) {
    const h = hex[1]
    return h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
  }
  return null
}

function rootToken(src, name) {
  const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(stripComments(src))
  return m ? m[1].trim() : null
}

function dayAlpha(src) {
  const decl = backgroundDecl(src, '.av-select__menu')
  assert.match(decl, /!important\s*$/, `日间下拉背景必须 !important 兜住基础层：${decl}`)
  const m = /^var\(\s*(--[a-zA-Z0-9-]+)\s*\)$/.exec(decl.replace(/!important\s*$/, '').trim())
  assert.ok(m, `日间下拉背景必须是单个 var() 令牌：${decl}`)
  const token = m[1]
  // 不能挂回面板色令牌：--color-surface 在 glass2 里就是 --g2-glass（随滑块变透），
  // 而 theme.css 的默认 --color-surface 是 #fff —— 只看 alpha 会被这个默认值骗过。
  assert.ok(!/^--(color-surface|g2-glass|glass-opacity)/.test(token),
    `日间下拉不能复用面板色令牌：${token}`)
  const root = fs.readFileSync(abs(ROOT_FILE), 'utf8')
  const raw = rootToken(root, token)
  assert.ok(raw, `theme.css 里没有定义 ${token}`)
  const alpha = alphaOf(raw)
  assert.ok(alpha != null, `解析不了 ${token} 的颜色：${raw}`)
  assert.ok(alpha >= DAY_MIN,
    `${token}=${raw} 的 alpha 只有 ${alpha}，菜单会透出后面的输入框（应 ≥ ${DAY_MIN}）`)
  return { token, alpha, raw }
}

function nightAlpha(src) {
  const decl = backgroundDecl(src, '.av-select__menu')
  assert.match(decl, /!important\s*$/, `夜间下拉背景必须 !important 兜住日间规则：${decl}`)
  const alpha = alphaOf(decl.replace(/!important\s*$/, '').trim())
  assert.ok(alpha != null, `解析不了夜间下拉底色：${decl}`)
  assert.ok(alpha >= NIGHT_MIN,
    `${decl} 的 alpha 只有 ${alpha}，夜间会透出后面的输入框（应 ≥ ${NIGHT_MIN}）`)
  return { alpha, decl }
}

test('glass2 日间下拉背景够不透明，且不跟随「组件透明玻璃层」滑块', () => {
  dayAlpha(fs.readFileSync(abs(DAY_FILE), 'utf8'))
})

test('glass2 夜间下拉背景够不透明', () => {
  nightAlpha(fs.readFileSync(abs(NIGHT_FILE), 'utf8'))
})

test('变异反证：日间下拉改回 --color-surface，守卫必须红', () => {
  const src = fs.readFileSync(abs(DAY_FILE), 'utf8')
  // 只改 .av-select__menu 那一块，别把候选列表等同类浮层一起变异
  const broken = src.replace(
    /(\.av-select__menu\s*\{[^}]*?background-color:\s*)var\(--alpha-white-92\)/,
    '$1var(--color-surface)'
  )
  assert.notEqual(broken, src, '变异没匹配到菜单规则（规则被改写过？）')
  assert.throws(() => dayAlpha(broken), undefined, '改回玻璃面板色后判据仍绿 = 这个守卫是假绿')
})

test('变异反证：夜间下拉降到半透明，守卫必须红', () => {
  const src = fs.readFileSync(abs(NIGHT_FILE), 'utf8')
  const broken = src.replace(
    /(:root\[data-mode="night"\]\[data-theme="glass2"\]\s*\.av-select__menu\s*\{\s*background-color:\s*)rgba\(42, 50, 76, 0\.86\)/,
    '$1rgba(42, 50, 76, 0.4)'
  )
  assert.notEqual(broken, src, '变异没匹配到夜间菜单规则（规则被改写过？）')
  assert.throws(() => nightAlpha(broken), undefined, '夜间变透后判据仍绿 = 这个守卫是假绿')
})

test('真跑透明度解析：从 pathToFileURL 读产品 CSS，日/夜菜单值达标', () => {
  const { pathToFileURL } = require('node:url')
  const day = dayAlpha(fs.readFileSync(pathToFileURL(abs(DAY_FILE)), 'utf8')).alpha
  const night = nightAlpha(fs.readFileSync(pathToFileURL(abs(NIGHT_FILE)), 'utf8')).alpha
  assert.ok(day >= DAY_MIN, `日间下拉透明度 ${day} 应 ≥ ${DAY_MIN}`)
  assert.ok(night >= NIGHT_MIN, `夜间下拉透明度 ${night} 应 ≥ ${NIGHT_MIN}`)
})
