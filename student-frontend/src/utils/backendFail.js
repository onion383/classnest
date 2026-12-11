// =========================================================================
// backendFail.js —— 后端启动失败原因的文案映射（纯函数，便于单测）
//
// 主进程只给一个可枚举的 kind（见 electron/main/main.backend-fail.js）和一行脱敏
// message，这里负责「说人话」：标题说什么事、建议做什么、详情里放什么。
// 两边的职责边界写在主进程那份注释里，改 kind 枚举必须两边一起改。
//
// 文案口径（与启动页保持一致）：说「本地服务」，不说「后台进程 / backend」；
// 默认只留事实 + 动作，路径与错误码一律收进折叠详情，不占首屏。
// =========================================================================

const KIND_TEXT = {
  spawn_missing: {
    label: '程序文件缺失',
    title: '程序文件缺失，本地服务无法启动',
    hint: '可能被杀毒软件隔离，或安装不完整。重新安装后重试。',
  },
  port_in_use: {
    label: '端口被占用',
    title: '本地服务端口被占用',
    hint: '关掉占用该端口的程序（常见是另一个还没关掉的窗口），再点「重启后端」。',
  },
  file_locked: {
    label: '数据文件被占用',
    title: '数据文件被占用',
    hint: '关掉另一个还开着的窗口，或正在同步该文件夹的工具，再点「重启后端」。',
  },
  disk_full: {
    label: '磁盘空间不足',
    title: '磁盘空间不足',
    hint: '清理磁盘空间后重试。',
  },
  startup_timeout: {
    label: '启动超时',
    title: '本地服务启动超时',
    hint: '点「重启后端」再试一次；仍不行就退出应用重新打开。',
  },
  crash_loop: {
    label: '反复崩溃',
    title: '本地服务反复崩溃',
    hint: '点「重启后端」再试；仍失败请把下面的日志发给开发者。',
  },
  backend_exit: {
    label: '启动后退出',
    title: '本地服务启动后立即退出',
    hint: '点「重启后端」再试；仍失败请把下面的日志发给开发者。',
  },
  master_key_unavailable: {
    label: '数据库密钥不可用',
    title: '数据库密钥无法解开',
    hint: '数据未删除。换了 Windows 用户、重置系统或同步盘还没完成同步，都会导致密钥无法解开。可等文件同步完成，或换回原来的 Windows 用户再打开重试。不要删除或改动 core 里的文件。如果确认找不回密钥，并且数据不太重要，卸载时取消勾选「保留用户数据」，重装后即可重新开始使用（数据将会全部丢失！！！请谨慎操作！！！）',
  },
  // 三条建议对应三类真原因，按可能性从高到低排：
  //   ① 装过旧版程序（库比程序新：用户回退版本）→ 装回最新版就能开；
  //   ② 临时问题（另一个窗口占着库 / 磁盘满 / 文件只读）→ 重开一次多半就好；
  //   ③ 库文件损坏（断电、强杀在写盘中途、拷库漏了侧车文件）→ 只能从备份恢复。
  // **不提「恢复词」**：它只是第二把钥匙，同样要先打开库，撞的是同一堵墙（清单 1.1 ⑥ 已核）。
  // 2026-12-11 实机事故：这三类原来挤在同一句「数据升级未完成」里，用户看不出该做什么。
  // 现在按真实分支拆开，文案里只说这一类成立的动作（详见主进程 TEXT_RULES 的排序注释）。
  db_too_new: {
    label: '数据来自更新版本',
    title: '这份数据来自更新版本的程序',
    hint: '数据没有被删除。装回最新版本的程序再打开即可，不用重建，也不要删除数据目录 —— '
      + '用旧程序强行打开会丢字段，所以这里拦下了。',
  },
  migration_schema_mismatch: {
    label: '数据结构未对齐',
    title: '数据结构和程序对不上',
    hint: '数据没有被删除。程序升级没能补齐结构，重试通常无效；请从最近一次备份恢复（「设置 → 数据备份」）。'
      + '详情见下方诊断信息。',
  },
  migration_failed: {
    label: '数据升级未完成',
    title: '数据升级未完成',
    hint: '数据没有被删除。装过旧版程序的话，请安装最新版本后重试；关闭其他还开着的窗口后重试也可以；'
      + '仍失败请从最近一次备份恢复（「设置 → 数据备份」）。详情见下方诊断信息。',
  },
  unknown: {
    label: '未知原因',
    title: '本地服务没能启动',
    hint: '点「重启后端」再试一次；仍失败请把下面的信息发给开发者。',
  },
}

const pad2 = (n) => String(n).padStart(2, '0')

/** 本地时间 YYYY-MM-DD HH:mm:ss（不依赖 locale，跨机器输出一致）。 */
export function formatFailTime(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/** 取第一行，剥掉栈帧（主进程已经处理过，这里再兜一次：渲染层可能来自旧版本主进程）。 */
function firstLine(text) {
  if (typeof text !== 'string') return ''
  return text.split(/\r?\n/)[0].split(/\s+at\s+\S/)[0].trim()
}

/**
 * 把主进程给的原因翻译成失败页要显示的内容。
 * @param {{ kind?: string, message?: string, at?: string, logPath?: string } | null} reason
 * @returns {{ kind: string, title: string, hint: string, detail: Array<[string, string]>, copyText: string }}
 */
export function describeBackendFail(reason) {
  const kind = reason && KIND_TEXT[reason.kind] ? reason.kind : 'unknown'
  const text = KIND_TEXT[kind]
  const message = firstLine(reason?.message)
  const at = formatFailTime(reason?.at)
  const logPath = typeof reason?.logPath === 'string' ? reason.logPath : ''

  const detail = []
  if (at) detail.push(['时间', at])
  detail.push(['类型', text.label])
  if (message) detail.push(['错误', message])
  if (logPath) detail.push(['日志', logPath])

  const copyText = [
    '班集 · 本地服务启动失败',
    `现象: ${text.title}`,
    `时间: ${at || '-'}`,
    `类型: ${text.label}`,
    `错误: ${message || '-'}`,
    `日志: ${logPath || '-'}`,
  ].join('\n')

  return { kind, title: text.title, hint: text.hint, detail, copyText }
}
