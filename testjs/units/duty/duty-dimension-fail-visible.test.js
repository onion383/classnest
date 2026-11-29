// =========================================================================
// duty-dimension-fail-visible.test.js —— 切换分组维度失败要「让用户看见」
//
// 原问题（V10-F02-06）：loadDimensionGroups 的 catch 只有 console.error，
// 切换维度失败时界面停在旧维度的分组名单上，用户以为已经切过去，
// 接着排表就排到了错的人。fetchDimensions 早就调了 showReject()，两条路径口径不一致。
//
// 真跑方式：把 dimension.js 打成单文件 ESM，只把 axios 换成桩（其余代码原样执行），
// 于是 catch 分支是真实跑到的，不是源码正则。
//
// 变异反证：删掉 catch 里的 ctx.showReject() 一行，第一条用例必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')

const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const DIM = 'student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.dimension.js'
const AXIOS_IMPORT = "import axios from 'axios'"
const AXIOS_STUB = 'const axios = globalThis.__dutyAxiosStub'

function makeCtx() {
  const calls = { showReject: 0 }
  return {
    ctx: {
      dimensions: { value: [] },
      groups: { value: [{ members: [] }] },
      selectedDimId: { value: '1' },
      arranged: { value: true },
      rejectText: { value: '' },
      showReject() { calls.showReject += 1 },
    },
    calls,
  }
}

async function loadDimension() {
  return loadBundledEsm(DIM, (src) => {
    if (!src.includes(AXIOS_IMPORT)) throw new Error('dimension.js 的 axios 导入行变了，先看文件再改测试')
    return src.replace(AXIOS_IMPORT, AXIOS_STUB)
  })
}

test('切换分组维度失败：写 rejectText 且调 showReject（不是只 console.error）', async () => {
  globalThis.__dutyAxiosStub = { get: async () => { throw new Error('network down') } }
  const mod = await loadDimension()
  const { ctx, calls } = makeCtx()

  await mod.useDutyArrangementDimension(ctx).loadDimensionGroups('2')

  assert.equal(calls.showReject, 1, '失败必须调 showReject —— 只写 rejectText 会让提示条永远留在界面上')
  // @pin student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.dimension.js#loadDimensionGroups
  assert.match(ctx.rejectText.value, /切换分组维度失败/, '提示文案要说明是哪一步失败')
})

test('切换分组维度成功：不写提示、不调 showReject', async () => {
  globalThis.__dutyAxiosStub = { get: async () => ({ data: { groups: [{ members: [{ student_id: 7 }] }] } }) }
  const mod = await loadDimension()
  const { ctx, calls } = makeCtx()

  await mod.useDutyArrangementDimension(ctx).loadDimensionGroups('2')

  assert.equal(calls.showReject, 0, '成功路径不该弹提示')
  assert.equal(ctx.rejectText.value, '', '成功路径不该写 rejectText')
  assert.equal(ctx.groups.value.length, 1, '名单要按返回结果更新')
  assert.equal(ctx.arranged.value, false, '换了维度就说明已排的结果作废')
})
