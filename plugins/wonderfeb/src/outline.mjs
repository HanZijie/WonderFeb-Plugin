// Clockwise in the PCB editor (X right, Y down), dimensions in mm. Keep
// circular geometry until display tessellation or the router's DSN boundary.
import { padAt, bounds } from './geometry.mjs'
const eps = 1e-8
const between = (x, a, b) => x >= Math.min(a, b) - eps && x <= Math.max(a, b) + eps
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
const near = (p, a, b) => {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    d = dx * dx + dy * dy
  const k = d ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / d, 0, 1) : 0
  return Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy)
}
function gap(a, b, c, d) {
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0
  return Math.min(near(a, c, d), near(b, c, d), near(c, a, b), near(d, a, b))
}
const add = (a, v, s) => [a[0] + s * v[0], a[1] + s * v[1]]
const unit = (p, q) => [Math.sign(q[0] - p[0]), Math.sign(q[1] - p[1])]
function rounded(vertices, radius) {
  const corners = vertices.map((v, i) => {
    const prev = vertices[(i + vertices.length - 1) % vertices.length],
      next = vertices[(i + 1) % vertices.length]
    const r = cross(prev, v, next) > 0 ? Math.min(radius, length(prev, v) / 2, length(v, next) / 2) : 0
    if (r <= eps) return { a: v, b: v }
    const u = unit(v, prev),
      z = unit(v, next)
    const a = add(v, u, r),
      b = add(v, z, r),
      c = add(a, z, r)
    const dir = [...unit(c, v)]
    const mid = add(c, dir, r / Math.SQRT2)
    return { a, b, c, r, mid, dir }
  })
  const result = []
  for (let i = 0; i < corners.length; i++) {
    const corner = corners[i],
      next = corners[(i + 1) % corners.length]
    if (corner.c) result.push(corner)
    if (length(corner.b, next.a) > eps) result.push({ a: corner.b, b: next.a })
  }
  return result
}
export function isShaped(board) {
  const o = board.outline
  return !!(o && (o.radius || o.notchWidth || o.notchDepth || o.slots?.length))
}
export function outlineSegments(board, dx = 0, dy = dx) {
  const { width: w, depth: d, outline: o = {} } = board
  const { radius: r = 0, notchWidth: nw = 0, notchDepth: nd = 0 } = o
  const vertices = [[-dx, -dy]]
  if (nw > 0 && nd > 0) vertices.push([w - nw + dx, -dy], [w - nw + dx, nd - dy], [w + dx, nd - dy])
  else vertices.push([w + dx, -dy])
  vertices.push([w + dx, d + dy], [-dx, d + dy])
  return rounded(vertices, Math.max(0, r + Math.min(dx, dy)))
}
export function capsuleSegments({ x, y, width: w, depth: d }, outset = 0) {
  const a = w / 2 + outset,
    b = d / 2 + outset
  return rounded(
    [
      [x - a, y - b],
      [x + a, y - b],
      [x + a, y + b],
      [x - a, y + b],
    ],
    Math.min(a, b),
  )
}
export function flattenSegments(edges, precision = 0.008) {
  const points = []
  for (const { a, c, r } of edges) {
    points.push(a)
    if (c) {
      const angle = Math.atan2(a[1] - c[1], a[0] - c[0])
      const n = Math.max(6, Math.ceil(Math.PI / 4 / Math.acos(Math.max(-1, 1 - precision / r))))
      for (let i = 1; i < n; i++) {
        const t = angle + (i * Math.PI) / (2 * n)
        points.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)])
      }
    }
  }
  return points
}
export const profilePoints = (board, x = 0, y = x) => flattenSegments(outlineSegments(board, x, y))
export const shapePoints = profilePoints
export const outlinePoints = (board) => profilePoints(board)
export const capsulePoints = (slot, outset = 0) => flattenSegments(capsuleSegments(slot, outset))
export const slotAxis = ({ x, y, width, depth }) => {
  const rx = Math.max(0, (width - depth) / 2),
    ry = Math.max(0, (depth - width) / 2)
  return { a: [x - rx, y - ry], b: [x + rx, y + ry], r: Math.min(width, depth) / 2 }
}

const inQuadrant = (point, { c, dir }) =>
  (point[0] - c[0]) * dir[0] >= -eps && (point[1] - c[1]) * dir[1] >= -eps
function arcGap(a, b, arc) {
  const { c, r } = arc
  let best = Math.min(near(arc.a, a, b), near(arc.b, a, b))
  for (const p of [a, b]) if (inQuadrant(p, arc)) best = Math.min(best, Math.abs(length(c, p) - r))
  const lineLength = length(a, b)
  if (lineLength < eps) return best
  const v = [(b[0] - a[0]) / lineLength, (b[1] - a[1]) / lineLength]
  const t = (c[0] - a[0]) * v[0] + (c[1] - a[1]) * v[1]
  const foot = add(a, v, t)
  const d = length(c, foot)
  if (between(t, 0, lineLength) && inQuadrant(foot, arc)) best = Math.min(best, Math.abs(d - r))
  if (d <= r) {
    const delta = Math.sqrt(Math.max(0, r * r - d * d))
    for (const u of [t - delta, t + delta])
      if (between(u, 0, lineLength) && inQuadrant(add(a, v, u), arc)) return 0
  }
  return best
}
// Return a signed margin. A line with both endpoints inside can still cross
// the concave notch or a slot. A hit has zero or negative clearance.
export function outlineProbe(board, dx = 0, dy = dx, includeSlots = true) {
  const o = board.outline ?? {},
    edges = outlineSegments(board, dx, dy)
  const slots = includeSlots ? (o.slots || []).map(slotAxis) : []
  function outside([x, y]) {
    if (x < -dx || y < -dy || x > board.width + dx || y > board.depth + dy) return true
    if (o.notchWidth && x > board.width - o.notchWidth + dx && y < o.notchDepth - dy) return true
    return edges.some(
      (e) =>
        e.c &&
        inQuadrant([x, y], e) &&
        Math.abs(x - e.c[0]) <= e.r + eps &&
        Math.abs(y - e.c[1]) <= e.r + eps &&
        length([x, y], e.c) > e.r + eps,
    )
  }
  return (a, b = a) => {
    let distance = Infinity
    for (const edge of edges)
      distance = Math.min(distance, edge.c ? arcGap(a, b, edge) : gap(a, b, edge.a, edge.b))
    if (outside(a) || outside(b)) distance = -distance
    for (const slot of slots) distance = Math.min(distance, gap(a, b, slot.a, slot.b) - slot.r)
    return distance
  }
}
export function validateOutline(board) {
  const o = board.outline
  if (o === undefined) return
  if (!o || Array.isArray(o) || typeof o !== 'object') throw Error('板框须为对象')
  const { radius = 0, notchWidth = 0, notchDepth = 0, slots = [] } = o
  if (
    ![radius, notchWidth, notchDepth].every((n) => Number.isFinite(n) && n >= 0) ||
    radius > Math.min(board.width, board.depth) / 2
  )
    throw Error('板框圆角或缺口尺寸无效')
  if (
    !notchWidth !== !notchDepth ||
    notchWidth > board.width - 0.1 ||
    notchDepth > board.depth - 0.1 ||
    (notchWidth > 0 && Math.min(notchWidth, notchDepth) < 0.05)
  )
    throw Error('右上缺口的宽和深需同时为零或至少 0.05 mm，并保留有效板边')
  if (!Array.isArray(slots) || slots.length > 48) throw Error('板内通槽最多 48 个')
  const probe = outlineProbe(board, 0, 0, false),
    axes = []
  for (const [i, slot] of slots.entries()) {
    const msg = '通槽 ' + (i + 1)
    if (
      !slot ||
      ![slot.x, slot.y, slot.width, slot.depth].every(Number.isFinite) ||
      Math.min(slot.width, slot.depth) < 0.05 ||
      slot.width > board.width ||
      slot.depth > board.depth
    )
      throw Error(msg + ' 尺寸或位置无效')
    const { a, b, r } = slotAxis(slot)
    if (probe(a, b) <= r + 0.001) throw Error(msg + ' 超出板框或与外边相接')
    if (axes.some((s) => gap(a, b, s.a, s.b) <= r + s.r + 0.001)) throw Error(msg + ' 与其它通槽相交')
    axes.push({ a, b, r })
  }
}

export function outlineIssues(project) {
  const { board, components, traces } = project
  const found = []
  if (!isShaped(board)) return found
  const probe = outlineProbe(board)
  const seen = new Set()
  function flag(ref, name, a, b, r, mechanical = false) {
    if (seen.has(ref) || found.length >= 300) return
    const actual = probe(a, b) - r
    const required = mechanical ? 0 : board.edgeClearance
    if (actual >= required - eps) return
    seen.add(ref)
    const outside = actual < -eps
    const code = outside ? 'PROFILE_OUTSIDE' : 'PROFILE_CLEARANCE'
    const message = outside
      ? name + ' 超出异形板框或侵入通槽'
      : name + ' 至异形板边仅 ' + Number(actual.toFixed(4)) + ' mm，要求 ' + required + ' mm'
    found.push({ domain: 'DRC', severity: 'error', code, message, refs: [ref] })
  }
  for (const c of components) {
    if (c.kind === 'HOLE') flag(c.ref, c.ref + ' 安装孔', [c.x, c.y], undefined, c.w / 2, true)
    else {
      c.pads.forEach((pad, i) =>
        flag(c.ref, c.ref + '.' + (i + 1) + ' 焊盘', padAt(c, pad), undefined, pad.diameter / 2),
      )
      if (c.kind !== 'VIA' && !seen.has(c.ref) && found.length < 300) {
        const { left: l, right: r, top: t, bottom: b } = bounds(c)
        const corners = [
          [l, t],
          [r, t],
          [r, b],
          [l, b],
        ]
        if (
          corners.some((a, k) => probe(a, corners[(k + 1) % 4]) < -eps || probe(a) < -eps) ||
          board.outline.slots?.some((slot) => between(slot.x, l, r) && between(slot.y, t, b))
        ) {
          found.push({
            domain: 'DRC',
            severity: 'warning',
            code: 'PROFILE_OVERHANG',
            message: c.ref + ' 本体悬伸至异形板边或通槽，请核对装配',
            refs: [c.ref],
          })
        }
      }
    }
  }
  for (const t of traces)
    for (let i = 1; i < t.points.length; i++)
      flag(t.id, t.net + ' 走线', t.points[i - 1], t.points[i], t.width / 2)
  return found
}

// Keep exact arcs for the verification engines (KiCad, StepUp). SVG, Three and
// Freerouting get their own tessellation and do not redefine the design.
export function withOutline(text, board) {
  if (!isShaped(board)) return text
  validateOutline(board)
  const pt = (xy) => xy.map((n) => Number(n.toFixed(7))).join(' ')
  const edges = [
    outlineSegments(board),
    ...(board.outline.slots || []).map((slot) => capsuleSegments(slot)),
  ].flat()
  const primitives = edges.map(
    (e) =>
      '  (gr_' +
      (e.c ? 'arc' : 'line') +
      ' (start ' +
      pt(e.a) +
      ') ' +
      (e.mid ? '(mid ' + pt(e.mid) + ') ' : '') +
      '(end ' +
      pt(e.b) +
      ') (layer "Edge.Cuts") (width 0.05))',
  )
  const line =
    /^  \(gr_rect \(start 0 0\) \(end [^\n]+\) \(layer "Edge\.Cuts"\) \(width 0\.05\) \(fill none\)\)$/m
  if (!line.test(text)) throw Error('无法在临时 PCB 文件中映射异形板框')
  return text.replace(line, primitives.join('\n'))
}

/** Convert local, resolved sketches to analytic primitives shared by OCC and Three.js. */
export function sketchSegments(sketch) {
  if (sketch.kind === 'circle')
    return capsuleSegments({ x: 0, y: 0, width: sketch.diameter, depth: sketch.diameter })
  if (sketch.kind === 'polygon') {
    return sketch.points.map((a, i) => ({ a, b: sketch.points[(i + 1) % sketch.points.length] }))
  }
  if (sketch.kind === 'rect') {
    const x = sketch.width / 2,
      y = sketch.depth / 2
    return rounded(
      [
        [-x, -y],
        [x, -y],
        [x, y],
        [-x, y],
      ],
      sketch.radius ?? 0,
    )
  }
  throw Error('不支持的草图轮廓')
}
