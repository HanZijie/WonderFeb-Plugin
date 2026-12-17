import { tr, setHostLanguage } from './i18n.mjs'
import { parseAppLink } from '../src/app-link.mjs'
// The resource and local web build share this module. Only the packaged MCP
// resource opts in. A regular localhost view never posts data to a parent.
const embedded = typeof document !== 'undefined' && document.documentElement.dataset.wonderfebApp === '1'
const VERSION = '2026-01-26'
const CHUNK = 128 * 1024
const pending = new Map()
const closing = new Set()
export function onHostClose(save) {
  if (!embedded) return () => {}
  closing.add(save)
  return () => closing.delete(save)
}
let serial = 0,
  target = null,
  connected = false,
  tornDown = false
let capabilities = {},
  context = {},
  token = '',
  launch = {},
  initTask,
  renewTask
let initialLink,
  readyForLinks = false
let bridgeProtocol = 8
let acceptLaunch
const launchReady = new Promise((resolve) => {
  acceptLaunch = resolve
})
const notify = () => window.dispatchEvent(new CustomEvent('wonderfeb-host', { detail: getHost() }))

export function getHost() {
  const modes = context.availableDisplayModes
  return {
    embedded,
    referenceMode:
      !connected || !capabilities.updateModelContext?.text
        ? 'local'
        : capabilities.experimental?.['openai/modelContext']
          ? 'attachments'
          : 'context',
    canMessage: connected && !!capabilities.message?.text,
    canFullscreen: connected && Array.isArray(modes) && modes.includes('fullscreen'),
    displayMode: connected ? context.displayMode || 'inline' : 'inline',
  }
}

// Model context belongs to this app instance. Replacing its blocks allows a
// toggle to undo an attachment without changing the user's text or sending a turn.
const referencesKey = 'openai/modelContext'
const referenceListeners = new Set()
const ownUpdates = new Set()
let referenceQueue = Promise.resolve()
let inFlightTexts = null
export function onHostReferences(listener) {
  referenceListeners.add(listener)
  return () => referenceListeners.delete(listener)
}
function receiveReferences(state) {
  if (getHost().referenceMode !== 'attachments') return
  if (state !== null && (!Array.isArray(state?.content) || ownUpdates.has(state.updateId))) return
  const blocks = state?.content ?? []
  if (blocks.some((item) => item?.type !== 'text' || typeof item.text !== 'string')) return
  const texts = blocks.map((item) => item.text)
  // Some hosts notify before acknowledging the write. Avoid treating our
  // previous snapshot as a user removal during rapid multiple selections.
  if (inFlightTexts === JSON.stringify(texts)) return
  for (const listener of referenceListeners) listener(texts)
}
export async function updateHostReferences(items) {
  const { referenceMode } = getHost()
  if (referenceMode === 'local') return referenceMode
  const content = items.map(({ title, text }) => {
    if (typeof text !== 'string' || !text.trim()) throw Error(tr('引用内容不能为空'))
    const block = { type: 'text', text }
    if (referenceMode === 'attachments')
      block._meta = {
        'openai/group': { title: 'WonderFeb' },
        'openai/title': typeof title === 'string' && title.trim() ? title.trim() : tr('设计引用'),
      }
    return block
  })
  // Serialize replacement requests so a slow earlier response cannot undo
  // a later selection. Never fall back to ui/message, even on rejection.
  const write = referenceQueue.then(async () => {
    inFlightTexts = JSON.stringify(content.map((block) => block.text))
    try {
      const result = await request('ui/update-model-context', { content }, { timeout: 5000 })
      if (!result || result.isError) throw Error(tr('宿主未确认更新引用'))
      const updateId = result._meta?.[referencesKey]?.updateId
      if (typeof updateId === 'string' && updateId) {
        ownUpdates.add(updateId)
        if (ownUpdates.size > 32) ownUpdates.delete(ownUpdates.values().next().value)
      }
      return referenceMode
    } finally {
      inFlightTexts = null
    }
  })
  referenceQueue = write.catch(() => {})
  return write
}
function post(message) {
  if (tornDown) throw Error(tr('工作台视图已关闭'))
  window.parent.postMessage({ jsonrpc: '2.0', ...message }, target && target !== 'null' ? target : '*')
}
function request(method, params, { timeout = 65000, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const id = ++serial
    const abort = () => finish(reject, signal.reason)
    const timeoutId = setTimeout(() => finish(reject, Error(tr('宿主请求超时 · ') + method)), timeout)
    function finish(fn, value) {
      clearTimeout(timeoutId)
      signal?.removeEventListener('abort', abort)
      pending.delete(id)
      fn(value)
    }
    pending.set(id, { method, ok: (r) => finish(resolve, r), fail: (e) => finish(reject, e) })
    signal?.addEventListener('abort', abort, { once: true })
    try {
      post({ id, method, params })
    } catch (e) {
      finish(reject, e)
    }
  })
}
function updateContext(delta) {
  if (!delta || typeof delta !== 'object') return
  context = { ...context, ...delta }
  if (Object.hasOwn(delta, 'locale')) setHostLanguage(delta.locale)
  if (Object.hasOwn(delta, 'openai/deepLink')) {
    const destination = parseAppLink(delta['openai/deepLink']?.url)
    if (destination) {
      if (!readyForLinks) initialLink = destination
      else window.dispatchEvent(new CustomEvent('wonderfeb-launch', { detail: destination }))
    }
  }
  const { safeAreaInsets = {} } = context
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const px = safeAreaInsets?.[side]
    document.documentElement.style.setProperty(
      '--wf-host-' + side,
      (Number.isFinite(px) ? Math.max(0, Math.min(px, 160)) : 0) + 'px',
    )
  }
  // Inline hosts can size the view independently. An explicit height avoids
  // deadlock when the initial host frame has height zero.
  if (connected && context.displayMode !== 'fullscreen' && !context.containerDimensions?.height) {
    const max = context.containerDimensions?.maxHeight
    const height = Number.isFinite(max) ? Math.min(max, 760) : 760
    if (height > 0) post({ method: 'ui/notifications/size-changed', params: { height } })
  }
  notify()
}
function updateLaunch(info) {
  if (!info || typeof info !== 'object') return
  for (const k of [
    'id',
    'engine',
    'view',
    'sessionId',
    'previewJob',
    'workspace',
    'choose',
    'startup',
    'doc',
    'path',
    'boardId',
    'enclosureId',
    'simulationId',
  ])
    if (typeof info[k] === 'string') launch[k] = info[k]
}
function receiveResult(result) {
  const next = result?._meta?.['wonderfeb/grant']
  updateLaunch(result?.structuredContent)
  if (typeof next === 'string' && /^[a-zA-Z0-9_-]{32}$/.test(next)) {
    token = next
    bridgeProtocol = result._meta['wonderfeb/protocol'] ?? 8
    acceptLaunch()
  }
}
function teardown() {
  connected = false
  tornDown = true
  token = ''
  window.removeEventListener('message', receive)
  for (const entry of pending.values()) entry.fail(Error(tr('工作台视图已关闭')))
  notify()
}
// A host may discard the iframe as soon as we acknowledge teardown. Drain
// debounced changes over the still-live tool bridge, with a bounded deadline.
async function closeView(id) {
  let timer
  try {
    await Promise.race([
      Promise.allSettled([...closing].map((save) => Promise.resolve().then(save))),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 1500)
      }),
    ])
  } finally {
    clearTimeout(timer)
    if (!tornDown) {
      if (id != null) post({ id, result: {} })
      teardown()
    }
  }
}
function receive(event) {
  if (event.source !== window.parent || (target !== null && event.origin !== target)) return
  const m = event.data
  if (!m || m.jsonrpc !== '2.0') return
  if (typeof m.method === 'string') {
    if (!connected) return
    switch (m.method) {
      case 'ui/notifications/host-context-changed':
        updateContext(m.params)
        if (m.params && Object.hasOwn(m.params, referencesKey)) receiveReferences(m.params[referencesKey])
        break
      case 'ui/notifications/tool-input':
        updateLaunch(m.params?.arguments)
        break
      case 'ui/notifications/tool-result':
        receiveResult(m.params)
        break
      case 'ui/resource-teardown':
        void closeView(m.id)
        break
      case 'ping':
        if (m.id != null) post({ id: m.id, result: {} })
        break
      default:
        if (m.id != null) post({ id: m.id, error: { code: -32601, message: 'Method not found' } })
    }
    return
  }
  const match = pending.get(m.id)
  if (!match) return
  if (m.error) {
    match.fail(Error(m.error.message || tr('宿主拒绝此操作')))
    return
  }
  if (!Object.hasOwn(m, 'result')) return
  if (match.method === 'ui/initialize') target = event.origin
  match.ok(m.result)
}
async function serverTool(name, args, signal) {
  if (!connected || !capabilities.serverTools) throw Error(tr('宿主未提供工作台工具桥接'))
  const result = await request('tools/call', { name, arguments: args }, { signal })
  if (result?.isError)
    throw Error(result.content?.find((c) => c.type === 'text')?.text || tr('工具执行失败'))
  return result
}
function refreshToken() {
  if (!renewTask) {
    renewTask = serverTool('wonderfeb_workbench', {})
      .then((r) => {
        if (!r?._meta?.['wonderfeb/grant'])
          throw Error(tr('宿主未转发 MCP Apps 会话信息，请从当前会话侧栏重新打开 WonderFeb。'))
        receiveResult(r)
      })
      .finally(() => {
        renewTask = null
      })
  }
  return renewTask
}
async function connect() {
  if (window.parent === window) throw Error(tr('此资源需要在 MCP Apps 宿主中打开'))
  window.addEventListener('message', receive)
  try {
    const host = await request(
      'ui/initialize',
      {
        appInfo: { name: 'WonderFeb', version: '1.0.0' },
        appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
        protocolVersion: VERSION,
      },
      { timeout: 8500 },
    )
    if (host?.protocolVersion !== VERSION || !host?.hostCapabilities?.serverTools)
      throw Error(tr('当前宿主未提供 MCP Apps 工具桥接，请确认应用版本和插件状态。'))
    capabilities = host.hostCapabilities
    connected = true
    post({ method: 'ui/notifications/initialized', params: {} })
    updateContext(host.hostContext || {})
    // A normally launched app receives tool-result automatically. A preloaded
    // resource or restored view may have no result, so request an empty launch.
    if (!token) await Promise.race([launchReady, new Promise((resolve) => setTimeout(resolve, 1200))])
    if (!token) await refreshToken()
    readyForLinks = true
    return initialLink ?? { ...launch }
  } catch (e) {
    teardown()
    throw e
  }
}
export async function initHost() {
  if (!embedded) return null
  return (initTask ??= connect())
}
export async function requestMode(mode) {
  if (
    !['inline', 'fullscreen'].includes(mode) ||
    !connected ||
    !context.availableDisplayModes?.includes(mode)
  )
    throw Error(tr('当前宿主不支持请求的显示模式'))
  const r = await request('ui/request-display-mode', { mode }, { timeout: 12000 })
  if (!['fullscreen', 'inline', 'pip'].includes(r?.mode)) throw Error(tr('宿主未确认显示模式'))
  updateContext({ displayMode: r.mode })
  if (r.mode !== mode) throw Error(tr('宿主未切换显示模式'))
  return r.mode
}
// The standard ui/message default submits a message. Only the explicit
// OpenAI draft extension supports appending without submission.
export function canAppendDraft() {
  return !!(connected && capabilities.message?.text && capabilities.experimental?.['openai/message'])
}
export async function appendHostDraft(items) {
  if (!canAppendDraft() || !items.length) throw Error(tr('宿主不支持草稿'))
  const result = await request(
    'ui/message',
    {
      role: 'user',
      content: items.map(({ title, text }) => ({ type: 'text', text, _meta: { 'openai/title': title } })),
      _meta: { 'openai/message': { target: 'active', send: false } },
    },
    { timeout: 5000 },
  )
  if (!result || result.isError) throw Error(tr('宿主未确认添加草稿'))
}
export async function sendHostMessage(text) {
  if (!getHost().canMessage) throw Error(tr('当前宿主未开放发送到会话的能力'))
  if (typeof text !== 'string' || !text.trim()) throw Error(tr('请输入消息'))
  const params = { role: 'user', content: [{ type: 'text', text }] }
  if (capabilities.experimental?.['openai/message'])
    params._meta = { 'openai/message': { target: 'active', send: true } }
  const result = await request('ui/message', params, { timeout: 30000 })
  if (!result || result.isError) throw Error(tr('宿主未确认接收消息，请检查当前对话'))
  return result
}

const encode = (buf) => {
  let binary = ''
  for (let offset = 0; offset < buf.length; offset += 8192)
    binary += String.fromCharCode(...buf.subarray(offset, offset + 8192))
  return btoa(binary)
}
const decode = (b64) => Uint8Array.from(atob(b64), (s) => s.charCodeAt(0))
async function transport(name, args, signal) {
  let grant = token
  let result = await serverTool(name, { ...args, token: grant }, signal)
  let reply = result?._meta?.['wonderfeb/reply']
  if (reply?.reopen) {
    // Expired grants are rejected before the server touches the local API.
    // Never replay a write after an ambiguous timeout or transport error.
    if (token === grant) await refreshToken()
    result = await serverTool(name, { ...args, token }, signal)
    reply = result?._meta?.['wonderfeb/reply']
  }
  if (!reply || reply.reopen) throw Error(tr('宿主未转发工作台结果，请重新打开工作台'))
  return reply
}
export function legacyCommand(path, method, body) {
  const match = path.match(
    /^\/api\/projects(?:\/([a-f0-9-]{36}))?\/(startup|product\/head|geometry)(?:\/([\w-]{1,96}))?(?:\?([^#]*))?$/,
  )
  if (!match) return null
  const [, id, action, doc, query] = match
  const command = (name, data) => ({
    path: id ? '/api/projects/' + id + '/product' : '/api/projects',
    body: JSON.stringify({ wonderfebV8: { command: name, data } }),
  })
  if (method === 'POST' && !doc && !query) {
    if (!id && action === 'startup') return command('startup', JSON.parse(body))
    if (action === 'geometry') return command('geometry', JSON.parse(body))
  }
  if (method === 'GET' && id) {
    if (action === 'product/head' && !doc && !query) return command('head', {})
    if (action === 'geometry' && doc) {
      const params = new URLSearchParams(query)
      if (
        !params.has('revision') ||
        [...params.keys()].some((k) => !['revision', 'warm'].includes(k) || params.getAll(k).length !== 1)
      )
        return null
      return command('mesh', {
        doc,
        revision: Number(params.get('revision')),
        warm: params.get('warm') !== '0',
      })
    }
  }
  return null
}
export async function hostFetch(path, options = {}) {
  if (!embedded) return fetch(path, options)
  await initHost()
  let { method = 'GET', body, signal } = options
  signal?.throwIfAborted()
  if (typeof path !== 'string' || !path.startsWith('/api/') || !['GET', 'PUT', 'POST'].includes(method))
    throw Error(tr('不支持此工作台操作'))
  if (bridgeProtocol === 8) {
    const compat = legacyCommand(path, method, body)
    if (compat) {
      path = compat.path
      body = compat.body
      method = 'POST'
    }
  }
  let result
  if (method === 'GET') {
    result = await transport('wonderfeb_ui_read', { path }, signal)
  } else {
    if (typeof body !== 'string') throw Error(tr('工作台仅支持 JSON 请求'))
    const buffer = new TextEncoder().encode(body)
    if (buffer.length > 16_500_000) throw Error(tr('请求超过 16.5 MB'))
    let upload
    if (buffer.length > CHUNK) {
      for (let offset = 0; offset < buffer.length; offset += CHUNK) {
        const part = await transport(
          'wonderfeb_ui_chunk',
          {
            direction: 'upload',
            transfer: upload,
            size: buffer.length,
            offset,
            data: encode(buffer.subarray(offset, offset + CHUNK)),
          },
          signal,
        )
        upload = part.transfer
      }
    }
    result = await transport(
      'wonderfeb_ui_write',
      { method, path, ...(upload ? { upload } : { body }) },
      signal,
    )
  }
  let data = result.body
  if (result.download) {
    if (!Number.isInteger(result.size) || result.size <= 0 || result.size > 36_000_000)
      throw Error(tr('工作台数据大小无效'))
    data = new Uint8Array(result.size)
    const download = async (offset) => {
      const part = await transport(
        'wonderfeb_ui_chunk',
        { direction: 'download', transfer: result.download, offset },
        signal,
      )
      const piece = decode(part.data)
      if (piece.length !== Math.min(CHUNK, result.size - offset)) throw Error(tr('工作台响应不完整'))
      data.set(piece, offset)
    }
    // The last read releases the server-side buffer. Fetch it only when
    // every preceding chunk has arrived, even with out-of-order replies.
    const last = Math.floor((result.size - 1) / CHUNK) * CHUNK
    let cursor = 0
    async function consume() {
      while (cursor < last) {
        const offset = cursor
        cursor += CHUNK
        await download(offset)
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, last / CHUNK) }, consume))
    await download(last)
  }
  return new Response(data, {
    status: result.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}
