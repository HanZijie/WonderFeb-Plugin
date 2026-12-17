// Native sources and feature history live in the product snapshot. Cached
// tessellations are disposable and are never used as operands for modelling.
import { z } from 'zod'
import { ProjectionCache } from './native-projection.mjs'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import { mechanicalLocation } from './engines/locations.mjs'
import { enginesDir, execute } from './engines/runtime.mjs'
import { nativeFeatures, nativeStats, identifier, sha, filename } from './native-schema.mjs'
import { prepareSource, sourceBytes, shapeKey, unpack } from './native-source.mjs'
import { collections, makeProduct, editProduct } from './product.mjs'

const revision = z.number().int().positive()
const common = {
  revision: revision.optional(),
  doc: identifier.optional(),
  geometryId: sha.optional(),
  commit: z.boolean().optional(),
}
const input = z.discriminatedUnion('action', [
  z
    .object({
      ...common,
      action: z.literal('import'),
      filename,
      source: z.string().max(16_000_000),
      name: z.string().trim().min(1).max(100).optional(),
      material: z.string().trim().min(1).max(80).optional(),
      features: nativeFeatures.optional(),
      assemblyId: identifier.optional(),
      instanceId: identifier.optional(),
      tolerance: z.number().min(0.001).max(5).optional(),
    })
    .strict(),
  z
    .object({ ...common, action: z.literal('edit'), revision, doc: identifier, features: nativeFeatures })
    .strict(),
  z
    .object({
      action: z.literal('project'),
      revision,
      doc: identifier,
      geometryId: sha,
      faceIndex: z.number().int().nonnegative(),
      point: z.tuple([z.number(), z.number(), z.number()]),
    })
    .strict(),
])
const fail = (reason, status = 400) => {
  throw Object.assign(Error(reason), { status })
}
const checkVersion = (p, r) => {
  if (!p || p.revision !== r) fail('整机版本已变化，请重新读取选点和设计', 409)
}
export function nativeDocument(p, id) {
  const doc = p.parts.find((d) => d.id === id)
  if (!doc?.part.native) fail('请选择已导入的原生几何零件', 404)
  return doc
}
const waiting = []
let running = 0
async function kernel(native, features, pick, tolerance, verify) {
  if (running >= 3) {
    if (waiting.length >= 32) fail('几何内核繁忙，请稍后重试', 429)
    await new Promise((resolve) => waiting.push(resolve))
  }
  running++
  let dir
  try {
    dir = await mkdtemp(join(tmpdir(), 'wf-occt-'))
    const { python } = mechanicalLocation('ocp')
    const source = 'source.' + native.format
    await writeFile(join(dir, source), sourceBytes(native), { mode: 0o600 })
    await writeFile(
      join(dir, 'input.json'),
      JSON.stringify({ action: pick ? 'project' : 'build', source, features, pick, tolerance, verify }),
    )
    await execute(
      python,
      ['-I', '-B', join(enginesDir, 'native_geometry.py'), 'input.json', 'output.json'],
      {
        cwd: dir,
        env: {
          HOME: dir,
          TMPDIR: dir,
          XDG_CACHE_HOME: dir,
          OMP_NUM_THREADS: '2',
          OPENBLAS_NUM_THREADS: '1',
        },
        allow: [0, 1],
        timeout: 48000,
        maxBuffer: 2_000_000,
      },
    ).catch((e) => {
      fail(
        ['ENOENT', 'EACCES', 'EPERM'].includes(e.code) ||
          /ModuleNotFoundError|ImportError/.test(e.stderr || '')
          ? 'OCP · WONDERFEB_CADQUERY_PYTHON · wonderfeb doctor'
          : 'OCCT · ' + e.message,
      )
    })
    const output = await readFile(join(dir, 'output.json'), 'utf8').catch(() =>
      fail('几何内核没有返回结果，请检查 CadQuery 的 OCP 环境'),
    )
    const data = JSON.parse(output)
    if (data.error) fail('OCCT · ' + data.error)
    if (!pick) nativeStats.parse(data.stats)
    return data
  } finally {
    running--
    waiting.shift()?.()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
}
const active = new WeakMap()
async function rebuild(store, native, features, tolerance, verify) {
  const geometryId = shapeKey(native, features)
  const db = store.db
  db.exec('CREATE TABLE IF NOT EXISTS wf_geometry_cache(hash TEXT PRIMARY KEY,data BLOB NOT NULL)')
  const key = geometryId + '/' + tolerance + (verify ? '/' + native.geometryId : '')
  const cached = db.prepare('SELECT data FROM wf_geometry_cache WHERE hash=?').get(key)
  if (cached) {
    try {
      return JSON.parse(gunzipSync(cached.data, { maxOutputLength: 35_000_000 }))
    } catch {
      db.prepare('DELETE FROM wf_geometry_cache WHERE hash=?').run(key)
    }
  }
  if (!active.has(db)) active.set(db, new Map())
  const pending = active.get(db)
  if (!pending.has(key))
    pending.set(
      key,
      kernel(native, features, null, tolerance, verify)
        .then((data) => {
          const result = { geometryId, ...data }
          const compressed = gzipSync(JSON.stringify(result), { level: 1 })
          db.prepare('INSERT OR REPLACE INTO wf_geometry_cache VALUES(?,?)').run(key, compressed)
          db.exec(
            'DELETE FROM wf_geometry_cache WHERE rowid IN (SELECT rowid FROM (SELECT rowid,sum(length(data)) OVER (ORDER BY rowid DESC) AS bytes FROM wf_geometry_cache) WHERE bytes>96000000)',
          )
          return result
        })
        .finally(() => pending.delete(key)),
    )
  return pending.get(key)
}
const caches = new WeakMap()
export function enableProjectionCache(store, options) {
  if (!caches.has(store.db)) caches.set(store.db, new ProjectionCache(options))
  return caches.get(store.db)
}
export async function closeProjectionCache(store) {
  const pool = caches.get(store.db)
  await pool?.close()
}
const projectionKey = (id, doc, geometryId) => JSON.stringify([id, doc, geometryId])
function warmProjection(store, id, revision, doc, part) {
  const pool = caches.get(store.db)
  pool?.warm(projectionKey(id, doc, part.native.geometryId), part, revision)
}
export async function geometryFor(store, id, doc, revision = null, warm = true) {
  const p = store.readProduct(id, revision)
  const { part } = nativeDocument(p, doc)
  const result = await rebuild(store, part.native, part.features, part.native.stats.tolerance)
  if (warm) warmProjection(store, id, p.revision, doc, part)
  return result
}
function projectionSource(store, id, args) {
  // Geometry and document metadata are immutable for a given project
  // revision. Check the lightweight revision index on *every* request and
  // again after OCCT completes. Decode the full product only on a cache miss.
  const head = store.db.prepare('SELECT revision FROM versions WHERE id=? ORDER BY revision DESC LIMIT 1')
  const check = () => checkVersion(head.get(id), args.revision)
  check()
  const load = () => {
    check()
    const { part } = nativeDocument(store.readProduct(id, args.revision), args.doc)
    if (args.geometryId !== part.native.geometryId) fail('此面的几何版本已变化，请重新选点', 409)
    return part
  }
  return { load, check, key: projectionKey(id, args.doc, args.geometryId), pool: caches.get(store.db) }
}

// Warm a cached browser mesh without transferring any mesh data. This returns
// as soon as work is scheduled. All subsequent picks wait on the same worker.
export async function preheatGeometry(store, id, doc, revision, geometryId) {
  if (!identifier.safeParse(doc).success || !sha.safeParse(geometryId).success)
    fail('请指定原生零件和几何版本')
  const { pool, key, load } = projectionSource(store, id, { doc, revision, geometryId })
  if (!pool) fail('投影缓存未启用', 503)
  const worker = pool.worker(key, load, revision)
  return worker ? { warming: !worker.loaded } : { warming: false, busy: true }
}
export async function projectToFace(store, id, args) {
  const { pool, key, load, check } = projectionSource(store, id, args)
  const pick = { faceIndex: args.faceIndex, point: args.point }
  let result
  if (pool) {
    result = await pool.query(key, load, pick, args.revision)
  } else {
    const { native, features } = load()
    result = await kernel(native, features, pick)
  }
  check()
  return { ...result, geometryId: args.geometryId, doc: args.doc, revision: args.revision }
}
function newId(p, native) {
  const base = 'cad_' + native.sha256.slice(0, 10)
  const taken = new Set(collections.flatMap((k) => p[k].map((d) => d.id)))
  let key = base
  for (let i = 2; taken.has(key); i++) key = base + '_' + i
  return key
}
function verifyAnchors(doc, features) {
  const previous = doc.part.features,
    anchors = []
  for (const f of features) {
    if (!f.anchor) continue
    // Previously accepted anchors are fixed local construction coordinates.
    const existing = previous.find((old) => old.id === f.id)
    if (existing?.anchor && JSON.stringify(existing.anchor) === JSON.stringify(f.anchor)) continue
    if (
      f.anchor.geometryId !== doc.part.native.geometryId ||
      f.anchor.faceIndex >= doc.part.native.stats.faces
    )
      fail('特征锚点不属于当前零件几何，请重新选点', 409)
    anchors.push(f.anchor)
  }
  if (anchors.length) return { features: previous, anchors }
}
export async function geometryCommand(store, id, raw, author = '工作台') {
  const parsed = input.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    fail('几何参数无效 · ' + first.path.join('.') + ' ' + first.message)
  }
  const a = parsed.data
  if (a.action === 'project') return projectToFace(store, id, a)
  const importing = a.action === 'import'
  if (!id && !importing) fail('请选择已有项目')
  if (!id && a.revision != null) fail('新建项目时请省略 revision')
  const name =
    a.name ||
    a.filename
      ?.replace(/\.[^.]+$/, '')
      .trim()
      .slice(0, 95) ||
    '导入零件'
  const p = id ? store.readProduct(id) : makeProduct(name)
  if (id) checkVersion(p, a.revision)
  if (id && store.db.prepare('SELECT 1 FROM archive WHERE id=?').get(id)) fail('不能修改已归档的项目')
  const doc = importing ? null : nativeDocument(p, a.doc)
  if (doc?.locked || doc?.part.locked) fail('零件已锁定，请先解锁')
  const native = importing ? prepareSource(a.filename, unpack(a.source)) : doc.part.native
  const key = a.doc || newId(p, native)
  if (importing && collections.some((k) => p[k].some((d) => d.id === key))) fail('设计编号已存在 ' + key)
  const features = a.features || []
  if (importing && features.some((f) => f.anchor)) fail('请先导入原生几何，再选择面和点')
  const verify = importing ? undefined : verifyAnchors(doc, features)
  const result = await rebuild(
    store,
    native,
    features,
    a.tolerance ?? native.stats?.tolerance ?? 0.05,
    verify,
  )
  if (a.geometryId && a.geometryId !== result.geometryId) fail('预览与当前几何不一致，请重新预览', 409)
  const part = {
    ...(doc?.part ?? { id: key, name, material: a.material || '未指定' }),
    features,
    native: { ...native, geometryId: result.geometryId, stats: result.stats },
  }
  const ops = importing
    ? [{ op: 'create', kind: 'part', id: key, name, part }]
    : [{ op: 'update', id: key, patch: { part } }]
  if (a.assemblyId) {
    const instance = { id: a.instanceId ?? key, definitionId: key, name }
    ops.push({ op: 'add_instance', assemblyId: a.assemblyId, instance })
  } else if (a.instanceId) fail('实例需要指定 assemblyId')
  const next = editProduct(p, ops)
  if (Buffer.byteLength(JSON.stringify(next)) > 16_000_000)
    fail('含原始几何的项目备份超过 16 MB，请拆分零件')
  if (id) checkVersion(store.readProduct(id), a.revision)
  let product
  if (a.commit) {
    if (!importing && native.geometryId === result.geometryId) fail('特征没有变化')
    if (!id) {
      const created = store.create(next, author)
      product = store.readProduct(created.id)
    } else
      product = store.editProduct(
        id,
        a.revision,
        ops,
        author,
        importing ? '导入 ' + native.format.toUpperCase() + ' · ' + name : '混合建模 · ' + doc.name,
      )
  }
  if (product) warmProjection(store, product.id, product.revision, key, part)
  return {
    ...result,
    doc: key,
    name: part.name,
    format: native.format,
    sha256: native.sha256,
    bytes: native.bytes,
    features,
    product,
  }
}
