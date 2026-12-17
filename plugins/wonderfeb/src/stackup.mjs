import { z } from 'zod'
if (typeof window !== 'undefined') z.config({ jitless: true })
// Canonical copper IDs are independent of physical thickness and display names.
// F and B retain the legacy two-layer representation.
export const innerIds = Array.from({ length: 30 }, (_, i) => 'In' + (i + 1))
export const copperIds = ['F', ...innerIds, 'B']
export const layerId = z.enum(copperIds)
export const copperType = z.enum(['signal', 'power', 'mixed', 'jumper'])
export const viaType = z.enum(['through', 'blind', 'buried', 'micro'])
export const viaLabels = { through: '贯通孔', blind: '盲孔', buried: '埋孔', micro: '微孔' }
export const viaSchema = z.object({ type: viaType, from: layerId, to: layerId }).strict()
const net = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\x00-\x1F\x7F]+$/)
const positive = z.number().positive().max(100)
const length = z.number().min(0).max(1e7)
const unit = z
  .object({
    type: z.enum(['core', 'prepreg']),
    thickness: positive,
    material: net,
    epsilonR: z.number().min(1).max(100),
    lossTangent: z.number().min(0).max(1),
  })
  .strict()
export const stackSchema = z
  .object({
    copper: z
      .array(
        z
          .object({
            id: layerId,
            type: copperType,
            name: net,
            thickness: positive,
            material: net.default('Cu'),
          })
          .strict(),
      )
      .min(2)
      .max(32),
    dielectrics: z
      .array(unit.extend({ from: layerId, to: layerId, additional: z.array(unit).max(32).optional() }))
      .min(1)
      .max(31),
  })
  .strict()
const viaTypes = z.array(viaType).min(1).max(4)
const impedance = {
  impedance: z.number().positive().max(2000).optional(),
  tolerancePct: z.number().positive().max(100).optional(),
}
const rule = {
  minWidth: positive.optional(),
  width: positive.optional(),
  maxWidth: positive.optional(),
  clearance: z.number().min(0).max(20).optional(),
  viaDiameter: positive.optional(),
  viaDrill: positive.optional(),
  viaTypes: viaTypes.optional(),
  allowedLayers: z.array(layerId).min(1).max(32).optional(),
  maxVias: z.number().int().min(0).max(10000).optional(),
  minLength: length.optional(),
  maxLength: length.optional(),
  referenceLayer: layerId.optional(),
  ...impedance,
}
export const zoneSchema = z
  .object({
    id: z.string().regex(/^[\w-]{1,80}$/),
    net,
    layer: layerId,
    points: z
      .array(z.tuple([z.number().min(-10000).max(10000), z.number().min(-10000).max(10000)]))
      .min(3)
      .max(4096),
    priority: z.number().int().min(0).max(1e6).default(0),
    clearance: z.number().min(0).max(50).optional(),
    minThickness: positive.optional(),
  })
  .strict()
export const boardRuleFields = {
  viaRules: z
    .object({
      types: viaTypes.optional(),
      minDrill: positive.optional(),
      minAnnular: positive.optional(),
      maxAspectRatio: z.number().positive().max(1000).optional(),
    })
    .strict(),
  netClasses: z.array(z.object({ name: net, nets: z.array(net).max(20000), ...rule }).strict()).max(512),
  netConstraints: z.array(z.object({ net, ...rule }).strict()).max(20000),
  diffPairs: z
    .array(
      z
        .object({
          positive: net,
          negative: net,
          width: positive.optional(),
          gap: positive,
          maxSkew: length,
          ...impedance,
        })
        .strict(),
    )
    .max(2048),
  lengthGroups: z
    .array(z.object({ name: net, nets: z.array(net).min(2).max(512), maxSkew: length }).strict())
    .max(1024),
  zones: z.array(zoneSchema).max(512),
}
export const settingsFields = Object.fromEntries(
  Object.entries(boardRuleFields).map(([k, s]) => [k, s.optional()]),
)
export const stackSettings = {
  layers: z.number().int().min(2).max(32).optional(),
  thickness: z.number().min(0.1).max(30).optional(),
  copperThickness: positive.optional(),
  stackup: stackSchema.optional(),
  ...settingsFields,
}
export const roundMM = (x) => +x.toFixed(9)
const requireField = (v, msg) => {
  if (!v) throw Error('PCB · ' + msg)
}
export function orderedIds(count) {
  requireField(
    Number.isInteger(count) && count >= 2 && count <= 32 && count % 2 === 0,
    '从两层板到 32 层板仅支持偶数铜层',
  )
  return ['F', ...innerIds.slice(0, count - 2), 'B']
}
export const layerName = (id) => (id === 'F' ? '顶层' : id === 'B' ? '底层' : '内层 ' + id.slice(2))
export const boardLayers = (b) => b.stackup?.copper.map((c) => c.id) ?? ['F', 'B']
export const stackOf = (b) => b.stackup ?? makeStack(2, b.thickness ?? 1.6)
export const slabs = (d) => [d, ...(d.additional ?? [])]
export const gapThickness = (d) => slabs(d).reduce((s, x) => s + x.thickness, 0)
export const stackThickness = (s) =>
  roundMM(
    s.copper.reduce((sum, l) => sum + l.thickness, 0) +
      s.dielectrics.reduce((sum, d) => sum + gapThickness(d), 0),
  )
export function makeStack(count, thickness = 1.6, foil = 0.035) {
  const ids = orderedIds(count),
    gap = +((thickness - count * foil) / (count - 1)).toFixed(6)
  requireField(gap > 0, '铜厚总和必须小于板厚')
  return {
    copper: ids.map((id) => ({ id, type: 'signal', name: id + '.Cu', thickness: foil, material: 'Cu' })),
    dielectrics: ids.slice(1).map((id, i) => ({
      from: ids[i],
      to: id,
      type: count === 2 || i % 2 ? 'core' : 'prepreg',
      material: 'FR4',
      thickness: i === count - 2 ? roundMM(thickness - count * foil - i * gap) : gap,
      epsilonR: 4.3,
      lossTangent: 0.02,
    })),
  }
}
export function stackProfile(b) {
  const s = stackOf(b)
  let z = 0
  const rows = []
  s.copper.forEach((l, i) => {
    rows.push({
      ...l,
      kind: 'copper',
      index: i,
      top: roundMM(z),
      center: roundMM(z + l.thickness / 2),
      bottom: roundMM(z + l.thickness),
    })
    z += l.thickness
    const d = s.dielectrics[i]
    if (d)
      for (const ply of slabs(d)) {
        const { additional, ...part } = ply
        rows.push({
          ...part,
          from: d.from,
          to: d.to,
          kind: 'dielectric',
          index: i,
          top: roundMM(z),
          bottom: roundMM(z + ply.thickness),
        })
        z += ply.thickness
      }
  })
  return rows
}
export function configureStack(board, spec) {
  const b = { ...board }
  if (spec.stackup) {
    requireField(spec.layers == null && spec.copperThickness == null, '完整叠层与按层数生成不能同时指定')
    b.stackup = stackSchema.parse(spec.stackup)
    b.thickness = spec.thickness ?? stackThickness(b.stackup)
  } else if (spec.layers != null || spec.thickness != null || spec.copperThickness != null) {
    b.thickness = spec.thickness ?? b.thickness
    const count = spec.layers ?? boardLayers(b).length
    const old = stackOf(board)
    const next = makeStack(
      count,
      b.thickness,
      spec.copperThickness ??
        (old.copper.length === count ? Math.min(...old.copper.map((l) => l.thickness)) : 0.035),
    )
    next.copper = next.copper.map((l) => {
      const prev = old.copper.find((o) => o.id === l.id)
      return prev ? { ...prev, thickness: spec.copperThickness ?? prev.thickness } : l
    })
    if (count === old.copper.length) next.dielectrics = structuredClone(old.dielectrics)
    const remainder = b.thickness - next.copper.reduce((s, l) => s + l.thickness, 0)
    requireField(remainder > 0, '所选铜厚超出板厚')
    const factor = remainder / next.dielectrics.reduce((s, d) => s + gapThickness(d), 0)
    for (const d of next.dielectrics)
      for (const ply of slabs(d)) ply.thickness = roundMM(ply.thickness * factor)
    const last = slabs(next.dielectrics.at(-1)).at(-1)
    last.thickness = roundMM(last.thickness + b.thickness - stackThickness(next))
    b.stackup = next
  }
  for (const [k, schema] of Object.entries(boardRuleFields))
    if (spec[k] !== undefined) b[k] = schema.parse(spec[k])
  return b
}
export const spanOf = (c) => c.via ?? { type: 'through', from: 'F', to: 'B' }
export function spanType(ids, from, to) {
  if (from === 'F' && to === 'B') return 'through'
  return from === 'F' || to === 'B' ? 'blind' : 'buried'
}
export function viaSpan(b, from, to, type) {
  const ids = boardLayers(b)
  if (ids.indexOf(from) > ids.indexOf(to)) [from, to] = [to, from]
  const a = ids.indexOf(from),
    z = ids.indexOf(to)
  requireField(a >= 0 && z > a, '过孔起止层必须存在且不同')
  const expected = spanType(ids, from, to)
  type ??= expected
  requireField(
    type === expected || (type === 'micro' && z - a === 1 && ids.length > 2),
    '过孔类型和跨度不符，贯穿孔必须从 F 到 B，微孔只跨相邻层',
  )
  return { type, from, to }
}
export function padLayers(b, c, p, ids = boardLayers(b)) {
  if (c.kind === 'VIA' && c.via) return ids.slice(ids.indexOf(c.via.from), ids.indexOf(c.via.to) + 1)
  return p.drill > 0 || c.kind === 'HOLE' ? ids : [c.side ?? 'F']
}
export function landsOn(b, c, p, layer) {
  return padLayers(b, c, p).includes(layer)
}
export function makeRules(b) {
  const classes = new Map(),
    overrides = new Map(),
    pairByNet = new Map()
  let fallback = {}
  for (const cls of b.netClasses ?? []) {
    if (cls.name === 'Default') fallback = cls
    for (const n of cls.nets) classes.set(n, cls)
  }
  for (const c of b.netConstraints ?? []) overrides.set(c.net, c)
  for (const d of b.diffPairs ?? []) {
    pairByNet.set(d.positive, d)
    pairByNet.set(d.negative, d)
  }
  const cache = new Map()
  const forNet = (n) => {
    if (!cache.has(n)) {
      const cls = classes.get(n) ?? fallback,
        pair = pairByNet.get(n)
      const rule = { ...cls, ...overrides.get(n) }
      rule.className = cls.name
      rule.minWidth = Math.max(b.minWidth, rule.minWidth ?? 0)
      rule.clearance = Math.max(b.clearance, rule.clearance ?? 0)
      if (pair?.width != null) rule.width = pair.width
      rule.viaTypes ??= b.viaRules?.types ?? viaType.options
      cache.set(n, rule)
    }
    return cache.get(n)
  }
  const clearance = (a, c) => {
    const pair = pairByNet.get(a)
    return Math.max(
      forNet(a).clearance,
      forNet(c).clearance,
      pair && a !== c && pairByNet.get(c) === pair ? pair.gap : 0,
    )
  }
  return {
    forNet,
    clearance,
    max: Math.max(
      b.clearance,
      ...(b.netClasses ?? []).map((c) => c.clearance ?? 0),
      ...(b.netConstraints ?? []).map((c) => c.clearance ?? 0),
      ...(b.diffPairs ?? []).map((d) => d.gap),
    ),
  }
}
function unique(a, label) {
  requireField(new Set(a).size === a.length, label + ' 重复')
}
// A nonzero signed area alone does not exclude crossed boundaries.
function simpleRing(pts) {
  const segments = pts
    .map((a, i) => {
      const b = pts[(i + 1) % pts.length]
      return {
        a,
        b,
        i,
        left: Math.min(a[0], b[0]),
        right: Math.max(a[0], b[0]),
        top: Math.min(a[1], b[1]),
        bottom: Math.max(a[1], b[1]),
      }
    })
    .sort((a, b) => a.left - b.left)
  const side = ({ a, b }, p) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
  for (let i = 0; i < segments.length; i++) {
    const u = segments[i]
    for (let j = i + 1; j < segments.length; j++) {
      const v = segments[j]
      if (v.left > u.right) break
      const delta = Math.abs(u.i - v.i)
      if (delta === 1 || delta === pts.length - 1 || v.top > u.bottom || u.top > v.bottom) continue
      if (side(u, v.a) * side(u, v.b) <= 0 && side(v, u.a) * side(v, u.b) <= 0) return false
    }
  }
  return true
}
export function validateStack(p) {
  const b = p.board
  if (b.stackup !== undefined) {
    const stack = stackSchema.parse(b.stackup)
    const ids = boardLayers(b),
      names = orderedIds(ids.length)
    requireField(
      ids.every((k, i) => k === names[i]),
      '铜层必须顺序排列为 F、In1…InN、B',
    )
    for (const d of stack.dielectrics)
      requireField(
        slabs(d).every((ply) => ply.type === d.type),
        '同一间隙里的介质片需有相同的芯板或半固化片类型',
      )
    unique(
      stack.copper.map((l) => l.name),
      '铜层名称',
    )
    requireField(
      stack.dielectrics.length === ids.length - 1 &&
        stack.dielectrics.every((d, i) => d.from === ids[i] && d.to === ids[i + 1]),
      '相邻铜层间必须有对应介质',
    )
    requireField(
      Math.abs(stackThickness(stack) - b.thickness) < 0.00001,
      '叠层总厚度与板厚不一致，请在叠层编辑器中调整',
    )
  }
  const ids = boardLayers(b)
  for (const [key, parser] of Object.entries(boardRuleFields))
    if (b[key] !== undefined) parser.parse(b[key])
  const needLayer = (id) => requireField(ids.includes(id), '引用的铜层 ' + id + ' 不在当前叠层中')
  for (const t of p.traces) needLayer(t.layer)
  for (const c of p.components) {
    requireField(c.side == null || c.side === 'F', '当前元件封装仅支持顶面放置')
    if (c.via != null) {
      requireField(c.kind === 'VIA', '仅过孔可以指定跨度')
      const v = viaSchema.parse(c.via)
      const s = viaSpan(b, v.from, v.to, v.type)
      requireField(v.from === s.from, '过孔起止层请按从顶向底排列')
    }
  }
  unique(
    (b.netClasses ?? []).map((c) => c.name),
    '网络类名',
  )
  unique(
    (b.netClasses ?? []).flatMap((c) => c.nets),
    '网络类的成员',
  )
  unique(
    (b.netConstraints ?? []).map((c) => c.net),
    '网络规则',
  )
  unique(
    (b.diffPairs ?? []).flatMap((c) => [c.positive, c.negative]),
    '差分网络',
  )
  unique(
    (b.lengthGroups ?? []).map((c) => c.name),
    '等长组',
  )
  for (const g of b.lengthGroups ?? []) unique(g.nets, '等长组成员')
  const rules = makeRules(b)
  for (const raw of [...(b.netClasses ?? []), ...(b.netConstraints ?? [])]) {
    for (const l of raw.allowedLayers ?? []) needLayer(l)
    if (raw.allowedLayers) unique(raw.allowedLayers, '允许层')
    if (raw.referenceLayer) needLayer(raw.referenceLayer)
    const r = raw.net ? rules.forNet(raw.net) : raw
    requireField((r.minLength ?? 0) <= (r.maxLength ?? Infinity), '线长上下限冲突')
    requireField(Math.max(b.minWidth, r.minWidth ?? 0) <= (r.maxWidth ?? Infinity), '线宽上下限冲突')
    requireField(
      r.width == null ||
        (r.width >= Math.max(b.minWidth, r.minWidth ?? 0) && r.width <= (r.maxWidth ?? 100)),
      '默认线宽超出上下限',
    )
    requireField(!r.viaDrill || !r.viaDiameter || r.viaDrill < r.viaDiameter, '过孔钻径不得达到外径')
  }
  if (b.viaRules?.types) unique(b.viaRules.types, '过孔类型')
  for (const pair of b.diffPairs ?? []) {
    for (const net of [pair.positive, pair.negative]) {
      const r = rules.forNet(net)
      requireField(
        !pair.width || (pair.width >= r.minWidth && pair.width <= (r.maxWidth ?? 100)),
        '差分线宽与网络约束冲突',
      )
      requireField(pair.gap >= r.clearance, '差分间距低于网络间距下限')
    }
  }
  const zones = b.zones ?? []
  requireField(zones.reduce((n, z) => n + z.points.length, 0) <= 50000, '铜区轮廓点合计不得超过 50000')
  unique(
    [...p.components.map((c) => c.ref), ...p.traces.map((t) => t.id), ...zones.map((z) => z.id)],
    '铜对象编号',
  )
  for (const z of zones) {
    needLayer(z.layer)
    let area = 0
    for (let i = 0; i < z.points.length; i++) {
      const [x, y] = z.points[i],
        [u, v] = z.points[(i + 1) % z.points.length]
      area += x * v - u * y
      requireField(x !== u || y !== v, '铜区有重合顶点')
    }
    requireField(Math.abs(area) > 0.000001, '铜区轮廓没有有效面积')
    requireField(simpleRing(z.points), '铜区轮廓不能自交')
  }
  return p
}
export function renameRules(b, from, to) {
  if (!from || !to || from === to) return b
  const f = (n) => (n === from ? to : n),
    next = { ...b }
  for (const key of ['netClasses', 'lengthGroups'])
    if (b[key]) next[key] = b[key].map((r) => ({ ...r, nets: [...new Set(r.nets.map(f))] }))
  for (const key of ['zones', 'netConstraints'])
    if (b[key]) next[key] = b[key].map((r) => ({ ...r, net: f(r.net) }))
  if (b.diffPairs)
    next.diffPairs = b.diffPairs.map((r) => ({ ...r, positive: f(r.positive), negative: f(r.negative) }))
  return next
}
// Mechanical coordinates start at the top surface, with negative Z into the board.
export function viaDepth(b, c) {
  const { from, to } = spanOf(c)
  const layers = stackProfile(b).filter((r) => r.kind === 'copper')
  const top = layers.find((l) => l.id === from).top,
    bottom = layers.find((l) => l.id === to).bottom
  return { top, bottom, height: roundMM(bottom - top) }
}
