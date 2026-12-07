// 保留期档位的展示名（值必须与后端 retentionStore.POLICIES 一一对应：
// 多出来的值后端会当无效忽略，少一个用户就选不到那一档）。
// 「账号数据管理」与「更改审查」两处共用这一份，避免一处写「一个月」、另一处写「30 天」。
export const RETENTION_OPTIONS = [
  { value: '7d', label: '7 天' },
  { value: '30d', label: '一个月' },
  { value: '180d', label: '半年' },
  { value: 'forever', label: '永久' },
]

export function retentionLabel(value) {
  const hit = RETENTION_OPTIONS.find((o) => o.value === value)
  // 未知档位不能回落成「永久」——那可能与真实策略相反（V12-18）。原样回显，不假装知道含义。
  return hit ? hit.label : (value === '' || value == null ? '已设置' : String(value))
}
