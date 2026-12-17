import { startupProject } from './launch.mjs'
import {
  geometryFor,
  geometryCommand,
  enableProjectionCache,
  closeProjectionCache,
  preheatGeometry,
} from './native-geometry.mjs'
import { readReferences } from './canvas-references.mjs'
import { WorkspaceStore } from './workspace-store.mjs'
import { productSelection } from './product-context.mjs'
import { makeProduct, mergeView } from './product.mjs'
import { queryScope } from './scope.mjs'
import { ChatService, chatRoute } from './chat.mjs'
import { preview } from './edit.mjs'
import { trustedRoots, designContext } from './workbench.mjs'
import { engineIds } from './engines/catalog.mjs'
import { EngineService, engineRoute } from './engines/service.mjs'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { Store } from './store.mjs'

const dist = typeof __dirname === 'string' ? __dirname : join(dirname(process.argv[1]), '../dist')
// Static browser assets are small relative to a model and must not depend
// on this version's cache still being present on a subsequent request.
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'application/javascript']],
  ['/app.css', ['app.css', 'text/css']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
])
for (const [path, [file, mime]] of assets) assets.set(path, [readFileSync(join(dist, file)), mime])
// Older open sessions compare the single version number literally. The
// installer records the legacy UI it had to restore, if any. Modern clients
// negotiate via the protocols field and do not require a particular release.
const priorUI = (version) => existsSync(join(dist, '../..', version, '.wonderfeb-ui-assets'))
const compat = ['0.8.2', '0.8.1', '0.8.0'].some(priorUI) ? 8 : priorUI('0.9.0') ? 9 : 10
const port = Number(process.env.WONDERFEB_PORT || 41774),
  host = '127.0.0.1'
const origin = 'http://' + host + ':' + port
const store = new Store()
enableProjectionCache(store)
const service = new EngineService(store)
const workspaces = new WorkspaceStore(store)
const roots = trustedRoots(dist)
const chat = new ChatService({
  store,
  roots: () => roots,
  engines: service,
  preview,
  prompt: (args) => designContext(args, service),
})
let active = Date.now(),
  context = null
const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  )
  function reply(status, data) {
    res.statusCode = status
    res.end(JSON.stringify(data))
  }
  try {
    if (
      req.headers.host !== host + ':' + port ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')
    )
      return reply(403, { error: '仅允许从本机工作台访问' })
    const url = new URL(req.url, origin),
      path = url.pathname
    const get = req.method === 'GET'
    if (get && assets.has(path)) {
      const [data, mime] = assets.get(path)
      res.setHeader('Content-Type', mime + '; charset=utf-8')
      return res.end(data)
    }
    if (get && path === '/health')
      return reply(200, {
        service: 'wonderfeb',
        version: compat,
        protocols: [8, 9, 10, 11],
        release: '1.0.0',
      })
    if (req.headers['x-wonderfeb'] !== '1') return reply(403, { error: '请求缺少工作台标记' })
    active = Date.now()
    let obj
    if (!get) {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
        return reply(415, { error: '仅接受 JSON' })
      const chunks = []
      let len = 0
      for await (const chunk of req) {
        if ((len += chunk.length) > 16_500_000) return reply(413, { error: '数据超过 16.5 MB' })
        chunks.push(chunk)
      }
      obj = JSON.parse(Buffer.concat(chunks))
    }
    if (/^\/api\/projects\/[a-f0-9-]+\/chat(?:\/|$)/.test(path))
      return await chatRoute(chat, path, url, req.method, obj, reply)
    const projectRoute = path.match(
      /^\/api\/projects\/([a-f0-9-]+)\/(workspace|memory)(?:\/(switch|references))?$/,
    )
    if (projectRoute) {
      const [, id, resource, action] = projectRoute
      if (resource === 'memory' && !action) {
        if (get) return reply(200, chat.profile(id).memory)
        if (req.method === 'POST')
          return reply(
            200,
            store.transaction(() => chat.memory(id, obj)),
          )
      }
      if (resource === 'workspace') {
        const link = workspaces.bindingFor(id)
        const key = url.searchParams.get('binding')
        if (key && key !== link?.key)
          return reply(409, { error: '项目关联已变更，请从当前 Codex 项目重新打开。' })
        const binding = link ? { key: link.key, id, enabled: link.enabled } : null
        if (action === 'references' && req.method === 'POST')
          return reply(200, workspaces.saveReferenceBatch(id, obj))
        if (action === 'switch' && req.method === 'POST') {
          const enabled = workspaces.setProjectEnabled(id, obj.enabled)
          return reply(200, { id, enabled, binding: binding && { ...binding, enabled } })
        }
        const enabled = workspaces.projectEnabled(id)
        if (get && !action) {
          const since = url.searchParams.get('since')
          if (since !== null) {
            const row = store.db.prepare('SELECT version FROM wf_workspaces WHERE id=?').get(id)
            if (String(row?.version ?? 0) === since)
              return reply(200, { id, version: Number(since), enabled, binding })
          }
          return reply(200, { ...workspaces.read(id), enabled, binding })
        }
        if (req.method === 'POST' && !action) {
          if (!enabled) return reply(409, { error: '该项目的工作台已关闭' })
          const { version, updatedAt, clientId } = workspaces.save(id, obj)
          return reply(200, { id, version, updatedAt, clientId })
        }
      }
      return reply(405, { error: '不支持此工作区操作' })
    }
    if (path === '/api/engines' || path.includes('/runs'))
      return await engineRoute(service, path, url, req.method, obj, reply)
    if (path === '/api/context') {
      if (get) return reply(200, context)
      if (req.method === 'POST') {
        const p = store.read(obj.id, null, obj.scope)
        const selected =
          p.components?.some((c) => c.ref === obj.selected) ||
          p.traces?.some((t) => t.id === obj.selected) ||
          p.mechanical?.parts?.some((t) => t.id === obj.selected) ||
          ['board', 'base', 'lid'].includes(obj.selected)
            ? obj.selected
            : null
        if (
          p.revision === obj.revision &&
          [
            'product',
            'cad',
            'pcb',
            'schematic',
            'model',
            'assembly',
            'simulation',
            'checks',
            'engines',
            'wave',
            'data',
            'acceptance',
            'shape',
            'features',
          ].includes(obj.view)
        ) {
          context = {
            id: p.id,
            name: p.name,
            revision: p.revision,
            view: obj.view,
            scope: p.scope,
            boardName: p.boardName,
            engine: [...engineIds, 'review', 'manage', 'quick'].includes(obj.engine) ? obj.engine : null,
            selected,
            references: readReferences(obj.references),
            selection: productSelection(
              store.readProduct(p.id, p.revision),
              {
                ...obj.selection,
                view: obj.selection?.view ?? obj.view,
                selected: obj.selection?.selected ?? selected,
              },
              obj.view === 'product' ? undefined : p,
            ),
            split: !!obj.split,
            lastSeen: new Date().toISOString(),
          }
        }
        return reply(200, { ok: true })
      }
    }
    // The 0.8 UI bridge predates the dedicated native geometry routes.
    // Accept only typed project commands here; never proxy a URL supplied
    // by the iframe. Use the exact same validation and conflict checks.
    if (req.method === 'POST' && obj?.wonderfebV8) {
      const match = path.match(/^\/api\/projects(?:\/([a-f0-9-]+)\/product)?$/)
      if (!match) return reply(400, { error: '旧版项目请求路径错误' })
      const id = match[1]
      const { command, data } = obj.wonderfebV8
      if (!id && command === 'startup') return reply(200, startupProject(store, data.key))
      if (id && command === 'head') {
        const row = store.db
          .prepare('SELECT revision FROM versions WHERE id=? ORDER BY revision DESC LIMIT 1')
          .get(id)
        return row ? reply(200, row) : reply(404, { error: '项目不存在' })
      }
      if (id && command === 'mesh' && typeof data.doc === 'string' && Number.isSafeInteger(data.revision))
        return reply(200, await geometryFor(store, id, data.doc, data.revision, data.warm !== false))
      if (command === 'geometry') {
        if (id && data.action === 'warm')
          return reply(200, await preheatGeometry(store, id, data.doc, data.revision, data.geometryId))
        const result = await geometryCommand(store, id, data)
        return reply(200, result.product ?? result)
      }
      return reply(400, { error: '不支持的旧版项目操作' })
    }
    if (path === '/api/projects/startup' && req.method === 'POST')
      return reply(200, startupProject(store, obj.key))
    if (path === '/api/projects') {
      if (get) return reply(200, store.list())
      if (req.method === 'POST') {
        if (obj.copyFrom) {
          let source = store.readProduct(obj.copyFrom, obj.revision)
          if (obj.local) source = mergeView(source, obj.local, obj.local.scope)
          return reply(201, store.create({ ...source, name: obj.name }))
        }
        return reply(
          201,
          store.create(
            obj.template && !obj.board && !obj.schemaVersion ? makeProduct(obj.name, obj.template) : obj,
          ),
        )
      }
    }
    const geometryRoute = path.match(/^\/api\/projects(?:\/([a-f0-9-]+))?\/geometry(?:\/([\w-]+))?$/)
    if (geometryRoute) {
      const [, id, doc] = geometryRoute
      if (get && id && doc)
        return reply(
          200,
          await geometryFor(
            store,
            id,
            doc,
            url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : null,
            url.searchParams.get('warm') !== '0',
          ),
        )
      if (req.method === 'POST' && !doc) {
        if (id && obj.action === 'warm')
          return reply(200, await preheatGeometry(store, id, obj.doc, obj.revision, obj.geometryId))
        const data = await geometryCommand(store, id, obj)
        return reply(200, data.product ?? data)
      }
      return reply(405, { error: '原生几何请求无效' })
    }
    // A view needs one revision number, never an inventory of CAD payloads.
    const head = path.match(/^\/api\/projects\/([a-f0-9-]+)\/product\/head$/)
    if (get && head) {
      const row = store.db
        .prepare('SELECT revision FROM versions WHERE id=? ORDER BY revision DESC LIMIT 1')
        .get(head[1])
      return row ? reply(200, row) : reply(404, { error: '项目不存在' })
    }
    const productRoute = path.match(/^\/api\/projects\/([a-f0-9-]+)\/product(?:\/(history|restore))?$/)
    if (productRoute) {
      const [, id, action] = productRoute
      if (get && !action)
        return reply(
          200,
          store.readProduct(
            id,
            url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : null,
          ),
        )
      if (get && action === 'history')
        return reply(200, store.designHistory(id, url.searchParams.get('doc')))
      if (req.method === 'POST' && action === 'restore')
        return reply(200, store.restore(id, obj.revision, obj.restore, '工作台', obj.doc))
      if (req.method === 'POST' && !action)
        return reply(200, store.editProduct(id, obj.revision, obj.operations, '工作台', obj.note))
    }
    const m = path.match(/^\/api\/projects\/([a-f0-9-]+)(?:\/(history|archive))?$/)
    if (m) {
      const [, id, action] = m
      if (get && action === 'history') return reply(200, store.history(id))
      if (req.method === 'POST' && action === 'archive')
        return reply(200, store.archive(id, !!obj.archived))
      if (!action && get)
        return reply(
          200,
          store.read(
            id,
            url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : null,
            queryScope(url.searchParams),
          ),
        )
      if (!action && req.method === 'PUT')
        return reply(200, store.save(id, obj.revision, obj.project, '工作台', obj.note))
    }
    reply(404, { error: '没有此接口' })
  } catch (e) {
    reply(e.status || 400, { error: e.message })
  }
})
server.on('error', (e) => {
  console.error(e.message)
  process.exit(1)
})
server.listen(port, host, () => {
  service.recover()
  chat.recover()
  console.log('WonderFeb ' + origin)
})
let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  server.close()
  await chat.close()
  await closeProjectionCache(store)
  store.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
if (process.argv.includes('--idle-exit'))
  setInterval(() => {
    if (Date.now() - active > 12 * 3600 * 1000) shutdown()
  }, 60000).unref()
