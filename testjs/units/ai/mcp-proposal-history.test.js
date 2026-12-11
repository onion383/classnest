// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// mcp-proposal-history.test.js —— 提案的「未处理 / 已处理」两栏与保留条数
//
// 背景：原先弹窗只拉 status=pending，确认/拒绝后那条就在界面上彻底消失了，
// 老师想回看「刚才那条 AI 改了什么」只能去「更改审查」里翻。现在分成两栏，
// 已处理按条数保留。这份测试钉住四件事：
//   1. list 支持多状态（4 种已定稿合并成一栏），不把 pending 混进去
//   2. 保留条数只裁已处理，pending 一条都不能少（裁掉等于偷偷吞提案）
//   3. 保留条数的取值范围（50~2000，非法值回落默认）
//   4. 已处理视图不回读当前行、不重算 diff（执行后行已是新值，重算只会得到空白）
// 变异反证：把 trimDone 的状态条件去掉（连 pending 一起裁），第 2 条立刻红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createBackendDb, ROOT, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const BACKEND = abs('student-backend')
const DIALOG = abs('student-frontend/src/components/data-manage/McpProposalsDialog.vue')
// 定高行虚拟滚动的唯一实现，两个时间轴（提案已处理 / 访问记录）都走它
const LIST = abs('student-frontend/src/components/base/TimelineList.vue')
const ACCESS = abs('student-frontend/src/components/data-manage/AccessLogDialog.vue')

function seedProposal(proposals, db, { operation = 'update', decidedAt = null, status = null } = {}) {
  const id = proposals.create({
    kind: 'row_write',
    label: '测试提案',
    table: 'students',
    operation,
    payload: { id: 1, data: { 姓名: '张三丰' } },
    requestedBy: 'mcp',
  })
  if (status) {
    proposals.decide(id, status, { ok: status === 'confirmed' })
    if (decidedAt) {
      // 同一毫秒内连建多条时 decided_at 会撞在一起，裁剪顺序就不确定了；
      // 显式错开，才能断言「留下的就是最新的 N 条」。
      db.prepare('UPDATE mcp_proposals SET decided_at = ? WHERE proposal_id = ?').run(decidedAt, id)
    }
  }
  return id
}

test('提案两栏：已处理可查、保留条数只裁历史', async (t) => {
  const fx = createBackendDb({ label: 'proposal-history' })
  fx.reset()

  const dbManager = backendRequire(path.join(BACKEND, 'dbManager/dbManager.js'))
  const origWithDb = dbManager.withDb
  dbManager.withDb = (_slug, fn) => fn()

  const proposals = backendRequire(path.join(BACKEND, 'services/mcpProposalStore.js'))
  const view = backendRequire(path.join(BACKEND, 'services/mcpProposalView.js'))
  const aiConfigStore = backendRequire(path.join(BACKEND, 'services/aiConfigStore.js'))
  const { db } = backendRequire(path.join(BACKEND, 'db.js'))

  t.after(() => {
    dbManager.withDb = origWithDb
    fx.close()
  })

  // 5 条已处理（时间递增）+ 2 条待确认
  const doneIds = []
  const kinds = ['confirmed', 'rejected', 'failed', 'confirmed', 'confirmed']
  for (let i = 0; i < 5; i += 1) {
    const iso = new Date(Date.UTC(2026, 10, 1, 0, 0, i + 1)).toISOString()
    doneIds.push(seedProposal(proposals, db, { status: kinds[i], decidedAt: iso }))
  }
  const pendingA = seedProposal(proposals, db)
  const pendingB = seedProposal(proposals, db, { operation: 'delete' })

  await t.test('已处理：四种定稿状态合并成一栏，pending 不在里面', () => {
    const rows = proposals.list({ status: proposals.DONE_STATUSES, withPayload: true })
    assert.equal(rows.length, 5, `期望 5 条已处理，实际 ${rows.length}`)
    assert.ok(!rows.some((r) => r.status === 'pending'), '已处理里不能出现 pending')
    const got = new Set(rows.map((r) => r.status))
    assert.ok(got.has('rejected') && got.has('failed'), '拒绝与失败要各自保留细分状态')
  })

  await t.test('单状态查询仍然可用（外部轮询与摘要行都在用）', () => {
    const rows = proposals.list({ status: 'pending', withPayload: true })
    assert.equal(rows.length, 2)
  })

  await t.test('裁剪只动已处理：pending 一条都不能少', () => {
    const removed = proposals.trimDone(2)
    assert.equal(removed, 3, `期望裁掉 3 条，实际 ${removed}`)
    const left = proposals.list({ status: proposals.DONE_STATUSES })
    assert.equal(left.length, 2, '已处理应只剩最近 2 条')
    const pend = proposals.list({ status: 'pending' })
    assert.equal(pend.length, 2, 'pending 不能被保留条数影响')
  })

  await t.test('留下的是最新的两条（按 decided_at 倒序）', () => {
    const left = proposals.list({ status: proposals.DONE_STATUSES })
    // 刚建的 5 条里，时间最晚的两条是 i=4、i=3
    assert.deepEqual(left.map((r) => r.proposal_id), [doneIds[4], doneIds[3]])
    assert.ok(!left.some((r) => r.proposal_id === pendingA || r.proposal_id === pendingB))
  })

  await t.test('保留条数：0=永久（默认），范围 0~2000，非法值回落默认 0', () => {
    assert.equal(aiConfigStore.setMcpPrefs({ proposal_keep: 10 }).proposal_keep, 10, '0~2000 之间原样保留')
    assert.equal(aiConfigStore.setMcpPrefs({ proposal_keep: 0 }).proposal_keep, 0, '0=永久不裁剪')
    assert.equal(aiConfigStore.setMcpPrefs({ proposal_keep: -5 }).proposal_keep, 0, '负数夹到 0（永久）')
    assert.equal(aiConfigStore.setMcpPrefs({ proposal_keep: 99999 }).proposal_keep, 2000, '高于上限夹到 2000')
    assert.equal(aiConfigStore.setMcpPrefs({ proposal_keep: 'abc' }).proposal_keep, 0, '非法值回落默认永久')
    assert.equal(aiConfigStore.readMcpPrefs().proposal_keep, 0, '落库后读回来一致')
  })

  await t.test('已处理视图不回读：没有 fields，只给表名/操作/id', () => {
    const row = proposals.get(doneIds[4])
    const live = view.describe(row)
    const hist = view.describeDone(row)
    // pending 视图要能算出「改前 → 改后」；历史视图必须不带这个（执行后行是新值）
    assert.ok(Array.isArray(live.ops[0].fields), '实时视图仍有字段 diff')
    assert.equal(hist.ops[0].fields, undefined, '已处理视图不该有 fields')
    assert.equal(hist.ops[0].op_label, '修改')
    assert.equal(hist.ops[0].table_label, '学生名单')
    assert.equal(hist.status, 'confirmed')
    assert.equal(hist.payload, undefined, '内部结构不下发')
  })

  await t.test('确认卡只显示业务字段：外键/排序/时间戳/技术标记一律不露脸', () => {
    const view = backendRequire(path.join(BACKEND, 'services/mcpProposalView.js'))
    const be = backendRequire(path.join(BACKEND, 'routes/ai/ai.constants.js'))
    assert.deepEqual(be.AI_HIDDEN_FIELDS, [
      'id', 'position', 'sort_order', 'student_id', 'parent_id',
      'cadre_id', 'group_id', 'dimension_id', 'album_id',
      'is_provisional', 'created_at', 'source', '__v',
    ], '内部字段清单变更要显式确认，别悄悄增删')
    // 直接喂一条「业务列 + 内部列」的提案给 describe，验证输出而非源码形态
    const row = {
      proposal_id: 9001, status: 'pending', kind: 'row_write', table: 'students', operation: 'update',
      payload: { id: 7, data: {
        姓名: '李四', 备注: '换了座位', student_id: 7, position: 3,
        is_provisional: 0, created_at: '2026-01-01', __v: 2,
      } },
    }
    const fields = view.describe(row).ops[0].fields.map((f) => f.col)
    assert.deepEqual(fields, ['姓名', '备注'], '业务列要保留、内部列要全部屏蔽')
    // 全内部字段改动：字段列表为空，前端会说「没有可显示的字段」，不是一片空白
    const onlyInternal = view.describe({ ...row, payload: { id: 7, data: { position: 9, created_at: 'x' } } })
    assert.deepEqual(onlyInternal.ops[0].fields, [])
    // 删除预览的兜底列也不能捞到内部字段
    const delView = view.describe({ ...row, operation: 'delete', payload: { id: 7, data: {} } })
    assert.ok(delView.ops[0].fields.every((f) => !be.isAiHiddenField(f.col)), '删除兜底列混进了内部字段')
  })

  await t.test('删除预览：displayColumns 回退也按同一清单屏蔽内部列', () => {
    const helpers = backendRequire(path.join(BACKEND, 'routes/ai/ai.helpers.js'))
    const { db } = backendRequire(path.join(BACKEND, 'db.js'))
    // 一张没有 table_meta 登记的表 → 走 PRAGMA 回退分支
    db.exec('CREATE TABLE IF NOT EXISTS _t_display_probe (id INTEGER PRIMARY KEY, student_id INTEGER, position INTEGER, created_at TEXT, 姓名 TEXT, 备注 TEXT)')
    const cols = helpers.displayColumns('_t_display_probe')
    assert.deepEqual(cols, ['姓名', '备注'], '回退分支把内部列也露出来了')
    db.exec('DROP TABLE _t_display_probe')
  })

  await t.test('[变异反证] 去掉 isAiHiddenField 过滤，内部字段立刻冒出来', () => {
    const viewSrc = fs.readFileSync(path.join(BACKEND, 'services/mcpProposalView.js'), 'utf8')
    const check = (src) => {
      const fn = src.slice(src.indexOf('function fieldsOf('), src.indexOf('\nfunction describeOp('))
      // @pin student-backend/services/mcpProposalView.js#fieldsOf
      assert.match(fn, /isAiHiddenField\(k\)/)
      return fn
    }
    const fn = check(viewSrc)
    const mutated = fn.replace(/if \(isAiHiddenField\(k\)\) continue;/, 'if (k === \'id\') continue;')
    assert.notEqual(mutated, fn, '变异未命中')
    assert.doesNotMatch(mutated, /isAiHiddenField\(k\)/, '旧逻辑只挡 id，其余内部字段会漏出')
  })

  await t.test('弹窗两栏：有未处理/已处理，且已处理卡片没有确认按钮', () => {
    const src = fs.readFileSync(DIALOG, 'utf8')
    assert.match(src, /label: '未处理'/, '要有未处理栏')
    assert.match(src, /label: '已处理'/, '要有已处理栏')
    // 只截「已处理」区块：未处理区当然有确认/拒绝，不能一刀切禁 decide
    const start = src.indexOf('<!-- 已处理')
    const end = src.indexOf('<!-- 保留条数')
    assert.ok(start > 0 && end > start, '找不到已处理区块')
    const block = src.slice(start, end)
    assert.ok(!/decide\(/.test(block), '已处理是只读历史，不能再出现确认/拒绝按钮')
    assert.match(block, /statusLabel\(p\.status\)/, '要有结果状态徽标')
    assert.match(src, /status: 'done'/, '已处理的数据来源是 status=done')
  })
})

test('提案弹窗：刷新要给反馈，打开时不要弹「已刷新」', () => {
  // 三个 load 以前各自 catch 吞错，点刷新失败也毫无反应（列表保持旧内容，
  // 看起来像「刷新了但没变化」）。这条钉住：按钮走 refreshAll、成功失败都有提示条，
  // 而「打开弹窗自动拉」必须静默 —— 否则每次点进提案页都先弹一条。
  const src = fs.readFileSync(DIALOG, 'utf8')
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#refreshAll
  assert.match(src, /@click="refreshAll\(\)"/, '刷新按钮要显式调用 refreshAll()')
  assert.match(src, /notify\.success\('已刷新'\)/, '成功要有提示条')
  assert.match(src, /notify\.error\('刷新失败/, '失败要说原因')
  assert.match(src, /refreshAll\(\{ notifyResult: false \}\)/, '打开时静默刷新')
  // load 里不许再自己吞错，否则 allSettled 永远看到 fulfilled
  const loadBlocks = src.slice(src.indexOf('async function loadPending'), src.indexOf('async function refreshAll'))
  assert.ok(!/catch\s*\(/.test(loadBlocks), 'load 不该内部吞错，交给 refreshAll 汇总')
})

test('两条时间轴共用一份定高行虚拟滚动，未处理栏不走', () => {
  // 已处理可堆到几百条；访问记录上限 200（跨来源合并最多 480）。两处原各写一份
  // 「定高 + 垫片 + 滚动监听」，行高还要靠注释提醒同步常量。现在实现只有一份：
  // TimelineList，行高由 row-height 内联，两个消费者只传参。
  const listSrc = fs.readFileSync(LIST, 'utf8')
  // @pin student-frontend/src/components/base/TimelineList.vue#onScroll
  assert.match(listSrc, /@scroll="onScroll"/, '滚动容器要接滚动事件')
  // 不写死变量名：窗口结果由 computed 换成「只在窗口移动时才换引用的 shallowRef」时，
  // 前缀从 view. 变成 win.，用变量名当锚点会让守卫变成「改个名字就红」的假失败。
  // @pin student-frontend/src/components/base/TimelineList.vue#*
  assert.match(listSrc, /\.padTop/, '上方垫片')
  // @pin student-frontend/src/components/base/TimelineList.vue#*
  assert.match(listSrc, /\.padBottom/, '下方垫片')
  // @pin student-frontend/src/components/base/TimelineList.vue#*
  assert.match(listSrc, /visibleFixedRows\(/, '计算走共享纯函数')
  // 行高必须是内联定长：写在 CSS 里就会出现「第二个常量」，改一处忘另一处
  // @pin student-frontend/src/components/base/TimelineList.vue#*
  assert.match(listSrc, /height: `\$\{rowHeight\}px`/, '行高要由 row-height 决定，不是随内容')
  // 定高行的先决条件：内容超出必须裁掉，否则一行撑高、index*step 直接错位
  // @pin student-frontend/src/components/base/TimelineList.vue#*
  assert.match(listSrc, /overflow: hidden/, '内容超出要裁掉，否则定高行会被撑开')

  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  const src = fs.readFileSync(DIALOG, 'utf8')
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  assert.match(src, /<TimelineList[^>]*:row-height="56"/s, '已处理走共享列表组件，行高 56')
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  assert.ok(!/padTop|padBottom|visibleFixedRows/.test(src), '弹窗自己不再算窗口，虚拟滚动只有一处实现')

  // 访问记录同样走这一份实现：旧的 .access-tl 必须一并删掉，否则两份 CSS 会各自漂移
  // @pin student-frontend/src/components/data-manage/AccessLogDialog.vue#*
  const accessSrc = fs.readFileSync(ACCESS, 'utf8')
  // @pin student-frontend/src/components/data-manage/AccessLogDialog.vue#*
  assert.match(accessSrc, /<TimelineList[^>]*:row-height="56"/s, '访问记录也走同一个列表组件')
  // @pin student-frontend/src/components/data-manage/AccessLogDialog.vue#*
  assert.ok(!/access-tl/.test(accessSrc), '旧的时间轴样式要删干净（留一半就会改一处忘另一处）')

  // 访问记录弹窗的高度随内容变（读取中→列表、切「仅看被拒与失败」、清空记录），
  // 必须接公用卡片高度动画，否则整块窗瞬跳。与「MCP 提案」不同：那边两栏切换内容高度差
  // 太大，固定 height 更稳；这边没有栏切换，跟高度动画（收据 / 导出同款）。
  // 只传 :visible 由 DialogShell 播开合动画 —— 外面再套 v-if 会连壳一起卸掉，动画无从谈起。
  // @pin student-frontend/src/components/data-manage/AccessLogDialog.vue#cardRef
  assert.match(accessSrc, /ref="cardRef"[^>]*class="dialog-card/, '卡片要挂 cardRef（动画观察的就是这个元素）')
  // 允许带选项（skipFirst：打开那一次不播生长动画），但必须还是这个组合式、还是这张卡
  // @pin student-frontend/src/components/data-manage/AccessLogDialog.vue#cardRef
  assert.match(accessSrc, /useCardHeightAnimation\(cardRef[,)]/, '卡片高度变化要走公用动画，不能瞬跳')

  // 未处理区块不许进共享列表：卡片高度随 diff 变，定高会把改动内容裁掉
  const pStart = src.indexOf("tab === 'pending'")
  const dStart = src.indexOf('<!-- 已处理')
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  assert.ok(pStart > 0 && dStart > pStart, '找不到未处理区块')
  const block = src.slice(pStart, dStart)
  assert.ok(!/TimelineList|padTop|padBottom/.test(block), '未处理栏要全量渲染、不能塞进定高列表')

  // 弹窗固定尺寸（2026-12-03 用户报切两栏窗口跳）：两栏内容高度不同，面板必须给固定 height，
  // 滚动交给内层容器。max-height 会让面板随内容伸缩 —— 切 tab 就跳一下。
  // @pin student-frontend/src/components/data-manage/McpProposalsDialog.vue#*
  const rule = src.match(/\.mcp-dialog\s*\{[^}]*\}/)
  assert.ok(rule, '找不到 .mcp-dialog 样式')
  // max-height 里也含 "height:" 子串，必须锚定分号边界，确认是独立的 height 声明
  assert.match(rule[0], /(?:^|;\s*)height:\s*min\(\d+vh,\s*\d+px\)/, '弹窗高度必须固定，不能随内容伸缩')
  assert.doesNotMatch(rule[0], /max-height:\s*min\(/, '不能用 max-height——内容少时窗口会缩，切 tab 就跳')
  // 变异反证：把固定高度改回 max-height 后，上面的判据必须红（否则恒绿）
  const mutated = src.replace(/(height:\s*min\(\d+vh,\s*\d+px\));\s*max-height:\s*none;/, 'max-height: $1;')
  assert.notEqual(mutated, src, '变异没生效，先检查替换串')
  const badRule = mutated.match(/\.mcp-dialog\s*\{[^}]*\}/)[0]
  assert.doesNotMatch(badRule, /(?:^|;\s*)height:\s*min\(/, '改回 max-height 后「固定高度」判据必须红')
})
