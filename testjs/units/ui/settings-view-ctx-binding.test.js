// =========================================================================
// settings-view-ctx-binding.test.js —— 设置页「模板绑定必须真的可见」
// 运行：npm run test:units
//
// 背景：SettingsView.vue 把状态与方法拆在三个逻辑模块（appearance/data/search）里，
// 经一个 ctx 袋互调，模板只认 <script setup> 的**顶层绑定**。
// 于是出现一类只在运行时暴露的坑：方法在模块里写好了、模板里也写了 @change="onXxx"，
// 但忘了把 onXxx 放进 `const { ... } = ctx` 的解构列表 ——
// 模板拿到的就是 undefined，点击**完全静默**（无报错、无提示、界面毫无反应）。
//
// 实例：性能面板「快速启动」开关就这样哑了一整天。
// 只断言「模板里写了 @change=\"onFastStartupChange\"」是假绿 —— 那一行本来就是对的。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const scan = require('#testjs/source-scan')
const VIEW_DIR = abs('student-frontend/src/views/SettingsView')
const VIEW = path.join(VIEW_DIR, 'SettingsView.vue')
const MODULES = ['SettingsView.appearance.js', 'SettingsView.data.js', 'SettingsView.search.js']

const viewSrc = () => fs.readFileSync(VIEW, 'utf8')

/** 模板区（第一个 <template> 到最后一个 </template> 之间） */
function templateOf(src) {
  const start = src.indexOf('<template>')
  const end = src.lastIndexOf('</template>')
  assert.ok(start >= 0 && end > start, 'SettingsView.vue 里找不到 template 区')
  return src.slice(start, end)
}

/** 三个逻辑模块 return 出去的对象键名（T07-10）
 *  原正则依赖「4 空格缩进 + name(」：`async` 已补，但缩进被格式化、简写属性
 *  `return { sweepThumbs }`、`name: async () => {}` 仍然会漏。改为 AST 取 return 的对象字面量键。 */
function ctxMethodNames() {
  const names = new Set()
  for (const f of MODULES) {
    const s = fs.readFileSync(path.join(VIEW_DIR, f), 'utf8')
    const { ast } = scan.analyze(s)
    scan.walk(ast.program, (node) => {
      if (node.type !== 'ReturnStatement' || !node.argument || node.argument.type !== 'ObjectExpression') return
      for (const p of node.argument.properties) {
        if (p.type !== 'ObjectProperty' && p.type !== 'ObjectMethod') continue
        const k = scan.keyName(p.key)
        if (k) names.add(k)
      }
    })
  }
  return names
}

/** `const { ... } = ctx` 的解构集合（模板可见的方法只能来自这里或 setup 自己的定义） */
function destructuredNames(src) {
  const hit = src.indexOf('} = ctx')
  assert.ok(hit > 0, '找不到 `} = ctx` 解构块')
  const open = src.lastIndexOf('const {', hit)
  assert.ok(open > 0, '找不到 `const {` 解构开头')
  return new Set(src.slice(open, hit).match(/[A-Za-z_$][\w$]*/g) || [])
}

/** 模板里被引用的「纯标识符」：事件/属性绑定的值、插值里的单个名字 */
function templateRefs(tmpl) {
  const refs = new Set()
  // @event="name" / :prop="name" / v-bind:prop="name"
  for (const m of tmpl.matchAll(/(?:@|v-on:|:|v-bind:)[\w.:-]+="\s*([A-Za-z_$][\w$]*)\s*"/g)) refs.add(m[1])
  // {{ name }}
  for (const m of tmpl.matchAll(/\{\{\s*([A-Za-z_$][\w$]*)\s*\}\}/g)) refs.add(m[1])
  return refs
}

test('模板里引用的 ctx 方法必须都在 `const { ... } = ctx` 解构里（否则静默失效）', () => {
  const src = viewSrc()
  const methods = ctxMethodNames()
  const visible = destructuredNames(src)
  // setup 自己定义的（const / function / 简写函数声明）也算可见，避免误报
  for (const m of src.matchAll(/\b(?:const|let|function|class)\s+([A-Za-z_$][\w$]*)/g)) visible.add(m[1])

  assert.ok(methods.size > 20, `解析出的 ctx 方法太少（${methods.size}），提取规则可能已失效`)

  const broken = [...templateRefs(templateOf(src))]
    .filter((name) => methods.has(name) && !visible.has(name))
    .sort()

  assert.deepEqual(
    broken,
    [],
    `这些方法在逻辑模块里有、模板里也在用，但没解构进 setup 顶层 → 模板拿到 undefined，点了没反应：\n  ${broken.join('\n  ')}`,
  )
})

test('快速启动开关的处理器在解构列表里（本次回归的钉子）', () => {
  const src = viewSrc()
  assert.ok(
    /@change="onFastStartupChange"/.test(src),
    '开关上应当有 @change="onFastStartupChange"',
  )
  assert.ok(
    destructuredNames(src).has('onFastStartupChange'),
    'onFastStartupChange 没有解构进 setup 顶层 —— 开关会哑掉（Vapor 下不报错）',
  )
})

test('开关用 :model-value + @change 显式绑定（避免 v-model 与 change 双写）', () => {
  const src = viewSrc()
  assert.ok(
    /:model-value="fastStartup"[\s\S]{0,120}@change="onFastStartupChange"/.test(src),
    '开关绑定形式被改动：现在应当是受控开关（:model-value + @change）',
  )
})

test('设置页不使用原生 <select>：下拉统一走 AppSelect', () => {
  // 原生 select 的下拉层由浏览器画，毛玻璃主题压不到它；箭头/圆角/高度也和
  // 同页的 AppSelect 对不齐。来源筛选曾经是一处漏网的 <select>，钉住别再回来。
  const tpl = templateOf(viewSrc())
  assert.ok(!/<select\b/.test(tpl), '设置页模板里出现原生 <select>，改成 AppSelect')
})

test('V10-F07-01：closeModal 清全部口令 ref', () => {
  const src = fs.readFileSync(path.join(VIEW_DIR, 'SettingsView.data.js'), 'utf8')
  const close = src.slice(src.indexOf('closeModal()'), src.indexOf('closeModal()') + 700)
  for (const ref of ['usernamePassword', 'oldPassword', 'newPassword', 'confirmPassword', 'exportPassword', 'exportDbPwd']) {
    // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#closeModal
    assert.match(close, new RegExp(`ctx\\.${ref}\\.value = ''`), `closeModal 漏清 ${ref}`)
  }
})

test('V9-I-52：备份文件名用本地日期，不用 UTC', () => {
  const src = fs.readFileSync(path.join(VIEW_DIR, 'SettingsView.data.js'), 'utf8')
  // @pin student-frontend/src/utils/dateTime.js#localDateStr
  assert.ok(!/new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/.test(src), '备份文件名不能用 UTC 日期')
  // @pin student-frontend/src/utils/dateTime.js#localDateStr
  assert.match(src, /localDateStr\(\)/, '备份文件名应走本地日期口径')
})

// ---------------------------------------------------------------------------
// 独立导出密码是换机恢复的唯一凭证（包里不存），打错一次备份包就废了。
// 必须两遍一致才放行；确认框要进模板、进 ctx 袋、开/关弹窗都要清。
// ---------------------------------------------------------------------------
test('导出密码必须二次确认：模板有确认框、ctx 有绑定、开/关弹窗都清', () => {
  const tpl = templateOf(viewSrc())
  assert.match(tpl, /v-model="exportDbPwdConfirm"/, '模板里没有导出密码确认框')
  assert.match(tpl, /再输一次导出密码/, '确认框要能看出用途')
  const vue = viewSrc()
  assert.match(vue, /exportDbPwdConfirm, busyExport/, '确认框 ref 忘了解构进 ctx 袋 —— 模板拿到 undefined')
  const data = fs.readFileSync(path.join(VIEW_DIR, 'SettingsView.data.js'), 'utf8')
  assert.equal((data.match(/ctx\.exportDbPwdConfirm\.value = ''/g) || []).length, 2,
    'openModal 和 closeModal 都要清确认框，不能留上一轮的明文口令')
})

test('[行为] 两次导出密码不一致时拦截导出：真跑 exportDb 前置校验', async () => {
  const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
  const data = fs.readFileSync(path.join(VIEW_DIR, 'SettingsView.data.js'), 'utf8').replace(/\r\n/g, '\n')
  const body = extractFunctionInner(data, 'exportDb')
  const events = []
  // 强度规则用前端真实现（弱口令会先被它拦下，走不到「两次不一致」这条）——
  // 所以样例口令必须是合法口令。规则本身的判据在 security/export-password-rule.test.js。
  const { exportPasswordError } = await import(pathToFileURL(abs('student-frontend/src/utils/exportPassword.js')).href)
  const ctx = {
    hasLoginPassword: { value: false }, exportPassword: { value: '' },
    dbEncrypted: { value: true }, exportEncrypt: { value: true },
    exportDbPwd: { value: 'a-long-passw0rd' }, exportDbPwdConfirm: { value: 'typo-passw0rd' },
    exportProgress: { value: 0 }, busyExport: { value: false },
  }
  const deps = {
    clearRefs: () => 0,
    ctx, collectAccountPrefs: () => ({}), setCloseGuard: () => {},
    useNotification: () => ({ warning: (m) => events.push({ warning: m }) }),
    axios: { post: async () => { throw new Error('不该发出导出请求') } },
    exportPasswordError,
  }
  const run = new Function(...Object.keys(deps), `return async function exportDb() {\n${body}\n};`)(...Object.values(deps))
  await run()
  assert.ok(events.some((e) => /两次输入的导出密码不一致/.test(e.warning || '')),
    '不一致必须给出明确提示，不能闷头导出')
  assert.equal(ctx.busyExport.value, false, '拦截时不能进入 busy 态')
})

test('[变异反证] 抹掉二次确认校验：错密码也会导出 —— 判据必须红', async () => {
  const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
  const data = fs.readFileSync(path.join(VIEW_DIR, 'SettingsView.data.js'), 'utf8').replace(/\r\n/g, '\n')
  const mutant = data.replace(
    /        if \(ctx\.exportDbPwd\.value !== ctx\.exportDbPwdConfirm\.value\) \{\n[\s\S]{0,130}?\n        \}\n/, '')
  assert.notEqual(mutant, data, '变异没匹配到二次确认校验，需同步改测试')
  const body = extractFunctionInner(mutant, 'exportDb')
  const events = []
  let sent = false
  const { exportPasswordError } = await import(pathToFileURL(abs('student-frontend/src/utils/exportPassword.js')).href)
  const ctx = {
    hasLoginPassword: { value: false }, exportPassword: { value: '' },
    dbEncrypted: { value: true }, exportEncrypt: { value: true },
    exportDbPwd: { value: 'a-long-passw0rd' }, exportDbPwdConfirm: { value: 'typo-passw0rd' },
    exportProgress: { value: 0 }, busyExport: { value: false },
  }
  const deps = {
    clearRefs: () => 0,
    ctx, collectAccountPrefs: () => ({}), setCloseGuard: () => {},
    useNotification: () => ({ success: () => {}, warning: (m) => events.push({ warning: m }), error: () => {} }),
    friendlyError: (err) => String(err && err.message || err),
    axios: { post: async () => { sent = true; return { data: new Blob() } } },
    exportPasswordError,
  }
  await new Function(...Object.keys(deps), `return async function exportDb() {\n${body}\n};`)(...Object.values(deps))()
  assert.equal(sent, true, '守卫摘掉后错密码也照样导出 —— 判据必须抓到')
})
