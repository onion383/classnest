// =========================================================================
// student-candidate-filter.test.js —— 学生候选下拉统一口径（V9-I-11/12）
//
// 真跑共享匹配函数（归一化 + 拼音），并锁四处下拉都接了它——过去四处各写一份，
// 同一输入在不同弹窗得到不同候选。
// =========================================================================
const test = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const { abs, read, ROOT } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { studentCandidateHit } = require(abs('student-frontend/src/utils/tableSearch.js'))

test('行为：归一化子串 + 全拼/首字母拼音都命中，空关键字放行', () => {
  assert.ok(studentCandidateHit('张三', '张'), '子串命中')
  assert.ok(studentCandidateHit('张三', '张三'), '全名命中')
  assert.ok(studentCandidateHit('张三', 'zhangsan'), '全拼命中')
  assert.ok(studentCandidateHit('张三', 'zs'), '首字母命中')
  assert.ok(studentCandidateHit('张 三', '张三'), '空白归一')
  assert.ok(studentCandidateHit('张三', ''), '空关键字放行')
  assert.equal(studentCandidateHit('张三', '李'), false, '无关姓名不命中')
  assert.equal(studentCandidateHit(null, '张'), false, '空姓名不命中')
})

test('接线：四处学生候选下拉都走共享匹配函数', () => {
  const files = [
    'student-frontend/src/components/CadreTreeList.vue',
    'student-frontend/src/components/dialogs/AddLeaveDialog.vue',
    'student-frontend/src/components/dialogs/AddScoreDialog.vue',
    'student-frontend/src/components/tables/GridView/GridView.vue',
    // 第五处：小组成员候选框。它是最后一块没接拼音的（C-009 残留），
    // 过去只做 normSearchText().includes，输入 zs 搜不到张三。
    'student-frontend/src/views/GroupManageView.vue',
  ]
  for (const f of files) {
    const src = read(f)
    // @pin student-frontend/src/utils/tableSearch.js#studentCandidateHit
    assert.match(src, /studentCandidateHit\(/, `${f} 必须走统一候选匹配`)
    // 不许再有裸 toLowerCase().includes 的姓名过滤（旧写法）
    // @pin student-frontend/src/utils/tableSearch.js#studentCandidateHit
    assert.doesNotMatch(src, /姓名.*toLowerCase\(\).*includes/, `${f} 仍有旧口径过滤`)
  }
})

test('漂移守卫：全局不许再出现「只做归一化子串」的姓名过滤', () => {
  // 上面那条只钉五个已知落点；以后新加的下拉很容易又自己写一份（这正是 C-009 的成因：
  // 六处各写一份、口径互相漂移）。这里扫全前端源码：任何 `normSearchText(...姓名...).includes(`
  // 都是本地重实现，必须改成 studentCandidateHit —— 只让 tableSearch.js 自己实现一次。
  const srcDir = abs('student-frontend/src')
  const offenders = []
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) { walk(full); continue }
      if (!/\.(vue|js)$/.test(ent.name)) continue
      if (path.relative(ROOT, full).replace(/\\/g, '/') === 'student-frontend/src/utils/tableSearch.js') continue
      const src = fs.readFileSync(full, 'utf8')
      // normSearchText( <任意内容含 姓名> ).includes(
      if (/normSearchText\([^)]*姓名[^)]*\)\s*\.includes\(/.test(src)) {
        offenders.push(path.relative(ROOT, full).replace(/\\/g, '/'))
      }
    }
  }
  walk(srcDir)
  assert.deepEqual(offenders, [], `这些文件在本地重实现姓名过滤（应改走 studentCandidateHit）：${offenders.join('、')}`)
})

// 班干部的「新增临时学生」入口：真跑 canCreateProvisional（Vapor computed 的箭头函数体），
// 不靠读正则看图。改名/改条件都会让这里真跑出不同结果。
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
function runCanCreate(source, keyword, candidates) {
  const decl = computedBody(source, 'canCreateProvisional')
  const fn = new Function('keyword', 'candidates',
    `return function canCreateProvisional() {\n${decl}\n};`)(
    { value: keyword }, { value: candidates },
  )
  return fn()
}

test('行为：班干部候选在名册外姓名时给「新增临时学生」入口', () => {
  const src = read('student-frontend/src/components/CadreTreeList.vue')
  assert.equal(runCanCreate(src, '李雷', []), true, '名册外姓名应显示新增入口')
  assert.equal(runCanCreate(src, '  李雷  ', []), true, '首尾空白不影响')
  assert.equal(runCanCreate(src, '', []), false, '空输入不给入口')
  assert.equal(runCanCreate(src, '张', [{ id: 1, 姓名: '张三' }]), false, '有匹配候选时不给入口')
  // 入口的文案与可点性现在在公共浮层组件上（CadreTreeList 只传 provisionalText + 回调）。
  const popup = read('student-frontend/src/components/base/StudentCandidatePopup.vue')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /:provisional-text="canCreateProvisional \?/, '班干部必须把入口文案传给公共浮层')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(src, /@create-provisional="createProvisional"/, '入口回调必须接到 createProvisional')
  // @pin student-frontend/src/components/base/StudentCandidatePopup.vue#*
  assert.match(popup, /@mousedown\.prevent="\$emit\('create-provisional'\)"/, '公共浮层入口必须可点')

  const broken = src.replace('&& candidates.value.length === 0', '&& candidates.value.length >= 0')
  // @pin student-frontend/src/components/CadreTreeList.vue#canCreateProvisional
  assert.ok(broken !== src, '变异没匹配到「无匹配」条件')
  assert.equal(runCanCreate(broken, '张', [{ id: 1, 姓名: '张三' }]), true,
    '去掉「无匹配」条件后真误报入口 —— 判据必须抓到')
})

// 夜间 glass/glass2：根职务行与下级职务行必须同档颜色。
// 症状（2026-12-03）：根行走降饱和混合色，下级行仍是纯 --color-primary，
// 同一棵树里父子行一深一浅。这里钉住「下级行有标记 class + 夜间规则同时覆盖两者」。
const CADRE = 'student-frontend/src/components/CadreTreeList.vue'

function assertCadreRowsUnified(src) {
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.match(src, /bg-primary cadre-row-child/, '下级职务行缺少 cadre-row-child 标记')
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const idx = clean.indexOf(':root[data-mode="night"]:is([data-theme="glass"], [data-theme="glass2"])')
  assert.ok(idx >= 0, '缺少夜间 glass/glass2 职务行规则')
  const open = clean.indexOf('{', idx)
  const close = clean.indexOf('}', open)
  const selector = clean.slice(idx, open)
  const body = clean.slice(open + 1, close)
  // 必须写成两条以类名结尾的独立选择器。踩过的坑：写成 :is(.row-root, .cadre-row-child)
  // 时 Vite scoped 转换器把 [data-v-xxx] 插到 :root（html）上，规则永远不匹配、页面没变化。
  const selectors = selector.split(',').map(s => s.trim())
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.ok(selectors.some(s => /\.row-root$/.test(s)), '必须有一条以 .row-root 结尾的选择器')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.ok(selectors.some(s => /\.cadre-row-child$/.test(s)), '必须有一条以 .cadre-row-child 结尾的选择器')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.match(body, /color-mix\(in srgb, var\(--color-primary[^;]+40%,/, '夜间必须沿用原根行的蓝灰混合色（主题蓝 40% + slate-600），不能是纯亮蓝或纯深灰')
  // 选中态也不能在深灰蓝底上套纯白圈 + 亮蓝外圈
  const sel = clean.indexOf(':root[data-mode="night"]:is([data-theme="glass"], [data-theme="glass2"]) .row-selected')
  assert.ok(sel >= 0, '缺少夜间选中态规则')
  const selOpen = clean.indexOf('{', sel)
  const selClose = clean.indexOf('}', selOpen)
  const selBody = clean.slice(selOpen + 1, selClose)
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.doesNotMatch(selBody, /0 0 0 2px #fff/, '夜间选中态不能用纯白圈')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.doesNotMatch(selBody, /var\(--color-info/, '夜间选中态不能再用亮蓝外圈')
}

test('夜间 glass/glass2：根职务行与下级职务行同档颜色', () => {
  assertCadreRowsUnified(read(CADRE))
})

// ---- 组织树字号：成员行 / chip / 输入框 / 删除按钮统一 14px，对齐职务行与表格数据行 ----
// 原状态：职务行 text-sm(14px)，但成员行 text-xs(12px)、chip 12px、输入框 12px、
// danger-sm 12px——同一棵树里字号参差、整体偏小。这里钉住四处都到 14px。
function assertCadreFontSizes(src) {
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.match(src, /cadre-member-row[\s\S]{0,200}?text-\[14px\]/,
    '成员行姓名必须是 14px（text-[14px]），不能用 text-xs 的 12px')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.match(src, /\.chip\s*\{[^}]*font-size:\s*14px/, 'chip 按钮必须 14px')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.match(src, /\.add-input\s*\{[^}]*font-size:\s*14px/, '添加学生输入框必须 14px')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.match(src, /\.danger-sm\s*\{[^}]*font-size:\s*14px/, '删除按钮必须 14px')
}

test('组织树成员行、chip、输入框、删除按钮字号统一 14px', () => {
  assertCadreFontSizes(read(CADRE))
})

test('变异反证：任一处字号退回 12px 后守卫必须红', () => {
  const src = read(CADRE)
  for (const old of [
    [/cadre-member-row[^"]*text-\[14px\]/, 'cadre-member-row text-xs'],
    [/\.chip\s*\{[^}]*font-size:\s*14px/, '.chip { font-size: 12px'],
    [/\.add-input\s*\{[^}]*font-size:\s*14px/, '.add-input { font-size: 12px'],
    [/\.danger-sm\s*\{[^}]*font-size:\s*14px/, '.danger-sm { font-size: 12px'],
  ]) {
    const broken = src.replace(old[0], old[1])
    assert.notEqual(broken, src, `变异未匹配：${old[1]}`)
    assert.throws(() => assertCadreFontSizes(broken), undefined, `${old[1]} 后判据仍绿 = 假绿`)
  }
})

test('变异反证：用 :is() 合并选择器后守卫必须红（scoped 属性会插到 :root 上）', () => {
  const src = read(CADRE)
  const rootSel = ':root[data-mode="night"]:is([data-theme="glass"], [data-theme="glass2"])'
  const broken = src.replace(
    `${rootSel} .row-root,\n${rootSel} .cadre-row-child {`,
    `${rootSel} :is(.row-root, .cadre-row-child) {`,
  )
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.ok(broken !== src, '变异没匹配到两条独立选择器')
  assert.throws(() => assertCadreRowsUnified(broken), undefined, '改成 :is() 后判据仍绿 = 假绿')
})

// ---- 改人弹窗回车选人：suggest.index 可能来自上一次输入，越界必须夹住 ----
// 真实报错：Cannot read properties of undefined (reading '姓名') at pickCandidate。
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
function runCandidateKey(source, index) {
  const pickedStudent = { value: null }
  const keyword = { value: '' }
  const suggest = { value: { index, visible: true } }
  const list = [{ id: 1, 姓名: '临时同学' }, { id: 2, 姓名: '正式同学' }]
  const pickDecl = extractFunctionDecl(source, 'pickCandidate')
  const keyDecl = extractFunctionDecl(source, 'onInputKeydown')
  const pick = new Function('pickedStudent', 'keyword', 'closeSuggest',
    `${pickDecl}\nreturn pickCandidate;`)(pickedStudent, keyword, () => { suggest.value.visible = false })
  const onKey = new Function('candidates', 'canCreateProvisional', 'suggest', 'pickCandidate', 'createProvisional', 'closeSuggest',
    `${keyDecl}\nreturn onInputKeydown;`)(
    { value: list }, { value: false }, suggest, pick, () => {}, () => { suggest.value.visible = false },
  )
  onKey({ key: 'Enter', keyCode: 13, isComposing: false, preventDefault() {} })
  return { pickedStudent, keyword }
}

test('回车选人：越界 index 夹到末项，不再读 undefined.姓名', () => {
  const src = read(CADRE)
  const r = runCandidateKey(src, 5)
  assert.equal(r.keyword.value, '正式同学', 'index=5 应夹到最后一位候选')
  assert.equal(r.pickedStudent.value.id, 2, '选中的必须是带 id 的候选对象')
})

test('变异反证：去掉夹取后回车选不到人，证明判据真跑', () => {
  const src = read(CADRE)
  const broken = src.replace(
    'const idx = Math.min(Math.max(suggest.value.index, 0), list.length - 1)\n      pickCandidate(list[idx])',
    'pickCandidate(list[suggest.value.index])',
  )
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(broken !== src, '变异没匹配到夹取语句')
  const r = runCandidateKey(broken, 5)
  assert.equal(r.pickedStudent.value, null, '去掉夹取后 index=5 取到 undefined，守卫只忽略它（不抛错）')
  assert.equal(r.keyword.value, '', '没人被选中，输入不会变成候选姓名')
})
