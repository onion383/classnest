import { reportError } from '../../utils/reportError.js'
import axios from 'axios'
import { batchFlip } from '../../api/undo.js'
import { useNotification } from '../useNotification.js'
import { useThemeStore } from '../../stores/theme.js'
import { ASK_OTHER_KEY, AI_PERMISSION_FULL } from './aiConstants.js'
import { apiFetch } from '../../utils/apiUrl.js'
import { normalizeAsk } from './aiMessages.js'
import { needsManualConfirm, proposalScale, bulkConfirmNote } from './aiProposalScale.js'
import { encodeStreamRequest, decodeStreamEvent, resetSession, safe, SECURE_UNAVAILABLE } from '../secureChannel.js'
import { classScopeKey } from '../../utils/classScope.js'
import { nextTick } from 'vue'

// 流式思维链在时间轴里的临时步骤 id：本轮思考结束前用它占位，后端下发完整
// reason 步骤时就地替换（位置不动、不新增），随后换回后端真实 id。
const LIVE_REASON_ID = '_live_reason'

// 消息上是否挂着导出规格：导出算「有内容」，不能把只导出了文件的一轮判成空回复。
function hasExportSpec(m) {
  return !!((m && m.exportFiles && m.exportFiles.length) || (m && m.exportImages && m.exportImages.length))
}

// 过程块（思考链）的自动展开：只在「正文还没开始输出」且「用户没手动收起过」时生效。//
// ★ 为什么不能无条件置 true：后端每轮是先流完正文、再补发这一轮的「思考」步骤
//   （ai.conversations.js 里 step 在 delta 之后）。无条件展开就等于「回答写完了，
//   把刚收起的思考链又弹开」，紧接着 done 再收起 —— 回复末尾总会闪一次「展开又关闭」。
//   同理，收尾的 commit_process / 子助手轨迹也不该把已收起的块重新弹开。
function autoOpenProcess(m) {
  if (!m || m._procUserClosed || m._answerStarted) return
  m.processOpen = true
}

// 网络层的失败要翻成人话：浏览器只会给 "Failed to fetch" / "NetworkError"，
// 后端没起来、连接被掐、代理不通在用户眼里都是同一句话。这类失败重试往往有效，
// 所以只换文案、不屏蔽重试（与余额不足/密钥失效相反）。
export function describeStreamError(err) {
  const raw = String((err && err.message) || '')
  if (/failed to fetch|networkerror|load failed|net::err|connection (closed|reset)/i.test(raw)) {
    return { code: 'network_error', message: '连接本地 AI 转发服务失败，请重启软件或到性能面板重启后端后重试。' }
  }
  if (/aborted|timeout|timed? ?out|超时/i.test(raw)) {
    return { code: 'network_error', message: '等待本地 AI 转发服务响应超时，请重启软件或到性能面板重启后端后重试。' }
  }
  return { code: '', message: raw || '请求失败' }
}

// 连接阶段的重试次数。为什么只重试「连接」：这时候还没拿到流，重发不会产生重复内容；
// 一旦开始吐字再重试，用户就会看到同一段话出现两遍。
export const CONNECT_TOTAL = 3

function abortedError() {
  const e = new Error('已取消')
  e.name = 'AbortError'
  return e
}

// 退避等待，但随时可以被打断（用户点「中断」不该再等完这一跳）
function retryDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortedError())
    const onAbort = () => { clearTimeout(id); reject(abortedError()) }
    const id = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
  })
}

// 发请求直到拿到流：网络失败（fetch 抛错）与 5xx（后端刚起/正在重启）都值得再试，
// 4xx 是配置/参数问题，重试没用。onAttempt 把「第几次」报出去，界面才能显示 1/3 这种进度。
export async function connectWithRetry(doSend, { total = CONNECT_TOTAL, signal, onAttempt, delay = retryDelay } = {}) {
  let resp = null
  for (let attempt = 1; attempt <= total; attempt++) {
    if (onAttempt) onAttempt(attempt)
    try {
      resp = await doSend()
    } catch (e) {
      if (e && e.name === 'AbortError') throw e
      // 安全通道建不起来（已拦下、不会以明文发出）：重发只会再撞同一堵墙
      if (e && e.code === SECURE_UNAVAILABLE && e.retryable === false) throw e
      if (attempt >= total) throw e
      await delay(500 * attempt, signal)
      continue
    }
    if (resp && resp.ok && resp.body) return resp
    if (!resp || resp.status < 500 || attempt >= total) return resp
    await delay(500 * attempt, signal)
  }
  return resp
}

// 批量回退/重做后，把被跳过的记录整理成弹窗数据。空则不打扰（保持提示条即可）。
// skipped 既可能是后端的 {label, reason}，也可能是本地的「此类改动不支持撤销」字符串。
function collectRollbackResult(ctx, action, flipped, skipped) {
  const list = (skipped || []).map((s) => (typeof s === 'string'
    ? { label: s, reason: '这类改动无法自动还原' }
    : { label: s.label || '（未命名改动）', reason: s.reason || '无法还原' }))
  if (!list.length) return
  ctx.rollbackResult.value = { action, undone: (flipped || []).length, skipped: list }
}

// send / _streamReply / interrupt / retry / rollback / ask 相关的方法组（原 Options API mixin，现为 ctx 闭包 composable）。
// ctx 契约：状态 ref 用 .value 访问，跨模块方法经 ctx 运行时解析。
export function useAiChat(ctx) {
  return {
    // 点选项：多选=勾选/取消，单选=选中（再点一下取消）；选中「其他」只展开输入框，等填写后再继续
    pickAsk(qi, option) {
      const a = ctx.pendingAsk.value
      const q = a && a.questions[qi]
      if (!q) return
      if (q.multiple) {
        const arr = Array.isArray(q.picked) ? q.picked.slice() : []
        const i = arr.indexOf(option)
        if (i >= 0) arr.splice(i, 1)
        else arr.push(option)
        q.picked = arr
        return // 多选需显式点「下一页 / 完成」才继续
      }
      q.picked = q.picked === option ? undefined : option
      q.skipped = false // 重新选择后取消「跳过」标记
      // 选中「其他」需先填写补充内容；取消选中时不自动继续
      if (option === ASK_OTHER_KEY || q.picked === undefined) return
      // 单选：即点即走（分页前进 / 单题直接提交）
      if (a.questions.length > 1 && ctx.askPage.value < a.questions.length - 1) ctx.askPage.value += 1
      else ctx.submitAsk()
    },
    // 跳过当前「单选未作答」的题：标记 skipped（避免阻塞后续提交），分页前进，末题/单题直接提交
    skipAsk() {
      const a = ctx.pendingAsk.value
      if (!a) return
      const q = ctx.askCurrent.value || a.questions[0]
      if (q) q.skipped = true
      if (a.questions.length > 1 && ctx.askPage.value < a.questions.length - 1) ctx.askPage.value += 1
      else ctx.submitAsk()
    },
    // 「其他」补充内容输入（单选 / 多选通用），随答案一并回传
    setAskOther(qi, text) {
      const a = ctx.pendingAsk.value
      const q = a && a.questions[qi]
      if (q) q.other = String(text || '').slice(0, 200)
    },
    // 单题作答是否已有效：无选项题（自由作答）/ 已跳过 视为可过；多选需至少勾 1 项；选中「其他」必须已填写
    isAskQuestionReady(q) {
      if (!q || !q.options.length) return true
      if (q.skipped) return true
      const arr = Array.isArray(q.picked) ? q.picked : (q.picked ? [q.picked] : [])
      if (!arr.length) return false
      if (arr.includes(ASK_OTHER_KEY) && !String(q.other || '').trim()) return false
      return true
    },
    // 单题答案文本（多选用「、」连接；「其他」拼上补充内容；跳过的单选记为「跳过」）
    askAnswerText(q) {
      const one = (v) => (v === ASK_OTHER_KEY
        ? (String(q.other || '').trim() ? `其他：${String(q.other).trim()}` : '其他')
        : v)
      const arr = Array.isArray(q.picked) ? q.picked : (q.picked ? [q.picked] : [])
      if (!arr.length) return q && q.skipped ? '跳过' : '（未选择）'
      return arr.map(one).join('、')
    },
    // 多问题分页：翻到下一题
    askNext() {
      const a = ctx.pendingAsk.value
      const n = a && Array.isArray(a.questions) ? a.questions.length : 0
      if (ctx.askPage.value < n - 1) ctx.askPage.value += 1
    },
    // 汇总所有答案发送（单题只发答案本身；多题按「序号. 问题：答案」汇总）
    submitAsk() {
      const m = ctx._lastAssistant()
      if (!m || !m.ask || m.ask.answered || !ctx.askCanSubmit.value) return
      const qs = m.ask.questions || []
      m.ask.answered = true
      const text = qs.length > 1
        ? qs.map((x, i) => `${i + 1}. ${x.question}：${ctx.askAnswerText(x)}`).join('\n')
        : ctx.askAnswerText(qs[0])
      // 回答写入原助手消息的思维链，不再新增用户输入气泡
      ctx._sendFeedback(text, `用户回答：${text}`, m)
    },
    // 取消提问：标记已取消，并把「暂不回答」接着发起下一轮（写入思维链），避免对话停在原地
    dismissAsk() {
      const m = ctx._lastAssistant()
      if (!m || !m.ask || m.ask.answered || m.ask.dismissed || ctx.busy.value) return
      m.ask.dismissed = true
      ctx._sendFeedback('我暂不回答这个问题，请不要重复提问，按你的判断继续。', '用户暂不回答，继续处理', m)
    },
    // 复制这条回复的正文到剪贴板
    async copyMessage(m) {
      const text = m && m.content ? m.content : ''
      if (!text) return
      const { success: notify, error: notifyError } = useNotification()
      try {
        await navigator.clipboard.writeText(text)
        notify('已复制回复')
      } catch (_) {
        notifyError('复制失败')
      }
    },
    // 重试：丢弃这条回复（及其后并入它的隐藏反馈），用其上一条提问重新生成（同步删除落库旧消息，避免刷新后重复）
    async retryMessage(i) {
      if (!ctx.isRetryable(i)) return
      const dropped = ctx.messages.value.slice(i)
      const ids = dropped.map((m) => m._id).filter((v) => v != null)
      if (ctx.conversationId.value && ids.length) {
        try { await axios.post(`/api/ai/conversations/${ctx.conversationId.value}/messages/delete`, { ids }) } catch (_) { /* best-effort: 删除失败不阻塞重试 */ }
      } else if (ctx.conversationId.value) {
        try { await axios.delete(`/api/ai/conversations/${ctx.conversationId.value}/messages/last-assistant`) } catch (_) { /* best-effort: 删除失败不阻塞重试 */ }
      }
      ctx.messages.value.splice(i)
      ctx.messages.value.push({ role: 'assistant', loading: true, content: '', _live: true, steps: [], processOpen: true, isError: false })
      await ctx._streamReply()
    },
    // 点某条回复的「回退」：记下以哪条为界，弹确认框
    askRollback(i) {
      if (i == null || !ctx.isRollbackable(i)) return
      ctx.rollbackTarget.value = i
      ctx.rollbackConfirmShow.value = true
    },
    // 确认框点「确定」：关闭弹窗，以记下的索引执行回退
    onRollbackConfirm() {
      ctx.rollbackConfirmShow.value = false
      const i = ctx.rollbackTarget.value
      ctx.rollbackTarget.value = -1
      if (i >= 0) ctx.rollbackFrom(i)
    },
    // 以第 i 条助手消息为界：这条及其后的消息 + 这些消息里 AI 已执行的数据改动一起失效。
    // 先存完整快照，供「撤销回退 / 重做回退」在两种状态间来回切（undoRollback / redoRollback）。
    async rollbackFrom(i) {
      if (ctx.busy.value || !ctx.isRollbackable(i)) return
      // 回退要 await 批量撤销 / 删消息 / 落库，期间必须占住 busy：
      // 否则用户能再发消息或再点回退，两轮并发操作同一批 undoIds → 重复撤回/乱序。
      // 与 send 一样用 finally 统一释放，异常路径也不留死 busy（#40）。
      ctx.busy.value = true
      const { success: notify } = useNotification()
      const list = ctx.messages.value
      // 起点往前找最近一条真实用户提问，连它一起删（否则会留下没有回复的孤立提问）
      let start = i - 1
      while (start >= 0 && !(list[start].role === 'user' && !ctx._isAutoMessage(list[start]))) start--
      if (start < 0) start = i
      const turn = list.slice(start)
      if (!turn.length) return
      // 快照必须在改动内存对象之前深拷贝：撤销时会把 proposal.undoIds 划掉、reverted 置 true，
      // 直接引用会让「复原」后的提案状态错乱（已撤回 / 撤不回来）。
      const snap = {
        conversationId: ctx.conversationId.value,
        start,
        messages: turn.map((m) => JSON.parse(JSON.stringify({
          role: m.role, content: m.content || '', _id: m._id, _auto: !!m._auto,
          images: m.images || [], attachments: m.attachments || [],
          steps: m.steps || [], reasoning: m.reasoning || '',
          processMs: m.processMs || 0, tokens: m.tokens || 0,
          promptTokens: m.promptTokens || 0, completionTokens: m.completionTokens || 0,
          proposal: m.proposal || null, ask: m.ask || null,
          isError: !!m.isError, interrupted: !!m.interrupted,
        }))),
        // 自动反馈消息落库靠 process.auto，不是 buildProc 的过程块结构
        proc: turn.map((m) => (m._auto ? { auto: true, text: m.content || '' } : ctx._buildProc(m))),
        undoIds: [], frontUndos: [], skipped: [],
        firstQuestion: (turn.find((m) => m.role === 'user' && !ctx._isAutoMessage(m)) || {}).content || '',
      }
      try {
        // 1) 还原这段里所有已执行且未撤回的数据改动。
        // 跨消息跨提案收集全部 undo id，**一次**批量提交：后端在一个 SAVEPOINT 里整批撤销，
        // 已撤销/失效的自动跳过。逐条 undoById 的做法会撞上一条「已无可撤销」400 就中断，
        // 留下「前面撤了、后面没撤、消息也没删」的半截状态 —— 正是批量工具回退「炸表」的根因。
        const allUndoIds = []
        const localSkipped = []
        for (const m of turn) {
          const p = m.proposal
          if (!p || !p.executed || p.reverted) continue
          if (p.kind === 'front' && p.frontUndo) {
            ctx._setFrontSetting(useThemeStore(), p.frontUndo.key, p.frontUndo.before)
            snap.frontUndos.push({ ...p.frontUndo })
            p.reverted = true
          } else if (p.undoIds && p.undoIds.length) {
            allUndoIds.push(...p.undoIds)
          } else if (p.kind === 'snapshot_restore' || p.kind === 'skill') {
            // 这两类不登记撤销记录，本来就撤不回来，明确记下来给用户看
            localSkipped.push(p.label || p.kind)
          }
        }
        let batchSkipped = []
        if (allUndoIds.length) {
          const { data } = await batchFlip(allUndoIds, 'undo')
          if (!data || !data.ok) throw new Error((data && data.error) || '还原失败')
          // 只对真正翻转成功的 id 做后悔药：跳过的（已撤/失效）不能重做，否则会二次应用。
          snap.undoIds = (data.flipped || []).map((f) => f.id)
          batchSkipped = data.skipped || []
          // 提案上划掉已撤销的 id，整段失败时不会二次撤回（审查 v4 · B10-07）
          const done = new Set(snap.undoIds)
          for (const m of turn) {
            const p = m.proposal
            if (p && p.undoIds) p.undoIds = p.undoIds.filter((x) => !done.has(x))
          }
        }
        snap.skipped = [...batchSkipped.map((s) => s.label || s.reason), ...localSkipped]
        collectRollbackResult(ctx, '回退', snap.undoIds, [...batchSkipped, ...localSkipped])
        // 2) 按落库 id 精确删除这段消息，再清出内存
        const ids = turn.map((m) => m._id).filter((v) => v != null)
        if (ctx.conversationId.value && ids.length) {
          try { await axios.post(`/api/ai/conversations/${ctx.conversationId.value}/messages/delete`, { ids }) } catch (_) { /* best-effort: 删除失败不阻塞回退 */ }
        }
        list.splice(start)
        // 3) 把这段的第一条提问放回输入框，供改改再发
        ctx.input.value = snap.firstQuestion
        ctx.rollbackSnapshot.value = snap
        ctx.rollbackUndone.value = false
        nextTick(() => {
          ctx.scrollBottom()
          if (ctx.composer.value) ctx.composer.value.focusInput()
        })
        notify(`已回退 ${snap.messages.length} 条消息与 ${snap.undoIds.length + snap.frontUndos.length} 处数据改动`)
        await ctx.loadConversationList()
      } catch (err) {
        reportError(err, { action: '回退' })
      } finally {
        ctx.busy.value = false
      }
    },
    // 后悔药是否还能用：会话一致、且消息条数仍是那次回退后的期望值
    // （回退后或撤销回退后用户又发了新消息，插回去会打乱顺序，直接让记录失效）
    _rollbackUsable(expected) {
      const snap = ctx.rollbackSnapshot.value
      return !!snap && !ctx.busy.value
        && snap.conversationId === ctx.conversationId.value
        && ctx.messages.value.length === expected
    },
    // 撤销回退：数据改回去、被删的消息原样落回来，之后仍可「重做回退」
    async undoRollback() {
      const snap = ctx.rollbackSnapshot.value
      if (!snap || ctx.rollbackUndone.value) return
      if (!ctx._rollbackUsable(snap.start)) { ctx.dismissRollback(); useNotification().error('回退后已产生新消息，无法再撤销'); return }
      try {
        ctx.busy.value = true
        // 1) 数据重做：一次批量 redo（后端正序 flip 0→1，内部同 SAVEPOINT）；前端设置应用 after
        let redoSkipped = []
        if (snap.undoIds.length) {
          const { data } = await batchFlip(snap.undoIds, 'redo')
          if (!data || !data.ok) throw new Error((data && data.error) || '重做失败')
          redoSkipped = data.skipped || []
          // 只保留实际重做成功的 id，下一次「重做回退」才能精确撤销
          snap.undoIds = (data.flipped || []).map((f) => f.id)
          collectRollbackResult(ctx, '撤销回退', snap.undoIds, redoSkipped)
        }
        for (const f of snap.frontUndos) ctx._setFrontSetting(useThemeStore(), f.key, f.after)
        // 2) 消息重新落库：id 会变，逐条换掉快照里的 _id，供重做时精确删除
        for (let k = 0; k < snap.messages.length; k++) {
          const row = snap.messages[k]
          row._id = await ctx.persistMessage(row.role, row.content, row.images, snap.proc[k], row.attachments)
        }
        // 3) 还原前端消息对象（丢掉渲染缓存，交给 _computeHtml 重算 markdown）
        const restored = snap.messages.map((row) => ({
          ...JSON.parse(JSON.stringify(row)),
          _live: false, _blocks: null, _liveHtml: '', _liveTail: '',
          processDone: true, processOpen: false, loading: false,
        }))
        ctx.messages.value.splice(snap.start, 0, ...restored)
        for (const m of restored) if (m.role === 'assistant') ctx._computeHtml(m)
        ctx.input.value = ''
        ctx.rollbackUndone.value = true
        useNotification().success('已撤销回退：消息与数据改动已复原')
        await ctx.loadConversationList()
      } catch (err) {
        reportError(err, { action: '撤销回退' })
      } finally {
        ctx.busy.value = false
      }
    },
    // 重做回退：数据再撤销、消息再删掉，输入框重新放回那条提问
    async redoRollback() {
      const snap = ctx.rollbackSnapshot.value
      if (!snap || !ctx.rollbackUndone.value) return
      if (!ctx._rollbackUsable(snap.start + snap.messages.length)) { ctx.dismissRollback(); useNotification().error('撤销回退后已产生新消息，无法再重做'); return }
      try {
        ctx.busy.value = true
        // 1) 数据再撤销：一次批量 undo（后端逆序 flip 1→0）；前端设置写回 before
        let undoSkipped = []
        if (snap.undoIds.length) {
          const { data } = await batchFlip(snap.undoIds, 'undo')
          if (!data || !data.ok) throw new Error((data && data.error) || '还原失败')
          undoSkipped = data.skipped || []
          snap.undoIds = (data.flipped || []).map((f) => f.id)
          collectRollbackResult(ctx, '重做回退', snap.undoIds, undoSkipped)
        }
        for (const f of snap.frontUndos) ctx._setFrontSetting(useThemeStore(), f.key, f.before)
        // 2) 按当前（重新落库后的）id 删除消息并移出内存
        const ids = snap.messages.map((m) => m._id).filter((v) => v != null)
        if (ctx.conversationId.value && ids.length) {
          try { await axios.post(`/api/ai/conversations/${ctx.conversationId.value}/messages/delete`, { ids }) } catch (_) { /* best-effort: 删除失败不阻塞 */ }
        }
        ctx.messages.value.splice(snap.start)
        ctx.input.value = snap.firstQuestion
        ctx.rollbackUndone.value = false
        useNotification().success('已重做回退')
        await ctx.loadConversationList()
      } catch (err) {
        reportError(err, { action: '重做回退' })
      } finally {
        ctx.busy.value = false
      }
    },
    // 关掉提示条：丢弃这次后悔药记录，之后不再能撤销/重做
    dismissRollback() {
      ctx.rollbackSnapshot.value = null
      ctx.rollbackUndone.value = false
    },
    // auto=true 时为「自动反馈」消息（回答提问 / 执行或取消提案）：落库标记 process.auto，界面不渲染气泡
    // target 为「续写目标」助手消息：本轮输出继续追加到它身上（时间轴保持连续，不再拆成多段）
    // feedbackText 为自动反馈正文：自动轮不经过输入框，既不污染用户草稿，也不依赖清空来收尾
    async send(auto, autoText, target, feedbackText) {
      const isAuto = auto === true
      const cont = target && target.role === 'assistant' ? target : null
      const text = isAuto ? String(feedbackText ?? '').trim() : ctx.input.value.trim()
      // 待发送附件（可多个）：图片走多模态，文本类落库成 attachments
      const files = isAuto ? [] : (ctx.attachedFiles.value || [])
      if (!text && !files.length) return
      // AI 回复期间用户又写了一句话：不打断、不丢弃，排进等待队列，
      // 等本次回复（含全权限自动执行提案的续跑）整个结束后自动发送。
      if (ctx.busy.value && !isAuto) {
        ctx.queuedMessages.value.push({
          id: `q${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          text,
          // 附件/图片必须随队列一起存：原实现只存 text，排队期间用户附的文件在
          // sendNextQueued 时被丢掉，等轮到它发送已经没有 file 了（#17）。
          files: files.slice(),
          conversationId: ctx.conversationId.value || 0,
        })
        ctx.input.value = ''
        ctx.attachedFiles.value = []
        return
      }
      // 自动反馈轮（全权限自动执行提案后的续跑）在 busy 未复位时也要能发起，
      // 所以这里不能有统一的 busy 闸门；用户手发已在 busy 时转为排队。
      if (!isAuto) {
        ctx.input.value = ''
        ctx.attachedFiles.value = []
        // 用户主动发消息时贴底一次：页面可能还停在历史上方，新消息与回复落在下面看不见。
        // 复用打开/切换会话同款 stickBottom（开跟随 + 贴底），不改 _stickOn 的翻历史判定，
        // 也不碰流中/流末原有的滚动逻辑 —— 只在发送这一刻触发一次。
        // 自动反馈轮（回答提问 / 执行提案后续跑）不调：那时用户可能在翻历史，强制贴底等于抢滚动。
        ctx.stickBottom()
      }
      try {
        ctx.conversationId.value = await ctx.ensureConversation()
      } catch (_) { /* best-effort: 建会话失败也继续（本轮消息不落库） */ }

      // 构建消息内容和图片列表
      let messageContent = text
      // 本轮附件（{name, text}）：随用户消息落库，之后每一轮都作为完整上下文的一部分
      // 保留，AI 需要时用 read_document 按需读取（内容不直接塞进消息）
      let attachments = []
      // 图片全部交给 vision API（images 一直是数组，请求侧 map 成多个 image_url）；
      // 文本类附件全部落库。两者可以同时存在，不再二选一。
      const imageFiles = files.filter((f) => f && f.isImage && f.dataUrl)
      const docFiles = files.filter((f) => f && !f.isImage && f.textContent)
      const images = imageFiles.map((f) => f.dataUrl)
      if (docFiles.length) {
        // 单个文件时保持原样「文件「x.md」\n正文」，多个时用顿号并列
        messageContent = `文件${docFiles.map((f) => `「${f.name}」`).join('、')}${text ? '\n' + text : ''}`
        attachments = docFiles.map((f) => ({ name: f.name, text: f.textContent }))
      }

      // 自动反馈消息：落库标记（process.auto + 展示用文案），刷新后据此并入原助手消息的思维链
      const proc = isAuto ? { auto: true, text: autoText || text } : undefined
      const uid = await ctx.persistMessage('user', messageContent, images, proc, attachments)
      ctx.messages.value.push({ role: 'user', content: messageContent, images, attachments, _id: uid, _auto: isAuto })

      if (cont) {
        // 续写同一助手消息：不新建气泡，记住续写起点（基础正文/已定步骤），本轮输出追加其后
        cont._live = true
        // 续写复用旧气泡：上一轮若是错误消息，必须清掉标记，否则新回复会被当成错误
        cont.isError = false
        cont.loading = false
        cont.processDone = false
        // 新一轮重新开始：上一轮「正文已开始」与「用户手动收起」的标记都归零，
        // 交给本轮自己的第一个事件（思考 / 工具步骤）决定要不要展开。
        // 这里不直接置 processOpen = true —— 若本轮只有正文、没有思考与工具，
        // 直接展开会在第一个字到达时立刻收起，又变成一次「展开又关闭」的闪动。
        cont._answerStarted = false
        cont._procUserClosed = false
        cont._blocks = null
        cont._liveSrc = null
        cont._liveHtml = ''
        cont._liveTail = ''
        // 基础正文（去掉尾部空白，避免多轮续写累积空行），本轮输出以空行分隔追加其后
        cont._baseContent = (cont.content || '').replace(/\s+$/, '')
        cont.content = cont._baseContent ? cont._baseContent + '\n\n' : ''
        cont._baseSteps = (cont.steps || []).length
        cont.reasoning = ''
        await ctx._streamReply(cont)
      } else {
        ctx.messages.value.push({ role: 'assistant', loading: true, content: '', _live: true, steps: [], processOpen: true, isError: false })
        await ctx._streamReply()
      }
    },
    // 本次回复结束后自动发送队列里的下一条：一次只发一条，
    // 这条的回复结束时再发下下条（由 _streamReply 的 streamDepth 收尾触发）。
    async sendNextQueued() {
      if (ctx.busy.value || !ctx.queuedMessages.value.length) return
      const q = ctx.queuedMessages.value[0]
      ctx.queuedMessages.value.shift()
      // 会话已切换：丢弃不属于当前会话的排队消息，继续找下一条
      if (q.conversationId !== (ctx.conversationId.value || 0)) return ctx.sendNextQueued()
      ctx.input.value = q.text
      // 恢复排队时一起存下的附件/图片（send 从 attachedFiles 读），否则附件丢失
      ctx.attachedFiles.value = q.files || []
      try {
        await ctx.send()
      } catch (e) {
        // 发送失败不要把用户写的话弄丢：放回队首（附件仍在 q.files 里）
        ctx.queuedMessages.value.unshift(q)
        reportError(e, { action: '发送排队消息' })
      }
    },
    // 从等待队列里移除一条（输入框上方的 ✕）
    removeQueued(id) {
      ctx.queuedMessages.value = ctx.queuedMessages.value.filter((q) => q.id !== id)
    },
    // 把排队消息提到队首（输入框上方的 ↑）：
    // · 纯文本 → 立刻送进正在跑的流，下一轮工具调用前并入上下文（AI 想错时当场纠正）；
    // · 带附件 → 只置顶，等整条链结束后按原路径发送（ inject 只传文本，附件会丢）。
    promoteQueued(id) {
      const list = ctx.queuedMessages.value
      const i = list.findIndex((q) => q.id === id)
      if (i < 0) return
      const q = list[i]
      // 原地挪动：数组引用不变（组件正 v-for 着它），附件等字段随对象一起搬走。
      // 已在队首也要往下走 —— ↑ 的语义是「现在就送进去」，不只是排序。
      if (i > 0) { list.splice(i, 1); list.unshift(q) }
      if ((q.files || []).length || !ctx.conversationId.value) return
      ctx.injectQueued(q).catch((e) => reportError(e, { action: '插队纠正' }))
    },
    // 「插队纠正」也是一次**分段**：当前助手消息在这里封口，用户消息接在它后面，
    // 后续输出进新气泡 —— 用户点一次 ↑ 就多一个回合（AI 段 → 用户补充 → AI 段）。
    // 落库顺序与界面一致：先把上一段 AI 写库（拿到 id，后续 update 覆盖最终内容），
    // 再写用户消息。这样刷新后从库里重建的上下文顺序不会颠倒。
    async injectQueued(q) {
      const convId = ctx.conversationId.value
      if (!convId) return
      const { data } = await axios.post('/api/ai/chat/inject', { conversationId: convId, text: q.text })
      // 期间切了会话：这句不能写进新会话里
      if (ctx.conversationId.value !== convId) return
      const msgs = ctx.messages.value
      const at = msgs.findLastIndex((m) => m && m.role === 'assistant' && m._live)
      if (at < 0) return
      const prev = msgs[at]
      if (prev._id == null) {
        prev._id = await ctx.persistMessage('assistant', prev.content || '', undefined, ctx._buildProc(prev))
      }
      const uid = await ctx.persistMessage('user', q.text)
      msgs.splice(at + 1, 0, { role: 'user', content: q.text, _id: uid, _injected: true })
      // 已从「等待发送」队列出去，sendNextQueued 不会再发第二遍
      ctx.queuedMessages.value = ctx.queuedMessages.value.filter((x) => x.id !== q.id)
      // 后端若在本轮工具间隙消费了它，会发 injected 事件把它划掉；
      // 没收到确认的，流末兜底起一轮，保证「发了就有回应」。
      ctx.pendingCorrections.value.push({ id: data && data.id, text: q.text })
    },
    // 兜底：纠正没赶上当前流的工具轮窗口时，起一轮回复。
    // 用户消息已落库并已在 messages 里，这里只补一个助手占位，绝不重复写库。
    async sendFollowUp() {
      if (!ctx.conversationId.value || ctx.busy.value) return
      ctx.stickBottom()
      ctx.messages.value.push({
        role: 'assistant', loading: true, content: '', _live: true, steps: [], processOpen: true, isError: false,
      })
      await ctx._streamReply()
    },
    // 向 /api/ai/chat/stream 发起请求，把回复流式写入目标助手消息（发送 / 重试共用；不传则取最后一条助手）
    async _streamReply(target) {
      ctx.busy.value = true
      // 捕获发起本流的班级代次：切班/新建班级会 bumpClassScope 并销毁本组件，
      // 但流可能还在跑；finally 里若代次已变，绝不能用新 token 把旧班的提案写进新班（#39）。
      const myScope = classScopeKey.value
      // 全权限自动执行提案会在 finally 里嵌套发起续跑，用层数区分「整条任务链结束」
      // 与「中间某一轮结束」：只有最外层归零才能消费等待队列。
      ctx.streamDepth.value++
      // 「中断」按钮通过它停止本次响应：abort 后 fetch 读取会抛 AbortError
      ctx.abortCtrl.value = new AbortController()
      let cont = target && target.role === 'assistant' ? target : null
      let last = cont || ctx.messages.value[ctx.messages.value.length - 1]
      ctx.scrollBottom()
      try {
        // 客户端上下文窗口（F03-13）：只带最近 N 条 / 有限字符。
        // 有 conversationId 时后端会从库重建完整上下文，这份只是回退；
        // 回退路径同样要有界，否则长会话每轮都把整段历史塞进请求体。
        const usable = ctx.messages.value
          // 过滤掉：加载占位、写提案消息（结果已随「已执行/已取消」消息续跑）、正文为空的助手消息（提问轮正文已移入过程块）
          .filter((m) => !m.loading && !m.proposal && !(m.role === 'assistant' && !m.content))
        const kept = []
        let historyChars = 0
        for (let i = usable.length - 1; i >= 0; i--) {
          const m = usable[i]
          const len = typeof m.content === 'string' ? m.content.length : 0
          if (kept.length >= 60 || historyChars + len > 30000) break
          kept.unshift(m)
          historyChars += len
        }
        const history = kept.map((m) => {
          if (m.role === 'user' && m.images && m.images.length) {
            return {
              role: 'user',
              content: [
                { type: 'text', text: m.content || '' },
                ...m.images.map((url) => ({ type: 'image_url', image_url: { url } })),
              ],
            }
          }
          return { role: m.role, content: m.content || '' }
        })
        // 附件已随用户消息落库，后端会按 conversationId 从库中重建「完整上下文」；
        // 这里仍随请求聚合一份附件，作为「会话未落库（无 conversationId）」时的回退。
        const attachments = []
        for (const m of kept) {
          if (m.role === 'user' && Array.isArray(m.attachments) && m.attachments.length) {
            for (const a of m.attachments) attachments.push({ name: a.name, text: a.text, messageId: m._id })
          }
        }
        // 安全通道开启时整体加密请求体；关闭时原样明文（后端中间件透明兼容）
        // 本轮由用户在输入框按「/」启用的技能（md 指令文件名）：后端读取内容注入系统提示
        // page：老师此刻所在页面的 route name，后端按白名单转成一句「本页有哪几张表」的提示。
        // 只在请求里走一趟、不落库 —— 所以历史消息不带旧页面，模型看到的永远是「他现在在哪」。
        const payload = { messages: history, attachments, conversationId: ctx.conversationId.value || 0, skills: ctx.selectedSkills.value || [], webSearch: ctx.webSearchOn.value !== false, page: (ctx.pageKey && ctx.pageKey()) || '' }
        const doSend = async () => apiFetch('/api/ai/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(await encodeStreamRequest(payload)),
          signal: ctx.abortCtrl.value.signal,
        })
        // 连接阶段带重试：网络抖动、后端刚重启、502/503 都很常见。
        // 进度写到消息上（phase / connectAttempt），界面才能显示「正在连接…」→「连接重试中… 2/3」，
        // 而不是从头到尾一句「思考中…」，让人以为已经卡死。
        if (last) {
          last.phase = 'connecting'
          last.connectTotal = CONNECT_TOTAL
        }
        let resp = await connectWithRetry(doSend, {
          total: CONNECT_TOTAL,
          signal: ctx.abortCtrl.value.signal,
          onAttempt: (n) => { if (last) last.connectAttempt = n },
        })
        if (last) last.phase = 'thinking'
        // 加密会话被动过期（15 分钟）时后端返回 401：清会话、重新握手后重试一次（与 axios 层行为一致）
        // 会话被动过期（重置用 resetSession：不推进代次，别作废其它并发请求在飞的握手）
        if (resp.status === 401 && safe()) { resetSession(); resp = await doSend() }
        if (!resp.ok || !resp.body) {
          // 连上了端口却拿不到流：后端可能刚崩/正在重启，或者 AI 未启用
          const err = new Error(
            resp.status === 400
              ? 'AI 未启用：请先在【设置 → AI 助手】里填写并启用模型。'
              : resp.status >= 500
                ? `本地 AI 服务出错（HTTP ${resp.status}）。请重试；持续失败请重启应用。`
                : `请求失败（HTTP ${resp.status}）。`
          )
          err.code = resp.status === 400 ? 'ai_disabled' : (resp.status >= 500 ? 'backend_error' : '')
          throw err
        }
        const reader = resp.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        if (!last) last = ctx.messages.value[ctx.messages.value.length - 1]
        last.loading = false
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, idx).trim()
            buf = buf.slice(idx + 1)
            if (!line.startsWith('data:')) continue
            // 逐帧解码：明文帧直接解析，密文帧（安全通道开启时）解密还原
            const evt = await decodeStreamEvent(line.slice(5).trim())
            if (!evt) continue
            if (evt.type === 'delta') {
              last.content += evt.text || ''
              // 每输出完一行就即时渲染该行的 markdown，未完成的行先按纯文本
              ctx._updateLiveRender(last)
              // 正文开始输出 → 收起处理过程（避免界面跳动），并且本次回复不再自动展开。
              // 只在这一轮的第一个 delta 上做一次：这一轮后续还会补发思考步骤 / 工具步骤，
              // 若无条件展开就会在回复末尾闪一次「展开又关闭」（见 autoOpenProcess 注释）。
              if (!last._answerStarted) {
                last._answerStarted = true
                if (!last._procUserClosed) last.processOpen = false
              }
              ctx.scrollBottom()
            } else if (evt.type === 'reasoning') {
              // 思考直接作为时间轴末尾的一条「进行中」步骤实时增长。
              // 旧写法把它单独渲染在过程块最顶部（m.reasoning blob）：新一轮思考会插到
              // 所有历史步骤之上，本轮结束又变成 reason 步骤落到末尾 —— 看起来就是跳来跳去。
              if (!last.steps) last.steps = []
              let live = last.steps.find((s) => s.id === LIVE_REASON_ID)
              if (!live) {
                live = { id: LIVE_REASON_ID, kind: 'reason', title: '正在思考…', text: '', status: 'running' }
                last.steps.push(live)
              }
              live.text += evt.text || ''
              autoOpenProcess(last)
              ctx.scrollBottom()
            } else if (evt.type === 'step') {
              if (!last.steps) last.steps = []
              let merged = false
              if (evt.step.kind === 'reason') {
                // 本轮思考收尾：后端下发完整步骤 → 原地替换「进行中」的临时步骤，
                // 位置不动、不新增；换回后端真实 id，下一轮才能再新建一条临时步骤
                // （沿用临时 id 会让下一轮命中这条已完成的思考，把新文字接到旧文字后面）。
                const li = last.steps.findIndex((s) => s.id === LIVE_REASON_ID)
                if (li !== -1) { last.steps.splice(li, 1, evt.step); merged = true }
              }
              if (!merged) {
                // 按 id 合并同一步（running → done/error）；没有对应步骤就按发生顺序追加到末尾
                const si = last.steps.findIndex((s) => s.id === evt.step.id)
                if (si === -1) last.steps.push(evt.step)
                else last.steps.splice(si, 1, { ...last.steps[si], ...evt.step })
              }
              autoOpenProcess(last)
              ctx.scrollBottom()
            } else if (evt.type === 'sub_step') {
              // 子助手轨迹增量：按主步骤 id 找到 run_subagent 的运行中步骤，按子任务 index 分组追加。
              // done 事件带的是后端同一份全量 steps，会整体覆盖这份临时结构，
              // 因此既不会重复，也不会在收尾时把已显示的文字换掉。
              if (!last.steps) last.steps = []
              let host = last.steps.find((s) => s.id === evt.stepId)
              if (!host) host = last.steps.slice().reverse().find((s) => s.status === 'running' && s.kind === 'tool')
              if (host) {
                if (!host.subSteps) host.subSteps = []
                const idx = Number(evt.index) || 0
                while (host.subSteps.length <= idx) host.subSteps.push({ name: '子助手', steps: [] })
                const g = host.subSteps[idx]
                if (evt.name) g.name = evt.name
                if (evt.kind === 'reason') {
                  let s = g.steps.find((x) => x._round === evt.round && x.kind === 'reason')
                  if (!s) { s = { kind: 'reason', text: '', _round: evt.round }; g.steps.push(s) }
                  s.text += evt.text || ''
                } else if (evt.kind === 'tool') {
                  g.steps.push({ kind: 'tool', title: evt.title || '' })
                }
              }
              autoOpenProcess(last)
              ctx.scrollBottom()
            } else if (evt.type === 'commit_process') {
              // 中间轮的草稿文本归入过程块：从正文移出，作为一条过程文本步骤
              if (!last.steps) last.steps = []
              last.steps.push({ id: 'pt' + last.steps.length + '_' + Date.now(), kind: 'text', text: evt.text, status: 'done' })
              // 续写时保留基础正文，只清掉本轮的草稿正文
              last.content = last._baseContent ? last._baseContent + '\n\n' : ''
              autoOpenProcess(last)
              ctx.scrollBottom()
            } else if (evt.type === 'proposal') {
              last.proposal = evt.proposal
            } else if (evt.type === 'ask') {
              last.ask = normalizeAsk(evt.ask)
            } else if (evt.type === 'export_file') {
              // 一回合可能导出多个文件（「成绩导成 Excel、请假导成 CSV」）：追加而不是覆盖，
              // 卡片聚合显示，保存时多个打成一个 zip（见 aiFiles.describePendingExport）
              if (!last.exportFiles) last.exportFiles = []
              last.exportFiles.push(evt.exportFile)
            } else if (evt.type === 'export_image') {
              // 排布图同理：同一回合多张图一起待确认
              if (!last.exportImages) last.exportImages = []
              last.exportImages.push(evt.exportImage)
            } else if (evt.type === 'injected') {
              // 后端确认这条纠正已并入下一轮工具调用 —— 流末不必再兜底起一轮
              ctx.pendingCorrections.value = ctx.pendingCorrections.value.filter((c) => c.id !== evt.id)
              // 分段：当前助手消息到插入点封口，后续 delta 写进新气泡。
              // 一次 ↑ = 多一个回合；上一段的落库内容补齐到这一刻。
              if (last && last._live) {
                const prev = last
                prev._live = false
                prev.processDone = true
                if (prev._id != null) await ctx.updateMessage(prev._id, prev.content || '', ctx._buildProc(prev))
                last = {
                  role: 'assistant', loading: true, content: '', _live: true,
                  steps: [], processOpen: true, isError: false,
                }
                ctx.messages.value.push(last)
                cont = last
              }
            } else if (evt.type === 'err') {
              // code='conversation_missing'：后端发现会话已被删除（前后端状态不一致）。
              // 必须清掉失效的 conversationId，否则每次发送都用同一个死 id → 每次都失败，
              // 用户被卡在「发不出消息」的状态里。清空后下次发送会自动新建会话。
              if (evt.code === 'conversation_missing') {
                ctx.conversationId.value = null
                ctx.messages.value = ctx.messages.value.filter((m) => m.role !== 'assistant' || !m.loading)
                try { await ctx.loadConversationList() } catch (_) { /* best-effort: 列表刷新失败不阻塞 */ }
              }
              last.content = (cont && last._baseContent ? last._baseContent + '\n\n' : '') + (evt.message || '请求失败')
              // 错误消息不再靠「⚠️」文案前缀区分（图标模式下那是彩色 emoji），改用显式字段
              last.isError = true
              // 账户级/参数级错误（余额不足、密钥失效）重试也没用，记下来供 isRetryable 判掉
              last.errorCode = evt.code || ''
            } else if (evt.type === 'done') {
              last.processDone = true
              if (Array.isArray(evt.steps)) {
                // 续写时保留续写前已定的步骤，把本轮步骤追加其后（时间轴连续）
                const base = cont ? (last._baseSteps || 0) : 0
                last.steps = (last.steps || []).slice(0, base).concat(evt.steps)
              }
              last.processMs = evt.ms || 0
              last.tokens = evt.tokens || 0
              last.promptTokens = evt.promptTokens || 0
              last.completionTokens = evt.completionTokens || 0
              // 上下文压缩说明（{count} = 本轮真压了 N 条；{pending} = 已排后台压缩）
              if (evt.compressed) last.compressed = evt.compressed
              if (cont) {
                // 续写：把本轮正文追加到基础正文之后（reply 为最终轮正文，含 record 数据块）
                const round = evt.reply != null ? evt.reply : ''
                last.content = (last._baseContent ? last._baseContent + '\n\n' : '') + round
              } else if (!last.proposal) {
                // 以后端的 reply 为准：它是最终轮的正文，且包含 show_record 生成的 record 数据块
                last.content = evt.reply || last.content || ((last.ask || hasExportSpec(last)) ? '' : '（无内容）')
              }
              // 提问轮不再把问题写进气泡正文：问题以「向你提问」步骤呈现在过程块，选项在浮窗里给出
              // 过程结束后自动收起；若没有任何过程内容，整块自行消失
              if ((last.steps && last.steps.length) || last.reasoning) last.processOpen = false
            }
          }
        }
        // AI 导出：流结束后**不再自动弹系统保存框**，只把规格留在消息上，
        // 由 AiComposer 的「AI 想保存一份文件」卡片等用户点保存（pendingExport computed）。
        // 空回复兜底要先判定，再决定落不落库 —— 否则「未收到回复」会被当成一条真的助手消息写进历史
        if (last.content === '' && !last.proposal && !last.ask && !hasExportSpec(last)) {
          last.content = '未收到回复'
          last.isError = true
        }
        const proc = ctx._buildProc(last)
        // 正文为空但有过程块（写提案轮 / 提问轮）也落库，刷新后仍能看到步骤。
        // 错误回执（模型服务 400 等）例外：它不是模型输出，写进历史后下一轮会被当成
        // 「上一轮我这么回答的」，思考模式下还会因为缺 reasoning_content 再报一次同样的 400。
        if (!last.isError && ctx.conversationId.value && (last.content || proc)) {
          // 续写：覆盖原助手消息（避免每轮新插入一行、刷新后又被拆成多段）
          // 有 id 就覆盖更新（分段时上一段在 injectQueued 里已先落库，这里补齐最终内容）
          if (last._id != null) await ctx.updateMessage(last._id, last.content, proc)
          else last._id = await ctx.persistMessage('assistant', last.content, undefined, proc)
        }
        // 后台预计算 markdown HTML（不阻塞 UI）
        ctx._computeHtml(last)
      } catch (err) {
        if (!last) last = ctx.messages.value[ctx.messages.value.length - 1]
        last.loading = false
        if (err && err.name === 'AbortError') {
          // 用户点了「中断」：保留已生成的部分正文并落库，不覆盖成报错
          last.interrupted = true
          if (!last.content && !last.proposal && !last.ask && !hasExportSpec(last)) last.content = '⏹ 已中断'
          const proc = ctx._buildProc(last)
          if (ctx.conversationId.value && (last.content || proc)) {
            if (cont && last._id) await ctx.updateMessage(last._id, last.content, proc)
            else last._id = await ctx.persistMessage('assistant', last.content, undefined, proc)
          }
          ctx._computeHtml(last)
        } else {
          // 网络层的失败（后端没起来 / 连接被掐 / 超时）只有英文原文，翻成人话再上屏
          const info = describeStreamError(err)
          last.content = (cont && last._baseContent ? last._baseContent + '\n\n' : '') + (err.response?.data?.error || info.message)
          last.isError = true
          // 安全通道被拦下（4xx / 拿不到主密钥）重发也是同一结果，不给「重试」按钮
          last.errorCode = (err && err.code === SECURE_UNAVAILABLE && err.retryable === false)
            ? 'secure_blocked'
            : ((err && err.code) || info.code || '')
        }
      } finally {
        ctx.abortCtrl.value = null
        if (last) {
          last.processDone = true
          // 中断 / 异常时后端不会下发收尾步骤，把「进行中」的思考就地标成完成，
          // 否则落库后刷新会看到一条永远转圈的步骤。
          const live = (last.steps || []).find((s) => s.id === LIVE_REASON_ID)
          if (live) live.status = 'done'
        }
        // 流结束这一刻正文才刚变成 _blocks，里面的 AiRecordTable 还要异步取数、
        // 图片要加载、图表要绘制，高度会在之后继续长 —— 交给 ResizeObserver 在贴底时跟随。
        // 只做一次「贴底才置底」，不强制：用户翻历史时收尾不能把他拽回底部。
        ctx.scrollBottom()
        // 完全权限：写入提案不等用户确认，流一结束就自动执行。
        // 例外：技能（md 指令文件）变更即使在全权限下也须老师确认，故不自动执行（走浮窗确认）。
        //
        // ⚠️ busy 必须在提案执行**之后**才复位：
        //   executeProposal 是 async（要 POST 写库），提前置 false 会让用户在提案没写完时
        //   发下一条消息 → 两轮同时写同一张表 → 数据竞态。
        //   执行收尾的 _sendFeedback 是自动反馈轮，send 对 auto 放行 busy 闸门，
        //   因此它能在写库期间接着续跑（写回思维链 + 让 AI 说明结果），用户仍插不了队。
        // 代次校验：切班/新建班级后 myScope 已过期（组件被销毁、token 换成新班），
        // 旧流的提案绝不能在新班执行 —— 那是用旧班的意图写新班的库（#39）。
        const scopeStillCurrent = classScopeKey.value === myScope
        if (scopeStillCurrent
          && ctx.permissionMode.value === AI_PERMISSION_FULL
          && last && last.proposal && last.proposal.kind !== 'skill'
          && !last.proposal.executed && !last.proposal.dismissed && !last.interrupted) {
          // 量级闸门：完全权限免掉的是「逐次确认」，不是「大批量确认」。
          // 超过阈值的提案（含不可撤销的整库还原）不自动执行，退回成待确认状态，
          // 由老师在输入框上方那张卡上点一次「确认执行」——与全部审批档完全一样的路径，
          // 这样闸门只改「要不要自动跑」，不新增第二套确认 UI。
          if (needsManualConfirm(last.proposal)) {
            const scale = proposalScale(last.proposal)
            last.proposal.needConfirm = true
            // Infinity（整库还原）不能直接落库：JSON 序列化会变成 null，刷新后文案就丢了。
            // 条数只用于提示文案，还原类靠 kind 判断，这里记 0。
            last.proposal.needConfirmRows = Number.isFinite(scale.rows) ? scale.rows : 0
            // 落库：pendingProposal 在完全权限下靠 needConfirm 才认它，
            // 不落库的话刷新一次这条提案就变成「既没执行、也看不见」的僵尸。
            if (last._id != null) {
              try { await ctx.updateMessage(last._id, last.content || '', ctx._buildProc(last)) } catch (_) { /* best-effort: 落库失败不阻塞，本条内存里仍可确认 */ }
            }
            useNotification().warning(bulkConfirmNote(last.proposal))
          } else {
            try {
              await ctx.executeProposal(last)
            } catch (e) {
              // executeProposal 内部已 notifyError，这里只兜住它自己抛出来的异常
              console.error('[aiChat] 自动执行提案失败', e)
            }
          }
        }
        ctx.busy.value = false        // 刷新会话列表（更新标题和消息数）
        await ctx.loadConversationList()
        ctx.streamDepth.value--
        // 只有最外层回复结束才发送队列下一条：内层（自动执行提案后的续跑）结束就发，
        // 新流会和外层的收尾重叠，且内层已把 busy 复位，等于并发两条回复。
        if (scopeStillCurrent && ctx.streamDepth.value === 0 && !ctx.busy.value) {
          const pending = ctx.pendingCorrections.value.slice()
          if (pending.length) {
            // 纠正没赶进工具轮窗口（AI 已在最终文本轮 / 流刚结束）：
            // 起一轮让 AI 真正回应它。消息已落库，不重复写。
            ctx.pendingCorrections.value = []
            ctx.sendFollowUp().catch((e) => console.error('[aiChat] 插队纠正续跑失败', e))
          } else {
            ctx.sendNextQueued().catch((e) => console.error('[aiChat] 发送排队消息失败', e))
          }
        }
      }
    },
    // 中断当前回复：停止流式请求并保留已完成的部分，用户可继续输入、发送下一条
    interrupt() {
      if (!ctx.busy.value || !ctx.abortCtrl.value) return
      try { ctx.abortCtrl.value.abort() } catch (_) { /* best-effort: 请求已结束时重复 abort 可忽略 */ }
    },
    // 惰性创建会话：首次发送时才建
    async ensureConversation() {
      if (ctx.conversationId.value) return ctx.conversationId.value
      const { data } = await axios.post('/api/ai/conversations', {})
      ctx.conversationId.value = data.id
      return data.id
    },
    async persistMessage(role, content, images, process, attachments) {
      if (!ctx.conversationId.value) return
      // 多模态消息：存为 JSON 数组
      const payload = (images && images.length)
        ? JSON.stringify([
            { type: 'text', text: content || '' },
            ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
          ])
        : content
      const body = { role, content: payload }
      // 提问时所在的页面：只留档（后端白名单校验后写进 ai_messages.page），不进模型上下文。
      // 只给用户消息带 —— 助手消息和它对同一轮、同一页。
      if (role === 'user' && ctx.pageKey) body.page = ctx.pageKey()
      // 助手消息的过程块（步骤 / 思维链 / 耗时）一并落库，刷新后仍可查看
      if (process) body.process = process
      // 本轮上传的文件随消息落库，供后续轮次在完整上下文里读取
      if (Array.isArray(attachments) && attachments.length) body.attachments = attachments
      try {
        const { data } = await axios.post(`/api/ai/conversations/${ctx.conversationId.value}/messages`, body)
        // 返回落库 id，供回退功能精确删除本轮消息
        return (data && data.id) || undefined
      } catch (_) { /* best-effort: 持久化失败不阻塞对话 */ }
    },
    // 覆盖更新一条已落库的消息（续写同一助手消息时用，避免每轮新插入一行）
    async updateMessage(mid, content, process) {
      if (!ctx.conversationId.value || mid == null) return
      const body = { content: content || '' }
      if (process) body.process = process
      try { await axios.put(`/api/ai/conversations/${ctx.conversationId.value}/messages/${mid}`, body) } catch (_) { /* best-effort: 持久化失败不阻塞对话 */ }
    },
  }
}
