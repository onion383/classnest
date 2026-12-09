// =========================================================================
// V11 · I 类「敏感 ref 清理」统一判据
//
// 恢复词 / 导出密码 / 新登录密码在登录页与设置页都是组件 ref。过去在成功、
// 失败、取消、换包等出口各写一遍 `.value = ''`，漏一处就把明文留在内存里。
// 现在收进 utils/clearSensitive.js 的 clearRefs，调用方各定义一个具名分组函数。
//
// 判据：ESM 真跑 clearRefs（不是读源码），抽函数体做变异反证（改成 no-op 必红），
// 再扫接线确保两个页面的出口都调了统一清理器。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs, read } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const REL = 'student-frontend/src/utils/clearSensitive.js'
const urlOf = (rel) => pathToFileURL(path.join(abs('student-frontend'), rel)).href
const SRC = read(REL)

test('真跑 ESM：clearRefs 清掉全部敏感 ref，跳过空位，不碰调用方数组', async () => {
  const { clearRefs } = await import(urlOf('src/utils/clearSensitive.js'))
  const a = { value: '导出密码' }
  const b = { value: '新登录密码' }
  const refs = [a, b, null, undefined, { notRef: 1 }]
  // @pin student-frontend/src/utils/clearSensitive.js#clearRefs
  assert.equal(clearRefs(refs), 2, '只数真正被清空的两个 ref')
  assert.equal(a.value, '')
  assert.equal(b.value, '')
  assert.equal(refs.length, 5, '不能就地改数组')
  assert.equal(clearRefs([]), 0)
})

test('行为：抽函数体真跑，变异版把赋值改成 no-op → 明文残留，判据红', () => {
  const body = extractFunctionInner(SRC, 'clearRefs')
  const orig = new Function('refs', body)
  const mutBody = body.replace('r.value = \'\'', 'void 0')
  assert.notEqual(mutBody, body, '变异锚点变了，同步改变异')
  const mut = new Function('refs', mutBody)
  const secret = { value: '十二词恢复词' }
  // @pin student-frontend/src/utils/clearSensitive.js#clearRefs
  assert.equal(orig([secret]), 1)
  assert.equal(secret.value, '')
  secret.value = '十二词恢复词'
  assert.equal(mut([secret]), 1, '变异体仍报清了一个 —— 实际什么都没做')
  assert.equal(secret.value, '十二词恢复词', '变异体留下明文 —— 正是修复前的 bug')
})

test('接线：登录页与恢复组件各出口都调统一清理器，不再逐处手写 ref 置空', () => {
  const src = read('student-frontend/src/views/Login.vue')
  const restore = read('student-frontend/src/components/dialogs/RestoreBackup.vue')
  // 恢复口令随 RestoreBackup 抽成组件，清理器也从 Login.vue 搬进了组件（更名 clearSecrets）。
  // 判据要扫两处，否则组件搬走后这里静默假红。
  for (const name of ['clearRegistrationSecrets', 'clearPhraseRecoverSecrets']) {
    // @pin student-frontend/src/views/Login.vue#clearRefs
    assert.match(src, new RegExp(`const ${name} = \\(\\) => clearRefs\\(\\[`), `${name} 必须收口到 clearRefs`)
  }
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#clearSecrets
  assert.match(restore, /const clearSecrets = \(\) => clearRefs\(\[/, '恢复组件口令清理必须收口到 clearRefs')
  // 恢复口令：换包 / 预检失败 / 恢复失败 / 成功 / reset 五个出口都要清
  // @pin student-frontend/src/components/dialogs/RestoreBackup.vue#clearSecrets
  assert.ok((restore.match(/clearSecrets\(\)/g) || []).length >= 5, '恢复组件口令出口漏清')
  // 恢复词：非隐私注册成功、隐私确认成功/失败都要清
  // @pin student-frontend/src/views/Login.vue#clearRegistrationSecrets
  assert.ok((src.match(/clearRegistrationSecrets\(\)/g) || []).length >= 3, '恢复词出口漏清')
  // 找回密码：返回上一步、重置成功/失败都要清
  // @pin student-frontend/src/views/Login.vue#clearPhraseRecoverSecrets
  assert.ok((src.match(/clearPhraseRecoverSecrets\(\)/g) || []).length >= 3, '找回密码 ref 出口漏清')
  // @pin student-frontend/src/views/Login.vue#clearRefs
  assert.doesNotMatch(src, /restorePassword\.value = ''; restoreMnemonic\.value = ''/,
    '不能回到逐处手写置空')
})

test('接线：设置页导出失败走统一清理器（原来 finally 只复位 busy）', () => {
  const src = read('student-frontend/src/views/SettingsView/SettingsView.data.js')
  // @pin student-frontend/src/views/SettingsView/SettingsView.data.js#clearRefs
  assert.match(src, /clearRefs\(\[ctx\.exportPassword, ctx\.exportDbPwd, ctx\.exportDbPwdConfirm\]\)/,
    '导出失败必须清登录口令与独立导出口令')
})
