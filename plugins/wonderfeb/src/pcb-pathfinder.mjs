import { landsOn, boardLayers, makeRules } from './stackup.mjs'
// Single-layer negotiated-congestion search. Existing copper is immutable.
// New nets compete only with each other. No rip-up of saved routes or vias.
import { padAt } from './geometry.mjs'
import { isShaped, outlineProbe } from './outline.mjs'
import { ratsnest } from './analysis.mjs'

const round = (x) => Number(x.toFixed(6))
export function segments(traces) {
  return traces.flatMap((t) =>
    t.points.slice(1).map(([x, y], i) => {
      const [ax, ay] = t.points[i],
        dx = x - ax,
        dy = y - ay,
        length2 = dx * dx + dy * dy
      return {
        net: t.net,
        layer: t.layer,
        radius: t.width / 2,
        x1: Math.min(x, ax),
        y1: Math.min(y, ay),
        x2: Math.max(x, ax),
        y2: Math.max(y, ay),
        gap([px, py]) {
          const u = px - ax,
            v = py - ay
          const k = Math.max(0, Math.min(1, (u * dx + v * dy) / (length2 || 1)))
          return Math.hypot(u - k * dx, v - k * dy)
        },
      }
    }),
  )
}

// A* on orthogonal resources. Ties are broken deterministically, preferring
// closer vertices to avoid exploring the full Manhattan rectangle.
class OpenSet {
  items = []
  better(a, b) {
    return a.f < b.f || (a.f === b.f && (a.g > b.g || (a.g === b.g && a.id < b.id)))
  }
  push(node) {
    const q = this.items
    let i = q.length
    while (i) {
      const p = (i - 1) >> 1
      if (!this.better(node, q[p])) break
      q[i] = q[p]
      i = p
    }
    q[i] = node
  }
  pop() {
    const q = this.items,
      top = q[0],
      last = q.pop()
    if (!q.length) return top
    let i = 0
    while (i * 2 + 1 < q.length) {
      let k = i * 2 + 1
      if (k + 1 < q.length && this.better(q[k + 1], q[k])) k++
      if (!this.better(q[k], last)) break
      q[i] = q[k]
      i = k
    }
    q[i] = last
    return top
  }
}
function raster(p, layer, grid, width, nets) {
  const b = p.board,
    nx = 1 + Math.floor(b.width / grid),
    ny = 1 + Math.floor(b.depth / grid),
    size = nx * ny
  if (size > 240000 || size * (b.outline?.slots?.length || 1) > 2000000)
    throw Error('搜索网格过大，请增大 grid')
  const hard = new Int16Array(size),
    owners = new Map(nets.map((name, i) => [name, i + 1]))
  const center = (id) => [round((id % nx) * grid), round(Math.floor(id / nx) * grid)]
  const edge = b.edgeClearance + width / 2
  const probe = isShaped(b) ? outlineProbe(b) : null
  for (let i = 0; i < size; i++) {
    const [x, y] = center(i)
    // A half-cell guard keeps the whole segment inside concave outlines.
    if ((probe ? probe([x, y]) - grid / 2 : Math.min(x, y, b.width - x, b.depth - y)) < edge - 1e-8)
      hard[i] = -1
  }
  const clearance = makeRules(b).max
  let visits = 0
  function obstacle(net, r, x1, y1, x2, y2, gap) {
    const owner = owners.get(net) ?? -1
    const limit = r + clearance + width / 2 + grid / 2
    const l = Math.max(0, Math.floor((x1 - limit) / grid)),
      right = Math.min(nx - 1, Math.ceil((x2 + limit) / grid))
    const top = Math.max(0, Math.floor((y1 - limit) / grid)),
      bottom = Math.min(ny - 1, Math.ceil((y2 + limit) / grid))
    visits += Math.max(0, right - l + 1) * Math.max(0, bottom - top + 1)
    if (visits > 6000000) throw Error('已有障碍过多，请增大 grid 或使用 Freerouting')
    for (let y = top; y <= bottom; y++)
      for (let x = l; x <= right; x++) {
        const id = y * nx + x
        if (hard[id] === -1 || gap(center(id)) > limit) continue
        hard[id] = hard[id] && hard[id] !== owner ? -1 : owner
      }
  }
  const pads = new Map(),
    totals = new Map()
  function circle(net, [x, y], r) {
    obstacle(net, r, x, y, x, y, ([a, b]) => Math.hypot(a - x, b - y))
  }
  for (const c of p.components) {
    if (c.kind === 'HOLE') circle('', [c.x, c.y], c.w / 2)
    for (const pad of c.pads) {
      totals.set(pad.net, (totals.get(pad.net) || 0) + 1)
      if (!landsOn(b, c, pad, layer)) continue
      const point = padAt(c, pad)
      circle(pad.net, point, pad.diameter / 2)
      pads.set(JSON.stringify([pad.net, point]), pad.diameter / 2)
    }
  }
  for (const s of segments(p.traces.filter((t) => t.layer === layer)))
    obstacle(s.net, s.radius, s.x1, s.y1, s.x2, s.y2, s.gap)
  function terminal(net, point) {
    const r = pads.get(JSON.stringify([net, point]))
    if (!r) throw Error(net + ' 的端点不在所选铜层，请改用 F 层或通过 Freerouting 换层')
    const x = Math.round(point[0] / grid),
      y = Math.round(point[1] / grid),
      id = y * nx + x
    if (
      x < 0 ||
      y < 0 ||
      x >= nx ||
      y >= ny ||
      Math.hypot(point[0] - x * grid, point[1] - y * grid) > r + 1e-8
    )
      throw Error(net + ' 的焊盘上没有合适格点，请减小 grid')
    return id
  }
  return { nx, size, hard, center, terminal, totals, pads }
}

export function pathfinder(p, { nets, layer, width = p.board.minWidth, grid, iterations }) {
  if (width < p.board.minWidth) throw Error('线宽低于设计规则的最小线宽')
  if (new Set(nets).size !== nets.length) throw Error('网络列表不能重复')
  if (!boardLayers(p.board).includes(layer)) throw Error('布线层不存在')
  const rules = makeRules(p.board)
  for (const net of nets) {
    const r = rules.forNet(net)
    if ((r.allowedLayers && !r.allowedLayers.includes(layer)) || width < r.minWidth || width > r.maxWidth)
      throw Error(net + ' 网络约束不允许此层或线宽')
  }
  const { hard, nx, size, center, terminal, totals, pads } = raster(p, layer, grid, width, nets)
  const groups = new Map(
    nets.map((net, i) => {
      if (!(totals.get(net) >= 2)) throw Error(net + ' 至少需要两个已分配焊盘')
      return [net, { net, owner: i + 1, links: [], points: new Set(), resources: new Set() }]
    }),
  )
  const links = ratsnest(p).filter((l) => groups.has(l.net))
  if (links.length > 128) throw Error('一次最多规划 128 条飞线，请缩小 nets')
  if (!links.length) return { operations: [], reason: '指定网络已接通' }
  for (const l of links)
    groups.get(l.net).links.push({ ...l, start: terminal(l.net, l.from), end: terminal(l.net, l.to) })
  const jobs = [...groups.values()].filter((g) => g.links.length)
  const margin = width + rules.max
  const range = Math.ceil(margin / grid)
  if (range > 12) throw Error('线宽与间距相对网格过大，请增大 grid')
  const offsets = []
  for (let dy = -range; dy <= range; dy++)
    for (let dx = -range; dx <= range; dx++) {
      if (Math.hypot(dx, dy) * grid < margin - 1e-8) offsets.push([dx, dy * nx])
    }
  const demand = new Uint16Array(size),
    history = new Uint32Array(size)
  const best = new Float64Array(size),
    parent = new Int32Array(size)
  const conflicts = [],
    metrics = { layer, width, grid, requestedLinks: links.length, expanded: 0, conflicts }
  const fail = (reason) => ({ operations: [], reason, metrics, blocked: true })
  let work = 0
  function search(start, end, owner, present) {
    const blocked = (i) => hard[i] && hard[i] !== owner
    if (blocked(start) || blocked(end)) return null
    const tx = end % nx,
      ty = Math.floor(end / nx)
    const h = (i) => Math.abs(tx - (i % nx)) + Math.abs(ty - Math.floor(i / nx))
    const open = new OpenSet()
    best.fill(Infinity)
    best[start] = 0
    open.push({ id: start, g: 0, f: h(start) })
    while (open.items.length) {
      const { id, g } = open.pop()
      if (g !== best[id]) continue
      if (++metrics.expanded > 2200000) throw Error('达到搜索预算，请缩小 nets 或增大 grid')
      if (id === end) {
        const path = [id]
        for (let n = id; n !== start;) path.push((n = parent[n]))
        return path.reverse()
      }
      // Explicit bounds prevent row wrapping even for off-grid board sizes.
      for (const next of [id - 1, id + 1, id - nx, id + nx]) {
        if (next < 0 || next >= size || blocked(next)) continue
        if (Math.abs(next - id) === 1 && Math.floor(id / nx) !== Math.floor(next / nx)) continue
        const cost = g + 1 + history[next] + demand[next] * present
        if (cost >= best[next]) continue
        best[next] = cost
        parent[next] = id
        open.push({ id: next, g: cost, f: cost + h(next) })
      }
    }
    return null
  }
  for (let pass = 0; pass < iterations; pass++) {
    for (const group of jobs) {
      // Rip up only this net's prior proposal, never a saved track.
      for (const id of group.resources) demand[id]--
      group.points.clear()
      group.resources.clear()
      for (const link of group.links) {
        const path = search(link.start, link.end, group.owner, pass * 4)
        if (!path)
          return fail(
            '无法在 ' +
              layer +
              ' 层绕开固定障碍连接 ' +
              group.net +
              '，请检查端点、改用细网格或 Freerouting',
          )
        link.path = path
        for (const id of path) group.points.add(id)
      }
      // A resource represents both the occupied vertex and the keepout for
      // other nets. Sharing within one electrical net costs no extra capacity.
      work += group.points.size * offsets.length
      if (work > 8000000) throw Error('协商范围过大，请减少网络数量')
      for (const id of group.points)
        for (const [dx, dy] of offsets) {
          const x = (id % nx) + dx,
            n = id + dx + dy
          if (x >= 0 && x < nx && n >= 0 && n < size) group.resources.add(n)
        }
      for (const id of group.resources) demand[id]++
    }
    const congested = new Set()
    for (const g of jobs) for (const id of g.points) if (demand[id] > 1) congested.add(id)
    conflicts.push(congested.size)
    if (!congested.size) break
    for (const id of congested) history[id] += 2 * (demand[id] - 1)
  }
  if (conflicts.at(-1))
    return fail('协商轮次耗尽，仍有 ' + conflicts.at(-1) + ' 个拥塞格点。未返回冲突走线')
  const ids = new Set([
    ...p.traces.map((t) => t.id),
    ...p.components.map((c) => c.ref),
    ...(p.mechanical?.parts || []).map((part) => part.id),
  ])
  let serial = 0,
    length = 0
  const operations = jobs
    .flatMap((group) => group.links)
    .map((link) => {
      // Remove grid-entry U-turns within a circular pad, retaining the exact
      // terminal centers so a later manual move can still stretch its tracks.
      const points = []
      const path = link.path.map(center)
      function trim(point) {
        const radius = pads.get(JSON.stringify([link.net, point]))
        if (path.length < 2) return
        const [[x, y], [a, b]] = path
        if (
          (x - point[0]) * (a - x) + (y - point[1]) * (b - y) < 0 &&
          Math.hypot(a - point[0], b - point[1]) <= radius
        )
          path.shift()
      }
      trim(link.from)
      path.reverse()
      trim(link.to)
      path.reverse()
      function push(point) {
        const [x, y] = points.at(-1) ?? []
        if (point[0] === x && point[1] === y) return
        const [a, b] = points.at(-2) ?? []
        if ((x === a && x === point[0]) || (y === b && y === point[1])) points.pop()
        points.push(point)
      }
      push(link.from)
      for (const point of path) push(point)
      push(link.to)
      for (let i = 1; i < points.length; i++)
        length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
      let id
      do {
        id = 'PF' + ++serial
      } while (ids.has(id))
      ids.add(id)
      return { op: 'route', id, net: link.net, width, layer, points }
    })
  metrics.lengthMm = round(length)
  return { operations, metrics }
}
