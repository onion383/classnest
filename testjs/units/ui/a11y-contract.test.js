// =========================================================================
// a11y-contract.test.js —— 档 C-3「可访问性」的回归判据
//
//   F01-03 Tabs 缺 tablist/tab 角色与方向键
//   F01-04 MediaViewer 纯鼠标、无键盘
//   F01-05 ClippedText 只能点、键盘打不开
//   F01-06 AppSelect 触发器/选项缺 ARIA（= N5-18）
//   F01-07 ContextMenu 键盘进不去、禁用项照样执行
//   N5-11 DialogShell 缺 role=dialog/aria-modal、焦点陷阱与还原
//   N5-12 NotificationToast 无 live role
//   N5-13 表单控件无可访问名（本批：登录/注册）
//   N5-14 div 做链接（本批：看板 10 处 + 登录 4 个假锚点）
//   N5-15 图片缺 alt（本批：查看器大图）
//   N5-16 主题对比度 —— 视觉决策，未做（登记）
//   N5-17 index.html lang="en"
//
// 手法：真实源码静态判据 + 从 .vue 抽函数体用 new Function 真跑。
// =========================================================================
const test = require('node:test')
const { ROOT, abs, read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1')

/** 抽出函数体（AST，替代手动花括号配平；找不到直接失败） */
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
function extractFnBody(src, name) {
  return extractFunctionInner(src, name)
}

const TABS = 'student-frontend/src/components/base/Tabs.vue'
const SELECT = 'student-frontend/src/components/base/AppSelect.vue'
const MENU = 'student-frontend/src/components/base/ContextMenu.vue'
const SHELL = 'student-frontend/src/components/base/DialogShell.vue'
const TOAST = 'student-frontend/src/components/base/NotificationToast.vue'
const VIEWER = 'student-frontend/src/components/base/MediaViewer.vue'
const CLIP = 'student-frontend/src/components/ClippedText.vue'
const DASH = 'student-frontend/src/views/DashboardView.vue'
const LOGIN = 'student-frontend/src/views/Login.vue'
const RESTORE = 'student-frontend/src/components/dialogs/RestoreBackup.vue'
const INDEX = 'student-frontend/index.html'

test('[静态] F01-03 Tabs 有 tablist/tab 角色、roving tabindex 与方向键处理', () => {
  const src = read(TABS)
  assert.match(src, /role="tablist"/)
  assert.match(src, /role="tab"/)
  assert.match(src, /:aria-selected="modelValue === tab\.value"/)
  assert.match(src, /:tabindex="modelValue === tab\.value \? 0 : -1"/)
  // @pin student-frontend/src/components/base/Tabs.vue#onKeydown
  assert.match(src, /@keydown="onKeydown"/)
})

test('[行为] F01-03 Tabs 的方向键/Home/End 会切标签并把焦点带过去', () => {
  const src = read(TABS)
  const run = new Function('props', 'emit', 'e', extractFnBody(src, 'onKeydown'))
  const tabs = [{ value: 'a' }, { value: 'b' }, { value: 'c' }]
  const mkEvent = (key) => {
    const focused = []
    const buttons = tabs.map((t) => ({ focus: () => focused.push(t.value) }))
    return {
      key,
      prevented: false,
      preventDefault() { this.prevented = true },
      currentTarget: { querySelectorAll: () => buttons },
      focused,
    }
  }
  const emitInto = (out) => (ev, v) => out.push([ev, v])

  const out1 = []
  const e1 = mkEvent('ArrowRight')
  run({ tabs, modelValue: 'a' }, emitInto(out1), e1)
  assert.deepEqual(out1, [['update:modelValue', 'b']])
  assert.deepEqual(e1.focused, ['b'], '焦点应跟到新标签')

  const out2 = []
  const e2 = mkEvent('ArrowLeft')
  run({ tabs, modelValue: 'a' }, emitInto(out2), e2)
  assert.deepEqual(out2, [['update:modelValue', 'c']], '左键从第一项回绕到最后一项')

  const out3 = []
  run({ tabs, modelValue: 'b' }, emitInto(out3), mkEvent('Home'))
  assert.deepEqual(out3, [['update:modelValue', 'a']])

  const out4 = []
  run({ tabs, modelValue: 'b' }, emitInto(out4), mkEvent('End'))
  assert.deepEqual(out4, [['update:modelValue', 'c']])
})

test('[静态] F01-06 / N5-18 AppSelect 触发器与选项都有 ARIA，且支持 ariaLabel 补名', () => {
  const src = read(SELECT)
  assert.match(src, /:aria-expanded="open"/)
  assert.match(src, /aria-haspopup="listbox"/)
  assert.match(src, /:aria-label="ariaLabel \|\| undefined"/)
  assert.match(src, /ariaLabel: \{ type: String, default: '' \}/)
  assert.match(src, /role="option"/)
  assert.match(src, /:aria-selected="opt\.value === resolved\?\.value"/)
  assert.match(src, /:aria-disabled="opt\.disabled \? 'true' : undefined"/)
})

// D-021（F01-06 残留）：trigger 要有 combobox 角色，并通过 aria-controls 指向真正的
// listbox。判据不钉具体变量名：从源码抽 trigger/menu 两个开标签，取出 aria-controls
// 绑定的表达式与 menu 的 id 绑定表达式，要求两者相同；id 必须由 useId 生成（多实例不撞）。
function appSelectAria(src) {
  const norm = src.replace(/\r\n/g, '\n')
  const trigger = norm.match(/<button\b[\s\S]*?class="av-select__trigger"[\s\S]*?>/)
  const menu = norm.match(/<ul\b[^>]*role="listbox"[^>]*>/)
  if (!trigger || !menu) return { trigger: false, menu: false }
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`:?${name}="([^"]*)"`))
    return m ? m[1] : null
  }
  return {
    trigger: true,
    menu: true,
    role: attr(trigger[0], 'role'),
    controls: attr(trigger[0], 'aria-controls'),
    menuId: attr(menu[0], 'id'),
    hasHaspopup: /aria-haspopup="listbox"/.test(trigger[0]),
    hasExpanded: /:aria-expanded="open"/.test(trigger[0]),
  }
}

test('[结构·D-021] AppSelect trigger 有 combobox 角色且 aria-controls 指向真 listbox', () => {
  const a = appSelectAria(read(SELECT))
  assert.ok(a.trigger && a.menu, '找不到 trigger / listbox 开标签')
  assert.equal(a.role, 'combobox', 'trigger 缺 role=combobox')
  assert.ok(a.controls, 'trigger 缺 :aria-controls')
  assert.ok(a.menuId, 'listbox 缺 :id')
  assert.equal(a.controls, a.menuId, 'aria-controls 必须指向 listbox 的 id（同一表达式）')
  assert.ok(a.hasHaspopup && a.hasExpanded, 'aria-haspopup / aria-expanded 不能丢')
  // id 由 useId 生成：多实例不撞 id，否则一个组件展开会控制到另一个的 listbox
  assert.match(read(SELECT), /const \w+ = `[^`]*\$\{useId\(\)\}`/, 'listbox id 必须由 useId() 生成')
})

test('[变异反证·D-021] 摘掉 combobox 角色 / 改坏 aria-controls 都要红', () => {
  const norm = read(SELECT).replace(/\r\n/g, '\n')
  const noRole = norm.replace('      role="combobox"\n', '')
  assert.notEqual(noRole, norm, '变异未匹配：combobox 角色源码写法变了')
  assert.notEqual(appSelectAria(noRole).role, 'combobox', '摘掉角色后判据必须红')

  const badControls = norm.replace(/:aria-controls="([^"]+)"/, ':aria-controls="wrongId"')
  assert.notEqual(badControls, norm, '变异未匹配：aria-controls 源码写法变了')
  const a = appSelectAria(badControls)
  assert.notEqual(a.controls, a.menuId, 'aria-controls 指错后判据必须红')
})

test('[静态] F01-07 ContextMenu 打开进焦点、方向键移动、Esc 关闭、禁用项不执行', () => {
  const src = read(MENU)
  // @pin student-frontend/src/components/base/ContextMenu.vue#onKeydown
  assert.match(src, /@keydown="onKeydown"/)
  assert.match(src, /:aria-disabled="item\.disabled \? 'true' : undefined"/)
  // @pin student-frontend/src/components/base/ContextMenu.vue#pick
  assert.match(src, /@click="pick\(item\)"/)
  assert.match(src, /lastFocus = document\.activeElement/)
  assert.match(src, /lastFocus\.focus\(\)/)
  // @pin student-frontend/src/components/base/ContextMenu.vue#onKeydown
  assert.match(src, /function onKeydown\(e\)/)
  // @pin student-frontend/src/components/base/ContextMenu.vue#pick
  assert.match(src, /function pick\(item\)[\s\S]{0,120}if \(!item \|\| item\.disabled\) return/)
  // 方向键必须跳过禁用项
  assert.match(src, /aria-disabled.*=== 'true'[\s\S]{0,120}next = \(next \+ step \+ items\.length\) % items\.length/)
})

test('[静态] F01-05 ClippedText 可聚焦、Enter/Space 打开、浮窗走统一 DialogShell', () => {
  const src = read(CLIP)
  assert.match(src, /:role="isLong \? 'button' : undefined"/)
  assert.match(src, /:tabindex="isLong \? 0 : undefined"/)
  assert.match(src, /@keydown\.enter\.prevent="isLong && \(open = true\)"/)
  assert.match(src, /@keydown\.space\.prevent="isLong && \(open = true\)"/)
  // N5-11：不再手写遮罩，改由 DialogShell 提供 role=dialog/aria-modal/焦点陷阱，
  // 标题通过 label 传给 dialog 的可访问名
  assert.match(src, /<DialogShell[^>]*:label="title"/)
  // @pin student-frontend/src/components/ClippedText.vue#close
  assert.match(src, /@overlay="close"/)
})

test('[静态] N5-11 DialogShell 有 dialog 语义、打开聚焦、Tab 陷阱、关闭还原', () => {
  const src = read(SHELL)
  assert.match(src, /role="dialog"/)
  assert.match(src, /aria-modal="true"/)
  assert.match(src, /ref="overlayEl"/)
  assert.match(src, /lastFocus = document\.activeElement/)
  assert.match(src, /first\.focus\(\)/)
  // @pin student-frontend/src/components/base/DialogShell.vue#trapTab
  assert.match(src, /function trapTab\(e\)/)
  // @pin student-frontend/src/components/base/DialogShell.vue#trapTab
  assert.match(src, /if \(isTopDialog\(self\)\) trapTab\(e\)/)
  // @pin student-frontend/src/components/base/DialogShell.vue#focusables
  assert.match(src, /const list = focusables\(root\)/)
})

// 纯函数：遮罩在整片 drag 的窗口上（引导首页 .welcome）是否仍可点击。
// Electron 把覆盖其上、未声明 no-drag 的元素判成「拖动窗口」吞掉点击；
// pointer-events 对拖动区判定无效，只能靠 -webkit-app-region:no-drag。
function overlayClickable(src) {
  const tag = (src.match(/<div[\s\S]*?ref="overlayEl"[\s\S]*?>/) || [])[0] || ''
  return /WebkitAppRegion:\s*'no-drag'/.test(tag)
}

test('[静态] DialogShell 遮罩显式 no-drag：drag 首页的弹窗按钮可点', () => {
  const src = read(SHELL)
  assert.equal(overlayClickable(src), true, '遮罩必须声明 WebkitAppRegion: no-drag')
  // 变异反证：摘掉声明 → 判据必须转红
  const mutated = src.replace("WebkitAppRegion: 'no-drag'", 'zIndex')
  assert.notEqual(mutated, src, '变异必须命中源码')
  assert.equal(overlayClickable(mutated), false, '摘掉 no-drag → 判据必须红')
})

// 纯函数：确认弹窗是否把显隐完全交给 DialogShell 内的 <Transition>。
// 调用方若再套一层 v-if，值变 false 时整个 DialogShell 被卸载，leave 动画没机会播。
function confirmDialogTransition(src) {
  const opens = [...src.matchAll(/<ConfirmDialog\b([\s\S]*?)\/>/g)].map((m) => m[1])
  return {
    count: opens.length,
    noOuterIf: opens.length > 0 && opens.every((attrs) => !/\bv-if=/.test(attrs)),
    hasVisible: opens.length > 0 && opens.every((attrs) => /:visible=/.test(attrs)),
  }
}

test('[静态] 引导页确认弹窗只传 :visible，不套外层 v-if（否则关闭动画丢失）', () => {
  const src = read('student-frontend/src/subwindows/setup/Setup.vue')
  const shape = confirmDialogTransition(src)
  assert.ok(shape.count >= 4, `引导页应有至少 4 个确认弹窗，实际 ${shape.count}`)
  assert.equal(shape.noOuterIf, true, 'ConfirmDialog 不能带外层 v-if —— 会连 <Transition> 一起卸掉')
  assert.equal(shape.hasVisible, true, 'ConfirmDialog 必须传 :visible 驱动内部 Transition')
  // 变异反证：给一个弹窗加回外层 v-if → 判据必须转红
  const mutated = src.replace('<ConfirmDialog\n    :visible="quitWarnVisible"',
    '<ConfirmDialog\n    v-if="quitWarnVisible"\n    :visible="quitWarnVisible"')
  assert.notEqual(mutated, src, '变异必须命中源码')
  assert.equal(confirmDialogTransition(mutated).noOuterIf, false, '加回外层 v-if → 判据必须红')
})

// 弹窗里的 ⓘ 按钮聚焦即弹气泡（AppHelp 的 onFocus 走 showNow，无 60ms 延迟）。
// DialogShell 打开时把焦点给第一个可聚焦控件，若该控件恰好是 ⓘ，用户什么都没做就被
// 糊一脸说明。临时学生 / MCP 数据权限 / 提案 / 令牌 / 访问记录五个弹窗都是这个结构。
// 修法：只让「自动聚焦」跳过 ⓘ；Tab 陷阱仍含 ⓘ，键盘用户主动 Tab 过去照样能看到说明。
const mkHelpEl = (isHelp) => ({ classList: { contains: (c) => isHelp && c === 'app-help' } })

test('[静态·N5-11] 弹窗初始聚焦走 initialFocusTarget，Tab 陷阱仍含 ⓘ', () => {
  const src = read(SHELL)
  // @pin student-frontend/src/components/base/DialogShell.vue#initialFocusTarget
  assert.match(src, /function initialFocusTarget\(list\)/)
  // @pin student-frontend/src/components/base/DialogShell.vue#initialFocusTarget
  assert.match(src, /const first = initialFocusTarget\(focusables\(root\)\)/)
  // @pin student-frontend/src/components/base/DialogShell.vue#initialFocusTarget
  assert.match(src, /if \(first\) first\.focus\(\)/)
  // @pin student-frontend/src/components/base/DialogShell.vue#initialFocusTarget
  assert.match(src, /else root\.focus\(\)/)
  // trapTab 里仍是完整的 focusables(root)：ⓘ 必须保留在键盘可达链上
  // @pin student-frontend/src/components/base/DialogShell.vue#trapTab
  assert.match(src, /const list = focusables\(root\)/)
})

test('[行为·N5-11] 初始聚焦跳过 ⓘ，落不到可聚焦控件时退回容器', () => {
  const run = new Function('list', extractFnBody(read(SHELL), 'initialFocusTarget'))
  const help = mkHelpEl(true)
  const close = mkHelpEl(false)
  const input = mkHelpEl(false)
  assert.equal(run([help, close]), close, 'ⓘ 在关闭按钮前时，必须跳过 ⓘ 聚焦到关闭按钮')
  assert.equal(run([help]), null, '只有 ⓘ 时返回 null，由调用方退而聚焦容器')
  assert.equal(run([close, input]), close, '没有 ⓘ 时第一个可聚焦控件不受影响')
  assert.equal(run([]), null, '空列表返回 null')
})

test('[变异反证·N5-11] 去掉跳过逻辑，ⓘ 成为首个聚焦 → 判据必须红', () => {
  const norm = read(SHELL).replace(/\r\n/g, '\n')
  const mutant = norm.replace(
    /return list\.find\(\(el\) => !el\.classList\.contains\('app-help'\)\) \|\| null/,
    'return list[0] || null'
  )
  assert.notEqual(mutant, norm, '变异未匹配：initialFocusTarget 源码写法变了')
  const runGood = new Function('list', extractFnBody(norm, 'initialFocusTarget'))
  const runBad = new Function('list', extractFnBody(mutant, 'initialFocusTarget'))
  const probe = (run) => {
    const help = mkHelpEl(true), close = mkHelpEl(false)
    return run([help, close]) === close
  }
  assert.equal(probe(runGood), true, '正常版必须聚焦到关闭按钮')
  assert.equal(probe(runBad), false, '变异版聚焦到 ⓘ，判据必须红')
})

test('[静态] F01-04 MediaViewer 有 dialog 语义、打开聚焦、←/→/Esc 与图片 alt', () => {
  const src = read(VIEWER)
  assert.match(src, /role="dialog"\s+aria-modal="true"\s+aria-label="媒体查看器"/)
  // @pin student-frontend/src/components/base/MediaViewer.vue#onKeydown
  assert.match(src, /@keydown="onKeydown"/)
  // @pin student-frontend/src/components/base/MediaViewer.vue#onKeydown
  assert.match(src, /function onKeydown\(e\)/)
  assert.match(src, /e\.key === 'ArrowLeft'/)
  assert.match(src, /e\.key === 'ArrowRight'/)
  assert.match(src, /:alt="current && current\.name \? current\.name : '图片预览'"/)
  assert.match(src, /rootEl\.value\.focus\(\)/)
})

test('[静态] N5-12 通知有 role=alert/status，关闭按钮有可访问名', () => {
  const src = read(TOAST)
  assert.match(src, /:role="item\.type === 'error' \? 'alert' : 'status'"/)
  assert.match(src, /aria-live="polite"/)
  assert.match(src, /aria-label="关闭提示"/)
  assert.match(src, /aria-hidden="true"/)
})

test('[静态] N5-17 页面语言是中文', () => {
  assert.match(read(INDEX), /<html lang="zh-CN">/)
})

test('[静态] N5-14 看板 10 个 div 链接可聚焦、Enter/Space 可触发，且有可见焦点', () => {
  const src = stripComments(read(DASH))
  const links = src.match(/role="link" tabindex="0"/g) || []
  assert.ok(links.length >= 10, `看板的 stat-link(3) + card-link(7) 都要补，实际 ${links.length} 处`)
  // @pin student-frontend/src/views/DashboardView.vue#onCardKeydown
  assert.match(src, /@keydown="onCardKeydown"/)
  // @pin student-frontend/src/views/DashboardView.vue#onCardKeydown
  assert.match(src, /function onCardKeydown\(e\)[\s\S]{0,400}?el\.click\(\)/)
  assert.match(src, /\.card-link:focus-visible,[\s\S]{0,120}?\.stat-link:focus-visible/)
})

test('[静态] N5-14 登录页的 6 个假锚点都能用键盘触发', () => {
  // 恢复流程抽成 RestoreBackup.vue 后，「返回登录」那个假锚点搬进了组件。
  // 判据必须同时扫两处，否则锚点跟着组件搬走后这里会静默漏检（假红）。
  // 6 = 原 4 个 + 数据升级失败时的「打开日志目录」「从备份包恢复」两个出口
  // （只在后端回 MIGRATION_FAILED 时出现，但键盘可达性必须与其它锚点同口径）。
  const loginSrc = stripComments(read(LOGIN))
  const restoreSrc = stripComments(read(RESTORE))
  const anchors = [
    ...(loginSrc.match(/<a class="cursor-pointer underline[^>]*>/g) || []),
    ...(restoreSrc.match(/<a class="cursor-pointer underline[^>]*>/g) || []),
  ]
  assert.equal(anchors.length, 6, `登录页与恢复组件假锚点共应有 6 个，实际 ${anchors.length}`)
  for (const a of anchors) {
    assert.match(a, /role="button"/)
    assert.match(a, /tabindex="0"/)
    assert.match(a, /@keydown\.enter\.prevent=/)
    assert.match(a, /@keydown\.space\.prevent=/)
  }
})

test('[静态] N5-13 登录/注册的输入框都有可访问名', () => {
  const src = stripComments(read(LOGIN))
  const inputs = src.match(/<input[^>]*>/g) || []
  const loginForm = inputs.filter((i) => /placeholder="(账号|密码|确认密码)/.test(i))
  assert.ok(loginForm.length >= 5, '至少要覆盖登录 2 个 + 注册 3 个')
  for (const i of loginForm) {
    assert.match(i, /aria-label="[^"]+"/, `输入框缺 aria-label：${i}`)
  }
})

// F01-06 / N5-18 的调用侧收口：AppSelect 触发器里只有当前值/占位符，
// 不传 ariaLabel 时读屏只能听到「30 天」「请选择」，听不出这是哪个设置项。
// 组件本身早有 ariaLabel prop（上一条用例），这里闸住所有调用点。
test('[静态] N5-18 所有 AppSelect 调用点都传了 aria-label', () => {
  const SRC = abs('student-frontend', 'src')
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.vue')) files.push(p)
    }
  }
  walk(SRC)
  assert.ok(files.length > 0, '没扫到任何 .vue 文件，路径不对')

  const missing = []
  for (const file of files) {
    if (file.endsWith(path.join('base', 'AppSelect.vue'))) continue
    const src = fs.readFileSync(file, 'utf8')
    const re = /<AppSelect\b/g
    let m
    while ((m = re.exec(src))) {
      // 注释里的用法示例不算调用点
      const lineStart = src.lastIndexOf('\n', m.index) + 1
      const lineEnd = src.indexOf('\n', m.index)
      const lineText = src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd)
      if (/^\s*(\/\/|\*|\/\*)/.test(lineText)) continue
      // 引号感知地取到标签结尾（属性值里可能有 > 或换行）
      let i = m.index + m[0].length
      let q = null
      for (; i < src.length; i++) {
        const c = src[i]
        if (q) { if (c === q) q = null; continue }
        if (c === '"' || c === "'") { q = c; continue }
        if (c === '>') break
      }
      const tag = src.slice(m.index, i + 1)
      if (!/(^|\s):?aria-?label\s*=/i.test(tag)) {
        const line = src.slice(0, m.index).split('\n').length
        missing.push(`${path.relative(ROOT, file)}:${line}`)
      }
    }
  }
  assert.deepEqual(missing, [], `以下 AppSelect 调用点缺 aria-label：\n${missing.join('\n')}`)
})

test('[静态] 弹窗关闭按钮与动态表单字段有可访问名（F01-03/05 残留）', () => {
  // 图标按钮 ✕ 没有文本，必须给 aria-label；纯 title 只作后备，读屏不一定念。
  for (const f of [
    'student-frontend/src/components/base/AccountDialog.vue',
    'student-frontend/src/components/dialogs/AccountDataDialog.vue',
  ]) {
    const src = read(f)
    const btn = src.match(/<button[^>]*class="dlg-close"[^>]*>/)
    assert.ok(btn, `${f} 找不到关闭按钮`)
    // @pin student-frontend/src/components/base/AccountDialog.vue#*
    assert.match(btn[0], /aria-label=/, `${f} 的 ✕ 按钮缺 aria-label`)
  }
  // 动态字段的 aria-label 必须带冒号绑定，否则读屏念字面模板串 `请输入${f.name}`。
  const add = read('student-frontend/src/components/dialogs/AddStudentDialog.vue')
  // 用 (^|[^\w:]) 排除前面的冒号，否则 :aria-label 也会被 aria-label 正则命中而假红
  assert.equal((add.match(/(^|[^\w:])aria-label="`请输入\$\{f\.name\}`"/g) || []).length, 0,
    'AddStudentDialog 有静态字面模板串的 aria-label，读屏会念模板本身')
  assert.ok((add.match(/:aria-label="`请输入\$\{f\.name\}`"/g) || []).length >= 3,
    'AddStudentDialog 动态字段的 aria-label 未做冒号绑定')
})
