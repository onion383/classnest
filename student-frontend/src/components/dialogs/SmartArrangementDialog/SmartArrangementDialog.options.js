// ===== 智能排表：位置工具 + 条件行交互 + 选项列表 + 草稿/确认 =====
// 纯代码搬运自 SmartArrangementDialog.vue 的 methods，未改写逻辑。
import { useSeatDraft } from '../../../composables/useSeatDraft.js'
import { useNotification } from '../../../composables/useNotification.js'
import { buildSeatLikeRows, fromDenseSeats } from '../../../composables/useSeatGrid.geometry.js'
import { nextTick } from 'vue'

// 语义句里的下拉位没有可见标签，用「选项类别」生成可访问名（见 segmentsOf · label）
const SEGMENT_LABELS = {
  groups: '分组范围',
  scopes: '作用范围',
  students: '学生',
  relation: '关系类型',
  swapTypes: '调换方式',
  lockModes: '锁定方式',
  genders: '性别',
  innerOrder: '组内顺序',
}
export function useSmartArrangementOptions(ctx, CONDITION_REGISTRY) {
  return {
    // ==================== 位置工具 ====================
    // 返回学生 id 在座位网格中的位置 [r, c]
    findPos(seats, id) {
      for (let r = 0; r < seats.length; r++) {
        for (let c = 0; c < seats[r].length; c++) {
          if (seats[r][c] && seats[r][c].id === id) return [r, c]
        }
      }
      return null
    },
    // 是否同桌：同一行左右紧邻且属于同一张桌。
    // 纯单座保留老语义（相邻即同桌）；其余一律查桌号表 —— 混合桌拆开后
    // 「隔着走廊的两列」在 dense 里相邻，但已不是同桌。
    isTwoAdjacent(pa, pb) {
      if (pa[0] !== pb[0]) return false
      if (Math.abs(pa[1] - pb[1]) !== 1) return false
      if (ctx.mode.value === 'single') return true
      return ctx.isDeskmateCols(Math.min(pa[1], pb[1]), Math.max(pa[1], pb[1]))
    },
    // 是否在附近（前后左右 + 斜对角，即切比雪夫距离 <= 1）
    isTwoNearby(pa, pb) {
      return Math.max(Math.abs(pa[0] - pb[0]), Math.abs(pa[1] - pb[1])) <= 1
    },

    // ==================== 条件行交互（拖拽添加 / 拖拽排序） ====================
    onOptionDragStart(e, key) {
      e.dataTransfer.setData('text/plain', key)
      e.dataTransfer.setData('text/drag-kind', 'option')
      e.dataTransfer.effectAllowed = 'copy'
    },
    // 拖到空白区：追加到末尾
    onDropZone(e) {
      ctx.handleDrop(e, ctx.conditions.value.length)
    },
    // 条件选项拖到某行上：插到该行之前（仅「添加」语义；行排序已改指针拖拽，不走这里）
    onDropOnRow(e, index) {
      ctx.handleDrop(e, index)
    },
    handleDrop(e, index) {
      const key = e.dataTransfer.getData('text/plain')
      if (key) ctx.addCondition(key, index)
    },
    // 添加条件（可重复添加，不限数量）
    addCondition(key, index) {
      const reg = CONDITION_REGISTRY[key]
      if (!reg) return
      const node = { uid: ctx.nextUid.value++, key, label: reg.label, ...(reg.defaults ? reg.defaults() : {}) }
      const at = Math.max(0, Math.min(index, ctx.conditions.value.length))
      ctx.conditions.value.splice(at, 0, node)
      ctx.resetArranged()
      // 高度从 0 展开：要等这一行渲染出来才量得到高度
      nextTick(() => { if (ctx.sortCond) ctx.sortCond.enterAt(at) })
    },
    // 拖拽排序：把 from 行移动到 to 行之前（保留旧的插入位语义，供其它调用方使用）
    moveCondition(from, to) {
      if (from < 0 || from >= ctx.conditions.value.length || from === to) return
      const node = ctx.conditions.value[from]
      ctx.conditions.value.splice(from, 1)
      const at = from < to ? to - 1 : to
      ctx.conditions.value.splice(Math.max(0, Math.min(at, ctx.conditions.value.length)), 0, node)
      ctx.resetArranged()
    },
    // 删除条件：先把高度收到 0 再真正移除（否则行「啪」地消失，上下的行也是瞬间补位）
    removeCondition(index) {
      const node = ctx.conditions.value[index]
      if (!node) return
      const doRemove = () => {
        // 用对象身份重新定位：收起动画这 200ms 里列表可能已被再次修改
        const i = ctx.conditions.value.indexOf(node)
        if (i < 0) return
        ctx.conditions.value.splice(i, 1)
        ctx.resetArranged()
      }
      if (ctx.sortCond) ctx.sortCond.leaveAt(index, doRemove)
      else doRemove()
    },
    // 取某条件的语义句段（纯文案 + 下拉位），供通用渲染器产出 UI
    segmentsOf(node) {
      const reg = CONDITION_REGISTRY[node.key]
      if (!reg || !reg.segments) return []
      return reg.segments.map((s, idx) => s.t === 'text'
        ? { ...s, idx }
        : {
            ...s,
            idx,
            options: ctx.resolveOptions(s.options, node),
            label: s.placeholder || SEGMENT_LABELS[s.options] || '选项',
          })
    },
    // 把注册表里的选项标识解析成实际选项数组
    resolveOptions(kind, node) {
      switch (kind) {
        case 'groups': return ctx.groupOptions()
        case 'scopes': return ctx.scopeOptions()
        case 'students': return ctx.studentOptions.value
        case 'relation': return ctx.relationOptions()
        case 'swapTypes': return ctx.swapTypeOptions(node.unit)
        case 'lockModes': return ctx.lockModeOptions()
        case 'genders': return ctx.genderOptions()
        case 'innerOrder': return ctx.innerOrderOptions()
        default: return []
      }
    },
    // 读取/写入节点上的字段（支持 'pair.a' 这类嵌套路径）
    getField(node, path) {
      return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), node)
    },
    setField(node, path, value) {
      const ks = path.split('.')
      let o = node
      for (let i = 0; i < ks.length - 1; i++) {
        if (o[ks[i]] == null) o[ks[i]] = {}
        o = o[ks[i]]
      }
      o[ks[ks.length - 1]] = value
    },

    // ==================== 选项列表（范围 / 单位 / 关系 / 方式等） ====================
    // 范围与单位同源：原分组选项 + 同学 / 同桌
    groupOptions() {
      // 混排里「2 列」可能是一张双人桌，也可能是两张单人桌；四/六位块宽固定 2 列，
      // 会把同桌切到两个块里（方案 11.4）。纯 single/double 与「混合桌初始全双桌」
      // 不置灰，行为完全不变；只有 1 人桌与 2 人桌并存才禁用。
      const off = !!ctx.nonUniformDesk.value
      const hint = off ? '（混排暂不支持）' : ''
      return [
        { value: 'student', label: '同学' },
        { value: 'deskmate', label: '同桌' },
        { value: 'column', label: '一列' },
        { value: 'whole', label: '一大组' },
        { value: 'four', label: '相邻四位' + hint, disabled: off },
        { value: 'six', label: '相邻六位' + hint, disabled: off }
      ]
    },
    // 作用范围（「在 X 内」）：与操作单元同源，但「同学」在这里是死路（一人一格不构成范围），
    // 且 whole（整张表一块）标签「一大组」易被误解为走廊隔出的一个大组 —— 实际就是全班。
    // 故作用范围里去掉「同学」，把 whole 标成「全班」，并按范围从小到大排、全班（最大）放最末；
    // 操作单元 groupOptions() 保持原样不变。
    scopeOptions() {
      const byValue = new Map(ctx.groupOptions().map(o => [o.value, o]))
      return ['deskmate', 'four', 'six', 'column', 'whole']
        .map(v => byValue.get(v))
        .filter(Boolean)
        .map(o => o.value === 'whole' ? { ...o, label: '全班' } : o)
    },
    // 分组方式（仅相邻六位支持 Z字形 / 上下交换形）
    swapTypeOptions(unit) {
      if (unit === 'six') {
        return [
          { value: 'z', label: 'Z字形' },
          { value: 'updown', label: '上下交换形' },
          { value: 'random', label: '随机性分组' }
        ]
      }
      return [{ value: 'random', label: '随机性分组' }]
    },
    // 特殊关系类型
    relationOptions() {
      return [
        { value: 'deskmate', label: '作为同桌' },
        { value: 'not-deskmate', label: '不作为同桌' },
        { value: 'nearby', label: '坐在附近' },
        { value: 'not-nearby', label: '不坐在附近' }
      ]
    },
    // 同桌内部坐序
    lockModeOptions() {
      return [
        { value: 'swap', label: '交换位置' },
        { value: 'no-swap', label: '不交换位置' },
        { value: 'none', label: '不变' }
      ]
    },
    // 性别
    genderOptions() {
      return [
        { value: 'same', label: '相同性别' },
        { value: 'mixed', label: '不同性别' }
      ]
    },
    // 位置公平：是否允许在「组不动」的前提下再调整组内排序
    innerOrderOptions() {
      return [
        { value: 'no', label: '不可以' },
        { value: 'yes', label: '可以' }
      ]
    },

    // 开始排表 / 换一换
    startArrange() {
      // 首次排表且「全部同学」数据源下座位表里有新同学时，才弹窗确认是否参与。
      // table 模式的语义是「只重排表里已有的人」，表内自由文本名字本就该保留（A5-01）。
      if (!ctx.arranged.value && ctx.allowNew.value && ctx.strangers.value.length > 0) { ctx.showNewPrompt.value = true; return }
      // 首次排表座位不够：先把「会有几人没座位」说清楚，确认后才排（与值日/分组同款）
      if (!ctx.arranged.value && ctx.seatShortage && ctx.seatShortage.value > 0) {
        ctx.seatShortageVisible.value = true
        return
      }
      ctx.generatePreview()
      ctx.arranged.value = true
    },
    onParticipate() {
      ctx.showNewPrompt.value = false
      ctx.excludeNew.value = false
      // 新同学确认后也要过容量告知
      if (ctx.seatShortage && ctx.seatShortage.value > 0) { ctx.seatShortageVisible.value = true; return }
      ctx.generatePreview()
      ctx.arranged.value = true
    },
    onNot() {
      ctx.showNewPrompt.value = false
      ctx.excludeNew.value = true
      if (ctx.seatShortage && ctx.seatShortage.value > 0) { ctx.seatShortageVisible.value = true; return }
      ctx.generatePreview()
      ctx.arranged.value = true
    },
    // 缺座告知点「确认继续」：才真正排表（算法只排坐得下的人，多的不进座位表）
    confirmSeatShortage() {
      ctx.seatShortageVisible.value = false
      ctx.generatePreview()
      ctx.arranged.value = true
    },
    // 条件变更后重置为"开始排表"（预览回到未改动的座位表）
    resetArranged() {
      ctx.arranged.value = false
      ctx.previewSeats.value = ctx.buildInitialSeats()
      ctx.previewVersion.value++
    },
    // 将当前座位表（id/字符串网格）映射为预览用的学生对象网格
    buildInitialSeats() {
      const grid = []
      const src = ctx.baseSeats.value
      let pseudoId = -1
      const pseudoCache = {}
      // id → 学生：逐格 find 是 O(R·C·N)，先建索引（P3-02）
      const byId = new Map(ctx.students.value.map(s => [s.id, s]))
      for (let r = 0; r < ctx.rows.value; r++) {
        const row = []
        for (let c = 0; c < ctx.cols.value; c++) {
          const val = src?.[r]?.[c]
          let student = null
          if (typeof val === 'number') student = byId.get(val) || null
          else if (typeof val === 'string' && val.trim()) {
            const n = val.trim()
            if (!pseudoCache[n]) pseudoCache[n] = { id: pseudoId--, 姓名: n }
            student = pseudoCache[n]
          } else if (val && typeof val === 'object') student = val
          row.push(student)
        }
        grid.push(row)
      }
      return grid
    },
    // 从原座位表提取已达成的同桌对：同一行相邻两列（第0、1、2、3…）的学生两两为一对
    // 返回 { pairs: [[学生,学生],...], singles: [学生,...], orphans: [学生,...] }
    extractOriginalPairs() {
      const pairs = []
      const singles = []
      // 入座值有三种形状：数字 id / 字符串姓名 / 对象。过去只解析数字，
      // 字符串与对象格既不进 pairs 也不进 singles，锁同桌时这些人的原同桌关系被丢掉（F03-06）。
      // 这里与 initGrid 同口径：字符串按同名复用临时学生，对象取 val（有真实 id 则回名册找）。
      const pseudoCache = new Map()
      let pseudoId = -1
      const byId = new Map(ctx.students.value.map(s => [s.id, s]))
      const ensurePseudo = (n) => {
        if (!pseudoCache.has(n)) pseudoCache.set(n, { id: pseudoId--, 姓名: n })
        return pseudoCache.get(n)
      }
      const toStudent = (v) => {
        if (typeof v === 'number') return byId.get(v) || null
        if (typeof v === 'string') {
          const n = v.trim()
          return n ? ensurePseudo(n) : null
        }
        if (v && typeof v === 'object') {
          const hit = v.id != null ? byId.get(v.id) : null
          return hit || v
        }
        return null
      }
      // 临时学生没有稳定 id（每次调用重新编号），统一用姓名做身份键
      const keyOf = (s) => (s && typeof s.id === 'number' && s.id > 0 ? `id:${s.id}` : `name:${(s && s.姓名) || ''}`)
      const used = new Set()
      const src = ctx.baseSeats.value
      for (let r = 0; r < ctx.rows.value; r++) {
        const row = src?.[r] || []
        let c = 0
        while (c < ctx.cols.value) {
          // 纯单座保留老的「每 2 列一对」；其余按桌号分组，单人桌就是一个人。
          const paired = ctx.mode.value === 'single' ? true : ctx.isDeskmateCols(c, c + 1)
          const a = row[c]
          const b = paired ? row[c + 1] : undefined
          const sa = toStudent(a)
          const sb = toStudent(b)
          if (sa && sb) {
            pairs.push([sa, sb])
            used.add(keyOf(sa))
            used.add(keyOf(sb))
          } else if (sa) {
            singles.push(sa)
            used.add(keyOf(sa))
          } else if (sb) {
            singles.push(sb)
            used.add(keyOf(sb))
          }
          c += paired ? 2 : 1
        }
      }
      const orphans = ctx.students.value.filter(s => !used.has(`id:${s.id}`))
      return { pairs, singles, orphans, keyOf }
    },

    // 构建 GridView 预览用的显示行
    // 预览是**网格**视角（走廊是真实列 / 行走廊是真实行），数据来自 dense 的预览网格：
    // 用 gridToDense 把网格列换算成 dense 列下标，走廊列取不到值。
    // 表格几何不再由本模块自己按公式插列 —— 直接用座位页那套 buildSeatLikeRows。
    buildPreviewRows(seats) {
      const toDense = ctx.gridToDense.value
      const rows = buildSeatLikeRows(ctx.rows.value, ctx.gridCols.value, ctx.gridTypes.value, (r, c) => {
        const k = toDense[c]
        const student = k >= 0 ? seats[r]?.[k] : null
        return { course: student?.姓名 || '', extra: { _studentId: student?.id ?? null } }
      })
      // 预览整表只读：buildSeatLikeRows 是给座位页（可编辑）用的，普通行默认可编辑；
      // 弹窗里点格子不能改数据（改了也不进 buildSeatsOut，只会让预览和结果对不上）。
      for (const row of rows) if (!row._isPodium) row._isReadonly = true
      return rows
    },

    // 预览学生对象网格 → 座位表数据：元素为班级学生 id、新同学名字(字符串)或 null。
    // 输出是**网格矩阵**（与库里的 seats 同构）：走廊列 / 空位格恒 null，
    // 由 fromDenseSeats 按座位列序号填回，几何由 types 单独表达。
    buildSeatsOut() {
      const dense = ctx.previewSeats.value.map(row => row.map(s => {
        if (!s) return null
        // 真实 id(>=0)的班级学生存 id；新同学(伪对象，负 id 或无 id 对象)存原名
        return (s.id != null && s.id >= 0) ? s.id : (s.姓名 || null)
      }))
      return fromDenseSeats(dense, ctx.rows.value, ctx.gridCols.value, ctx.gridTypes.value)
    },

    // 把草稿里的条件还原成界面条件：重新分配 uid、补默认字段、忽略已不存在的条件类型
    restoreConditions(list) {
      const arr = (list || []).filter(c => c && CONDITION_REGISTRY[c.key])
      // 草稿里没有可用条件时保留当前条件列表，避免恢复后条件区变成空的
      if (arr.length === 0) return
      ctx.conditions.value = arr.map(c => {
        const reg = CONDITION_REGISTRY[c.key]
        // 深拷贝：避免多条条件共享 defaults 里的同一对象（如特殊关系的学生对）
        const merged = JSON.parse(JSON.stringify({ ...reg.defaults(), ...c }))
        merged.uid = ctx.nextUid.value++
        merged.label = reg.label
        // 旧草稿的作用范围可能存过 'student'（当时「同学」与「一大组」都在 scope 下拉）。
        // 现作用范围已去掉「同学」、whole 改标「全班」，把它归一为 whole 避免下拉显示空白。
        if (merged.scope === 'student') merged.scope = 'whole'
        return merged
      })
    },

    // 保存草稿：存当前预览结果 + 本次排表条件（uid/label 属界面字段，不入库）
    async saveDraft() {
      if (!ctx.arranged.value || ctx.savingDraft.value) return
      ctx.savingDraft.value = true
      try {
        const { saveDraft } = useSeatDraft(ctx.target.value)
        await saveDraft({
          seats: ctx.buildSeatsOut(),
          conditions: ctx.conditions.value.map(c => {
            const copy = { ...c }
            delete copy.uid
            delete copy.label
            return copy
          }),
          rows: ctx.rows.value,
          // 草稿与座位表同口径：网格列数 + types，恢复时才认得出走廊画在哪
          cols: ctx.gridCols.value,
          mode: ctx.mode.value,
          types: ctx.gridTypes.value
        })
        // 刚保存的这份就是当前预览结果：后续「确定」需先确认会清空草稿
        ctx.draftInUse.value = true
        useNotification().success('草稿已保存')
      } catch (err) {
        const msg = err?.response?.data?.error || '草稿保存失败'
        useNotification().error(msg)
      } finally {
        ctx.savingDraft.value = false
      }
    },

    cancel() { ctx.emit('cancel') },

    // 「确定」：首次排表时已弹过缺座告知，这里不再因缺座拦保存（算法只排坐得下的人）。
    // 本次结果来自草稿时先弹确认框（正式应用会清空草稿），确认后才真正应用
    confirm() {
      if (ctx.draftInUse.value) {
        ctx.draftConfirmVisible.value = true
        return
      }
      ctx.emitConfirm()
    },

    // 确认框点「确认」：清掉草稿再应用（草稿已被采用，避免下次启动重复提示已恢复草稿）
    applyConfirm() {
      ctx.draftConfirmVisible.value = false
      const { clearDraft } = useSeatDraft(ctx.target.value)
      clearDraft()
      ctx.draftInUse.value = false
      ctx.draftSeats.value = null
      ctx.emitConfirm()
    },

    emitConfirm() {
      ctx.emit('confirm', { seats: ctx.buildSeatsOut() })
    }
  }
}
