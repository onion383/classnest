// =========================================================================
// account-prefs-parity.test.js —— 账号偏好白名单前后端对账
//
// 导出时前端收集白名单键写进包，恢复时后端用同一份白名单过滤。
// 两份清单漂移的后果：用户以为偏好跟着账号走了，实际要么没进包、要么恢复时被丢掉。
// 这里用运行时真值（后端 require + 前端 ESM import）对账，不靠源码正则猜。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const be = require(abs('student-backend/services/accountPrefs.js'))
const loadFront = () => import(pathToFileURL(abs('student-frontend/src/utils/accountPrefs.js')).href)

function collectKeys(prefs, keys) {
  const out = {}
  for (const key of keys) out[key] = '1'
  return be.pickPrefs(out)
}

test('前后端账号偏好白名单逐项一致', async () => {
  const front = await loadFront()
  assert.deepEqual([...front.ACCOUNT_PREF_KEYS], [...be.PREF_KEYS])
  assert.ok(be.PREF_KEYS.length >= 8, '白名单不该被清空导致空集合假绿')
})

test('后端过滤后的键集恰为白名单', async () => {
  const front = await loadFront()
  const picked = collectKeys({ evil: 'x' }, [...front.ACCOUNT_PREF_KEYS, 'evil'])
  assert.deepEqual(Object.keys(picked).sort(), [...be.PREF_KEYS].sort())
  assert.equal(picked.evil, undefined, '白名单外的键必须丢掉')
})

test('变异反证：前端清单漏一项时，对账必须红', async () => {
  const front = await loadFront()
  const mutated = front.ACCOUNT_PREF_KEYS.slice(1)
  assert.notDeepEqual(mutated, be.PREF_KEYS, '删掉一项后必须不再相等，否则对账是假绿')
})
