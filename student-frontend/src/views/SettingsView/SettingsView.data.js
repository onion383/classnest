// ===== 设置页：学期设置、撤销记录、弹窗/消息、账号与数据库导出 =====
// 纯代码搬运自 SettingsView.vue 的 methods，未改写逻辑；经 ctx 闭包调用（script setup）。
import { getCurrentUser, setCurrentUser, clearAuth, markLoggingOut } from '../../utils/authStorage.js'
import { reportError } from '../../utils/reportError.js'
import axios from 'axios'
import { listUndo, listUndoStale, rewindTo, replayTo, clearUndo, undoOnly, undoBatch, redoBatch, undoById, retryPendingFile } from '../../api/undo'
import { pad2, localDateStr } from '../../utils/dateTime.js'
import { invalidateSemesterStart } from '../../utils/semesterStart.js'
import { clearMediaToken } from '../../utils/apiUrl'
import { AUTH_API } from '../../utils/apiPaths.js'
import { collectAccountPrefs } from '../../utils/accountPrefs.js'
import { friendlyError } from '../../utils/blobError.js'
import { clearRefs } from '../../utils/clearSensitive.js'
import { exportPasswordError } from '../../utils/exportPassword.js'
import { setCloseGuard } from '../../utils/closeGuard.js'
// 删班 = 换库，与切班走同一条收尾：清模块级缓存 + 作废 KeepAlive 里的视图实例。
import { resetUserScopedCaches } from '../../utils/userScopedCache.js'
import { bumpClassScope } from '../../utils/classScope.js'
import { useNotification } from '../../composables/useNotification.js'
import { rewindNotice, replayNotice, undoStepNotice, undoMemberNotice, apiErrorNotice } from './undoNotices.js'
// 分页状态机与学生管理页共用同一套纯函数（first-page / append / full 口径一致）
import { nextPageState } from '../../utils/tablePaging.js'
import { retentionLabel } from '../../utils/retentionPolicy.js'

// 这里不再自己读 Blob：响应错误拦截器（utils/blobError.js）已把失败体还原成对象，
// 统一从 friendlyError 取文案，避免每个 blob 调用点各写一份解析。

// 把同一次动作的多条记录折成一行：同 origin、同方向的连续记录算「一次改动（N 项）」，
// 无 origin 的单条记录仍是一行。这样设置页与 Ctrl+Z 的口径一致：一次动作 = 一步。
// members 保留逐条明细：值日/座位这类「单格」记录可以展开后挑一条单独退
// （整块快照类型 canOnly=false —— 单独退一条快照会把后面几条的改动一起抹掉）。
const CELL_ONLY_TYPES = new Set(['duty_cell', 'grid_cell', 'cell_update'])
// 行级记录也能单独翻一条：后端 flip 会先比对该行快照，之后被改过就拒绝。
// 与格子级的区别只是冲突判据（行快照 vs 单格当前值），对用户都是「撤销这一条」。
const ROW_ONLY_TYPES = new Set(['row_insert', 'row_update', 'row_delete'])

function toMember(rec) {
  const isolate = CELL_ONLY_TYPES.has(rec.type) ? 'cell' : (ROW_ONLY_TYPES.has(rec.type) ? 'row' : '')
  return {
    id: rec.id,
    label: rec.label,
    ts: rec.ts,
    dir: rec.dir,
    type: rec.type,
    isolate,
    canOnly: !!isolate,
    // 后端现算的失效原因（'' = 还能撤）。不缓存：每次 loadUndo 都会跟着当前数据变
    stale: rec.stale || '',
  }
}

function foldUndoEntries(records) {
  // 按 origin 固定成一行：同一次提交（AI 一批、MCP 一次确认、手动一次批量）永远聚在一起，
  // 不因其中几条被撤销（dir 翻转）而裂开、跑到别的位置。用户要的就是「批次固定」。
  // 行级 dir 取「全部成员都在 redo 侧才算已撤销」——部分撤销仍显示生效，按钮继续撤余下的。
  const byOrigin = new Map()
  const entries = []
  for (const rec of records || []) {
    if (rec.origin && byOrigin.has(rec.origin)) {
      const e = byOrigin.get(rec.origin)
      e.ids.push(rec.id)
      e.count += 1
      e.members.push(toMember(rec))
      // 批次是原子的：成员里只要有一条失效，整批都退不了
      e.stale = e.stale || rec.stale || ''
      continue
    }
    const e = {
      key: rec.origin ? `o-${rec.origin}` : `r-${rec.id}`,
      origin: rec.origin || '',
      // 来源标签：同 origin 的批次必然同源，取首条即可
      source: rec.source || 'manual',
      ids: [rec.id],
      ts: rec.ts,
      dir: rec.dir,
      label: rec.label,
      count: 1,
      stale: rec.stale || '',
      members: [toMember(rec)]
    }
    entries.push(e)
    if (rec.origin) byOrigin.set(rec.origin, e)
  }
  return entries.map((e) => {
    // 部分撤销的行仍是「生效」：全部成员 dir=0 才算这一批已撤销。
    const dir = e.members.every((m) => m.dir === 0) ? 0 : 1
    // 单条 + 可隔离类型，才是「能只撤这一条」的一步：
    // 整块快照退一条会把后面几条的改动一起抹掉，所以只能连带退回。
    const canOnly = e.count === 1 && e.members.every((m) => m.canOnly)
    // 多条时统一文案：逐格 label 拼起来太长，只给条数
    return { ...e, dir, canOnly, label: e.count > 1 ? `一次改动（${e.count} 项）` : e.label }
  })
}

// 后端按 key 分组返回；摊平成带 key 的记录数组，供跨页累积。
// 每条记录补 key 字段，这样翻页追加后能按 key 重新分组、同 origin 的批次跨页也能合在一起。
export function flattenGroups(groups) {
  const out = []
  for (const g of groups || []) {
    for (const r of g.records || []) out.push({ ...r, key: g.key })
  }
  return out
}

// 累积的扁平记录（展示顺序新→旧）→ 按 key 分组 + 折叠成 entries。
// 跨页的同 key / 同 origin 会自然聚到一起（foldUndoEntries 用 Map 按 origin 聚合，不要求连续）。
export function buildUndoGroups(records, fold) {
  const byKey = new Map()
  for (const r of records || []) {
    if (!byKey.has(r.key)) byKey.set(r.key, [])
    byKey.get(r.key).push(r)
  }
  return [...byKey.entries()].map(([key, recs]) => ({ key, records: recs, entries: fold(recs) }))
}

// 面板当前摊开的是哪张表：选中的 key 被来源筛选筛掉时回落到第一张（与 undoActiveGroup 同口径）
function activeUndoKey(ctx) {
  const list = ctx.filteredUndoGroups.value || []
  if (!list.length) return ''
  const picked = list.find(g => g.key === ctx.undoActiveKey.value)
  return (picked || list[0]).key
}

// 展开批次后把该行滚到容器顶部：返回目标 scrollTop（行顶相对容器视口顶的偏移）。
// 纯计算，便于单测真跑；传入的 box/row 只需 getBoundingClientRect 与 scrollTop。
// margin：顶部留白（对应 CSS scroll-margin-top），让行别紧贴容器顶。
// 空间够（整批已完整落在可视区内）→ 返回 null 不滚，避免无谓的画面跳动。
// 行已在容器上方时钳到 0，避免负 scrollTop。
export function undoRowScrollTarget(box, row, margin = 6) {
  if (!box || !row) return null
  const boxRect = box.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  if (rowRect.top >= boxRect.top && rowRect.bottom <= boxRect.bottom) return null
  return Math.max(0, box.scrollTop + (rowRect.top - boxRect.top) - margin)
}

export function useSettingsData(ctx) {
  return {
    // ==================== 学期设置 ====================
    // 载入学期列表：默认选中当前学期（播种/新增学期时后端会把最新学期标为当前）
    async loadSemesterSettings() {
      try {
        const { data } = await axios.get('/api/schedule/semesters')
        ctx.semesters.value = data.semesters || []
        const cur = data.current || ctx.semesters.value[0] || null
        ctx.semesterId.value = cur ? cur.id : null
        ctx.semesterStart.value = cur ? (cur.start_date || '') : ''
        ctx.semesterEnd.value = cur ? (cur.end_date || '') : ''
        ctx.semesterDateErrorText.value = ''
      } catch (_) { /* best-effort: 后端未就绪时静默忽略 */ }
    },
    // 选择学期：同时切换为当前学期（课程表、座位补存范围、座位指数结算都按它走）
    async onSelectSemester(id) {
      const target = ctx.semesters.value.find(s => s.id === id)
      if (!target) return
      ctx.semesterId.value = id
      ctx.semesterStart.value = target.start_date || ''
      ctx.semesterEnd.value = target.end_date || ''
      // 换学期等于换了一组日期，之前那个学期的未保存改动不再有意义
      ctx.semesterDateErrorText.value = ''
      try {
        await axios.put('/api/schedule/semesters/current', { id })
        // 换学期 = 换开学日：值日/座位那边缓存的 semester_start 必须失效
        invalidateSemesterStart()
      } catch (err) {
        reportError(err, { action: '切换学期' })
      }
    },
    // 增加学期：先弹小窗输入学期名（必填），起止日期留空由后端按当前月份推算默认值
    openAddSemester() {
      ctx.newSemesterName.value = ''
      ctx.showAddSemester.value = true
    },
    async confirmAddSemester() {
      const name = (ctx.newSemesterName.value || '').trim()
      if (!name) {
        ctx.notifyError('请输入学期名')
        return
      }
      if (ctx.busySemester.value) return
      ctx.busySemester.value = true
      try {
        const res = await axios.post('/api/schedule/semesters', { name })
        // 新增学期会被后端标为「当前学期」，即 semester_start 变了 → 缓存必须失效
        invalidateSemesterStart()
        ctx.showAddSemester.value = false
        await ctx.loadSemesterSettings()
        ctx.notifySuccess(`已新建学期：${res.data.name}`)
      } catch (err) {
        reportError(err, { action: '新建学期' })
      } finally {
        ctx.busySemester.value = false
      }
    },
    openRenameSemester() {
      const cur = ctx.activeSemester.value
      if (!cur) return
      ctx.semesterNameDraft.value = cur.name || ''
      ctx.showRenameSemester.value = true
    },
    async saveSemesterName() {
      const id = ctx.semesterId.value
      const name = (ctx.semesterNameDraft.value || '').trim()
      if (!id || !name) return
      try {
        await axios.put(`/api/schedule/semesters/${id}`, { name })
        invalidateSemesterStart()
        ctx.showRenameSemester.value = false
        await ctx.loadSemesterSettings()
        ctx.notifySuccess('学期已重命名')
      } catch (err) {
        reportError(err, { action: '重命名学期' })
      }
    },
    // 学期起止日期：改完点「保存」才写入。
    // 原来用 @change 即时保存，但那样改一半就会写库 —— 典型场景是先把开始日期往后挪，
    // 此时结束日期还停在原处，区间瞬间变成「结束 < 开始」，把非法值存进去。
    // 即时保存还完全静默：成功零反馈、失败只弹 alert，用户无法确认到底存上没有。
    async saveSemesterSettings() {
      if (!ctx.semesterId.value) return
      if (ctx.busySemesterDate.value) return
      // 先校验，不通过就不发请求（后端也拦一道，见 schedule.js 的 validateSemesterRange）
      const err = ctx.semesterDateError.value
      if (err) {
        ctx.semesterDateErrorText.value = err
        ctx.notifyError(err)
        return
      }
      ctx.semesterDateErrorText.value = ''
      ctx.busySemesterDate.value = true
      try {
        await axios.put(`/api/schedule/semesters/${ctx.semesterId.value}`, {
          start_date: ctx.semesterStart.value,
          end_date: ctx.semesterEnd.value,
        })
        invalidateSemesterStart()
        // 同步本地列表里的这一条：否则 semesterDatesDirty 仍会认为「有未保存的改动」，
        // 保存按钮一直可点，用户会以为没存上而反复点。
        const row = ctx.semesters.value.find(s => s.id === ctx.semesterId.value)
        if (row) {
          row.start_date = ctx.semesterStart.value
          row.end_date = ctx.semesterEnd.value
        }
        ctx.notifySuccess('学期起止日期已保存')
      } catch (err) {
        ctx.semesterDateErrorText.value = err.response?.data?.error || '学期设置保存失败'
        ctx.notifyError(ctx.semesterDateErrorText.value)
      } finally {
        ctx.busySemesterDate.value = false
      }
    },
    // 删除学期：先弹确认框，确认后调 DELETE；删的是当前学期时后端会自动把剩下的设为当前
    requestDeleteSemester() {
      if (!ctx.semesterId.value) return
      ctx.showDeleteSemester.value = true
    },
    async confirmDeleteSemester() {
      const id = ctx.semesterId.value
      ctx.showDeleteSemester.value = false
      if (!id || ctx.busySemester.value) return
      ctx.busySemester.value = true
      try {
        await axios.delete(`/api/schedule/semesters/${id}`)
        invalidateSemesterStart()
        await ctx.loadSemesterSettings()
        ctx.notifySuccess('学期已删除')
      } catch (err) {
        reportError(err, { action: '删除学期' })
      } finally {
        ctx.busySemester.value = false
      }
    },
    // ==================== 撤销记录 ====================
    // 分页懒加载：首屏只拉一页（mode='replace'），滚到底追加下一页（mode='append'），
    // 与学生管理页 useTableCRUD 同口径。silent=true 切回页面时不闪 loading 文案。
    // 每页返回按 id DESC（新→旧）；累积的 undoRecords 已按该顺序排列，直接 fold。
    //
    // **动作后的重拉一律 silent**（撤销 / 重做 / 只撤 / 清空 / 改保留期 / 补文件）：
    // 非静默会置 undoLoading，而工具栏里「已记 N 条」按 !undoLoading 挂载 —— 它一消失，
    // 同一行的「来源」下拉和「清空所有记录」就往左跳一下，回来再弹回去，整块工具栏闪烁
    // （2026-12-11 用户报「点撤销时上面那一块跳闪」）。首拉仍走非静默，那时列表本来就是空的。
    async loadUndo({ silent = false, mode = 'replace' } = {}) {
      if (!silent) ctx.undoLoading.value = true
      const paged = ctx.undoPaging && mode !== 'full'
      const reqPaging = paged ? { limit: ctx.undoPageSize, offset: mode === 'append' ? ctx.undoPage.offset : 0 } : null
      try {
        const { data } = await listUndo(reqPaging)
        ctx.undoError.value = false
        const incoming = flattenGroups(data.groups)
        let all
        if (mode === 'append' && paged) {
          const known = new Set(ctx.undoRecords.value.map(r => r.id))
          all = [...ctx.undoRecords.value, ...incoming.filter(r => !known.has(r.id))]
        } else {
          // 全量（不分页）后端是 id ASC，摊平后要 reverse 成新→旧；分页后端已是 DESC。
          all = paged ? incoming : incoming.reverse()
        }
        ctx.undoRecords.value = all
        ctx.undoGroups.value = buildUndoGroups(all, foldUndoEntries)
        // 表中文名：后端与权限表同源下发，撤销面板不再自己写一份（避免两种翻译）
        if (data.tableLabels) ctx.undoTableLabels.value = data.tableLabels

        if (paged) {
          const next = nextPageState({ mode: mode === 'append' ? 'append' : 'replace', loaded: all.length, total: data.total })
          ctx.undoPage.offset = next.offset
          ctx.undoPage.total = next.total
          ctx.undoPage.hasMore = next.hasMore
        } else {
          ctx.undoPage.offset = all.length
          ctx.undoPage.total = all.length
          ctx.undoPage.hasMore = false
        }
        // 后端在这次列表请求里已经先扫过一遍文件补偿待办：这个数字是「收不掉的」，
        // 不是「待收敛的」—— 文件在原位的大多当场就补好了，不该打扰用户。
        ctx.undoPendingFile.value = Number(data.pendingFile) || 0
      } catch (_) { // 失败不能按空列表展示（V12-30）：区分「加载失败」与「暂无记录」
        ctx.undoError.value = true
        ctx.notifyError('更改记录加载失败')
      } finally {
        ctx.undoLoading.value = false
        ctx.undoPage.loading = false
      }
      // 列表先铺开，再单独算「当前这张表」的失效 —— 没算完也不挡渲染，
      // 顶多晚一帧才出现「已失效」标。
      ctx.loadUndoStale(activeUndoKey(ctx))
    },
    // 滚到底加载下一页。单飞：loading 中或无更多时直接返回（同 useTableCRUD.loadMore）。
    async loadMoreUndo() {
      if (!ctx.undoPaging || ctx.undoPage.loading || !ctx.undoPage.hasMore) return false
      ctx.undoPage.loading = true
      return await ctx.loadUndo({ silent: true, mode: 'append' })
    },
    // 文件补偿重试：用户看到「N 条文件操作未收尾」后，修好磁盘/权限再点一次。
    // 收不掉的条数与原因都由后端回（400 也带 pendingFile），界面据此更新提示。
    async retryPendingFile() {
      if (ctx.busyUndo.value) return
      ctx.busyUndo.value = true
      try {
        const { data } = await retryPendingFile()
        ctx.undoPendingFile.value = Number(data.pendingFile) || 0
        ctx.notifySuccess(`已补完 ${data.fixed || 0} 条文件操作`)
        await ctx.loadUndo({ silent: true })
      } catch (err) {
        const body = err.response?.data || {}
        ctx.undoPendingFile.value = Number(body.pendingFile) || ctx.undoPendingFile.value
        ctx.notifyError(body.error || '重试文件补偿失败')
      } finally {
        ctx.busyUndo.value = false
      }
    },
    // 失效状态与列表分开取：面板一次只铺一张表，就只算那一张（每表上限 50 条）。
    // 只返回失效的 id → 原因；可撤的不占字节。算不出来不影响撤销本身（静默跳过）。
    async loadUndoStale(key) {
      const k = String(key || '')
      if (!k) return
      let map = {}
      try {
        const { data } = await listUndoStale(k)
        map = data.stale || {}
      } catch { return }
      const g = (ctx.undoGroups.value || []).find(x => x.key === k)
      if (!g) return
      for (const ent of g.entries || []) {
        let why = ''
        for (const m of ent.members || []) {
          m.stale = map[m.id] || ''
          if (m.stale) why = m.stale
        }
        // 批次是原子的：任一成员失效 = 整步退不了
        ent.stale = why
      }
    },
    // 审查面板的回退/重做：统一走全局时间线的 rewind/replay（整批原子）。
    // 回退锚点取批次内最大 id（该批最后一次写入的位置）——退「这条及之后」，
    // 从末尾退才能覆盖整批；重做锚点取最小 id——正序重做从起点开始。
    async undoEntry(entry) {
      if (ctx.busyUndo.value || !entry) return
      ctx.busyUndo.value = true
      const anchor = Math.max(...entry.ids)
      try {
        const { data } = await rewindTo(anchor)
        if (data.ok) {
          // 结果走提示条：审查是连续动作（一条接一条地退），弹窗要点掉才能继续，反而拖节奏。
          // 失败也走提示条 —— 文案本身写清了原因，不需要用户「点一下表示知道了」。
          useNotification().success(rewindNotice(data))
        }
      } catch (err) {
        useNotification().error(apiErrorNotice(err, '回退失败，这条之后的数据可能已被改动'))
      } finally {
        ctx.busyUndo.value = false
        await ctx.loadUndo({ silent: true })
      }
    },
    // 一行 = 一步。按钮只作用于「这一步」，不连带更新的改动：
    //   单条格子/行记录 → 只翻这一条（后端验「这之后没被再改过」）
    //   同批次多条     → 整批回退（origin），不影响其它步骤
    //   整块快照       → 拆不开，只能「连同之后」一起退（rewindTo）
    undoRow(entry) {
      if (ctx.busyUndo.value || !entry) return
      if (entry.canOnly && entry.members?.[0]) return ctx.undoMember(entry.members[0])
      if (entry.origin && entry.count > 1) return ctx.undoOriginStep(entry)
      return ctx.undoEntry(entry)
    },
    // 按钮文案就是「这一步能不能单独撤」的答案
    undoActionLabel(entry) {
      if (!entry) return ''
      if (entry.canOnly) return '撤销这一条'
      // 批次行：一批多条，展开后每条可单独退，父按钮退整批 → 文案说清「全部」
      if (entry.origin && entry.count > 1) return '撤销全部'
      return '退回此前'
    },
    // 同一次保存改了多格：按 origin 整批退，只退这一步，不动其它步骤。
    async undoOriginStep(entry) {
      if (ctx.busyUndo.value || !entry) return
      ctx.busyUndo.value = true
      try {
        const { data } = await undoBatch(entry.origin)
        if (data.ok) useNotification().success(undoStepNotice(data))
      } catch (err) {
        useNotification().error(apiErrorNotice(err, '撤销失败，这一步之后的数据可能已被改动'))
      } finally {
        ctx.busyUndo.value = false
        await ctx.loadUndo({ silent: true })
      }
    },
    // 只撤「这一条」：跳过它后面的记录，只把这一条写回原值。
    // 格子级走 /only（验这一格没被再改过）；行级走 /:id/undo（后端比对该行快照）。
    async undoMember(member) {
      if (ctx.busyUndo.value || !member) return
      ctx.busyUndo.value = true
      try {
        const { data } = member.isolate === 'row' ? await undoById(member.id) : await undoOnly(member.id)
        if (data.ok) useNotification().success(undoMemberNotice(data))
      } catch (err) {
        useNotification().error(apiErrorNotice(err, '只撤失败，请从最新的一条开始退'))
      } finally {
        ctx.busyUndo.value = false
        await ctx.loadUndo({ silent: true })
      }
    },
    async redoEntry(entry) {
      if (ctx.busyUndo.value || !entry) return
      ctx.busyUndo.value = true
      try {
        // 批次按 origin 重做：批次可能跨表且部分撤销，全局 replayTo 会连带重做更早的改动。
        // 无 origin 的单条才走时间线 replay（保持原语义）。
        const { data } = entry.origin
          ? await redoBatch(entry.origin)
          : await replayTo(Math.min(...entry.ids))
        if (data.ok) useNotification().success(replayNotice(data))
      } catch (err) {
        useNotification().error(apiErrorNotice(err, '重做失败'))
      } finally {
        ctx.busyUndo.value = false
        await ctx.loadUndo({ silent: true })
      }
    },
    // 清空全部更改记录：与危险区同一套「确定键先置灰 + 倒计时」。
    // 记录清掉就再也退不回去（没有重做、也没有备份），而按钮就贴在列表边上，手滑一下代价太大。
    // 比删账号的 10 秒短：这里销毁的只是「能退回的历史」，业务数据一行不动。
    clearUndo() {
      if (ctx.busyUndo.value) return
      ctx.clearDeleteTimer()
      ctx.dialog.value = {
        visible: true,
        title: '警告',
        message: '将清空全部更改记录，之后无法再退回任何一步。学生、成绩等数据本身不受影响。',
        type: 'confirm',
        showCancel: true,
        confirmText: '确定(5)',
        confirmDisabled: true,
      }
      ctx.dialogCallback.value = async () => {
        ctx.busyUndo.value = true
        try {
          await clearUndo('all')
        } finally {
          ctx.busyUndo.value = false
          await ctx.loadUndo({ silent: true })
        }
      }
      let remain = 5
      ctx.deleteTimer = setInterval(() => {
        remain -= 1
        if (remain <= 0) {
          ctx.clearDeleteTimer()
          ctx.dialog.value.confirmText = '确定'
          ctx.dialog.value.confirmDisabled = false
        } else {
          ctx.dialog.value.confirmText = `确定(${remain})`
        }
      }, 1000)
    },
    // ==================== 更改记录的保留期 ====================
    // 与「账号数据管理 → 撤销记录」同一个策略值（/api/retention 的 undo 档），
    // 这里只是把「保留多久 / 共多少条」摆到数据旁边：这块面板就是撤销记录本身，
    // 看不到会不会被自动删，用户只能猜（撤销是唯一的后悔药，猜错就拿不回来了）。
    async loadUndoRetention() {
      try {
        const { data } = await axios.get('/api/retention')
        const p = (data && data.policy && data.policy.undo) || ''
        if (p) ctx.undoRetention.value = p
      } catch (_) { /* best-effort: 读不到就保持默认「永久」展示，不影响撤销本身 */ }
    },
    // 改档位：缩短保留期会真的删掉超期记录，所以先按后端口径算「会删多少」，删得到就先确认。
    async changeUndoRetention(next) {
      const val = String(next || '')
      const prev = ctx.undoRetention.value
      if (!val || val === prev) return
      let will = 0
      if (val !== 'forever') {
        try {
          const { data } = await axios.post('/api/retention/preview', { undo: val })
          will = Number(data && data.willDelete && data.willDelete.undo) || 0
        } catch (_) { will = 0 } // 预览失败不拦：真删多少由后端回执说
      }
      const apply = async () => {
        try {
          // applyNow：先按新档位清一次超期数据再存策略（与账号数据管理「确定」同一语义）
          const { data } = await axios.put('/api/retention', { undo: val, applyNow: true })
          const p = (data && data.policy && data.policy.undo) || val
          ctx.undoRetention.value = p
          const del = Number(data && data.deleted && data.deleted.undo) || 0
          if (del > 0) {
            ctx.notifySuccess(`已清理超过${retentionLabel(p)}的更改记录 ${del} 条`)
            // 删过就要重拉：列表与「已记 N 条」都要跟着变
            await ctx.loadUndo({ silent: true })
          }
        } catch (err) {
          ctx.undoRetention.value = prev
          reportError(err, { action: '设置更改记录保留期' })
        }
      }
      // 下拉的值只在写成功后才改：确认框里点「取消」时它自然还停在旧档位，
      // 不需要额外还原逻辑（先乐观置新值再回滚的写法，取消路径很容易漏）。
      // 只有真的会立刻删掉超期数据时才拦一下；没有可删记录就静默切档。
      // 文案与其他保留期设置里的删除确认同款，不在这里报条数。
      if (will > 0) {
        ctx.showConfirm(
          '您有部分数据在设置的保留时间之外，确认后会直接删除，是否继续？',
          apply,
          '仍要设置'
        )
        return
      }
      await apply()
    },
    // 来源标签与筛选：三类来源在面板上一眼可辨。只做前端展示过滤，
    // 不改变 rewind 的全局作用域——筛选只是「看哪些」，回退仍是「退这条及之后」。
    sourceLabel(source) {
      return { manual: '手改', ai_assistant: 'AI 助手', mcp: 'MCP' }[source] || '手改'
    },
    // 来源色标：三类来源各占一个语义色（蓝 / 绿 / 橙），只返回修饰类，
    // 具体底色与文字色在 SettingsView.vue 的 scoped 样式里（.src-manual/.src-ai/.src-mcp）。
    // 不用 --color-primary：base 主题的 primary 跟用户强调色走，可能是绿的，会跟「AI 助手」撞色。
    sourceBadgeClass(source) {
      return {
        manual: 'src-manual',
        ai_assistant: 'src-ai',
        mcp: 'src-mcp',
      }[source] || 'src-manual'
    },
    groupLabel(key) {
      // 中文名由后端从 READ_TABLE_LABELS 下发（与 AI/MCP 权限表同一份真源），
      // 没有本地第二份翻译；不在映射里的是历史分组名（如「班干部」）或未知表，原样显示。
      return ctx.undoTableLabels.value[key] || key
    },
    // 口径是「步」而不是「条」：一次动作（批次）只算一步，与 Ctrl+Z 一致
    undoableCount(group) {
      return (group.entries || []).filter(e => e.dir === 1).length
    },
    fmtTs(ts) {
      if (!ts) return ''
      const d = new Date(ts)
      // 精确到秒：同一次操作里连改几格，只到分钟会显示成一模一样的时间，分不出先后顺序
      return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
    },
    // Account
    openModal(type) {
      ctx.modalType.value = type
      ctx.newUsername.value = ''
      ctx.usernamePassword.value = ''
      ctx.oldPassword.value = ''
      ctx.newPassword.value = ''
      ctx.confirmPassword.value = ''
      ctx.pwdError.value = ''
      ctx.busyPwd.value = false
      ctx.usernameError.value = ''
      ctx.busyUsername.value = false
      ctx.exportPassword.value = ''
      ctx.exportEncrypt.value = ctx.dbEncrypted.value
      ctx.exportDbPwd.value = ''
      ctx.exportDbPwdConfirm.value = ''
    },
    closeModal() {
      ctx.modalType.value = ''
      // 弹窗关掉后口令不能再留在内存里（V10-F07-01）：openModal 虽然会清，
      // 但 close 到下次 open 之间这段时间里，devtools / 快照仍可能读到上一轮的明文口令。
      ctx.usernamePassword.value = ''
      ctx.oldPassword.value = ''
      ctx.newPassword.value = ''
      ctx.confirmPassword.value = ''
      ctx.exportPassword.value = ''
      ctx.exportDbPwd.value = ''
      ctx.exportDbPwdConfirm.value = ''
    },
    showAlert(msg) {
      ctx.dialog.value = { visible: true, message: msg, type: 'alert', showCancel: false }
    },
    showConfirm(msg, onConfirm, confirmText) {
      ctx.dialog.value = { visible: true, message: msg, type: 'confirm', showCancel: true, confirmText }
      ctx.dialogCallback.value = onConfirm
    },
    onDialogConfirm() {
      ctx.clearDeleteTimer()
      ctx.dialog.value.visible = false
      if (ctx.dialogCallback.value) {
        ctx.dialogCallback.value()
        ctx.dialogCallback.value = null
      }
    },
    // 取消/关闭弹窗：一并停掉倒计时定时器
    onDialogCancel() {
      ctx.clearDeleteTimer()
      ctx.dialog.value.visible = false
    },
    clearDeleteTimer() {
      if (ctx.deleteTimer) {
        clearInterval(ctx.deleteTimer)
        ctx.deleteTimer = null
      }
    },
    async changeUsername() {
      if (ctx.busyUsername.value) return
      ctx.usernameError.value = ''
      const name = String(ctx.newUsername.value || '').trim()
      if (!name) { ctx.usernameError.value = '请输入新用户名'; return }
      if (name === ctx.user.value.username) { ctx.usernameError.value = '新用户名和当前用户名相同'; return }
      // 明文 / 无密码两档没有登录密码（切等级时后端已把 users.password 置空），
      // 后端 PUT /username 对免密账号本就跳过校验，前端不能在这里无条件拦住。
      if (ctx.hasLoginPassword.value && !ctx.usernamePassword.value) { ctx.usernameError.value = '请输入当前密码'; return }
      ctx.busyUsername.value = true
      try {
        const res = await axios.put('/api/account/username', {
          newUsername: name,
          // 无密码等级下密码框不出现，传空串即可（后端见 password 为空直接跳过校验）
          password: ctx.hasLoginPassword.value ? ctx.usernamePassword.value : '',
        })
        const currentUser = getCurrentUser() || {}
        currentUser.username = name
        setCurrentUser(currentUser)
        ctx.closeModal()
        ctx.showAlert(res.data.message)
      } catch (err) {
        // 与修改密码一致：服务端错误就地显示，别用 alert 把输入清空
        ctx.usernameError.value = err.response?.data?.error || '修改失败，请稍后重试'
      } finally {
        ctx.busyUsername.value = false
      }
    },
    async changePassword() {
      if (ctx.busyPwd.value) return
      ctx.pwdError.value = ''
      const oldPwd = ctx.oldPassword.value
      const newPwd = ctx.newPassword.value
      // 这几条后端都拦不住（PUT /account/password 原来只校验「新密码非空」），必须前端先挡：
      // 长度、两次是否一致、是否与原密码相同。少任何一条，用户都可能把密码设成自己都打不出来的东西。
      if (!newPwd) { ctx.pwdError.value = '请输入新密码'; return }
      if (String(newPwd).length < 6) { ctx.pwdError.value = '新密码长度至少 6 位'; return }
      if (newPwd !== ctx.confirmPassword.value) { ctx.pwdError.value = '两次输入的新密码不一致'; return }
      if (oldPwd && newPwd === oldPwd) { ctx.pwdError.value = '新密码不能和原密码相同'; return }
      ctx.busyPwd.value = true
      try {
        const res = await axios.put('/api/account/password', {
          oldPassword: oldPwd,
          newPassword: newPwd,
        })
        ctx.closeModal()
        ctx.showAlert(res.data.message)
      } catch (err) {
        // 服务端错误（如「原密码错误」）就地显示在弹窗内：用 alert 会连带清空已输入的三个框，
        // 用户得从头再填一遍，而这里本来就是最容易再错一次的地方。
        ctx.pwdError.value = err.response?.data?.error || '修改失败，请稍后重试'
      } finally {
        ctx.busyPwd.value = false
      }
    },
    confirmLogout() {
      ctx.showConfirm('确认退出登录？', async () => {
        // 标记「正在主动登出」：随后在途请求的 401 是预期结果，全局处理会静默，
        // 否则每次正常登出都会在登录页弹一条「登录已过期」。
        markLoggingOut()
        // 通知后端吊销本次会话：原 token 立即失效（先发请求再清本地，token 已清会 401）
        try { await axios.post(AUTH_API.logout) } catch (_) {} // best-effort: 后端吊销失败无妨，本地 token 已清即视为登出
        clearAuth()
        clearMediaToken()
        ctx.router.push('/login')
        useNotification().success('已退出登录')
      }, '确认')
    },
    // 打开「删除账号」警告弹窗：确定按钮先置灰，10 秒倒计时结束后才可点击
    openDeleteAccount() {
      ctx.clearDeleteTimer()
      ctx.dialog.value = {
        visible: true,
        title: '警告',
        message: '删除账号后无法恢复，请谨慎决定',
        type: 'confirm',
        showCancel: true,
        confirmText: '确定(10)',
        confirmDisabled: true,
      }
      ctx.dialogCallback.value = () => ctx.performDeleteAccount()
      let remain = 10
      ctx.deleteTimer = setInterval(() => {
        remain -= 1
        if (remain <= 0) {
          ctx.clearDeleteTimer()
          ctx.dialog.value.confirmText = '确定'
          ctx.dialog.value.confirmDisabled = false
        } else {
          ctx.dialog.value.confirmText = `确定(${remain})`
        }
      }, 1000)
    },
    // 真正删除当前账号：删除后清除本地登录态并回到登录页
    async performDeleteAccount() {
      try {
        await axios.delete('/api/account')
        clearAuth()
        clearMediaToken()
        ctx.router.push('/login')
      } catch (err) {
        ctx.showAlert(err.response?.data?.error || '删除失败')
      }
    },
    // 班级列表 + 当前班：账号信息区的「当前班级」用它。
    // 危险区的「删除该班级」不再依赖它判断显隐（按钮常显），点下去时自己再拉一次列表。
    async loadClasses() {
      try {
        const r = await axios.get('/api/account/classes')
        ctx.classList.value = r.data?.classes || []
        ctx.currentSlug.value = r.data?.current || ''
      } catch (_) {
        // 拉不到就按「没有班级信息」处理：账号区显示 —，切班级/删除班级各自点按时再重试
        ctx.classList.value = []
        ctx.currentSlug.value = ''
      }
    },
    // 打开班级弹窗：与首页齿轮打开的是同一个组件。先拉数据再显示 ——
    // ClassInfoDialog 只在 visible false→true 时初始化表单，先开再填会得到一个空表单。
    async openClassDialog() {
      await Promise.all([ctx.loadClasses(), ctx.loadClassInfo()])
      ctx.classDialogVisible.value = true
    },
    // 弹窗里的班名/口号/班风/学风
    async loadClassInfo() {
      try {
        const r = await axios.get('/api/widget-settings/class-info')
        const d = r.data?.data
        if (d) {
          ctx.classInfo.value = {
            name: d.name ?? '',
            motto: d.motto ?? '',
            mottoStyle: d.mottoStyle ?? '',
            xuefeng: d.xuefeng ?? '',
          }
        }
      } catch (_) { // best-effort: 拉不到就让弹窗显示空表单，用户填写后保存即可

      }
    },
    // 保存班级信息（班名/口号/班风/学风）
    async saveClassInfoFromSettings(data) {
      try {
        await axios.put('/api/widget-settings/class-info', data || {})
        ctx.classInfo.value = { ...(data || {}) }
        ctx.classDialogVisible.value = false
        // 班名可能改了，账号信息区那行要跟着更新
        await ctx.loadClasses()
        useNotification().success('班级信息保存成功')
      } catch (err) {
        ctx.showAlert(err.response?.data?.error || '班级信息保存失败，请重试')
      }
    },
    // 设置页的弹窗只做切换，没有「保存」按钮 —— 铅笔改的名字必须当场落库，否则一关就丢。
    // 先读一次完整的 class-info 再写回：PUT 是整对象覆盖，只发 name 会把口号/班风/学风抹掉。
    async renameClassFromSettings(name) {
      const clean = String(name || '').trim().slice(0, 50)
      if (!clean || clean === ctx.currentClassName.value) return
      try {
        const cur = await axios.get('/api/widget-settings/class-info')
        const d = cur.data?.data || {}
        await axios.put('/api/widget-settings/class-info', { ...d, name: clean })
        ctx.classInfo.value = { ...d, name: clean }
        // 下拉里的班名来自 classes 列表，改完要重新拉一次才显示新名
        await ctx.loadClasses()
        useNotification().success('班级名称已更新')
      } catch (err) {
        // 重名由后端 409 兜底（前端已在弹窗里拦过一轮，这里是绕过前端时的最后一道）
        ctx.showAlert(err.response?.data?.error || '班级重命名失败，请重试')
      }
    },
    // 新建班级：建完直接切进去，与首页同一条路径
    async createClassFromSettings(className) {
      if (!className || ctx.switchingClass.value) return
      ctx.switchingClass.value = true
      try {
        const r = await axios.post('/api/account/class', { className })
        const slug = r.data?.slug
        if (!slug) throw new Error('后端未返回班级标识')
        await axios.post('/api/account/switch-class', { slug })
        // 与 switchClassFromSettings 同理：不关弹窗，让它跟着重建原地恢复，
        // 建完班就能接着在同一个弹窗里改名/继续切。
        resetUserScopedCaches()
        bumpClassScope()
      } catch (err) {
        ctx.switchingClass.value = false
        ctx.showAlert(err.response?.data?.error || '新建班级失败，请重试')
      }
    },
    // 设置页里切班。与首页的 applyClassSwitch 是同一条收尾，顺序不能反：
    // 先清模块级缓存并让在途响应作废，再作废 KeepAlive 里的视图实例。
    // 新 token 由后端随 X-Renewed-Token 下发，响应拦截器自动落盘。
    // 切班核心：带可选 password 发请求。普通切班与隐私班解锁重发共用，
    // 错误交给调用方分流（data 层不弹 UI）。
    async requestClassSwitchFromSettings(slug, password) {
      const body = password ? { slug, password } : { slug }
      // 与首页 requestClassSwitch 同口径：带密码重发时输错密码的 401 是「密码错误」，
      // 打 __skipAuth 跳过全局踢出，留给 submitClassUnlock 的 catch 在弹窗内报错重试。
      const config = password ? { __skipAuth: true } : undefined
      await axios.post('/api/account/switch-class', body, config)
    },
    async switchClassFromSettings(slug) {
      if (!slug || slug === ctx.currentSlug.value || ctx.switchingClass.value) return
      ctx.switchingClass.value = true
      try {
        await ctx.requestClassSwitchFromSettings(slug)
        // 这里刻意**不关**弹窗：切班要重建整个视图（见 classScope.js），
        // 关掉会写回 settingsClassDialogOpen=false，重建后就不再恢复，
        // 用户每切一个班就被弹出一次。留着开，新实例挂载时原地恢复。
        resetUserScopedCaches()
        bumpClassScope()
      } catch (err) {
        const data = (err && err.response && err.response.data) || {}
        // 隐私班要密码：打开解锁弹窗就地输（与首页同款），不做一闪而过的 toast。
        if (data.code === 'CLASS_NEEDS_PASSWORD') {
          ctx.pendingUnlockSlug = slug
          ctx.unlockDialogEverOpened.value = true
          ctx.unlockDialogOpen.value = true
          return
        }
        ctx.showAlert(data.error || '切换班级失败，请重试')
      } finally {
        ctx.switchingClass.value = false
      }
    },
    // 解锁弹窗提交：带密码重发切班。密码错/节流留在框内，成功走与首页一致的收尾。
    async submitClassUnlock(password) {
      const slug = ctx.pendingUnlockSlug
      if (!slug || !ctx.unlockDialogRef.value) return
      try {
        await ctx.requestClassSwitchFromSettings(slug, password)
        ctx.unlockDialogOpen.value = false
        ctx.pendingUnlockSlug = ''
        ctx.unlockDialogRef.value.finish('')
        // 与 switchClassFromSettings 成功分支同一收尾（不关班级弹窗，重建原地恢复）。
        resetUserScopedCaches()
        bumpClassScope()
      } catch (err) {
        const data = (err && err.response && err.response.data) || {}
        ctx.unlockDialogRef.value.finish(data.error || '密码错误，请重试')
      }
    },
    closeClassUnlock() {
      ctx.unlockDialogOpen.value = false
      ctx.pendingUnlockSlug = ''
    },
    // 打开「删除该班级」警告弹窗：与删账号同一套 10 秒倒计时（删除不可恢复，
    // 倒计时挡的是手滑连点）。先拉一次班级列表，因为「只有一个班」必须当场拦住 ——
    // 否则用户盯着倒计时数满 10 秒，点下去才被告知不能删。
    async openDeleteClass() {
      let classes = []
      let current = ''
      try {
        const r = await axios.get('/api/account/classes')
        classes = r.data?.classes || []
        current = r.data?.current || ''
      } catch (_) {
        ctx.showAlert('读取班级列表失败，请稍后再试')
        return
      }
      if (classes.length <= 1) {
        // 按钮是常显的，所以这里必须给一句「为什么不能删」，而不只是「不能删」：
        // 用户刚点下一个大红色按钮，要立刻明白这是账号层的约束，不是功能坏了。
        ctx.showAlert('一个账号需要保留一个班级。\n\n当前这是唯一的班级，删除后账号就没有可用数据了。如需销毁全部数据，请使用上方的「删除账号」。')
        return
      }
      const name = classes.find((c) => c.slug === current)?.className || '当前班级'

      ctx.clearDeleteTimer()
      ctx.dialog.value = {
        visible: true,
        title: '删除该班级',
        message: `将删除「${name}」及其全部数据（学生、成绩、班费、相册……），不可恢复。其它班级不受影响。`,
        type: 'confirm',
        showCancel: true,
        confirmText: '确定(10)',
        confirmDisabled: true,
      }
      ctx.dialogCallback.value = () => ctx.performDeleteClass()
      let remain = 10
      ctx.deleteTimer = setInterval(() => {
        remain -= 1
        if (remain <= 0) {
          ctx.clearDeleteTimer()
          ctx.dialog.value.confirmText = '确定'
          ctx.dialog.value.confirmDisabled = false
        } else {
          ctx.dialog.value.confirmText = `确定(${remain})`
        }
      }, 1000)
    },
    // 删除当前班级。后端会把会话切到剩下的那个班并换发 token
    // （随 X-Renewed-Token 下发，响应拦截器自动落盘），所以这里不用自己处理凭据。
    async performDeleteClass() {
      try {
        const r = await axios.delete('/api/account/class')
        // 换库了，与切班同一条路径：先清模块缓存并让在途响应作废，再作废缓存的视图实例。
        // 顺序不能反（见 views/DashboardView.vue 的 applyClassSwitch 注释）。
        resetUserScopedCaches()
        bumpClassScope()
        const target = (r.data?.classes || []).find((c) => c.slug === r.data?.current)
        // 提示放在清理之后：resetUserScopedCaches 会清空通知列表
        useNotification().success(`班级已删除，已切换到「${target?.className || '剩余班级'}」`)
      } catch (err) {
        ctx.showAlert(err.response?.data?.error || '删除失败')
      }
    },
    async exportDb() {
      // 是否有登录密码：以安全等级为准（securityLevel），不用 localStorage 里的 user 快照 ——
      // 本次会话里刚把等级从「普通密码」切成「免密」时那份快照是旧的，
      // 会出现「界面没让我填密码、这里却拦着要密码」的死结。
      // 无密码账号后端本来就不校验密码（account.js 只在 user.password 存在时才比对）。
      const needsPassword = !!ctx.hasLoginPassword.value
      const loginPwd = ctx.exportPassword.value
      // 有密码账号：必须先校验登录密码
      if (needsPassword && !loginPwd) {
        useNotification().warning('请输入登录密码以导出账号备份')
        return
      }
      // 明文库也能勾选加密（整包加密），一律单独填导出密码，不回退到登录密码；强度由后端统一判定
      if (ctx.exportEncrypt.value) {
        if (!ctx.exportDbPwd.value) {
          useNotification().warning('请设置独立导出密码以加密备份')
          return
        }
        // 弱口令就地拦下：发出去只会走 catch 把三个输入框全清空（连登录密码一起），
        // 用户得从头再输两遍。规则与后端 utils/exportPassword.js 同源，判据锁两侧一致。
        const pwdErr = exportPasswordError(ctx.exportDbPwd.value)
        if (pwdErr) {
          useNotification().warning(pwdErr)
          return
        }
        // 与登录密码相同是后端 400 的一种，同样会清空输入框 —— 这里先判，给的是同一条文案
        if (needsPassword && ctx.exportDbPwd.value === loginPwd) {
          useNotification().warning('导出密码不能与登录密码相同')
          return
        }
        // 包里不存导出密码，打错就没有第二次机会 —— 必须两遍一致才放行。
        if (ctx.exportDbPwd.value !== ctx.exportDbPwdConfirm.value) {
          useNotification().warning('两次输入的导出密码不一致')
          return
        }
      }
      ctx.busyExport.value = true
      setCloseGuard(true)
      ctx.exportProgress.value = 0
      try {
        const body = {
          encrypt: ctx.exportEncrypt.value ? '1' : '0',
          // 显示/行为偏好跟账号走（主题与设备级设置刻意不进包）
          prefs: collectAccountPrefs(),
        }
        if (needsPassword) body.password = loginPwd
        if (ctx.exportEncrypt.value && ctx.exportDbPwd.value) body.dbPassword = ctx.exportDbPwd.value
        // v3：整包 ZIP 流式下载（库 + 收据原件 + AI 技能 + 回收站 + 快照 + 清单）。
        // responseType: 'blob' 让 axios 不要把二进制当文本解 —— 否则中文文件名与 CRC 全毁。
        const res = await axios.post('/api/account/export-zip', body, {
          responseType: 'blob',
          onDownloadProgress: (e) => { ctx.exportProgress.value = e.loaded || 0 },
        })
        // 用户可见的文件名按本地日期（V9-I-52）：toISOString 是 UTC，东八区早上会显示昨天的日期。
        const date = localDateStr()
        // 用户名可能含空格/斜杠等，直接当文件名会被浏览器改得很难认，先归一
        const who = String(ctx.user.value.username || 'classnest').replace(/[\\/:*?"<>|]/g, '_')
        const url = URL.createObjectURL(res.data)
        const a = document.createElement('a')
        a.href = url
        a.download = `${who}-账号备份-${date}.zip`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        // ⚠️ 必须延迟撤销：浏览器下载是**异步**读取 blob 的，
        // 同步 revokeObjectURL 会让下载拿到 0 字节文件。
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        ctx.closeModal()
        // 这条长告知含「导出密码不在包内，请记牢」，必须留在屏幕上直到用户确认，不能像 toast 那样自动消失
        ctx.showAlert('账号备份导出成功：包含该账号名下所有班级的数据与文件，请妥善保管；加密导出时所用的独立导出密码不在包内，请一并记住')
      } catch (err) {
        // 导出失败：弹窗还开着，口令不能留在内存里等用户下次打开（v11 · INCR-16）
        clearRefs([ctx.exportPassword, ctx.exportDbPwd, ctx.exportDbPwdConfirm])
        useNotification().error(friendlyError(err, '导出失败'))
      } finally {
        ctx.busyExport.value = false
        setCloseGuard(false)
        ctx.exportProgress.value = 0
      }
    },
  }
}
