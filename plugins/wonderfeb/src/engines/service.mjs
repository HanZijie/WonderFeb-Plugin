import { sameScope, targetScope, legacyCommands } from '../scope.mjs'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import { geometryKey } from '../cad-key.mjs'
import { preview } from '../edit.mjs'
import { validate } from '../validate.mjs'
import { catalog, engineIds, reviewIds } from './catalog.mjs'
import { context } from './runtime.mjs'
import * as solidcraft from './assembly.mjs'
import * as kicad from './kicad.mjs'
import * as mechanical from './mechanical.mjs'
import * as routing from './routing.mjs'
import * as spice from './spice.mjs'
import * as tscircuit from './tscircuit.mjs'

export const adapters = {
  solidcraft,
  'kicad-drc': kicad,
  'kicad-erc': kicad,
  'kicad-tools': kicad,
  cadquery: mechanical,
  freecad: mechanical,
  stepup: mechanical,
  ngspice: spice,
  freerouting: routing,
  tscircuit,
}
const now = () => new Date().toISOString()
const fail = (status, message) => {
  throw Object.assign(Error(message), { status })
}
const fields =
  'job,id,revision,engine,version,created,ended,state,summary,config,digest,batch,counts,acceptance'
const unpack = (row) => {
  if (!row) fail(404, '找不到本次运行')
  const { config, ...meta } = row
  const options = JSON.parse(config)
  if (!options.scope && options.operations) options.operations = legacyCommands(options.operations)
  return {
    ...meta,
    acceptance: meta.acceptance ? JSON.parse(meta.acceptance) : null,
    counts: meta.counts ? JSON.parse(meta.counts) : null,
    options,
  }
}
const isObject = (o) => o && typeof o === 'object' && !Array.isArray(o)
const digest = (p) =>
  createHash('sha256')
    .update(JSON.stringify(validate(p)))
    .digest('hex')
export class EngineService {
  constructor(store, engines = adapters) {
    this.store = store
    this.db = store.db
    this.adapters = engines
    this.cache = new Map()
    this.queue = []
    this.active = new Map()
    this.db.exec(`CREATE TABLE IF NOT EXISTS runs(
      job TEXT PRIMARY KEY,id TEXT NOT NULL,revision INTEGER NOT NULL,engine TEXT NOT NULL,
      version TEXT DEFAULT '',created TEXT NOT NULL,ended TEXT,state TEXT NOT NULL,
      summary TEXT NOT NULL,config TEXT NOT NULL,digest TEXT NOT NULL,result BLOB);
      CREATE INDEX IF NOT EXISTS by_project ON runs(id,created DESC)`)
    const names = this.db
      .prepare('PRAGMA table_info(runs)')
      .all()
      .map((c) => c.name)
    for (const key of ['counts', 'batch', 'acceptance'])
      if (!names.includes(key)) this.db.exec('ALTER TABLE runs ADD COLUMN ' + key + ' TEXT')
  }
  // Called only by the HTTP server after obtaining its exclusive listening port.
  recover() {
    this.db
      .prepare(
        "UPDATE runs SET state='failed',ended=?,summary='服务上次退出时任务未完成，请重试' WHERE state IN ('queued','running')",
      )
      .run(now())
  }
  async inspect(engine, refresh = false) {
    const saved = this.cache.get(engine)
    if (!refresh && saved && saved.until > Date.now()) return saved.task
    const task = Promise.resolve()
      .then(() => this.adapters[engine].probe(engine))
      .catch((e) => ({ available: false, version: '', detail: e.message }))
    this.cache.set(engine, { task, until: Date.now() + 60000 })
    return task
  }
  async status(refresh = false) {
    return Promise.all(catalog.map(async (e) => ({ ...e, ...(await this.inspect(e.id, refresh)) })))
  }
  list(id) {
    return this.db
      .prepare('SELECT ' + fields + ' FROM runs WHERE id=? ORDER BY created DESC,rowid DESC LIMIT 80')
      .all(id)
      .map(unpack)
  }
  read(id, job, detail = true) {
    const row = this.db
      .prepare('SELECT ' + fields + (detail ? ',result' : '') + ' FROM runs WHERE job=? AND id=?')
      .get(job, id)
    if (row?.result) row.result = JSON.parse(gunzipSync(row.result))
    return unpack(row)
  }
  review(id, revision, scope) {
    scope = this.store.board(id, revision, scope).scope
    if (
      this.list(id).some(
        (r) => r.revision === revision && sameScope(scope, r.options.scope) && r.batch && !r.ended,
      )
    )
      fail(409, '这个版本已在复核中')
    if (this.queue.length + reviewIds.length > 12) fail(429, '正在运行的任务较多，请稍后重试')
    const batch = randomUUID()
    return {
      id,
      revision,
      batch,
      jobs: reviewIds.map((engine) => this.start({ id, revision, engine, scope }, batch)),
    }
  }
  start({ id, revision, engine, options = {}, scope }, batch = null) {
    if (!engineIds.includes(engine)) fail(400, '不支持的引擎')
    if (!isObject(options) || JSON.stringify(options).length > 128000) fail(400, '参数无效或过大')
    if (!Number.isSafeInteger(revision) || revision < 1) fail(400, '必须指定已保存的项目版本')
    if (this.queue.length >= 12) fail(429, '任务较多，请稍后重试')
    const project = this.store.board(id, revision, scope)
    const config = { ...options, scope: project.scope }
    const job = randomUUID()
    this.db
      .prepare(
        "INSERT INTO runs(job,id,revision,engine,created,state,summary,config,digest,batch) VALUES(?,?,?,?,?,'queued','排队中',?,?,?)",
      )
      .run(job, id, revision, engine, now(), JSON.stringify(config), digest(project), batch)
    this.queue.push({ id, job, engine, project, options })
    this.next()
    return this.read(id, job, false)
  }
  next() {
    while (this.active.size < 2 && this.queue.length) {
      const entry = this.queue.shift()
      const controller = new AbortController()
      this.active.set(entry.job, controller)
      this.perform(entry, controller)
        .catch((error) => console.error('WonderFeb engine:', error.message))
        .finally(() => {
          this.active.delete(entry.job)
          this.next()
        })
    }
  }
  cancel(id, job) {
    const existing = this.read(id, job, false)
    if (existing.state === 'queued') {
      this.queue = this.queue.filter((e) => e.job !== job)
      this.db
        .prepare("UPDATE runs SET state='cancelled',ended=?,summary='已取消' WHERE job=?")
        .run(now(), job)
    } else if (existing.state === 'running') this.active.get(job)?.abort()
    return this.read(id, job, false)
  }
  async perform({ id, job, project, engine, options }, controller) {
    const { signal } = controller
    const timer = setTimeout(() => controller.abort('timeout'), 240000)
    let dir
    try {
      this.db.prepare("UPDATE runs SET state='running',summary='正在运行' WHERE job=?").run(job)
      const identity = await this.inspect(engine)
      signal.throwIfAborted()
      if (!identity.available) throw Error(identity.detail || '此引擎尚未就绪')
      this.db.prepare('UPDATE runs SET version=? WHERE job=?').run(String(identity.version || ''), job)
      dir = await mkdtemp(join(tmpdir(), 'wonderfeb-'))
      const result = await this.adapters[engine].run(engine, project, options, context(dir, signal))
      signal.throwIfAborted()
      if (!result?.summary) throw Error('引擎没有返回结果')
      if (result.candidate) result.candidate = validate(result.candidate)
      const body = Buffer.from(JSON.stringify(result))
      if (body.length > 32000000) throw Error('结果超过 32 MB，请简化模型')
      const counts = {
        errors: result.issues?.filter((i) => i.severity === 'error').length || 0,
        warnings: result.issues?.filter((i) => i.severity === 'warning').length || 0,
        notes: result.warnings?.length || 0,
      }
      this.db
        .prepare(
          "UPDATE runs SET state='done',ended=?,summary=?,result=?,counts=?,acceptance=? WHERE job=?",
        )
        .run(
          now(),
          result.summary,
          gzipSync(body, { level: 2 }),
          JSON.stringify(counts),
          result.acceptance ? JSON.stringify(result.acceptance) : null,
          job,
        )
    } catch (e) {
      const stopped = signal.aborted,
        timeout = signal.reason === 'timeout'
      const message = timeout
        ? '运行时间超过 4 分钟'
        : stopped
          ? '已取消'
          : String(e.message || e).slice(0, 1600)
      this.db
        .prepare('UPDATE runs SET state=?,ended=?,summary=? WHERE job=?')
        .run(stopped && !timeout ? 'cancelled' : 'failed', now(), message, job)
    } finally {
      clearTimeout(timer)
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      // Retain recent results separately from the permanent design history.
      this.db
        .prepare(
          'DELETE FROM runs WHERE id=? AND job IN (SELECT job FROM runs WHERE id=? AND ended IS NOT NULL ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET 80)',
        )
        .run(id, id)
    }
  }
  apply(id, job, revision, operations) {
    const run = this.read(id, job)
    if (run.state !== 'done' || !run.result) fail(400, '此次运行没有可采用的设计')
    if (run.revision !== revision || this.store.row(id).revision !== revision)
      fail(409, '设计已变化，请在当前版本重新计算')
    const current = this.store.read(id, revision, run.options.scope)
    if (!run.options.scope) operations = legacyCommands(operations)
    if (digest(current) !== run.digest) fail(409, '设计已变化，请在当前版本重新计算')
    let candidate = run.result.candidate
    if (operations !== undefined) {
      if (
        run.engine !== 'solidcraft' ||
        !Array.isArray(operations) ||
        !operations.length ||
        geometryKey(operations) !== geometryKey(run.options?.operations)
      )
        fail(409, '几何操作与本次重建不一致，请重新预览')
      // Revalidate lock rules in their original order, including indirect dependencies.
      candidate = preview(current, operations)
    }
    if (!candidate) fail(400, '此次运行没有可采用的设计')
    const name = catalog.find((e) => e.id === run.engine).name
    return this.store.save(
      id,
      revision,
      {
        ...candidate,
        scope:
          run.engine === 'solidcraft'
            ? targetScope(current.scope, operations ?? run.options.operations)
            : current.scope,
      },
      name,
      '采用 ' + name + ' 方案 · ' + job.slice(0, 8),
    )
  }
}
export async function engineRoute(service, path, url, method, obj, reply) {
  if (path === '/api/engines' && method === 'GET')
    return reply(200, await service.status(url.searchParams.get('refresh') === '1'))
  const match = path.match(
    /^\/api\/projects\/([a-f0-9-]+)\/runs(?:\/([a-f0-9-]+)(?:\/(cancel|apply))?)?$/,
  )
  if (!match) return reply(404, { error: '未知引擎请求' })
  const [, id, job, action] = match
  if (method === 'GET' && !action)
    return reply(
      200,
      job ? service.read(id, job, url.searchParams.get('detail') !== '0') : service.list(id),
    )
  if (method === 'POST') {
    if (!job && obj.review === true) return reply(202, service.review(id, obj.revision, obj.scope))
    if (!job) return reply(202, service.start({ ...obj, id }))
    if (action === 'cancel') return reply(200, service.cancel(id, job))
    if (action === 'apply') return reply(200, service.apply(id, job, obj.revision, obj.operations))
  }
  return reply(405, { error: '无效操作' })
}
