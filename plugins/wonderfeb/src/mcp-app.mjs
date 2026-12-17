// MCP Apps surface. The iframe is a single immutable resource, with no browser
// dependency on an externally reachable origin or an authenticated cookie.
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { scopeInput } from './product-tools.mjs'
import { engineIds } from './engines/catalog.mjs'

export const RESOURCE_URI = 'ui://wonderfeb/workbench-v6.html'
export const MIME = 'text/html;profile=mcp-app'
const resourceMeta = {
  ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } },
  'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' },
}
const renderMeta = {
  ui: { resourceUri: RESOURCE_URI, visibility: ['model', 'app'] },
  // Codex creates mcpAppUi from the *tool* preference, not the HTML resource's default.
  'openai/ui': {
    entrypoints: [{ type: 'global' }, { type: 'thread' }],
    preferredModelDisplayMode: 'fullscreen',
  },
  'openai/outputTemplate': RESOURCE_URI,
  'openai/widgetAccessible': true,
}
const hidden = { ui: { visibility: ['app'] } }
const CHUNK = 128 * 1024,
  MAX_REQUEST = 16_500_000,
  MAX_REPLY = 36_000_000
const grant = () => randomBytes(24).toString('base64url')
const key = z.string().regex(/^[a-zA-Z0-9_-]{32}$/)
const address = z.string().max(4096)
const bytes = z
  .string()
  .max(Math.ceil(CHUNK / 3) * 4)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/)
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
export const documentInput = {
  doc: z
    .string()
    .regex(/^[A-Za-z0-9_$-]{1,96}$/)
    .optional()
    .describe('Document ID from read_product. $checks opens project verification.'),
  path: z
    .string()
    .max(1164)
    .regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/)
    .optional()
    .describe('Occurrence path in the assembly document, e.g. upper/left.'),
  view: z
    .enum([
      'product',
      'scene',
      'links',
      'motion',
      'system',
      'features',
      'wave',
      'data',
      'acceptance',
      'cad',
      'pcb',
      'schematic',
      'model',
      'assembly',
      'simulation',
      'checks',
      'engines',
    ])
    .optional(),
}
const launchInput = {
  id: z.string().uuid().optional(),
  ...documentInput,
  scope: scopeInput,
  previewJob: z.string().uuid().optional(),
  sessionId: z
    .string()
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
  engine: z.enum([...engineIds, 'quick', 'review', 'manage']).optional(),
}

export async function workbenchDocument(dist) {
  const [script, style, svg] = await Promise.all(
    ['app.js', 'app.css', 'icon.svg'].map((file) => readFile(join(dist, file), 'utf8')),
  )
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
  const js = script
    .replaceAll('/icon.svg', icon)
    .replace(/<\/script/gi, '<\\/script')
    .replaceAll('<!--', '\\x3c!--')
  const css = style.replace(/<\/style/gi, '<\\/style')
  return `<!doctype html>
<html lang="und" data-wonderfeb-app="1"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>WonderFeb</title>
<style>${css}
body{padding:var(--wf-host-top,0px) var(--wf-host-right,0px) var(--wf-host-bottom,0px) var(--wf-host-left,0px)}
.app{height:calc(100dvh - var(--wf-host-top,0px) - var(--wf-host-bottom,0px))}
</style></head><body><div id="root"><main role="status" class="empty boot">WonderFeb…</main></div><script>${js}</script></body></html>`
}

// Do not accept an origin, a credential, a header set, or arbitrary local
// routes from the view. Every action is checked again on the final request.
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const project = '/api/projects/' + uuid
const rule = (method, path, keys = []) => ({ method, path: new RegExp('^' + path + '$'), keys })
const routes = [
  rule('GET', '/api/engines', ['refresh']),
  rule('GET', '/api/context'),
  rule('POST', '/api/context'),
  rule('GET', '/api/projects'),
  rule('POST', '/api/projects'),
  rule('POST', '/api/projects/startup'),
  rule('GET', project, ['revision', 'boardId', 'enclosureId', 'simulationId']),
  rule('GET', project + '/product', ['revision']),
  rule('GET', project + '/product/history', ['doc']),
  rule('POST', '/api/projects/geometry'),
  rule('POST', project + '/geometry'),
  rule('GET', project + '/geometry/[a-zA-Z0-9_-]{1,96}', ['revision', 'warm']),
  rule('GET', project + '/product/head'),
  rule('POST', project + '/product'),
  rule('POST', project + '/product/restore'),
  rule('PUT', project),
  rule('GET', project + '/workspace', ['since', 'binding']),
  rule('POST', project + '/workspace', ['binding']),
  rule('POST', project + '/workspace/switch', ['binding']),
  rule('GET', project + '/memory'),
  rule('POST', project + '/memory'),
  rule('GET', project + '/history'),
  rule('POST', project + '/archive'),
  rule('GET', project + '/runs'),
  rule('POST', project + '/runs'),
  rule('GET', project + '/runs/' + uuid, ['detail']),
  rule('POST', project + '/runs/' + uuid + '/(?:cancel|apply)'),
]
export function validPath(method, path) {
  if (typeof path !== 'string' || path.length > 4096 || /[\x00-\x1F#\\]/.test(path)) return false
  const q = path.indexOf('?')
  const raw = q < 0 ? path : path.slice(0, q)
  const found = routes.find((r) => r.method === method && r.path.test(raw))
  if (!found) return false
  const params = new URLSearchParams(q < 0 ? '' : path.slice(q + 1))
  return [...params.keys()].every((k) => found.keys.includes(k) && params.getAll(k).length === 1)
}

function output(data) {
  // Content contains only an acknowledgement. Session data stays in tool
  // metadata, which is delivered to the view rather than added to model input.
  return { content: [{ type: 'text', text: 'WonderFeb' }], _meta: { 'wonderfeb/reply': data } }
}

export function registerWorkbench(server, { ensureService, base, dist, resolveLaunch, packedDocument }) {
  const origin = new URL(base)
  if (
    origin.hostname !== '127.0.0.1' ||
    origin.protocol !== 'http:' ||
    origin.username ||
    origin.password ||
    !origin.port
  )
    throw Error('WonderFeb 仅连接本机工作台服务')
  const tokens = new Map(),
    transfers = new Map()
  let document
  function expire() {
    const now = Date.now()
    for (const [k, t] of tokens) if (t <= now) tokens.delete(k)
    for (const [k, t] of transfers) if (!tokens.has(t.owner) || t.expires <= now) transfers.delete(k)
  }
  function room(n) {
    let allocated = 0
    for (const t of transfers.values()) allocated += t.size
    if (transfers.size >= 32 || allocated + n > 64_000_000)
      throw Error('工作台同时传输的数据过多，请稍后重试')
  }
  function getTransfer(id, token, direction) {
    const t = transfers.get(id)
    if (!t || t.owner !== token || t.direction !== direction) throw Error('传输已过期，请重试')
    t.expires = Date.now() + 90000
    return t
  }
  const renew = (token) => tokens.set(token, Date.now() + 12 * 3600 * 1000)
  function checked(callback) {
    return async (args) => {
      expire()
      if (!tokens.has(args.token)) return output({ reopen: true })
      renew(args.token)
      try {
        return output(await callback(args))
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e.message || '本机工作台调用失败' }] }
      }
    }
  }
  async function call({ token, path, method = 'GET', body, upload }) {
    if (!validPath(method, path)) throw Error('工作台请求的路径或方法未开放')
    if (body !== undefined && upload) throw Error('请只提供一种请求体')
    if (upload) {
      const t = getTransfer(upload, token, 'upload')
      transfers.delete(upload)
      if (t.cursor !== t.size) throw Error('请求体传输不完整')
      body = t.data.toString('utf8')
    }
    if (method !== 'GET') {
      if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_REQUEST)
        throw Error('工作台请求应为 16.5 MB 以内的 JSON')
      JSON.parse(body)
    }
    await ensureService()
    const res = await fetch(new URL(path, origin), {
      method,
      redirect: 'error',
      headers: { 'X-WonderFeb': '1', 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(60000),
    })
    const size = Number(res.headers.get('content-length'))
    if (size > MAX_REPLY) throw Error('工作台响应过大')
    const data = Buffer.from(await res.arrayBuffer())
    if (data.length > MAX_REPLY) throw Error('工作台响应过大')
    if (data.length <= CHUNK) return { status: res.status, body: data.toString('utf8') }
    room(data.length)
    const id = grant()
    transfers.set(id, {
      direction: 'download',
      owner: token,
      size: data.length,
      data,
      expires: Date.now() + 90000,
    })
    return { status: res.status, download: id, size: data.length }
  }
  server.registerResource(
    'WonderFeb',
    RESOURCE_URI,
    {
      title: 'WonderFeb',
      mimeType: MIME,
      description: '原理图、PCB、3D 装配和电路验证',
      _meta: resourceMeta,
    },
    async (uri) => {
      document ??= packedDocument ? packedDocument() : await workbenchDocument(dist)
      return { contents: [{ uri: uri.href, mimeType: MIME, text: document, _meta: resourceMeta }] }
    },
  )
  server.registerTool(
    'wonderfeb_workbench',
    {
      title: 'WonderFeb',
      description:
        'Show the interactive WonderFeb hardware workbench in this MCP Apps host. Opens the supplied project or the current project. Accepts {} from sidebar and thread entrypoints.',
      inputSchema: launchInput,
      annotations,
      _meta: renderMeta,
    },
    async (args) => {
      expire()
      while (tokens.size >= 64) tokens.delete(tokens.keys().next().value)
      const token = grant()
      renew(token)
      const { scope, ...options } = args
      if (!args.id && resolveLaunch) Object.assign(options, await resolveLaunch())
      const launch = {
        ...options,
        ...Object.fromEntries(Object.entries(scope ?? {}).map(([k, v]) => [k, v ?? ''])),
        ...(args.engine ? { view: 'engines' } : {}),
      }
      return {
        content: [
          {
            type: 'text',
            text: 'WonderFeb MCP App 已就绪。请在当前会话显示原生工作台，保留现有输入内容。',
          },
        ],
        structuredContent: launch,
        _meta: { 'wonderfeb/grant': token, 'wonderfeb/protocol': 11 },
      }
    },
  )
  server.registerTool(
    'wonderfeb_ui_read',
    {
      title: '读取工作台',
      description: 'Read an allowed WonderFeb view endpoint.',
      inputSchema: { token: key, path: address },
      _meta: hidden,
      annotations,
    },
    checked(call),
  )
  server.registerTool(
    'wonderfeb_ui_write',
    {
      title: '提交工作台操作',
      description:
        'Submit a user-initiated WonderFeb action. May update a saved design or start an agent turn.',
      inputSchema: {
        token: key,
        path: address,
        method: z.enum(['PUT', 'POST']),
        body: z.string().max(CHUNK).optional(),
        upload: key.optional(),
      },
      _meta: hidden,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    checked(call),
  )
  server.registerTool(
    'wonderfeb_ui_chunk',
    {
      title: '工作台数据传输',
      description: 'Transfer a bounded piece of a JSON request or response inside the same view session.',
      inputSchema: {
        token: key,
        direction: z.enum(['upload', 'download']),
        transfer: key.optional(),
        offset: z.number().int().min(0).max(MAX_REPLY),
        size: z.number().int().min(1).max(MAX_REQUEST).optional(),
        data: bytes.optional(),
      },
      _meta: hidden,
      annotations: { ...annotations, readOnlyHint: false },
    },
    checked(({ direction, token, offset, transfer, size, data }) => {
      if (direction === 'download') {
        const t = getTransfer(transfer, token, direction)
        if (offset >= t.size || offset % CHUNK) throw Error('无效的读取位置')
        const end = Math.min(t.size, offset + CHUNK)
        if (end === t.size) transfers.delete(transfer)
        return { data: t.data.subarray(offset, end).toString('base64') }
      }
      if (!transfer) {
        if (offset !== 0 || !size) throw Error('请求体大小无效')
        room(size)
        transfer = grant()
        transfers.set(transfer, {
          direction,
          owner: token,
          cursor: 0,
          size,
          data: Buffer.alloc(size),
          expires: Date.now() + 90000,
        })
      }
      const t = getTransfer(transfer, token, direction)
      const piece = Buffer.from(data || '', 'base64')
      if (t.cursor !== offset || !piece.length || piece.length > CHUNK || offset + piece.length > t.size)
        throw Error('无效的数据片段')
      piece.copy(t.data, offset)
      t.cursor += piece.length
      return { transfer }
    }),
  )
}
