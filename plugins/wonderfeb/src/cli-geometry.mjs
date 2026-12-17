import { z } from 'zod'
import { statSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { gzipSync } from 'node:zlib'
import { identifier, sha, featureOptions, anchorSchema, nativeFeatures } from './native-schema.mjs'
import { maxSource, formatFor } from './native-source.mjs'
import { nativeDocument, geometryCommand, geometryFor, projectToFace } from './native-geometry.mjs'
import { WorkspaceStore } from './workspace-store.mjs'
const id = z.string().uuid(),
  revision = z.number().int().positive(),
  commit = z.boolean().default(false)
const xyz = z.tuple([z.number(), z.number(), z.number()])
const doc = identifier
const target = { id, doc, revision }
const index = z.number().int().nonnegative().describe('从 0 开始的面编号')
const reference = z.union([z.number().int().min(1).max(64), z.string().regex(/^[0-9a-f]{24}$/)])
const requestAnchor = z.union([
  anchorSchema,
  z
    .object({
      reference,
      batch: z
        .string()
        .regex(/^[0-9a-f]{24}$/)
        .optional(),
    })
    .strict(),
  z.object({ faceIndex: index, point: xyz }).strict(),
])
function result(out, a) {
  const { mesh, faces, product, ...details } = out
  return {
    ...details,
    saved: !!product,
    id: product?.id ?? a.id,
    revision: product?.revision ?? a.revision,
    designRevision: product?.parts.find((d) => d.id === out.doc)?.revision,
    documents: [{ kind: 'part', id: out.doc, name: out.name }],
    faces: faces.slice(0, 12),
    moreFaces: Math.max(0, faces.length - 12),
  }
}
export async function importGeometry(a, ctx) {
  const { file, id, ...rest } = a
  const filename = basename(file)
  formatFor(filename)
  const stat = statSync(file)
  if (!stat.isFile() || !stat.size || stat.size > maxSource)
    throw Error('请选择 64 MB 以内的非空原生几何文件')
  const source = gzipSync(readFileSync(file)).toString('base64')
  const out = await geometryCommand(
    ctx.store(),
    id,
    { action: 'import', filename, source, ...rest },
    'CLI',
  )
  return result(out, a)
}
function fetchDoc(store, a) {
  const p = store.readProduct(a.id)
  if (p.revision !== a.revision) throw Error('项目版本已变化，请重新读取选点和设计')
  return nativeDocument(p, a.doc)
}
function refAnchor(store, a, part, input) {
  const w = new WorkspaceStore(store)
  const list = input.batch ? w.referenceBatch(a.id, input.batch).references : w.context(a.id).references
  const r =
    typeof input.reference === 'number'
      ? list[input.reference - 1]
      : list.find((r) => r.id === input.reference)
  if (
    !r ||
    r.revision !== a.revision ||
    r.geometryId !== part.native.geometryId ||
    !(
      (r.documentId === a.doc && r.space === 'native-mm') ||
      (r.space === 'assembly-mm' && r.ref === a.doc && r.localPoint)
    )
  )
    throw Error('引用不属于当前零件或已过期，请重新选择原生表面')
  return {
    geometryId: r.geometryId,
    point: r.localPoint ?? r.point,
    normal: r.localNormal ?? r.normal,
    faceIndex: r.faceIndex,
    uv: r.uv,
  }
}
async function pick(store, a, part, raw) {
  const key = part.native.geometryId
  if (raw.geometryId && raw.geometryId !== key) throw Error('几何版本已变化，请重新选择表面')
  const info = await projectToFace(store, a.id, {
    revision: a.revision,
    doc: a.doc,
    geometryId: key,
    faceIndex: raw.faceIndex,
    point: raw.point,
  })
  const { point, normal, faceIndex, uv, geometryId } = info
  return { ...info, anchor: { point, normal, faceIndex, uv, geometryId } }
}
export const commands = {
  import_geometry: {
    summary: '读取 STEP / IGES / BREP 原生曲面或实体，可作为独立文档或装配实例，默认预览',
    schema: z
      .object({
        file: z.string().min(1),
        id: id.optional(),
        revision: revision.optional(),
        doc: doc.optional(),
        name: z.string().optional(),
        material: z.string().optional(),
        assemblyId: identifier.optional(),
        instanceId: identifier.optional(),
        tolerance: z.number().min(0.001).max(5).optional(),
        geometryId: sha.optional(),
        features: nativeFeatures.optional(),
        commit,
      })
      .strict(),
    run: importGeometry,
  },
  inspect_geometry: {
    summary: '核对原生几何、曲面类型、示例面内点、法向和混合建模历史，面编号从 0 起',
    schema: z
      .object({
        id,
        doc,
        revision: revision.optional(),
        start: index.default(0),
        limit: z.number().int().min(1).max(250).default(40),
      })
      .strict(),
    async run(a, { store }) {
      const db = store(),
        p = db.readProduct(a.id, a.revision)
      const { part, name, revision: designRevision } = nativeDocument(p, a.doc)
      const { stats, faces, geometryId, warnings } = await geometryFor(db, a.id, a.doc, p.revision)
      const { filename, format, bytes, sha256 } = part.native
      return {
        id: p.id,
        revision: p.revision,
        doc: a.doc,
        name,
        designRevision,
        filename,
        format,
        bytes,
        sha256,
        geometryId,
        stats,
        features: part.features,
        warnings,
        faces: faces.slice(a.start, a.start + a.limit),
        moreFaces: Math.max(0, faces.length - a.start - a.limit),
      }
    },
  },
  surface_pick: {
    summary: '用面索引及近似毫米位置或当前引用精确投影至原生裁剪面，返回 UV、法向、曲率和可复用 anchor',
    schema: z
      .object({
        ...target,
        faceIndex: index.optional(),
        point: xyz.optional(),
        geometryId: sha.optional(),
        reference: reference.optional(),
        batch: z
          .string()
          .regex(/^[0-9a-f]{24}$/)
          .optional(),
      })
      .strict()
      .refine(
        (a) =>
          a.reference != null
            ? a.faceIndex == null && a.point == null && a.geometryId == null
            : a.faceIndex != null && a.point != null && !a.batch,
        '请选择 reference，或提供 faceIndex 和 point',
      ),
    async run(a, { store }) {
      const db = store(),
        { part } = fetchDoc(db, a)
      return pick(db, a, part, a.reference ? refAnchor(db, a, part, a) : a)
    },
  },
  hybrid_model: {
    summary:
      '在导入件上追加或重编特征，加厚、缝合、法向钻孔、凸台或矩形切除。默认预览，使用 geometryId 校验候选',
    schema: z
      .object({
        ...target,
        mode: z.enum(['append', 'replace']).default('append'),
        features: z.array(featureOptions(requestAnchor)).max(128),
        geometryId: sha.optional(),
        commit,
      })
      .strict(),
    async run(a, { store }) {
      const db = store(),
        { part } = fetchDoc(db, a)
      const steps = a.mode === 'replace' ? [] : [...part.features]
      for (const feature of a.features) {
        const f = { ...feature }
        if (f.anchor) {
          const old = part.features.find((t) => t.id === f.id)?.anchor
          if (f.anchor.reference) f.anchor = refAnchor(db, a, part, f.anchor)
          else if (!old || JSON.stringify(old) !== JSON.stringify(f.anchor)) {
            const snap = await pick(db, a, part, f.anchor)
            if (snap.distance > Math.max(0.05, part.native.stats.tolerance * 2))
              throw Error('输入点离裁剪面过远，请用 surface_pick 核实投影结果')
            f.anchor = snap.anchor
          }
        }
        steps.push(f)
      }
      const out = await geometryCommand(
        db,
        a.id,
        {
          action: 'edit',
          revision: a.revision,
          doc: a.doc,
          features: steps,
          geometryId: a.geometryId,
          commit: a.commit,
        },
        'CLI',
      )
      return result(out, a)
    },
  },
}
