import { z } from 'zod'

// Coordinates are data. Do not accept a chat payload, arbitrary HTML, or a
// second product ID in a workspace reference. The owning product is implicit.
const label = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[^\u0000-\u001f\u007f]+$/)
const key = z.string().regex(/^[\w$-]{1,96}$/)
const n = z.number().finite().min(-1e10).max(1e10)
const xy = z.tuple([n, n])
const xyz = z.tuple([n, n, n])
export const maxReferences = 64
export const referenceSchema = z
  .object({
    id: z.string().regex(/^[a-f\d]{24}$/),
    revision: z.number().int().positive(),
    documentId: key,
    view: z.enum([
      'pcb',
      'schematic',
      'cad',
      'model',
      'assembly',
      'scene',
      'engines',
      'simulation',
      'wave',
      'acceptance',
      'checks',
      'motion',
      'data',
      'system',
      'links',
      'features',
    ]),
    kind: z.enum(['surface', 'point', 'object']),
    space: z.enum([
      'native-mm',
      'solid-mm',
      'model-mm',
      'assembly-mm',
      'board-mm',
      'schematic',
      'chart',
      'focal-mm',
      'canvas',
    ]),
    point: z.union([xy, xyz]),
    normal: xyz.optional(),
    geometryId: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    localPoint: xyz.optional(),
    localNormal: xyz.optional(),
    faceIndex: z.number().int().nonnegative().optional(),
    uv: z.tuple([z.number(), z.number()]).optional(),
    surfaceType: label.optional(),
    projectionDistance: z.number().nonnegative().optional(),
    ref: label.optional(),
    instancePath: z
      .string()
      .regex(/^[\w/-]{1,1164}$/)
      .optional(),
    body: z.number().int().nonnegative().optional(),
    scope: z
      .object({ boardId: key, enclosureId: key.nullish(), simulationId: key.nullish() })
      .strict()
      .optional(),
    sheet: key.optional(),
    draftJob: key.optional(),
    sourceJob: key.optional(),
    sourceRevision: z.number().int().positive().optional(),
    plot: label.optional(),
    sample: label.optional(),
  })
  .strict()
  .refine((r) => {
    if (r.kind === 'surface' && (!r.normal || !r.ref)) return false
    if (r.kind === 'object' && !r.ref && !r.instancePath) return false
    if (r.normal && Math.abs(Math.hypot(...r.normal) - 1) > 0.01) return false
    if (r.space === 'native-mm' && !r.geometryId) return false
    if (
      r.geometryId &&
      (r.faceIndex == null ||
        !r.uv ||
        r.kind !== 'surface' ||
        !(
          r.space === 'native-mm' ||
          (r.space === 'assembly-mm' && r.localPoint && r.localNormal && r.instancePath)
        ))
    )
      return false
    if (r.localNormal && Math.abs(Math.hypot(...r.localNormal) - 1) > 0.001) return false
    const spatial = ['native-mm', 'solid-mm', 'model-mm', 'assembly-mm', 'focal-mm'].includes(r.space)
    return r.point.length === (spatial ? 3 : 2) && (spatial || !r.normal)
  })
export const referenceList = z
  .array(referenceSchema)
  .max(maxReferences)
  .refine((list) => new Set(list.map((r) => r.id)).size === list.length)

export function readReferences(raw) {
  const result = referenceList.safeParse(raw)
  return result.success ? result.data : []
}
