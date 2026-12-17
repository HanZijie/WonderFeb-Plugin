import { outlineProbe } from './outline.mjs'
import { bounds, padAt } from './geometry.mjs'
import { mountingPostLayout } from './posts.mjs'
function distance(x, y, [a, b], [c, d]) {
  const u = c - a,
    v = d - b
  const t = Math.max(0, Math.min(1, ((x - a) * u + (y - b) * v) / (u * u + v * v || 1)))
  return Math.hypot(x - a - t * u, y - b - t * v)
}
// Move only displaced holes, never the circuit. Candidate positions must
// retain drill annulus clearance, avoid the board boundary and fit the post.
export function fitMounts(p) {
  const { board: b, components, enclosure: e } = p
  const probe = outlineProbe(b)
  const other = components.filter((c) => c.kind !== 'HOLE')
  const shapes = other.map((c) => ({
    box: bounds(c),
    pads: c.pads.map((t) => [...padAt(c, t), t.diameter / 2]),
  }))
  const segments = p.traces.flatMap((t) => t.points.slice(1).map((v, i) => [t.points[i], v, t.width / 2]))
  const holes = components.filter((c) => c.kind === 'HOLE')
  const originalSkipped = new Set(mountingPostLayout(p).skipped)
  for (const hole of holes) {
    const edge = hole.w / 2 + Math.max(b.edgeClearance, 0.4)
    if (probe([hole.x, hole.y]) >= edge && !originalSkipped.has(hole.ref)) continue
    if (p.mechanical?.nodes?.[hole.ref]?.locked) throw Error(hole.ref + ' 已锁定，无法随板调整')
    const margin = hole.w / 2 + Math.min(1.2, e.wall) + b.clearance
    const options = []
    for (const [x, y] of [
      [hole.x, hole.y],
      [b.width / 2, b.depth / 2],
    ]) {
      for (let step = 1; step <= 100; step++) {
        for (const [u, v] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
          [-1, 1],
          [1, -1],
          [-1, -1],
          [1, 1],
        ]) {
          const a = x + (u * step) / 2,
            c = y + (v * step) / 2
          if (a < edge || a > b.width - edge || c < edge || c > b.depth - edge) continue
          options.push([a, c, Math.hypot(a - hole.x, c - hole.y)])
        }
      }
    }
    options.sort((a, b) => a[2] - b[2])
    const fit = options.find(([x, y]) => {
      if (probe([x, y]) < edge + 0.2) return false
      if (holes.some((h) => h !== hole && Math.hypot(x - h.x, y - h.y) < margin + h.w / 2 + 1.25))
        return false
      if (
        shapes.some(
          ({ box: q, pads }) =>
            Math.hypot(Math.max(q.left - x, 0, x - q.right), Math.max(q.top - y, 0, y - q.bottom)) <
              margin || pads.some(([a, b, r]) => Math.hypot(x - a, y - b) < margin + r),
        )
      )
        return false
      if (segments.some(([a, b, r]) => distance(x, y, a, b) < r + hole.w / 2 + b.clearance + 0.1))
        return false
      const candidate = { ...p, components: components.map((c) => (c === hole ? { ...c, x, y } : c)) }
      return !mountingPostLayout(candidate).skipped.includes(hole.ref)
    })
    if (!fit) throw Error(hole.ref + ' 周围未找到满足板边和走线间距的安装位置，请手动指定')
    ;[hole.x, hole.y] = fit
  }
}
