// 敏感 ref 的清理由一处定义（v11 · I 类）
//
// 登录/恢复/导出页把恢复词、导出口令、新登录密码放在组件 ref 里。失败、取消、
// 返回上一步、成功跳转各有出口 —— 过去每处手写 `.value = ''`，漏一处就把明文留在
// 内存里（devtools / 快照可读），而且下一次打开表单时旧口令可能还在输入框里。
//
// 这里只做一件事：把「清哪些 ref」收进调用方的一个具名函数，出口统一调它；
// 新增敏感字段时改函数体一次，不必逐个找 catch。
// 不用模块级缓存存 ref 列表：ref 属于组件实例，跨账号切换必须随组件一起释放。

/** 把传入的 ref 一律置空；跳过空位，返回实际清掉的个数（便于判据自检）。 */
export function clearRefs(refs) {
  let cleared = 0
  for (const r of refs) {
    if (!r || typeof r !== 'object' || !('value' in r)) continue
    r.value = ''
    cleared++
  }
  return cleared
}
