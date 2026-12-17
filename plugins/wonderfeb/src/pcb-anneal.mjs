import { makeRules, padLayers } from './stackup.mjs'
// Translation-only, deterministic placement search. Fixed ports, copper
// attachment points and mechanical datums do not enter the move set.
import { bounds, padAt } from './geometry.mjs'
import { outlineProbe } from './outline.mjs'

function randomSource(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
}
const round = (n) => Number(n.toFixed(6))
function shape(c, board) {
  const pads = c.pads.map((pad) => ({
    point: padAt(c, pad),
    layers: padLayers(board, c, pad),
    radius: pad.diameter / 2,
    net: pad.net,
  }))
  return { box: bounds(c), pads }
}
function fits(shape, shapes, index, board, probe, tracks, rules) {
  const { left: l, right: r, top: t, bottom: b } = shape.box
  const corners = [
    [l, t],
    [r, t],
    [r, b],
    [l, b],
  ]
  if (corners.some((a, k) => probe(a, corners[(k + 1) % 4]) < -1e-8)) return false
  if (board.outline?.slots?.some((s) => l < s.x && s.x < r && t < s.y && s.y < b)) return false
  for (const pad of shape.pads) {
    if (probe(pad.point) < pad.radius + board.edgeClearance - 1e-8) return false
    for (const track of tracks) {
      if (
        pad.layers.includes(track.layer) &&
        track.gap(pad.point) < track.radius + pad.radius + rules.clearance(track.net, pad.net) + 1e-8
      )
        return false
    }
  }
  for (let j = 0; j < shapes.length; j++) {
    if (index === j) continue
    const { box, pads } = shapes[j]
    if (l < box.right && r > box.left && t < box.bottom && b > box.top) return false
    for (const a of shape.pads)
      for (const z of pads) {
        if (
          Math.hypot(a.point[0] - z.point[0], a.point[1] - z.point[1]) <
          a.radius + z.radius + rules.clearance(a.net, z.net) + 1e-8
        )
          return false
      }
  }
  return true
}

export function anneal(p, { refs, seed, grid, iterations, fixed, weights, pairs }, tracks, product) {
  const rnd = randomSource(seed)
  const copper = new Set(p.traces.map((t) => t.net))
  // Preserve anchors even when the requested view explicitly excludes its shell.
  const blocked = new Set(fixed)
  for (const e of product.enclosures)
    if (e.boardIds[0] === p.scope.boardId)
      for (const opening of e.mechanical?.openings ?? []) blocked.add(opening.ref)
  for (const d of product.parts)
    if (d.boardId === p.scope.boardId && d.part.anchor?.ref) blocked.add(d.part.anchor.ref)
  const selected = refs && new Set(refs)
  const indices = new Map(p.components.map((c, i) => [c.ref, i]))
  for (const ref of [...(refs || []), ...fixed, ...pairs.flatMap((pair) => [pair.a, pair.b])])
    if (!indices.has(ref)) throw Error('找不到位号 ' + ref)
  const choices = [],
    kept = []
  const places = p.components.slice()
  const rules = makeRules(p.board),
    shapes = places.map((c) => shape(c, p.board))
  const nets = new Map()
  for (const [i, c] of places.entries()) {
    c.pads.forEach((pad, j) => {
      if (!pad.net) return
      if (!nets.has(pad.net)) nets.set(pad.net, [])
      nets.get(pad.net).push([i, j])
    })
    const protect = p.mechanical?.nodes?.[c.ref]?.locked
      ? '已锁定'
      : blocked.has(c.ref)
        ? '指定固定或机械基准'
        : ['VIA', 'HOLE', 'HEADER', 'USB', 'SW', 'DISPLAY'].includes(c.kind)
          ? '机械位置固定'
          : c.pads.some((pad) => copper.has(pad.net))
            ? '已存在同网走线'
            : null
    if (selected && !selected.has(c.ref)) continue
    if (protect) kept.push({ ref: c.ref, reason: protect })
    else choices.push(i)
  }
  for (const key of Object.keys(weights)) if (!nets.has(key)) throw Error('找不到加权网络 ' + key)
  if (!choices.length) return { operations: [], reason: '没有可移动的器件', kept }
  if (
    iterations *
      (places.length + tracks.length + shapes.reduce((sum, s) => sum + s.pads.length, 0)) *
      Math.max(...choices.map((i) => shapes[i].pads.length), 1) >
    120_000_000
  )
    throw Error('本次布局搜索量过大，请减少 iterations 或缩小 refs')
  const probe = outlineProbe(p.board)
  // HPWL of rotated pad positions + explicit pairwise L1 proximity costs.
  function score() {
    let value = 0
    for (const [net, terminals] of nets) {
      let xmin = Infinity,
        xmax = -Infinity,
        ymin = Infinity,
        ymax = -Infinity
      for (const [i, j] of terminals) {
        const [x, y] = shapes[i].pads[j].point
        xmin = Math.min(x, xmin)
        xmax = Math.max(x, xmax)
        ymin = Math.min(y, ymin)
        ymax = Math.max(y, ymax)
      }
      value += (xmax - xmin + ymax - ymin) * (Object.hasOwn(weights, net) ? weights[net] : 1)
    }
    for (const { a, b, weight } of pairs) {
      const x = places[indices.get(a)],
        y = places[indices.get(b)]
      value += weight * (Math.abs(x.x - y.x) + Math.abs(x.y - y.y))
    }
    return value
  }
  const before = score(),
    span = Math.max(p.board.width, p.board.depth)
  let current = before,
    best = before,
    bestPlaces = places.slice(),
    accepted = 0,
    acceptedUphill = 0
  const start = Math.max(grid * 2, span * 0.14)
  for (let k = 0; k < iterations; k++) {
    const i = choices[Math.floor(rnd() * choices.length)]
    const previous = places[i],
      oldShape = shapes[i]
    const fraction = k / iterations,
      temperature = start * Math.pow(0.002, fraction)
    const radius = Math.max(1, Math.round((span * (1 - fraction) ** 3) / (2 * grid)))
    const propose = (v) =>
      round(grid * (Math.round(v / grid) + Math.floor(rnd() * (2 * radius + 1)) - radius))
    const next = { ...previous, x: propose(previous.x), y: propose(previous.y) }
    if (next.x === previous.x && next.y === previous.y) continue
    const s = shape(next, p.board)
    if (!fits(s, shapes, i, p.board, probe, tracks, rules)) continue
    shapes[i] = s
    places[i] = next
    const candidate = score()
    if (candidate <= current || rnd() < Math.exp((current - candidate) / temperature)) {
      accepted++
      if (candidate > current) acceptedUphill++
      current = candidate
      if (current < best - 1e-8) {
        best = current
        bestPlaces = places.slice()
      }
    } else {
      places[i] = previous
      shapes[i] = oldShape
    }
  }
  const operations = bestPlaces.flatMap(({ ref, x, y }, i) =>
    x === p.components[i].x && y === p.components[i].y
      ? []
      : [{ op: 'component', ref, values: { x, y } }],
  )
  return {
    operations,
    kept,
    metrics: {
      seed,
      grid,
      iterations,
      accepted,
      acceptedUphill,
      moved: operations.length,
      before: round(before),
      after: round(best),
      objective: '加权网络包围盒半周长 + 指定器件对的加权曼哈顿距离 (mm)',
    },
    ...(!operations.length ? { reason: '本次没有找到代价更低的布局' } : {}),
  }
}
