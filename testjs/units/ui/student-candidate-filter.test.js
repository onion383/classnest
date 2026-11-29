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
