// =========================================================================
// sensitive-cleanup.test.js —— 敏感出口清理与混合隐私态恢复入口（V12-20/29）
//
//   · V12-20 登录页：抄写恢复词取消、setpass 设置失败两个出口没清口令/恢复词
//   · V12-29 设置页：openLocalRecover 按账号级 privacy 一刀切拦截，混合态仍有可本机恢复的班
//
// 判据：openLocalRecover 抽真函数体执行（纯判定，注入假 classSecurity/notification），
// 三种档位组合逐断言；登录页两出口用接线守卫 + 变异反证（DOM 交互按 @oracle 代管）。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8').replace(/\r\n/g, '\n')
const LOGIN = 'student-frontend/src/views/Login.vue'
const SETTINGS = 'student-frontend/src/views/SettingsView/SettingsView.vue'

// ---- V12-29：真跑 openLocalRecover 判定 ----
function runOpenLocalRecover(level, classes, declOverride) {
  const src = read(SETTINGS)
  const decl = declOverride || extractFunctionDecl(src, 'openLocalRecover')
  const warnings = []
  let visible = false
  const deps = {
    securityLevel: { value: level },
    classSecurity: { value: classes },
    localRecoverVisible: { get value() { return visible }, set value(v) { visible = v } },
    useNotification: () => ({ warning: (m) => warnings.push(m) }),
  }
  const factory = new Function(...Object.keys(deps), `${decl}\nreturn openLocalRecover;`)
  factory(...Object.values(deps))()
  return { visible, warnings }
}

test('V12-29 纯隐私态拦截、混合态放行', () => {
  const privacyOnly = [{ slug: 'a', protect: true }, { slug: 'b', protect: true }]
  const mixed = [{ slug: 'a', protect: true }, { slug: 'b', protect: false }]
  const plain = [{ slug: 'a', protect: false }]

  const p = runOpenLocalRecover('privacy', privacyOnly)
  assert.equal(p.visible, false, '全是隐私班时不能开一个注定失败的弹窗')
  assert.ok(p.warnings.length === 1, '要给用户说清唯一退路')

  const m = runOpenLocalRecover('privacy', mixed)
  assert.equal(m.visible, true, '混合态仍有可本机恢复的班，必须放行')
  assert.equal(m.warnings.length, 0)

  const n = runOpenLocalRecover('password', plain)
  assert.equal(n.visible, true, '普通密码档照常放行')
})

test('V12-29 变异反证：改回账号级一刀切，混合态被误拦', () => {
  const src = read(SETTINGS)
  const decl = extractFunctionDecl(src, 'openLocalRecover')
  const broken = decl.replace(
    'if (securityLevel.value === \'privacy\' && !hasRecoverable) {',
    "if (securityLevel.value === 'privacy') {"
  )
  assert.notEqual(broken, decl, '变异锚点没命中')
  const r = runOpenLocalRecover('privacy', [{ protect: true }, { protect: false }], broken)
  assert.equal(r.visible, false, '变异后混合态被拦 = 判据确实在守这条')
})

// ---- V12-20：登录页两个敏感出口 ----
test('V12-20 两个敏感出口：抄写取消清恢复词、setpass 失败清明文口令', () => {
  const src = read(LOGIN)
  // @pin student-frontend/src/views/Login.vue#*
  assert.ok(/@cancel="onPhraseCopyCancel"/.test(src), '抄写取消仍直接 switchMode，没走清理 handler')
  const cancel = extractFunctionDecl(src, 'onPhraseCopyCancel')
  // @pin student-frontend/src/views/Login.vue#*
  assert.ok(/clearRegistrationSecrets\(\)/.test(cancel), '取消时必须清恢复词与草稿 id')
  assert.ok(/switchMode\('register'\)/.test(cancel))
  const setpass = extractFunctionDecl(src, 'saveRecoveredPassword')
  // @pin student-frontend/src/views/Login.vue#*
  assert.ok(/\.catch\(err => \{[\s\S]*clearPlainPassword\(\)/.test(setpass), 'setpass 失败没清明文口令')
})

test('V12-20 变异反证：摘掉抄写取消的清理调用，守卫必红', () => {
  const src = read(LOGIN)
  const decl = extractFunctionDecl(src, 'onPhraseCopyCancel')
  const broken = decl.replace('  clearRegistrationSecrets()\n', '')
  assert.notEqual(broken, decl, '变异锚点没命中')
  assert.throws(() => assert.ok(/clearRegistrationSecrets\(\)/.test(broken), 'x'))
})
