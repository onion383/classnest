// 行为归属：真跑 syncStudentNamesFromRows / syncStudentNames（注入假 axios），
// 钉死「extractNamesFromRows 返回 Set，syncStudentNames 必须能消费」这一契约。
// 起因：SeatView 拖拽交换单元格后 syncStudentNames 第 31 行对 Set 调 .map 抛
//   TypeError: (namesArr || []).map is not a function，被 catch 吞成控制台错误，
//   导致名册外的新姓名从未被解析/建临时学生。
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const MOD = 'student-frontend/src/composables/useSyncStudentNames.js'
const MOCK_AXIOS = "import axios from 'axios'"

async function load(mod = MOD, transform = null) {
  return loadBundledEsm(mod, (src) => {
    const injected = src.replace(MOCK_AXIOS, 'const axios = globalThis.__mockAxios')
    if (injected === src) throw new Error('未匹配到 axios import')
    return transform ? transform(injected) : injected
  })
}

test('[行为] syncStudentNamesFromRows：Set 口径能解析新名字并刷新/通知', async () => {
  const calls = []
  let refreshed = 0
  const notices = []
  globalThis.__mockAxios = {
    post: async (url, body) => {
      calls.push({ url, body })
      return { data: { results: body.names.map(name => ({ name, created: true })) } }
    },
  }
  const { syncStudentNamesFromRows, extractNamesFromRows } = await load()
  const rows = [
    { cells: [{ course: '张三' }, { course: '   ' }, { course: '走廊', _isAisle: true }] },
    { cells: [{ course: '张三' }, { course: ' 李四 ' }] },
  ]
  assert.ok(extractNamesFromRows(rows) instanceof Set)
  await syncStudentNamesFromRows(rows, {
    getKnown: () => [{ 姓名: '张三' }],
    refresh: async () => { refreshed++ },
    notify: (m) => notices.push(m),
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/students/resolve')
  assert.deepEqual(calls[0].body.names, ['李四'])
  assert.equal(refreshed, 1)
  assert.equal(notices.length, 1)
  assert.match(notices[0], /李四/)
})

test('[行为] syncStudentNames：数组口径同样可用（DutyView）', async () => {
  const calls = []
  globalThis.__mockAxios = {
    post: async (url, body) => {
      calls.push({ url, body })
      return { data: { results: [] } }
    },
  }
  const { syncStudentNames } = await load()
  await syncStudentNames(['王五', ' 赵六 ', ''], { getKnown: () => [{ 姓名: '王五' }] })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body.names, ['赵六'])
})

test('[变异反证] 把 Array.from 改回 .map 后，Set 输入不再发出 resolve 请求', async () => {
  const calls = []
  globalThis.__mockAxios = {
    post: async (url, body) => {
      calls.push({ url, body })
      return { data: { results: [] } }
    },
  }
  const { syncStudentNamesFromRows } = await load(MOD, (src) => {
    const broken = src.replace(
      "Array.from(namesArr || [], n => String(n || '').trim())",
      "(namesArr || []).map(n => String(n || '').trim())",
    )
    if (broken === src) throw new Error('变异未匹配目标代码')
    return broken
  })
  const origErr = console.error
  console.error = () => {}
  try {
    await syncStudentNamesFromRows([{ cells: [{ course: '新名字' }] }], {})
  } finally {
    console.error = origErr
  }
  assert.equal(calls.length, 0)
})
