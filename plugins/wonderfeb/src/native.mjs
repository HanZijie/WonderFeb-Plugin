import { realpathSync, constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { CodexRpc, cancelled, nativeError } from './native-rpc.mjs'
import { isAnswer, streamTurn } from './native-events.mjs'

const iso = (seconds) => new Date(seconds * 1000).toISOString()
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(id)
function requireId(id) {
  if (!validId(id)) throw nativeError('无效的原生会话或项目编号。', 400)
}
function checkSignal(signal) {
  if (signal?.aborted) throw cancelled()
}
function projectTitle(p) {
  return { id: p.id, title: p.name, name: p.name, updatedAt: iso(p.updatedAt) }
}
function summary(t) {
  return {
    id: t.id,
    title: (t.name || t.preview || '未命名会话').slice(0, 150),
    updatedAt: iso(t.updatedAt),
    active: t.status?.type === 'active',
    nativeProjectId: t.projectId || null,
  }
}
function hasCwd(thread, cwd) {
  return thread?.cwd === cwd
}
function scoped(thread, cwd, project) {
  if (!hasCwd(thread, cwd) || (project && thread.projectId !== project))
    throw nativeError('原生会话与当前工作目录或已选项目不匹配。', 403)
  return thread
}
function assertIdle(thread) {
  if (thread.status?.type === 'active' || thread.canAcceptDirectInput === false)
    throw nativeError('原生会话正在运行或暂时无法接收新消息，请稍后同步。')
}
export function messagesOf(turns) {
  const messages = []
  for (const turn of turns) {
    for (const item of turn.items || []) {
      const user = item.type === 'userMessage'
      if (!user && !isAnswer(item)) continue
      const text = user
        ? (item.content || [])
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n')
        : item.text
      const content =
        text ||
        (user && item.content?.some((c) => ['localImage', 'image'].includes(c.type)) ? '[图片]' : '')
      if (!content) continue
      const time = item.startedAtMs
        ? new Date(item.startedAtMs).toISOString()
        : turn.startedAt
          ? iso(turn.startedAt)
          : undefined
      messages.push({
        id: item.id,
        role: user ? 'user' : 'assistant',
        text: content,
        turnId: turn.id,
        created: time,
        ...(user && item.clientId ? { clientId: item.clientId } : {}),
        status:
          user || turn.status === 'completed'
            ? 'done'
            : turn.status === 'inProgress'
              ? 'running'
              : turn.status === 'interrupted'
                ? 'cancelled'
                : 'failed',
      })
    }
  }
  return messages
}

// Temp files are created by the chat service from validated user attachments.
// Data URLs allow the native conversation to retain the image after cleanup.
async function inputs(text, paths) {
  if (!Array.isArray(paths) || paths.length > 8) throw nativeError('每轮最多支持 8 张图片。', 400)
  const out = [{ type: 'text', text }],
    limit = 1310720
  let total = 0
  for (const path of paths) {
    if (!isAbsolute(path)) throw nativeError('附件路径无效。', 400)
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    try {
      const stat = await file.stat()
      total += stat.size
      if (!stat.isFile() || total > limit) throw nativeError('图片附件无效或超过 1.25 MiB。', 400)
      const data = await file.readFile()
      const mime =
        data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
          ? 'png'
          : data.subarray(0, 3).toString('hex') === 'ffd8ff'
            ? 'jpeg'
            : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
              ? 'webp'
              : null
      if (!mime || data.length !== stat.size) throw nativeError('不支持的图片内容。', 400)
      out.push({ type: 'image', url: 'data:image/' + mime + ';base64,' + data.toString('base64') })
    } finally {
      await file.close()
    }
  }
  return out
}

export class NativeCodex {
  constructor({ cwd, transport = {} }) {
    if (!isAbsolute(cwd)) throw nativeError('请选择已授权的本地工作目录。', 400)
    this.cwd = realpathSync(cwd)
    this.transport = transport
    this.connections = new Set()
    this.running = new Set()
    this.created = new Set()
  }
  async using(callback) {
    const rpc = new CodexRpc(this.cwd, this.transport)
    this.connections.add(rpc)
    try {
      await rpc.initialize()
      return await callback(rpc)
    } finally {
      this.connections.delete(rpc)
      rpc.stop()
    }
  }
  close() {
    for (const rpc of this.connections) rpc.stop()
  }
  async status() {
    try {
      return await this.using(async (rpc) => {
        await rpc.precautions()
        return {
          available: true,
          version: rpc.version,
          detail: 'Codex App Server 已连接，模型可用性以实际发送为准。',
        }
      })
    } catch (e) {
      return { available: false, detail: e.message }
    }
  }
  async projectInfo(rpc, id) {
    requireId(id)
    const { project } = await rpc.request('project/read', { projectId: id })
    if (project?.id !== id || !project.roots?.some((r) => r.path === this.cwd))
      throw nativeError('该原生项目不包含当前工作目录。', 403)
    return projectTitle(project)
  }
  async project(id) {
    return this.using((rpc) => this.projectInfo(rpc, id))
  }
  async createProject(input) {
    const name = (typeof input === 'string' ? input : input?.name)?.trim()
    if (!name || name.length > 100 || /[\x00-\x1f]/.test(name))
      throw nativeError('请输入有效的原生项目名。', 400)
    const idempotencyKey = input?.idempotencyKey || randomUUID()
    return this.using(async (rpc) => {
      const { project } = await rpc.request('project/create', {
        name,
        roots: [{ path: this.cwd }],
        idempotencyKey,
      })
      if (!project?.roots?.some((r) => r.path === this.cwd))
        throw nativeError('创建的原生项目没有绑定当前工作目录。', 409)
      this.created.add(project.id)
      return projectTitle(project)
    })
  }
  async entries(rpc, { projectId, threadId } = {}) {
    if (projectId) await this.projectInfo(rpc, projectId)
    if (threadId) requireId(threadId)
    const records = []
    let cursor
    do {
      const result = await rpc.request('thread/list', {
        cwd: this.cwd,
        currentAccountOnly: true,
        useStateDbOnly: true,
        archived: false,
        sortKey: 'updated_at',
        limit: threadId ? 1 : 100,
        cursor,
        ...(threadId ? { includedThreadIds: [threadId] } : {}),
        ...(projectId ? { projectId } : {}),
      })
      records.push(
        ...result.data.filter(
          (t) =>
            hasCwd(t, this.cwd) &&
            (!threadId || threadId === t.id) &&
            (!projectId || t.projectId === projectId),
        ),
      )
      cursor = result.nextCursor
    } while (!threadId && cursor && records.length < 500)
    return records
  }
  async projects() {
    return this.using(async (rpc) => {
      // project/list has no workspace predicate. Only resolve projects already
      // visible in this root's metadata or created by this adapter instance.
      const ids = new Set([
        ...this.created,
        ...(await this.entries(rpc)).map((t) => t.projectId).filter(Boolean),
      ])
      const out = []
      for (const id of ids) {
        try {
          out.push(await this.projectInfo(rpc, id))
        } catch (e) {
          if (![403, 404].includes(e.status)) throw e
        }
      }
      return out
    })
  }
  async list(nativeProjectId) {
    return this.using(async (rpc) =>
      (await this.entries(rpc, { projectId: nativeProjectId })).map(summary),
    )
  }
  async accessible(rpc, threadId, projectId) {
    requireId(threadId)
    const [record] = await this.entries(rpc, { projectId, threadId })
    if (!record) throw nativeError('当前账号和目录下没有这条原生会话。', 404)
    return record
  }
  async history(rpc, threadId, limit = 64) {
    return rpc.request('thread/turns/list', { threadId, itemsView: 'full', sortDirection: 'desc', limit })
  }
  async read(threadId, nativeProjectId) {
    return this.using(async (rpc) => {
      const t = await this.accessible(rpc, threadId, nativeProjectId)
      const rows = await this.history(rpc, t.id)
      const messages = messagesOf([...rows.data].reverse())
      return {
        ...summary(t),
        messages,
        active:
          t.status?.type === 'active' || this.running.has(t.id) || rows.data[0]?.status === 'inProgress',
        truncated: !!rows.nextCursor,
      }
    })
  }
  async fork(threadId, turnId, nativeProjectId) {
    if (turnId) requireId(turnId)
    return this.using(async (rpc) => {
      const t = await this.accessible(rpc, threadId, nativeProjectId)
      if (!turnId) assertIdle(t)
      const result = await rpc.request('thread/fork', {
        ...(await rpc.precautions()),
        threadId,
        excludeTurns: true,
        ...(turnId ? { lastTurnId: turnId } : {}),
      })
      return summary(scoped(result.thread, this.cwd, nativeProjectId))
    })
  }
  async run({
    threadId,
    text,
    context = '',
    images = [],
    signal,
    emit = () => {},
    ephemeral = false,
    nativeProjectId,
    projectId = nativeProjectId,
    messageId,
  }) {
    checkSignal(signal)
    if (typeof text !== 'string' || !text.trim()) throw nativeError('请填写消息。', 400)
    if (ephemeral && threadId) throw nativeError('临时任务不能续接已有会话。', 400)
    if (threadId && this.running.has(threadId)) throw nativeError('该原生会话正在执行。')
    const slot = threadId || randomUUID()
    this.running.add(slot)
    let active
    try {
      return await this.using(async (rpc) => {
        checkSignal(signal)
        const input = await inputs(text, images)
        if (threadId) {
          const previous = await this.accessible(rpc, threadId, projectId)
          assertIdle(previous)
          const latest = await this.history(rpc, threadId, 1)
          if (latest.data[0]?.status === 'inProgress') throw nativeError('原生会话已在执行，请稍后同步。')
        } else if (projectId) await this.projectInfo(rpc, projectId)
        const options = await rpc.precautions()
        checkSignal(signal)
        const started = threadId
          ? await rpc.request('thread/resume', { ...options, threadId, excludeTurns: true })
          : await rpc.request('thread/start', {
              ...options,
              ephemeral,
              ...(projectId ? { projectId } : {}),
            })
        const thread = scoped(started.thread, this.cwd, projectId)
        if (threadId && thread.id !== threadId) throw nativeError('原生会话编号发生变化，已中止。')
        assertIdle(thread)
        active = thread.id
        this.running.add(active)
        emit({ type: 'thread', threadId: active })
        checkSignal(signal)
        await rpc.verifyTools(started)
        checkSignal(signal)
        const params = {
          threadId: active,
          input,
          ...(messageId ? { clientUserMessageId: messageId } : {}),
          additionalContext: context ? { wonderfeb: { kind: 'application', value: context } } : {},
        }
        return streamTurn(rpc, params, { signal, emit })
      })
    } finally {
      this.running.delete(slot)
      if (active) this.running.delete(active)
    }
  }
}
