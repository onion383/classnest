// 本机恢复列表按账号合并：registry 一行一个班，界面不能把同账号两行显示成两个同名账号。
// 跑真实前端纯函数（不 import axios / localStorage，Node 可直接动态 import）。
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

const SRC = pathToFileURL(abs('student-frontend/src/utils/localRecoverGroups.js')).href
const load = () => import(SRC)

test('两行同账号合并成一条，班名摘要用「班级1 等 2 个班」', async () => {
  const { groupLocalAccounts } = await load()
  const out = groupLocalAccounts([
    { slug: '@first', username: '模拟测试账号', account_id: 22, class_name: '班级1', protect: false },
    { slug: '@second', username: '模拟测试账号', account_id: 22, class_name: '班级2', protect: false },
  ])
  assert.equal(out.length, 1, '同账号两个班不能列成两个同名账号')
  assert.equal(out[0].slug, '@first', '恢复仍走最早那个班，进去后可用班级切换器换班')
  assert.deepEqual(out[0].classNames, ['班级1', '班级2'])
  assert.equal(out[0].classLabel, '班级1 等 2 个班')
})

test('单班只显示班名；空班名落默认，不再显示 @slug.db', async () => {
  const { groupLocalAccounts } = await load()
  const [one] = groupLocalAccounts([
    { slug: '@a', username: 'u', account_id: 1, class_name: '高一 1 班', protect: false },
    { slug: '@b', username: 'v', account_id: 0, class_name: '', protect: false },
  ])
  assert.equal(one.classLabel, '高一 1 班')
  assert.equal(one.classLabel.includes('@'), false, '内部 slug 不该出现在恢复界面')
  const [, two] = groupLocalAccounts([
    { slug: '@a', username: 'u', account_id: 1, class_name: '高一 1 班', protect: false },
    { slug: '@b', username: 'v', account_id: 0, class_name: '', protect: false },
  ])
  assert.equal(two.classLabel, '我的班级', '老数据空班名要有可读兜底')
})

test('超级隐私行不进列表；不同账号即使同名也不合并', async () => {
  const { groupLocalAccounts } = await load()
  const out = groupLocalAccounts([
    { slug: '@p', username: 'u', account_id: 3, class_name: '隐私班', protect: true },
    { slug: '@x', username: 'u', account_id: 4, class_name: 'A 班', protect: false },
    { slug: '@y', username: 'u', account_id: 5, class_name: 'B 班', protect: false },
  ])
  assert.deepEqual(out.map((a) => a.slug), ['@x', '@y'], '隐私库没有主密钥包裹，本机恢复不适用')
  assert.deepEqual(out.map((a) => a.classLabel), ['A 班', 'B 班'], '不同 account_id 不能只按用户名合并')
})
