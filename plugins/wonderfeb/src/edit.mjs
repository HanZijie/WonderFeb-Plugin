import { layerId, configureStack } from './stackup.mjs'
import { targetScope } from './scope.mjs'
import { z } from 'zod'
import { pinTypes, sides, modelTypes } from './engines/catalog.mjs'
import { defaults, library, newComponent } from './projects.mjs'
import { move, remove, rename } from './operations.mjs'
import { validate } from './validate.mjs'

import { applyMechanical, mechanicalOps, recompute, enforceLocks } from './parts.mjs'
if (typeof window !== 'undefined') z.config({ jitless: true })
const scalar = z.union([z.string(), z.number(), z.boolean()])
const changes = z.record(z.string(), scalar)
const pair = z.tuple([z.number(), z.number()])
export const operation = z.discriminatedUnion('op', [
  ...mechanicalOps.map((op) => z.object({ op: z.literal(op) }).passthrough()),
  z.object({
    op: z.literal('acceptance'),
    range: z.object({ minV: z.number(), maxV: z.number() }).nullable(),
  }),
  z.object({
    op: z.literal('cutouts'),
    holes: z
      .array(
        z.object({
          side: z.enum(sides),
          offset: z.number(),
          z: z.number(),
          width: z.number().positive(),
          height: z.number().positive(),
        }),
      )
      .max(40),
  }),
  z.object({
    op: z.literal('model'),
    ref: z.string(),
    type: z.enum(modelTypes),
    params: z.record(z.string(), z.number()).optional(),
  }),
  z.object({
    op: z.literal('pin_type'),
    ref: z.string(),
    pin: z.number().int().positive(),
    pinType: z.enum(pinTypes),
  }),
  z.object({
    op: z.literal('settings'),
    section: z.enum(['board', 'enclosure', 'simulation']),
    values: changes,
  }),
  z.object({ op: z.literal('name'), name: z.string() }),
  z.object({
    op: z.literal('add'),
    index: z
      .number()
      .int()
      .min(0)
      .max(library.length - 1),
    x: z.number(),
    y: z.number(),
    nets: z.array(z.string()).optional(),
    ref: z.string().optional(),
    value: z.string().optional(),
  }),
  z.object({ op: z.literal('component'), ref: z.string(), values: changes }),
  z.object({
    op: z.literal('pads'),
    ref: z.string(),
    pads: z.array(
      z.object({
        x: z.number(),
        y: z.number(),
        diameter: z.number(),
        drill: z.number().optional(),
        net: z.string(),
        pinType: z.enum(pinTypes).optional(),
      }),
    ),
  }),
  z.object({ op: z.literal('net'), ref: z.string(), pin: z.number().int().positive(), net: z.string() }),
  z.object({
    op: z.literal('route'),
    id: z.string(),
    net: z.string(),
    width: z.number(),
    layer: z.enum(['F', 'B']),
    points: z.array(pair).min(2),
  }),
  z.object({ op: z.literal('remove'), id: z.string() }),
])
function patch(obj, values, allowed = Object.keys(obj)) {
  for (const key of Object.keys(values)) if (!allowed.includes(key)) throw Error('不支持设置 ' + key)
  return { ...obj, ...values }
}
function edit(p, a) {
  if (mechanicalOps.includes(a.op)) return applyMechanical(p, a)
  switch (a.op) {
    case 'acceptance': {
      const simulation = { ...p.simulation }
      if (a.range) simulation.acceptance = a.range
      else delete simulation.acceptance
      return { ...p, simulation }
    }
    case 'cutouts':
      return { ...p, enclosure: { ...p.enclosure, cutouts: a.holes } }
    case 'settings': {
      if (a.section === 'simulation' && Object.hasOwn(a.values, 'acceptance'))
        throw Error('请使用 acceptance 操作设置仿真验收范围')
      let settings = patch(p[a.section], a.values)
      if (a.section === 'board' && p.board.stackup && a.values.thickness !== undefined)
        settings = configureStack(settings, { thickness: a.values.thickness })
      if (
        a.section === 'simulation' &&
        (settings.probe !== p.simulation.probe || settings.source !== p.simulation.source)
      )
        delete settings.acceptance
      return { ...p, [a.section]: settings }
    }
    case 'name':
      return { ...p, name: a.name }
    case 'add': {
      const c = newComponent(p, a.index, a.x, a.y, a.nets)
      if (a.nets?.length > c.pads.length) throw Error('网络数量超过引脚数')
      if (a.value != null) c.value = a.value
      p.components.push(c)
      return a.ref ? rename(p, c.ref, a.ref) : p
    }
    case 'route': {
      const { op, ...t } = a
      p.traces.push(t)
      return p
    }
    case 'remove':
      if (!p.components.some((c) => c.ref === a.id) && !p.traces.some((t) => t.id === a.id))
        throw Error('对象不存在 ' + a.id)
      return remove(p, a.id)
  }
  const c = p.components.find((c) => c.ref === a.ref)
  if (!c) throw Error('未知位号 ' + a.ref)
  if (a.op === 'model') c.spice = { type: a.type, params: a.params || {} }
  if (a.op === 'pin_type') {
    if (!c.pads[a.pin - 1]) throw Error('引脚不存在')
    c.pads[a.pin - 1].pinType = a.pinType
  }
  if (a.op === 'net') {
    const pad = c.pads[a.pin - 1]
    if (!pad) throw Error('引脚不存在')
    pad.net = a.net
  }
  if (a.op === 'pads') c.pads = a.pads
  if (a.op === 'component') {
    const { x = c.x, y = c.y, rotation = c.rotation, ...rest } = a.values
    Object.assign(c, patch(c, rest, ['value', 'w', 'd', 'h', 'sx', 'sy']))
    if (!Number.isFinite(rotation) || rotation % 90 !== 0) throw Error('旋转角度应为 90° 的整数倍')
    return move(p, c.ref, x, y, rotation)
  }
  return p
}

export const editBatch = z.array(operation).min(1).max(500)
// Existing MCP schemas retain their original route enum. Full layer edits are
// exposed by the CLI and product-level operations.
export const layerRoute = operation.options
  .find((o) => o.shape.op.value === 'route')
  .extend({ layer: layerId })
const internalBatch = z
  .array(z.union([operation, layerRoute]))
  .min(1)
  .max(500)
export function preview(project, operations) {
  const parsed = internalBatch.safeParse(operations)
  if (!parsed.success) {
    const error = parsed.error.issues[0]
    throw Error('变更格式无效 · ' + error.path.join('.') + ' ' + error.message.slice(0, 180))
  }
  if (parsed.data.filter((a) => a.op === 'create_enclosure').length > 1)
    throw Error('一次重建只能新建一套外壳，批量创建请用产品操作')
  let next = structuredClone(project)
  if (project.scope) next.scope = targetScope(project.scope, parsed.data)
  if (project.scope?.enclosureId && next.scope.enclosureId === null) {
    // Starting a new shell leaves the existing shell (including its flags
    // and connector openings) intact in the product.
    next.enclosure = { ...defaults, enabled: false }
    if (next.mechanical) {
      delete next.mechanical.enclosure
      delete next.mechanical.openings
      if (next.mechanical.nodes) {
        delete next.mechanical.nodes.lid
        delete next.mechanical.nodes.base
      }
    }
    project = structuredClone(next)
  }
  for (const op of parsed.data) {
    // Electronic edits may mutate this private working copy. Preserve the
    // active lock state, including locks added earlier in the same draft.
    const m = next.mechanical
    const guard =
      !mechanicalOps.includes(op.op) &&
      (m?.parts?.some((part) => part.locked) || Object.values(m?.nodes ?? {}).some((node) => node.locked))
        ? structuredClone(next)
        : null
    next = recompute(edit(next, op))
    validate(next)
    if (guard) enforceLocks(guard, next)
  }
  enforceLocks(project, next)
  return next
}
