import C from 'clipper-lib'
import { outlinePoints, capsulePoints } from './outline.mjs'
import { padAt } from './geometry.mjs'
import { landsOn, makeRules } from './stackup.mjs'
// Integer geometry at one nm per tick. Keep each disconnected filled region
// separate, including holes, so an island never acts as a logical short.
const scale = 1e6
const ip = ([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) })
const mm = ({ X, Y }) => [X / scale, Y / scale]
const ring = (points) => {
  const path = points.map(ip)
  return C.Clipper.Orientation(path) ? path : path.reverse()
}
const exec = (paths, clips, mode, tree = false) => {
  const c = new C.Clipper()
  c.StrictlySimple = true
  c.AddPaths(paths, C.PolyType.ptSubject, true)
  if (clips.length) c.AddPaths(clips, C.PolyType.ptClip, true)
  const result = tree ? new C.PolyTree() : []
  c.Execute(mode, result, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero)
  return result
}
const offset = (paths, amount, open = false) => {
  if (!paths.length || !amount) return paths
  const off = new C.ClipperOffset(2, 500)
  off.AddPaths(paths, C.JoinType.jtRound, open ? C.EndType.etOpenRound : C.EndType.etClosedPolygon)
  const out = []
  off.Execute(out, Math.round(amount * scale))
  return out
}
function disk([x, y], r) {
  const n = Math.max(24, Math.ceil(Math.PI / Math.acos(r / (r + 0.001))))
  const radius = (r + 0.000002) / Math.cos(Math.PI / n)
  return ring(
    Array.from({ length: n }, (_, i) => [
      x + radius * Math.cos((i * 2 * Math.PI) / n),
      y + radius * Math.sin((i * 2 * Math.PI) / n),
    ]),
  )
}
export function zoneHasPoint(region, p) {
  const point = ip(p)
  return (
    C.Clipper.PointInPolygon(point, region.path) !== 0 &&
    !region.holes.some((h) => C.Clipper.PointInPolygon(point, h) === 1)
  )
}
const cache = new WeakMap()
export function filledZones(project) {
  const { board: b, components, traces } = project
  if (!b.zones?.length) return []
  const signature = JSON.stringify([b, components, traces])
  const prev = cache.get(project)
  if (prev?.signature === signature) return prev.result
  const result = [],
    rules = makeRules(b)
  const edge = offset([ring(outlinePoints(b))], -b.edgeClearance)
  const slots = (b.outline?.slots || []).map((s) => ring(capsulePoints(s, b.edgeClearance + 0.009)))
  const { ctIntersection, ctDifference, ctUnion } = C.ClipType
  const sorted = [...b.zones].sort((a, c) => c.priority - a.priority || a.id.localeCompare(c.id))
  for (const z of sorted) {
    const margin = (net) => Math.max(0.00001, z.clearance || 0, rules.clearance(z.net, net))
    const blockers = [...slots]
    for (const c of components) {
      if (c.kind === 'HOLE') blockers.push(disk([c.x, c.y], c.w / 2 + margin('')))
      for (const pad of c.pads)
        if (pad.net !== z.net && landsOn(b, c, pad, z.layer))
          blockers.push(disk(padAt(c, pad), pad.diameter / 2 + margin(pad.net)))
    }
    for (const t of traces)
      if (t.layer === z.layer && t.net !== z.net) {
        const size = t.width / 2 + margin(t.net) + 0.001
        blockers.push(...offset([t.points.map(ip)], size, true))
      }
    let area = exec([ring(z.points)], edge, ctIntersection)
    if (blockers.length) area = exec(area, blockers, ctDifference)
    for (const other of result)
      if (other.layer === z.layer && other.net !== z.net)
        area = exec(
          area,
          offset([other.path, ...other.holes], Math.max(margin(other.net), other.clearance ?? 0) + 0.001),
          ctDifference,
        )
    const half = Math.max(b.minWidth, z.minThickness ?? 0) / 2
    area = exec(area, offset(offset(area, -half), half), ctIntersection)
    const tree = exec(area, [], ctUnion, true)
    for (let poly = tree.GetFirst(); poly; poly = poly.GetNext()) {
      if (poly.IsHole()) continue
      const path = poly.Contour(),
        holes = poly.Childs().map((h) => h.Contour())
      result.push({
        id: z.id,
        net: z.net,
        layer: z.layer,
        clearance: z.clearance,
        path,
        holes,
        rings: [path, ...holes].map((r) => r.map(mm)),
        area:
          (Math.abs(C.Clipper.Area(path)) - holes.reduce((s, h) => s + Math.abs(C.Clipper.Area(h)), 0)) /
          (scale * scale),
      })
    }
  }
  cache.set(project, { signature, result })
  return result
}
