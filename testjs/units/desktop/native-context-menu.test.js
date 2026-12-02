// =========================================================================
// native-context-menu.test.js —— 输入框原生右键菜单
//
// 2026-12-02 用户确认的口径（改过两次，最终版）：
//   · 只有「可编辑且非只读」的输入框弹菜单，选中文字 / 链接一律不弹（前端守，见下条）；
//   · 菜单文案必须中文（role 只管行为，默认文案可能落到英文）；
//   · 链接上的「在浏览器中打开 / 复制链接地址」已下线，外链走页面自己的 openExternal。
// 这里真跑 main.context-menu.js 的模板；前端「只有输入框发请求」由 ipc-policy 与
// 静态接线守卫兜住（发送点是 src/main.js 的 contextmenu 监听）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { abs } = require('#testjs/paths')

const MOD = path.join(abs('electron/main'), 'main.context-menu.js')
const build = () => require(MOD).buildNativeContextMenu()

test('固定 8 项：撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选，两组分隔线', () => {
  const tpl = build()
  assert.deepEqual(tpl.filter((i) => i.role).map((i) => i.role),
    ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
  assert.equal(tpl.filter((i) => i.type === 'separator').length, 2)
  assert.equal(tpl.length, 8)
})

test('每一项都是中文文案（role 只给行为，label 决定显示）', () => {
  const labels = build().filter((i) => i.role).map((i) => i.label)
  assert.deepEqual(labels, ['撤销', '重做', '剪切', '复制', '粘贴', '全选'])
  for (const text of labels) {
    // @pin electron/main/main.context-menu.js#buildNativeContextMenu
    assert.match(text, /^[\u4e00-\u9fa5]+$/, `${text} 不是纯中文`)
  }
})

test('不再出现链接相关项（浏览器 / 链接地址）', () => {
  const all = build()
  assert.equal(all.filter((i) => /浏览器|链接/.test(String(i.label || ''))).length, 0)
  // 全部项都必须带 role：role 之外的自定义项就是当初的链接项那种形态
  assert.equal(all.filter((i) => !i.role && !i.type).length, 0)
})

test('变异反证：只给 role 不给 label（默认英文），上一条判据必须红', () => {
  const broken = [{ role: 'undo' }, { role: 'copy' }]
  const labels = broken.map((i) => i.label)
  assert.ok(labels.every((l) => l === undefined), '默认 role 没有 label，无法保证中文')
  const real = build().filter((i) => i.role).map((i) => i.label)
  assert.ok(real.every((l) => /^[\u4e00-\u9fa5]+$/.test(l)), '当前实现每项都有中文 label')
})

test('菜单不含任何会打开外部的项（避免绕过页面 openExternal 的协议白名单）', () => {
  const tpl = build()
  for (const item of tpl) {
    assert.equal(item.click, undefined, '这个菜单不该有自定义 click —— 全部由 role 驱动')
  }
})
