// =========================================================================
// ai-read-tables-known.test.js —— AI 表名单不许手抄出「幻觉表」
//
// `ai.constants.js` 的 READ_TABLES / WRITE_TABLES / JSON_WRITE_TABLES 是给模型看的
// 第二份表名清单（第一份是 schema/tableRegistry.js）。名单手抄的后果不是报错，
// 是模型照着广告去查一张已改名/已删除的表，然后回一个空结果或内部错误（C-064）。
//
// 这里锁两件事：
//   1. 名单里的每个名字都在 tableRegistry 里（表改名、删表时名单必须跟上）；
//   2. 每个可读表在空库上真的能 SELECT 一次（视图也要能查，避免只写了个名字）。
//
// 变异反证：把 READ_TABLES 里任意一个键改成不存在的名字，第 1 条立即红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')

const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { isKnownName } = require('../../../student-backend/schema/tableRegistry.js')
const C = require('../../../student-backend/routes/ai/ai.constants.js')

const fx = createBackendDb({ label: 'ai-read-tables-known' })
test.after(() => fx.close())

const LISTS = [
  ['READ_TABLES', C.READ_TABLES],
  ['WRITE_TABLES', C.WRITE_TABLES],
  ['JSON_WRITE_TABLES', C.JSON_WRITE_TABLES],
]

test('AI 名单里的每个表名都必须在 tableRegistry 里', () => {
  for (const [listName, list] of LISTS) {
    assert.ok(list && Object.keys(list).length > 0, `${listName} 不该为空`)
    for (const table of Object.keys(list)) {
      assert.ok(
        isKnownName(table),
        `${listName} 里的「${table}」不在 tableRegistry —— 表改名或删除后 AI 名单没跟上`,
      )
    }
  }
})

test('每个可读表在空库上都能真查一次（视图也必须可 SELECT）', () => {
  fx.reset()
  for (const table of Object.keys(C.READ_TABLES)) {
    assert.doesNotThrow(
      () => fx.conn.prepare(`SELECT * FROM "${table}" LIMIT 1`).all(),
      `READ_TABLES 广告了「${table}」，但它查不了（模型会拿到内部错误而不是数据）`,
    )
  }
})

test('可写表必须同时是「可读」的：只写不读的条目对模型没有意义', () => {
  for (const table of Object.keys(C.WRITE_TABLES)) {
    assert.ok(Object.prototype.hasOwnProperty.call(C.READ_TABLES, table),
      `WRITE_TABLES 里的「${table}」不在 READ_TABLES：模型改完却读不回来`)
  }
})
