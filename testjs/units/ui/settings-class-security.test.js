// V11.2-08/09 —— 设置页按班说清安全态
// 08：账号级聚合为 plain 时列出「哪几个班明文」，不只笼统提示；
// 09：任一班开隐私 → 账号级 privacy，但另有 encrypted=1/protect=0 的班仍可本机恢复，
//     不能一刀切说「忘记密码只能用恢复词找回」。
// 判真跑：后端 listClasses 真跑 + 前端两个 computed 抽函数体注入依赖真跑 + 变异反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read, extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const ACC = read('student-backend/dbManager/dbManager.account.js')
const VUE = read('student-frontend/src/views/SettingsView/SettingsView.vue')

function runListClasses(recs) {
  const decl = extractFunctionDecl(ACC, 'listClasses')
  const fn = new Function('registryFindAllByUsername',
    `return function listClasses(username) {\n${decl.slice(decl.indexOf('{') + 1, decl.lastIndexOf('}'))}\n};`)(() => recs)
  return fn('teacher')
}

// 抽出 const xxx = computed(() => { ... }) 的函数体（Vapor 下 computed 是箭头函数）
function computedBody(source, name) {
  const at = source.indexOf(`const ${name} = computed(() => {`)
  assert.ok(at >= 0, `找不到 computed ${name}`)
  const open = source.indexOf('{', at)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i)
  }
  throw new Error('大括号不配平：' + name)
}

function runComputed(name, { level, classes }) {
  const decl = computedBody(VUE, name)
  const computed = (fn) => fn()
  const deps = {
    computed,
    securityLevel: { value: level },
    securityLevelLoading: { value: false },
    busySecurityLevel: { value: false },
    classSecurity: { value: classes },
    securityDialog: { value: { target: 'privacy' } },
  }
  const fn = new Function(...Object.keys(deps),
    `return function ${name}() {\n${decl}\n};`)(...Object.values(deps))
  return fn()
}

test('V11.2-08 真跑：listClasses 回传逐班 encrypted', () => {
  // @pin student-backend/dbManager/dbManager.account.js#listClasses
  const out = runListClasses([
    { slug: '@a', class_name: '一班', protect: 1, encrypted: 1 },
    { slug: '@b', class_name: '二班', protect: 0, encrypted: 0 },
  ])
  assert.deepEqual(out, [
    { slug: '@a', className: '一班', protect: true, encrypted: true },
    { slug: '@b', className: '二班', protect: false, encrypted: false },
  ])
})

test('V11.2-08 真跑：plain 提示列出明文班名', () => {
  // @pin student-frontend/src/views/SettingsView/SettingsView.vue#securityLevelHint
  const hint = runComputed('securityLevelHint', {
    level: 'plain',
    classes: [{ className: '二班', encrypted: false }, { className: '一班', encrypted: true }],
  })
  assert.match(hint, /二班/, '必须点名明文班')
  assert.doesNotMatch(hint, /一班/, '已加密的班不该被列成明文')
})

test('V11.2-08 变异反证：抹掉明文班清单后退回笼统提示', () => {
  const broken = VUE.replace(/const plain = classSecurity\.value\.filter\(\(c\) => c\.encrypted === false\)\s*if \(plain\.length\) return [^\n]+\n/, '')
  assert.notEqual(broken, VUE, '变异锚点没命中')
  const fn = new Function('computed', 'securityLevel', 'securityLevelLoading', 'busySecurityLevel', 'classSecurity',
    `return function securityLevelHint() {\n${computedBody(broken, 'securityLevelHint')}\n};`)(
    (f) => f(), { value: 'plain' }, { value: false }, { value: false },
    { value: [{ className: '二班', encrypted: false }] })
  assert.equal(fn(), '当前为明文，可升级为加密', '变异后必须退回笼统提示（判据真跑抓到）')
})

test('V11.2-09 真跑：privacy 混合态提示不一刀切说只能恢复词', () => {
  // @pin student-frontend/src/views/SettingsView/SettingsView.vue#changePwdHint
  const hint = runComputed('changePwdHint', {
    level: 'privacy',
    classes: [{ encrypted: true, protect: true }, { encrypted: true, protect: false }],
  })
  assert.match(hint, /本机主密钥|原机恢复/, '未开隐私班仍可本机恢复，必须说清')
  assert.match(hint, /恢复词/, '开隐私的班仍要说恢复词')
})

test('V11.2-09 真跑：纯 privacy 账号保持原文案', () => {
  const hint = runComputed('changePwdHint', {
    level: 'privacy',
    classes: [{ encrypted: true, protect: true }],
  })
  assert.match(hint, /只能用恢复词找回/)
  assert.doesNotMatch(hint, /部分班级/)
})
