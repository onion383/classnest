// 收据关联的提交与回滚：从 FeeManagement.onReceiptChange 抽出来的那一段（审查 v11 · H-01）。
//
// 原来的判据只能读 .vue 源码做正则/切片 ——「写库失败后要把弹窗列表退回库里那份」这段
// 写坏了但写法不变时照样绿，而用户看到的是「已附上」，刷新后凭空消失（文件在磁盘上、
// 库里没有这条关联，v7 §5-9 / #28）。抽成注入依赖的工厂后可以在 Node 里真跑。
//
// 依赖全部由调用方传入，本模块不 import axios / 通知 / 业务工具：
//   put(path, body)      写库（PUT 收据列）
//   trash(paths)         把已移除的收据文件丢进回收站
//   normalize(raw)       库里的 JSON 文本 → 规范化的收据列表
//   notifyError(message) 失败提示
//
// 约定（顺序有意义）：
//   · 成功分支才更新 d.row['收据']，所以 catch 里读到的仍是库里的值；
//   · 失败分支先还原列表、再提示 —— 提示之后用户可能立刻关窗，没机会改；
//   · 磁盘清理放在写库成功之后，反过来的话一旦保存失败就变成「文件没了、记录还在」。
export function createReceiptAttach({ put, trash, normalize, notifyError }) {
  return async function commitReceiptChange(dialog, { items, removed }) {
    const json = items.length ? JSON.stringify(items) : ''
    dialog.items = items
    if (!dialog.row) return
    try {
      await put(`/fee-records/${dialog.row.id}`, { 收据: json })
      dialog.row['收据'] = json
      if (removed.length) {
        try {
          await trash(removed)
        } catch (_) { // best-effort: 文件没移走只是磁盘残留，不影响数据正确性
        }
      }
    } catch (err) {
      // 关联没写进库：把弹窗里的列表拉回库里的真实内容。
      // dialog.row['收据'] 只在成功分支才更新，所以它此刻仍是库里的值。
      dialog.items = normalize(dialog.row['收据'])
      notifyError(err && err.response && err.response.data && err.response.data.error
        ? err.response.data.error
        : '保存收据失败')
    }
  }
}
