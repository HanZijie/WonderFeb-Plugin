import { cancelled, failureText, nativeError } from './native-rpc.mjs'

const activeStatus = new Set(['pendingInit', 'running', 'inProgress'])
const failedStatus = new Set(['interrupted', 'errored', 'failed', 'shutdown', 'notFound'])
const labels = {
  spawnAgent: '创建子任务',
  sendInput: '派发输入',
  resumeAgent: '恢复子任务',
  wait: '等待子任务',
  closeAgent: '关闭子任务',
  sendMessage: '发送协作信息',
  followupTask: '继续子任务',
  interruptAgent: '停止子任务',
  listAgents: '查询子任务',
}
function statusOf(status) {
  if (status === 'completed') return 'done'
  if (activeStatus.has(status)) return 'running'
  if (failedStatus.has(status)) return 'failed'
}
function safeTaskText(value) {
  return typeof value === 'string' ? value.slice(0, 320) : undefined
}

// A successful spawn or wait call alone is NOT evidence the child succeeded.
// Only actual agentsStates or a child turn event can conclude a child task.
export function agentEvents(item) {
  if (item?.type !== 'collabAgentToolCall') return []
  const action = labels[item.tool] || '协作操作'
  const events = [
    {
      type: 'task',
      id: 'call:' + item.id,
      label: 'Codex · ' + action,
      status: statusOf(item.status) || 'running',
    },
  ]
  for (const [id, state] of Object.entries(item.agentsStates || {})) {
    const status = statusOf(state.status)
    if (status)
      events.push({
        type: 'task',
        id: 'agent:' + id,
        label: '原生子任务 ' + id.slice(-6),
        status,
        detail: safeTaskText(state.message),
      })
  }
  return events
}

export const isAnswer = (item) =>
  item?.type === 'agentMessage' && item.phase !== 'commentary' && typeof item.text === 'string'

// Collect events from this turn only. Early events can arrive before the RPC
// response; defer those until turn/start confirms the authoritative turn id.
export async function streamTurn(rpc, params, { signal, emit, timeout = 600000 }) {
  const { threadId } = params
  if (signal?.aborted) throw cancelled()
  const buffer = []
  const phases = new Map(),
    children = new Map()
  let turnId,
    streamed = '',
    finalText = '',
    finalId,
    stopTimer,
    watchdog,
    reason,
    settled = false
  let resolve, reject
  const outcome = new Promise((ok, fail) => {
    resolve = ok
    reject = fail
  })
  outcome.catch(() => {}) // disconnect can precede the turn/start response
  const settle = (error, result) => {
    if (settled) return
    settled = true
    if (error) reject(error)
    else resolve(result)
  }
  const interrupt = () => {
    if (!turnId || settled || stopTimer) return
    stopTimer = setTimeout(() => settle(reason), 5000)
    rpc.request('turn/interrupt', { threadId, turnId }, 4000).catch(() => settle(reason))
  }
  const abort = () => {
    reason ??= cancelled()
    interrupt()
  }
  const activity = (method, p) => {
    const item = p.item
    if (method === 'thread/started' && p.thread?.parentThreadId === threadId && p.thread.agentRole) {
      children.set(p.thread.id, p.thread.agentNickname || p.thread.agentRole)
    }
    if (p.threadId !== threadId) {
      if (children.has(p.threadId) && ['turn/started', 'turn/completed'].includes(method)) {
        const status = statusOf(p.turn?.status)
        if (status)
          emit({
            type: 'task',
            id: 'agent:' + p.threadId,
            label: '原生子任务 ' + children.get(p.threadId),
            status,
          })
      }
      return
    }
    if ((p.turnId || p.turn?.id) !== turnId) return
    if (method === 'turn/completed') {
      const result = p.turn
      if (reason || result.status === 'interrupted') return settle(reason || cancelled())
      if (result.status !== 'completed') {
        return settle(
          nativeError(
            failureText(result.error?.message) || 'Codex 未完成本轮回复，请检查本机服务状态。',
            502,
          ),
        )
      }
      const last = result.items?.findLast(isAnswer)
      const text = last?.text || finalText || streamed
      if (!text.trim()) return settle(nativeError('本轮没有返回可显示的文本。', 502))
      return settle(null, { threadId, turnId, text, itemId: last?.id || finalId })
    }
    if (reason) return
    if (
      method === 'item/agentMessage/delta' &&
      typeof p.delta === 'string' &&
      phases.get(p.itemId) !== 'commentary'
    ) {
      streamed += p.delta
      if (streamed.length > 1000000) {
        reason = nativeError('回复过长，请拆分任务后重试。')
        interrupt()
        return
      }
      emit({ type: 'delta', text: p.delta })
    }
    if (method !== 'item/started' && method !== 'item/completed') return
    if (item?.type === 'agentMessage') {
      phases.set(item.id, item.phase)
      if (method === 'item/completed' && isAnswer(item)) {
        finalText = item.text
        finalId = item.id
      }
    }
    for (const event of agentEvents(item)) {
      if (event.id.startsWith('agent:')) {
        const id = event.id.slice(6)
        if (!children.has(id)) children.set(id, id.slice(-6))
        event.label = '原生子任务 ' + children.get(id)
      }
      emit(event)
    }
  }
  rpc.onEvent = (method, p) => {
    if (settled) return
    if (!turnId) {
      if (buffer.length > 4096) throw nativeError('Codex 本轮初始化事件过多。', 502)
      buffer.push([method, p])
    } else activity(method, p)
  }
  rpc.onStop = (error) => settle(reason || error)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const response = await rpc.request('turn/start', params, 60000)
    turnId = response.turn?.id
    if (!turnId) throw nativeError('Codex 没有返回有效的轮次编号。', 502)
    emit({ type: 'turn', turnId })
    if (reason) interrupt()
    watchdog = setTimeout(() => {
      reason = nativeError('Codex 本轮等待超时，已请求中止。', 504)
      interrupt()
    }, timeout)
    for (const [method, p] of buffer) {
      if (!settled) activity(method, p)
    }
    buffer.length = 0
    return await outcome
  } catch (e) {
    throw reason || e
  } finally {
    clearTimeout(watchdog)
    clearTimeout(stopTimer)
    signal?.removeEventListener('abort', abort)
    rpc.onEvent = rpc.onStop = null
  }
}
