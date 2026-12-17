import { z } from 'zod'
// A sandboxed MCP App cannot compile validation functions dynamically.
if (typeof window !== 'undefined') z.config({ jitless: true })
export const sha = z.string().regex(/^[a-f0-9]{64}$/)
export const identifier = z.string().regex(/^[\w-]{1,96}$/)
const xyz = z.tuple([z.number(), z.number(), z.number()])
const dimension = z.number().min(0.001).max(100000)
export const anchorSchema = z
  .object({
    geometryId: sha,
    faceIndex: z.number().int().nonnegative(),
    point: xyz,
    normal: xyz.refine((n) => Math.abs(Math.hypot(...n) - 1) < 0.001),
    uv: z.tuple([z.number(), z.number()]).optional(),
  })
  .strict()
const signed = z.number().min(-100000).max(100000)
export function featureOptions(anchor) {
  const id = identifier
  return z.discriminatedUnion('kind', [
    z
      .object({
        id,
        kind: z.literal('thicken'),
        thickness: signed.refine((x) => Math.abs(x) >= 0.001),
        offset: signed.optional(),
      })
      .strict(),
    z.object({ id, kind: z.literal('sew'), tolerance: z.number().min(1e-7).max(1).optional() }).strict(),
    z
      .object({
        id,
        kind: z.literal('hole'),
        anchor,
        diameter: dimension,
        through: z.boolean().optional(),
        depth: dimension.optional(),
      })
      .strict(),
    z.object({ id, kind: z.literal('boss'), anchor, diameter: dimension, height: dimension }).strict(),
    z
      .object({
        id,
        kind: z.literal('cut'),
        anchor,
        width: dimension,
        depth: dimension,
        height: dimension,
      })
      .strict(),
  ])
}
export const nativeFeatures = z
  .array(featureOptions(anchorSchema))
  .max(128)
  .refine(
    (a) =>
      new Set(a.map((f) => f.id)).size === a.length &&
      a.every((f) => f.kind !== 'hole' || f.through !== false || f.depth != null),
    '特征编号必须唯一，盲孔必须填写深度',
  )
const natural = z.number().int().nonnegative()
export const nativeStats = z
  .object({
    bounds: z
      .object({ min: xyz, max: xyz })
      .strict()
      .refine((b) => b.max.every((n, i) => n >= b.min[i])),
    area: z.number().nonnegative(),
    volume: z.number().nonnegative(),
    faces: natural.positive(),
    solids: natural,
    shells: natural,
    valid: z.literal(true),
    unit: z.literal('mm'),
    triangles: natural.positive(),
    tolerance: z.number().positive(),
  })
  .passthrough()
export const formats = z.enum(['step', 'iges', 'brep'])
export const filename = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\u0000-\u001f\\/]+$/)
export const nativePart = z
  .object({
    id: identifier,
    name: z.string().min(1).max(100),
    material: z.string().min(1).max(80),
    features: nativeFeatures,
    native: z
      .object({
        filename,
        format: formats,
        sha256: sha,
        bytes: natural.positive().max(64_000_000),
        source: z.string().min(1).max(16_000_000),
        geometryId: sha,
        stats: nativeStats,
      })
      .strict(),
    locked: z.boolean().optional(),
    hidden: z.boolean().optional(),
  })
  .strict()
export function resolveNative(doc) {
  if (doc.boardId != null) throw Error('原生几何是独立定义，请在装配体中与电路板组合')
  const data = nativePart.safeParse(doc.part)
  if (!data.success)
    throw Error(
      '原生几何定义无效 · ' + data.error.issues[0].path.join('.') + ' ' + data.error.issues[0].message,
    )
  const body = (doc.part = data.data)
  const { bounds } = body.native.stats
  const [width, depth, height] = bounds.max.map((x, i) => x - bounds.min[i])
  return {
    id: body.id,
    name: doc.name,
    material: body.material,
    width,
    depth,
    height,
    nativeBounds: bounds,
    features: body.features,
  }
}
export const isNativeFile = (name) => /\.(?:step|stp|iges|igs|brep)$/i.test(name)
