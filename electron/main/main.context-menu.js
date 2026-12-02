// =========================================================================
// main.context-menu.js —— 输入框原生右键菜单的模板（纯数据，不 require('electron')）
//
// 抽出来的原因：菜单项与文案是一条产品规则，值得有判据兜住
// （见 testjs/units/desktop/native-context-menu.test.js），而不是散在 IPC 处理器里没法测。
//
// 现状（2026-12-02 用户确认）：
//   · 只有「可编辑且非只读」的输入框会弹这个菜单，其余区域（选中文字、链接）一律不弹；
//   · 文案必须是中文 —— role 只负责行为（撤销栈、剪贴板、系统加速键提示），
//     Electron 的 role 默认文案跟随 app locale，这里逐项显式给 label，避免出现英文字样；
//   · 链接上的「在浏览器中打开 / 复制链接地址」已下线：外链统一走页面自己的 openExternal
//     （有协议白名单），右键不开第二条绕过页面逻辑的出口。
// 返回值直接喂 Menu.buildFromTemplate。
// =========================================================================

function buildNativeContextMenu() {
  return [
    { role: 'undo', label: '撤销' },
    { role: 'redo', label: '重做' },
    { type: 'separator' },
    { role: 'cut', label: '剪切' },
    { role: 'copy', label: '复制' },
    { role: 'paste', label: '粘贴' },
    { type: 'separator' },
    { role: 'selectAll', label: '全选' },
  ]
}

module.exports = { buildNativeContextMenu }
