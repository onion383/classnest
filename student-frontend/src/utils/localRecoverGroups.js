// 本机恢复列表的分组纯函数（不 import axios / localStorage，单测可直接跑）。
// registry 是一个班一行：同一个账号有两个班就有两行，找回密码界面按「账号」列，
// 不能把两行当两个账号。account_id 为 0 的老数据退回按用户名分组。
// 首行就是最早创建的班（后端已按 created_at 排序），恢复仍用它 slug ——
// 进去后用班级切换器换班。
export function groupLocalAccounts(rows) {
  const groups = new Map()
  for (const row of rows || []) {
    if (row.protect) continue // 超级隐私库没有主密钥包裹，本机恢复不适用
    const key = String(row.account_id || row.username || row.slug)
    let group = groups.get(key)
    if (!group) {
      group = { slug: row.slug, username: row.username, classNames: [] }
      groups.set(key, group)
    }
    group.classNames.push(row.class_name || '我的班级')
  }
  return Array.from(groups.values(), (a) => ({
    slug: a.slug,
    username: a.username,
    classNames: a.classNames,
    classLabel: a.classNames.length > 1
      ? `${a.classNames[0]} 等 ${a.classNames.length} 个班`
      : a.classNames[0],
  }))
}
