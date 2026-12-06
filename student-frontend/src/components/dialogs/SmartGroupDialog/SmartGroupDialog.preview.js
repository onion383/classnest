// ===== 智能分组：生成预览 + 按钮 =====
// 纯代码搬运自 SmartGroupDialog.vue 的 methods，未改写逻辑；经 ctx 闭包调用（script setup）。
// ctx 契约：{ groups, roster, strangers, arranged, satisfaction 等状态 ref、
//            buildAssignment/showReject/sameResult 等跨模块方法、emit }。
export function useSmartGroupPreview(ctx) {
  return {
    // ==================== 生成预览 ====================
    generatePreview() {
      if (ctx.groups.value.length === 0) { ctx.showReject('当前维度还没有小组，请先添加小组'); return }
      // 宿舍全员未填性别时 roster 会被过滤空，但确认后仍要排（空的组也照常预览），
      // 不能报「班级学生列表为空」——那是名册真的没人时才说的话。
      const dormAllUnknown = ctx.isDormitory && ctx.isDormitory.value
        && ((ctx.genderUnknownNames && ctx.genderUnknownNames.value) || []).length > 0
      if (ctx.roster.value.length === 0 && !dormAllUnknown) { ctx.showReject('班级学生列表为空，无法分组'); return }
      const result = ctx.buildAssignment()
      // 保证"换一换"每次结果与上次预览不同
      let final = result
      let guard = 0
      while (guard < 20 && ctx.lastResult.value && sameResult(final, ctx.lastResult.value)) {
        final = ctx.buildAssignment()
        guard++
      }
      ctx.lastResult.value = final
      ctx.previewGroups.value = toPreview(ctx, final)
      ctx.arranged.value = true
    },
    // 把当前已有的分组数据转成预览格式（尚未排表时作为初始预览）
    // 每组为一个成员姓名对象数组（与 toPreview 结构一致：组长排最前）
    buildGroupsPreview() {
      return (ctx.groups.value || []).map(g =>
        (g.members || [])
          .map(m => String(m.member_name || '').trim())
          .filter(n => n)
          .map(n => ({ 姓名: n }))
      )
    },

    // ==================== 按钮 ====================
    startArrange() {
      // 首次排表且分组表里有新同学时，先弹窗确认是否参与
      // （「现有分组表格」数据源下这些新同学本来就在表里，不用问）
      if (!ctx.arranged.value && ctx.dataSource.value !== 'table' && ctx.strangers.value.length > 0) {
        ctx.showNewPrompt.value = true
        return
      }
      // 宿舍维度：没填性别的人进不了任何一间宿舍，先问是继续（这些人落选）还是去学生表补
      if (!ctx.arranged.value && genderNoticeBeforeArrange(ctx)) return
      // 首次排表时容量不够，先把「会漏掉几个人」说清楚，老师可以先去改设置
      if (!ctx.arranged.value && capacityShortage(ctx) > 0) {
        ctx.capacityNoticeText.value = capacityNoticeMessage(ctx)
        ctx.showCapacityNotice.value = true
        return
      }
      ctx.generatePreview()
    },
    onCapacityNoticeConfirm() {
      ctx.showCapacityNotice.value = false
      ctx.generatePreview()
    },
    // 未指定性别确认：确定 → 照常排（这些人不在 roster 里，自然不会进组）；
    // 转到学生表 → 只发事件由父组件跳页，不排表；取消 → 模板里直接收起提示。
    onGenderNoticeConfirm() {
      ctx.showGenderNotice.value = false
      if (!ctx.arranged.value && capacityShortage(ctx) > 0) {
        ctx.capacityNoticeText.value = capacityNoticeMessage(ctx)
        ctx.showCapacityNotice.value = true
        return
      }
      ctx.generatePreview()
    },
    onGoStudents() {
      ctx.showGenderNotice.value = false
      ctx.emit('go-students')
    },
    onParticipate() {
      ctx.showNewPrompt.value = false
      ctx.includeNew.value = true
      if (genderNoticeBeforeArrange(ctx)) return
      // 新同学参与后名单变大，仍要先过容量提示
      if (!ctx.arranged.value && capacityShortage(ctx) > 0) {
        ctx.capacityNoticeText.value = capacityNoticeMessage(ctx)
        ctx.showCapacityNotice.value = true
        return
      }
      ctx.generatePreview()
    },
    onNot() {
      ctx.showNewPrompt.value = false
      ctx.includeNew.value = false
      if (genderNoticeBeforeArrange(ctx)) return
      if (!ctx.arranged.value && capacityShortage(ctx) > 0) {
        ctx.capacityNoticeText.value = capacityNoticeMessage(ctx)
        ctx.showCapacityNotice.value = true
        return
      }
      ctx.generatePreview()
    },
    cancel() { ctx.emit('cancel') },
    confirm() {
      if (!ctx.arranged.value) return ctx.showReject('请先点击「开始排表」生成分组结果')
      const result = ctx.lastResult.value
      if (!result) return ctx.showReject('尚未生成分组结果')
      // 生成时已按每组上限截断，落选的人根本不在结果里；保存只写合规的组。
      // 容量不足在预览里告知，不拦截保存，也不带任何放行凭证。
      ctx.emit('confirm', { groups: outputGroups(ctx, result), studentIds: outputStudentIds(ctx, result) })
    },
  }
}

// —— 以下为纯逻辑辅助 ——
// 宿舍专属：名单里有性别未填/其他的人时先弹确认，返回 true 表示拦下了这次排表。
export function genderNoticeBeforeArrange(ctx) {
  if (!ctx.isDormitory || !ctx.isDormitory.value) return false
  const names = (ctx.genderUnknownNames && ctx.genderUnknownNames.value) || []
  if (!names.length) return false
  ctx.genderNoticeText.value = `以下学生未指定性别，导致无法进入分组：\n${names.join('、')}\n是否继续？`
  ctx.showGenderNotice.value = true
  return true
}
// 容量缺口与提示文案。口径与 pipeline 的截断完全一致：组数 × 每组上限，
// 没设上限就不是「规格」，不提示（那时不会有人被丢掉）。
export function capacityShortage(ctx) {
  const per = Number(ctx.perGroupLimit?.value) || 0
  if (!per) return 0
  const seats = ctx.groups.value.length * per
  return Math.max(0, ctx.roster.value.length - seats)
}
export function capacityNoticeMessage(ctx) {
  const per = Number(ctx.perGroupLimit?.value) || 0
  const groups = ctx.groups.value.length
  const total = ctx.roster.value.length
  const seats = groups * per
  return `学生人数超过分组位置数量，将有 ${total - seats} 人不会进入分组表。可以取消后到「设置」增加组数或每组人数。`
}
function sameResult(a, b) {
  const sig = (members) => members.map(g => [...g].sort((x, y) => x - y).join(',')).join('|')
  return sig(a.members) === sig(b.members)
}
// 转成预览：每组的【组长排最前】的学生对象数组
function toPreview(ctx, result) {
  const { members, leaders } = result
  return members.map((set, g) => {
    const arr = [...set].map(si => ({ si, obj: ctx.roster.value[si] }))
    const li = leaders[g]
    if (li != null) {
      const idx = arr.findIndex(x => x.si === li)
      if (idx > 0) arr.unshift(arr.splice(idx, 1)[0])
    }
    return arr.map(x => x.obj)
  })
}
// 最终输出：Array(G)，每组为排好序（组长在前）的学生姓名数组
function outputGroups(ctx, result) {
  const { members, leaders } = result
  return members.map((set, g) => {
    const arr = [...set].map(si => ({ si, name: ctx.roster.value[si].姓名 }))
    const li = leaders[g]
    if (li != null) {
      const idx = arr.findIndex(x => x.si === li)
      if (idx > 0) { arr.unshift(arr.splice(idx, 1)[0]) }
    }
    return arr.map(x => x.name)
  })
}

// 同一次分组结果的 id 矩阵：key = `${组号}:${组内位置}`，与 groups 的下标一一对应。
// 智能分组本来就按名册学生对象（带 id）排，emit 时只丢姓名会退化成后端按姓名认人——
// 同名两人就会被并成一个人。带上 id 后由写回路径直接落权威字段。
function outputStudentIds(ctx, result) {
  const { members, leaders } = result
  const out = {}
  members.forEach((set, g) => {
    const arr = [...set].map(si => ({ si, id: ctx.roster.value[si]?.id }))
    const li = leaders[g]
    if (li != null) {
      const idx = arr.findIndex(x => x.si === li)
      if (idx > 0) { arr.unshift(arr.splice(idx, 1)[0]) }
    }
    arr.forEach((x, i) => {
      if (x.id != null && x.id !== '') out[`${g}:${i}`] = Number(x.id)
    })
  })
  return out
}
