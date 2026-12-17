import { renameRules, padLayers, viaSpan, makeRules, spanOf } from '../src/stackup.mjs'
import { padAt } from '../src/geometry.mjs'
import { library, newComponent } from '../src/projects.mjs'

export const hasSymbol = (c) => c.kind !== 'VIA' && c.kind !== 'HOLE'

export const round = (x) => Math.round(x * 1e6) / 1e6
export const snapped = (point, step) => point.map((n) => round(Math.round(n / step) * step))
export const samePoint = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 1e-6

/** Add a straight + 45° segment ending exactly at a pad or a grid point. */
export function extendRoute(points, end, reverse = false) {
  const [x, y] = points.at(-1)
  const dx = end[0] - x,
    dy = end[1] - y
  const len = Math.min(Math.abs(dx), Math.abs(dy))
  const diagonal = [Math.sign(dx) * len, Math.sign(dy) * len]
  const elbow = reverse
    ? [x + diagonal[0], y + diagonal[1]]
    : [end[0] - diagonal[0], end[1] - diagonal[1]]
  const path = [...points]
  for (const point of [elbow.map(round), end]) {
    if (samePoint(path.at(-1), point)) continue
    if (path.length > 1) {
      const [u, v] = path.at(-2),
        [p, q] = path.at(-1)
      const ax = p - u,
        ay = q - v,
        bx = point[0] - p,
        by = point[1] - q
      if (Math.abs(ax * by - ay * bx) < 1e-7 && ax * bx + ay * by > 0) path.pop()
    }
    path.push(point)
  }
  return path
}

export function connect(project, a, b, route = null) {
  const current = new Set(project.components.flatMap((c) => c.pads.map((p) => p.net)))
  for (const t of project.traces) current.add(t.net)
  let n = 1
  while (current.has('N' + n)) n++
  const net = a.net || b.net || 'N' + n
  const rename = (name) => (b.net && name === b.net ? net : name)
  const match = (pin, c, i) => pin.ref === c.ref && pin.index === i
  const components = project.components.map((c) => ({
    ...c,
    pads: c.pads.map((p, i) => ({
      ...p,
      net: match(a, c, i) || match(b, c, i) ? net : rename(p.net),
    })),
  }))
  const traces = project.traces.map((t) => ({ ...t, net: rename(t.net) }))
  if (route) traces.push({ ...route, net })
  const s = project.simulation
  const simulation = { ...s, source: rename(s.source), probe: rename(s.probe) }
  if (simulation.source !== s.source || simulation.probe !== s.probe) delete simulation.acceptance
  return {
    ...project,
    board: renameRules(project.board, b.net, net),
    components,
    traces,
    simulation,
  }
}

export const isPassive = (c) => c.pads.length === 2 && ['R', 'C', 'L', 'D', 'LED', 'SW'].includes(c.kind)

export function symbolGeometry(c, components = []) {
  const small = isPassive(c)
  const oneSide = c.kind === 'HEADER' || c.kind === 'USB'
  const shunt = small && c.pads[1].net === 'GND' && ['C', 'R', 'L'].includes(c.kind)
  const test = oneSide && c.pads.length === 1
  const signals = oneSide && c.pads.map((p) => p.net).filter((n) => n && n !== 'GND')
  const direction =
    oneSide &&
    components.reduce(
      (sum, o) =>
        o !== c && hasSymbol(o) && o.pads.some((p) => signals.includes(p.net))
          ? sum + Math.sign(o.sx - c.sx)
          : sum,
      0,
    )
  const left = oneSide ? (direction < 0 ? c.pads.length : 0) : Math.ceil(c.pads.length / 2)
  const rows = c.pads.length - left
  const body = {
    w: small ? 11 : oneSide ? 9 : 21,
    h: small ? 6 : Math.max(10, Math.max(rows, left) * 5 + 2),
  }
  const pins = c.pads.map((p, index) => {
    const side = index < left ? -1 : 1
    const k = side < 0 ? index : oneSide ? index : c.pads.length - 1 - index
    const dy = (k - ((side < 0 ? left : rows) - 1) / 2) * 5
    const dx = side * (body.w / 2 + 6)
    if (shunt || test) {
      const sign = test ? 1 : side
      return {
        ref: c.ref,
        index,
        net: p.net,
        side: 0,
        sign,
        point: [c.sx, c.sy + (test ? 8 : 11.5) * sign],
      }
    }
    return { ref: c.ref, index, net: p.net, side, point: [c.sx + dx, c.sy + dy] }
  })
  return { ...body, pins, shunt, test }
}

export function allPins(project, schematic) {
  return project.components.flatMap((c) =>
    schematic
      ? !hasSymbol(c)
        ? []
        : symbolGeometry(c, project.components).pins
      : c.pads.map((p, index) => ({
          ref: c.ref,
          index,
          net: p.net,
          point: padAt(c, p),
          layers: padLayers(project.board, c, p),
          via: c.kind === 'VIA' ? spanOf(c) : null,
          diameter: p.diameter,
          drill: p.drill,
        })),
  )
}

export function closestPin(pins, point, scale, schematic) {
  let best = null,
    min = Infinity
  for (const pin of pins) {
    const distance = Math.hypot(pin.point[0] - point[0], pin.point[1] - point[1])
    const radius = schematic ? 1.25 : pin.diameter / 2
    if (distance <= Math.max(8 / scale, radius) && distance < min) {
      best = pin
      min = distance
    }
  }
  return best
}

/** Show wires for unambiguous neighboring pins. Distant nets remain labeled. */
export function inlineWires(components) {
  const groups = new Map(),
    boxes = []
  for (const c of components) {
    if (!hasSymbol(c)) continue
    const { w, h, pins } = symbolGeometry(c, components)
    boxes.push({
      left: c.sx - w / 2 - 3,
      right: c.sx + w / 2 + 3,
      top: c.sy - h / 2 - 7,
      bottom: c.sy + h / 2 + 7,
      ref: c.ref,
    })
    for (const pin of pins) {
      if (!pin.net) continue
      if (!groups.has(pin.net)) groups.set(pin.net, [])
      groups.get(pin.net).push(pin)
    }
  }
  const wires = [],
    branches = [],
    used = new Set()
  for (const [net, pins] of groups) {
    if (net === 'GND' || pins.length > 120) continue
    const choices = []
    for (const a of pins.filter((p) => p.side > 0))
      for (const b of pins.filter((p) => p.side < 0)) {
        const width = b.point[0] - a.point[0],
          height = Math.abs(a.point[1] - b.point[1])
        if (width < 6 || width > 175 || height > 9) continue
        choices.push({ a, b, length: width + height })
      }
    for (const { a, b } of choices.sort((a, b) => a.length - b.length)) {
      const [x, y] = a.point,
        [u, v] = b.point,
        mid = (x + u) / 2
      const ka = a.ref + ':' + a.index,
        kb = b.ref + ':' + b.index
      if (used.has(ka) || used.has(kb)) continue
      if (
        boxes.some(
          (r) =>
            r.ref !== a.ref &&
            r.ref !== b.ref &&
            r.left < u &&
            r.right > x &&
            r.top < Math.max(y, v) &&
            r.bottom > Math.min(y, v),
        )
      )
        continue
      if (
        wires.some(
          (w) =>
            w.x < u &&
            w.u > x &&
            Math.max(y, v) >= Math.min(w.y, w.v) - 1 &&
            Math.min(y, v) <= Math.max(w.y, w.v) + 1,
        )
      )
        continue
      used.add(ka)
      used.add(kb)
      wires.push({ x, y, u, v, mid, net })
    }
    for (const p of pins.filter((p) => !p.side)) {
      const [x, y] = p.point
      const nearby = wires
        .filter((w) => w.net === net && w.x <= x && w.u >= x)
        .map((w) => (x < w.mid ? w.y : w.v))
        .filter((v) => (v - y) * p.sign > 0 && Math.abs(v - y) <= 55)
        .sort((a, b) => Math.abs(a - y) - Math.abs(b - y))
      if (!nearby.length) continue
      const v = nearby[0]
      if (
        boxes.some(
          (r) =>
            r.ref !== p.ref &&
            r.left < x &&
            r.right > x &&
            r.top < Math.max(v, y) &&
            r.bottom > Math.min(v, y),
        )
      )
        continue
      used.add(p.ref + ':' + p.index)
      branches.push({ x, y, v, net })
    }
  }
  return { wires, branches, used }
}

export function drawingLimits(project, schematic) {
  const { width, depth } = project.board
  const coords = schematic
    ? []
    : [
        [0, 0],
        [width, depth],
      ]
  for (const c of project.components) {
    if (schematic && !hasSymbol(c)) continue
    const { w, h } = schematic
      ? symbolGeometry(c)
      : { w: c.rotation % 180 ? c.d : c.w, h: c.rotation % 180 ? c.w : c.d }
    const halfW = w / 2 + (schematic ? 20 : 0),
      halfH = h / 2 + (schematic ? 10 : 0)
    const [x, y] = schematic ? [c.sx, c.sy] : [c.x, c.y]
    coords.push([x - halfW, y - halfH], [x + halfW, y + halfH])
  }
  if (!schematic) for (const t of project.traces) for (const p of t.points) coords.push(p)
  if (!coords.length) return [0, 0, 108, 70]
  const limits = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of coords) {
    limits[0] = Math.min(limits[0], x)
    limits[1] = Math.min(limits[1], y)
    limits[2] = Math.max(limits[2], x)
    limits[3] = Math.max(limits[3], y)
  }
  return limits
}

/** Snap a branch to the exact projection on a same-layer track, including its ends. */
export function closestTrack(traces, point, scale, layer) {
  let best = null,
    min = Infinity
  const [x, y] = point
  for (const t of traces) {
    if (t.layer !== layer) continue
    for (let i = 1; i < t.points.length; i++) {
      const [a, b] = t.points[i - 1],
        [c, d] = t.points[i]
      const dx = c - a,
        dy = d - b,
        length2 = dx * dx + dy * dy
      if (length2 === 0) continue
      const fraction = Math.min(1, Math.max(0, ((x - a) * dx + (y - b) * dy) / length2))
      const u = a + fraction * dx,
        v = b + fraction * dy
      const distance = Math.hypot(x - u, y - v)
      if (distance <= Math.max(5 / scale, t.width / 2) && distance < min) {
        min = distance
        best = { point: [round(u), round(v)], traceId: t.id, net: t.net, diameter: t.width, segment: i }
      }
    }
  }
  return best
}

/** Interior bends are editable. The two terminal coordinates stay anchored. */
export function editBend(project, id, index, point, insert = false) {
  const trace = project.traces.find((t) => t.id === id)
  if (!trace || !Number.isInteger(index) || index < 1 || index >= trace.points.length - (insert ? 0 : 1))
    return project
  const points = [...trace.points]
  if (!point) {
    if (insert) return project
    points.splice(index, 1)
  } else {
    const before = points[index - 1],
      after = points[index + (insert ? 0 : 1)]
    if (samePoint(before, point) || samePoint(after, point)) return project
    points.splice(index, insert ? 0 : 1, point)
  }
  return { ...project, traces: project.traces.map((t) => (t === trace ? { ...t, points } : t)) }
}

export function newTraceId(project) {
  let n = project.traces.length + 1
  while (
    project.traces.some((t) => t.id === 'T' + n) ||
    project.components.some((c) => c.ref === 'T' + n) ||
    project.board.zones?.some((z) => z.id === 'T' + n)
  )
    n++
  return 'T' + n
}

/** Finish a routing leg and drill its via in one project revision. */
export function placeVia(project, point, net = '', leg = null, size = {}) {
  const [x, y] = point
  const index = library.findIndex((c) => c.kind === 'VIA')
  const via = newComponent(project, index, x, y, [net])
  const pad = via.pads[0]
  if (size.from || size.to || size.type)
    via.via = viaSpan(project.board, size.from ?? 'F', size.to ?? 'B', size.type)
  const layers = padLayers(project.board, via, pad),
    span = spanOf(via)
  if (leg && !layers.includes(leg.layer)) throw Error('当前走线未落在过孔跨度上')
  const rules = makeRules(project.board).forNet(net)
  size = { diameter: rules.viaDiameter, drill: rules.viaDrill, ...size }
  if (size.diameter !== undefined) via.w = via.d = pad.diameter = size.diameter
  if (size.drill !== undefined) pad.drill = size.drill
  if (!(pad.drill > 0 && pad.drill < pad.diameter)) throw Error('过孔钻孔应大于 0 并小于外径')
  const radius = pad.diameter / 2
  if (x < radius || x > project.board.width - radius || y < radius || y > project.board.depth - radius) {
    throw Error('请选择板框内的过孔位置')
  }
  if (
    allPins(project, false).some(
      (p) =>
        p.layers.some((l) => layers.includes(l)) &&
        Math.hypot(x - p.point[0], y - p.point[1]) < radius + p.diameter / 2 &&
        !(
          net &&
          net === p.net &&
          p.via &&
          samePoint(point, p.point) &&
          (p.via.to === span.from || p.via.from === span.to)
        ),
    )
  ) {
    throw Error('此处已有焊盘，请在空白处或走线上放置过孔')
  }
  for (const track of project.traces) {
    if (!layers.includes(track.layer)) continue
    const hit = closestTrack([track], point, 5 / (radius + track.width / 2), track.layer)
    if (!hit) continue
    if (net && net !== track.net) throw Error('此处会短接两个网络，请调整过孔位置')
    net = track.net
  }
  pad.net = net
  const pin = { layers, ref: via.ref, index: 0, net, point, drill: pad.drill, diameter: pad.diameter }
  let next = { ...project, components: [...project.components, via] }
  if (leg) {
    const { path, layer, width, reverse } = leg
    if (path.start.net && net && path.start.net !== net)
      throw Error('过孔与起点网络不同，请避开其他网络的铜箔')
    const points = extendRoute(path.points, point, reverse)
    if (points.length < 2) throw Error('请在起点以外的位置放置过孔')
    next = connect(next, path.start, pin, { id: newTraceId(next), points, layer, width })
    pin.net = next.traces.at(-1).net
  }
  return { next, pin }
}
