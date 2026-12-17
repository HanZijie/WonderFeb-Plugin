import {
  layerId,
  viaType,
  zoneSchema,
  stackSettings,
  configureStack,
  padLayers,
  viaSpan,
  renameRules,
} from './stackup.mjs'
import { layerRoute } from './edit.mjs'
import { layerCommands } from './cli-layers.mjs'
import { z } from 'zod'
import { operation, preview } from './edit.mjs'
import { check, ratsnest } from './analysis.mjs'
import { bounds, padAt } from './geometry.mjs'
import { move, rename } from './operations.mjs'
import { enforceLocks, mechanicalOps, recompute } from './parts.mjs'
import { editProduct, mergeView, projectView } from './product.mjs'
import { scopeInput } from './product-tools.mjs'
import { connect, editBend, extendRoute, newTraceId, placeVia } from '../web/editorTools.mjs'
import { differences } from './cli-projects.mjs'
import { validate } from './validate.mjs'

const id = z.string().uuid(),
  revision = z.number().int().positive()
const text = z.string().min(1).max(80)
const coord = z.number().min(-10000).max(10000),
  point = z.tuple([coord, coord]),
  width = z.number().min(0.01).max(100)
const layer = layerId
const terminal = z.object({ ref: text, pin: z.number().int().min(1).max(150) }).strict()
const op = (name, fields) => z.object({ op: z.literal(name), ...fields }).strict()
const commandsSchema = z.union([
  op('rename_ref', { ref: text, newRef: text }),
  op('rename_net', { from: text, to: text, merge: z.boolean().optional() }),
  op('duplicate', {
    ref: text,
    newRef: text,
    x: coord,
    y: coord,
    sx: coord.optional(),
    sy: coord.optional(),
    keepNets: z.boolean().optional(),
  }),
  op('connect', {
    from: terminal,
    to: terminal,
    merge: z.boolean().optional(),
    route: z
      .object({
        layer,
        width,
        viaPoints: z.array(point).max(200).optional(),
        diagonalFirst: z.boolean().optional(),
      })
      .strict()
      .optional(),
  }),
  op('bend', {
    id: text,
    index: z.number().int().positive(),
    point: point.nullable(),
    insert: z.boolean().optional(),
  }),
  op('trace', {
    id: text,
    values: z
      .object({
        net: text.optional(),
        layer: layer.optional(),
        width: width.optional(),
        points: z.array(point).min(2).max(4000).optional(),
      })
      .strict(),
  }),
  layerRoute.strict(),
  op('stackup', stackSettings),
  op('zone', { zone: zoneSchema }),
  op('remove_zone', { id: text }),
  op('via_span', { ref: text, from: layer, to: layer, type: viaType.optional() }),
  op('via', {
    from: layer.optional(),
    to: layer.optional(),
    type: viaType.optional(),
    point,
    net: text.optional(),
    diameter: width.optional(),
    drill: width.optional(),
    ref: text.optional(),
  }),
  op('rotate', { ref: text, turns: z.number().int().min(-3).max(3).default(1) }),
  op('align', {
    refs: z.array(text).min(2).max(300),
    axis: z.enum(['x', 'y', 'sx', 'sy']),
    at: coord.optional(),
    distribute: z.boolean().optional(),
  }),
  ...operation.options
    .filter(
      (o) =>
        !mechanicalOps.includes(o.shape.op.value) &&
        !['name', 'cutouts', 'route'].includes(o.shape.op.value),
    )
    .map((o) =>
      o.shape.op.value === 'settings'
        ? o.extend({ section: z.enum(['board', 'simulation']) }).strict()
        : o.strict(),
    ),
])
function item(p, ref) {
  const c = p.components.find((c) => c.ref === ref)
  if (!c) throw Error('未找到元件 ' + ref)
  return c
}
function pad(p, { ref, pin }) {
  const c = item(p, ref)
  const t = c.pads[pin - 1]
  if (!t) throw Error('未找到引脚 ' + ref + '.' + pin)
  return { ref, index: pin - 1, ...t, layers: padLayers(p.board, c, t), point: padAt(c, t) }
}
function findTrack(p, id) {
  const t = p.traces.find((t) => t.id === id)
  if (!t) throw Error('未找到走线 ' + id)
  return t
}
function measure(p, location) {
  if (Array.isArray(location)) return location
  if ('pin' in location) return pad(p, location).point
  if ('ref' in location) {
    const c = item(p, location.ref)
    return [c.x, c.y]
  }
  const pt = findTrack(p, location.id).points[location.index]
  if (!pt) throw Error('走线节点序号越界')
  return pt
}
function len(points) {
  return points.slice(1).reduce((s, [x, y], i) => s + Math.hypot(x - points[i][0], y - points[i][1]), 0)
}
const endpoint = z.union([
  point,
  terminal,
  z.object({ ref: text }).strict(),
  z.object({ id: text, index: z.number().int().nonnegative() }).strict(),
])
function describe(p, net, ref) {
  const members = p.components.filter(
    (c) => (!ref || ref === c.ref) && (!net || c.pads.some((t) => t.net === net)),
  )
  const included = (n) =>
    (!net || n === net) && (!ref || members.some((c) => c.pads.some((t) => t.net === n)))
  const tracks = p.traces.filter((t) => included(t.net))
  const nets = [
    ...new Set(
      [
        ...p.components.flatMap((c) => c.pads.map((t) => t.net)),
        ...p.traces.map((t) => t.net),
        ...(p.board.zones ?? []).map((z) => z.net),
      ].filter(Boolean),
    ),
  ]
  if (net && !nets.includes(net)) throw Error('网络不存在 ' + net)
  if (ref) item(p, ref)
  if (net && ref && !members.length) throw Error('选中元件未接入该网络')
  return {
    board: p.board,
    nets: nets.filter(included).map((n) => ({
      name: n,
      mm: tracks.filter((t) => t.net === n).reduce((s, t) => s + len(t.points), 0),
      pins: p.components.flatMap((c) =>
        c.pads.flatMap((a, i) => (a.net === n ? [c.ref + '.' + (i + 1)] : [])),
      ),
    })),
    components: members.map((c) => ({
      ...c,
      bounds: bounds(c),
      pads: c.pads.map((t, i) => ({ ...t, pin: i + 1, at: padAt(c, t) })),
    })),
    traces: tracks.map((t) => ({ ...t, mm: len(t.points) })),
    unrouted: ratsnest(p).filter((l) => included(l.net)),
    issues: check(p),
  }
}
function extended(p, a, renames) {
  switch (a.op) {
    case 'stackup':
      return { ...p, board: configureStack(p.board, a) }
    case 'zone':
    case 'remove_zone': {
      const list = p.board.zones ?? [],
        key = a.zone?.id ?? a.id
      const zones = list.filter((z) => z.id !== key)
      if (a.zone) zones.push(a.zone)
      else if (zones.length === list.length) throw Error('找不到铜区 ' + key)
      return { ...p, board: { ...p.board, zones } }
    }
    case 'via_span': {
      if (item(p, a.ref).kind !== 'VIA') throw Error('请选择过孔')
      return {
        ...p,
        components: p.components.map((c) =>
          c.ref === a.ref ? { ...c, via: viaSpan(p.board, a.from, a.to, a.type) } : c,
        ),
      }
    }
    case 'rename_ref':
      item(p, a.ref)
      return rename(p, a.ref, a.newRef)
    case 'rename_net': {
      const names = new Set([
        ...p.components.flatMap((c) => c.pads.map((t) => t.net)),
        ...p.traces.map((t) => t.net),
        ...(p.board.zones ?? []).map((z) => z.net),
      ])
      if (!names.has(a.from) || a.from === a.to) throw Error('请指定存在的源网络和不同的目标名')
      if (names.has(a.to) && !a.merge) throw Error('会合并两个已有网络，请先核实并显式设置 merge')
      const label = (n) => (n === a.from ? a.to : n)
      renames.push([a.from, a.to])
      return {
        ...p,
        board: renameRules(p.board, a.from, a.to),
        components: p.components.map((c) => ({
          ...c,
          pads: c.pads.map((t) => ({ ...t, net: label(t.net) })),
        })),
        traces: p.traces.map((t) => ({ ...t, net: label(t.net) })),
      }
    }
    case 'rotate': {
      const c = item(p, a.ref)
      return move(p, a.ref, c.x, c.y, c.rotation + 90 * a.turns)
    }
    case 'duplicate': {
      const c = structuredClone(item(p, a.ref))
      Object.assign(c, { ref: a.newRef, x: a.x, y: a.y, sx: a.sx ?? c.sx + 62, sy: a.sy ?? c.sy })
      if (!a.keepNets) for (const t of c.pads) t.net = ''
      return { ...p, components: [...p.components, c] }
    }
    case 'connect': {
      const left = pad(p, a.from),
        right = pad(p, a.to)
      if (left.ref === right.ref && left.index === right.index) throw Error('不能连接同一引脚')
      if (left.net && right.net && left.net !== right.net) {
        if (!a.merge) throw Error('两端已属于不同网络，合并需明确指定 merge')
        renames.push([right.net, left.net])
      }
      let track
      if (a.route) {
        if (!left.layers.includes(a.route.layer) || !right.layers.includes(a.route.layer))
          throw Error('底层端点需要通孔焊盘或过孔，或请选择两个端点共同接入的层')
        let points = [left.point]
        for (const target of [...(a.route.viaPoints || []), right.point])
          points = extendRoute(points, target, a.route.diagonalFirst)
        track = { id: newTraceId(p), points, width: a.route.width, layer: a.route.layer }
      }
      return connect(p, left, right, track)
    }
    case 'via': {
      const { next, pin } = placeVia(p, a.point, a.net, null, a)
      return a.ref ? rename(next, pin.ref, a.ref) : next
    }
    case 'trace': {
      const t = findTrack(p, a.id)
      return { ...p, traces: p.traces.map((x) => (x === t ? { ...x, ...a.values } : x)) }
    }
    case 'bend': {
      const next = editBend(p, a.id, a.index, a.point, a.insert)
      if (next === p) throw Error('拐点无效，端点不可直接移动或删除')
      return next
    }
    case 'align': {
      const rows = a.refs.map((r) => item(p, r))
      if (new Set(a.refs).size !== a.refs.length) throw Error('对齐列表有重复位号')
      const key = a.axis
      if (a.distribute) rows.sort((a, b) => a[key] - b[key])
      let next = p
      for (const [i, c] of rows.entries()) {
        const v = a.distribute
          ? rows[0][key] + ((rows.at(-1)[key] - rows[0][key]) * i) / (rows.length - 1)
          : (a.at ?? rows[0][key])
        if (key === 'x' || key === 'y')
          next = move(next, c.ref, key === 'x' ? v : c.x, key === 'y' ? v : c.y)
        else
          next = {
            ...next,
            components: next.components.map((x) => (x.ref === c.ref ? { ...x, [key]: v } : x)),
          }
      }
      return next
    }
    default:
      if (a.section === 'enclosure' || a.op === 'cutouts')
        throw Error('外壳操作请使用对应的机械设计或手工开孔入口')
      return preview(p, [a])
  }
}
function change(a, { store }) {
  const db = store(),
    before = db.readProduct(a.id)
  if (before.revision !== a.revision) throw Error('项目版本已变化')
  const initial = db.board(a.id, a.revision, a.scope)
  let scope = initial.scope,
    product = before
  const oldRefs = new Set(initial.components.map((c) => c.ref))
  const beforeCounts = { issues: check(initial).length, unrouted: ratsnest(initial).length }
  for (const op of a.operations) {
    const view = projectView(product, scope),
      renames = []
    const edited = recompute(extended(view, op, renames))
    validate(edited)
    enforceLocks(view, edited)
    const next = mergeView(product, edited, scope)
    if (next.simulations.length > product.simulations.length)
      scope = { ...scope, simulationId: next.simulations[0].id }
    product = next
    for (const [from, to] of renames) {
      const updates = product.simulations
        .filter(
          (s) =>
            s.boardId === scope.boardId && (s.simulation.probe === from || s.simulation.source === from),
        )
        .map((s) => {
          const settings = { ...s.simulation }
          for (const k of ['probe', 'source']) if (settings[k] === from) settings[k] = to
          return { op: 'update', id: s.id, patch: { simulation: settings } }
        })
      if (updates.length) product = editProduct(product, updates)
    }
  }
  const p = projectView(product, scope)
  const added = p.components.filter((c) => !oldRefs.has(c.ref)).map((c) => c.ref)
  if (a.sheetId) {
    const sheet = product.schematics.find((d) => d.id === a.sheetId && d.boardId === scope.boardId)
    if (!sheet) throw Error('分页不属于当前板')
    product = editProduct(product, [
      { op: 'update', id: a.sheetId, patch: { refs: [...new Set([...sheet.refs, ...added])] } },
    ])
  }
  const issues = check(p),
    unrouted = ratsnest(p)
  if (a.requireClean && issues.some((i) => i.severity === 'error'))
    throw Error('内置检查有错误，本次未保存')
  const changed = differences(before, product).changes.map(({ to, ...item }) => item)
  if (a.commit && !changed.length) throw Error('没有变化')
  const saved = a.commit
    ? db.updateProduct(a.id, a.revision, () => product, 'CLI', a.note ?? '编辑电路和布线')
    : null
  return {
    id: a.id,
    revision: saved?.revision ?? a.revision,
    saved: !!saved,
    scope,
    added,
    changes: changed,
    before: beforeCounts,
    issues,
    unrouted,
    ...(a.full ? { candidate: p } : {}),
  }
}
const selection = { id, revision: revision.optional(), scope: scopeInput }
export const commands = {
  ...layerCommands(selection, revision, change),
  inspect_board: {
    summary: '按板、网络或位号读取绝对焊盘坐标、连线长度、飞线和内置检查',
    schema: z.object({ ...selection, net: text.optional(), ref: text.optional() }).strict(),
    run(a, { store }) {
      const p = store().board(a.id, a.revision, a.scope)
      return { id: a.id, revision: p.revision, scope: p.scope, ...describe(p, a.net, a.ref) }
    },
  },
  measure_board: {
    summary: '量取板上两点、元件中心、走线节点或焊盘间的距离和位移',
    schema: z.object({ ...selection, from: endpoint, to: endpoint }).strict(),
    run(a, { store }) {
      const p = store().board(a.id, a.revision, a.scope),
        from = measure(p, a.from),
        to = measure(p, a.to)
      const dx = to[0] - from[0],
        dy = to[1] - from[1]
      return { id: a.id, revision: p.revision, scope: p.scope, from, to, dx, dy, mm: Math.hypot(dx, dy) }
    },
  },
  edit_electronics: {
    summary: '批量编辑电路与 PCB，支持连线、过孔、拐点、线宽、改名、复制和对齐，默认预览',
    schema: z
      .object({
        id,
        revision,
        scope: scopeInput,
        sheetId: text.optional(),
        note: z.string().optional(),
        operations: z.array(commandsSchema).min(1).max(500),
        commit: z.boolean().default(false),
        full: z.boolean().optional(),
        requireClean: z.boolean().optional(),
      })
      .strict(),
    run: change,
  },
}
