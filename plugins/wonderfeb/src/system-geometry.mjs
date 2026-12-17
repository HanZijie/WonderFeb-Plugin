import { Box3, Matrix3, Matrix4, Vector3 } from 'three'
import { OBB } from 'three/addons/math/OBB.js'
import { mountingPostLayout } from './posts.mjs'
import { bounds } from './geometry.mjs'
import { sizeOf } from './parts-sketch.mjs'

// Bounds are in each occurrence's rigid local frame. Keep the PCB, packages,
// enclosure walls, posts and cap separate so the cavity remains empty.
export function shellSource(boards, definition) {
  const driver = boards.get(definition.boardIds?.[0])
  const { enclosure } = definition
  return driver
    ? { board: driver.board, components: driver.components, enclosure }
    : { components: [], enclosure: { ...enclosure, followBoard: false, standoff: 0 } }
}

function shellBoxes(definition, boards, box, limits) {
  const source = shellSource(boards, definition)
  const { width: w, depth: d, height: h, wall: t, standoff, cutouts, followBoard } = source.enclosure
  const skirt = Math.min(h, t * 2)
  // Cap inner skirt offset is wall thickness + 0.25 mm in enclosure.mjs.
  const offset = t + 0.25
  box('底面', 0, 0, -t / 2, w + 2 * t, d + 2 * t, t)
  box('上盖', 0, 0, h + t / 2, w + 2 * (offset + t), d + 2 * (offset + t), t)
  for (const sign of [-1, 1]) {
    for (const delta of [0, offset]) {
      const height = delta ? skirt : h
      const label = delta ? '上盖边沿' : '侧壁'
      const z = h - height / 2
      box(label, sign * (w / 2 + delta + t / 2), 0, z, t, d + 2 * (delta + t), height)
      box(label, 0, sign * (d / 2 + delta + t / 2), z, w + 2 * delta, t, height)
    }
  }
  if (cutouts?.length) limits.add('快速预览和初筛均按未开孔的外壳计算，接口附近需复核。')
  if (!source.board) return
  const notch = source.board.outline
  if (followBoard && notch?.notchWidth && notch?.notchDepth) {
    const { notchWidth: nw, notchDepth: nd } = notch
    box('避让区', (w - nw) / 2, (d - nd) / 2, h / 2, nw, nd, h)
  }
  const { posts, skipped } = mountingPostLayout(source)
  for (const post of posts)
    box('支柱 ' + post.ref, post.x, post.y, standoff / 2, post.radius * 2, post.radius * 2, standoff)
  if (skipped.length) limits.add(definition.name + ' 的支柱无法布置 ' + skipped.join('、'))
}

function sketchBounds(sketch, dx = 0, dy = 0, z = 0) {
  const b = new Box3()
  if (sketch.kind === 'polygon') {
    for (const [x, y] of sketch.points) b.expandByPoint(new Vector3(x + dx, -y + dy, z))
  } else {
    const { width, depth } = sizeOf(sketch)
    b.expandByPoint(new Vector3(dx - width / 2, dy - depth / 2, z))
    b.expandByPoint(new Vector3(dx + width / 2, dy + depth / 2, z))
  }
  return b
}

// Feature modifiers which can extend beyond the starting sketch need a fresh
// bound or explicit coverage warning, never an implicit successful result.
export function partBounds(part) {
  // OCCT supplies the full shape's local extrema, including all added
  // features and the original STEP/IGES placement, in millimetres.
  if (part?.nativeBounds) {
    const { min, max } = part.nativeBounds
    if (![min, max].every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) return
    const bounds = new Box3(new Vector3(...min), new Vector3(...max))
    return bounds.isEmpty() ? undefined : bounds
  }
  const [first, ...steps] = part?.features || []
  if (!first || !part.sketch) return
  const s = part.sketch
  const b = sketchBounds(s)
  if (first.kind === 'extrude') b.max.z = first.height
  else if (first.kind === 'loft')
    b.union(sketchBounds(first.sketch, first.x, -(first.y ?? 0), first.height))
  else if (first.kind === 'revolve') {
    if (!['rect', 'polygon'].includes(s.kind)) return
    const radius =
      s.kind === 'rect'
        ? (first.diameter ?? s.width * 2) / 2
        : Math.max(Math.abs(b.min.x), Math.abs(b.max.x))
    b.min.set(-radius, -radius, s.kind === 'rect' ? 0 : -b.max.y)
    b.max.set(
      radius,
      radius,
      s.kind === 'rect' ? (first.height ?? s.depth) : Math.max(...s.points.map((p) => p[1])),
    )
  } else if (first.kind === 'sweep') {
    const radius = Math.hypot(
      Math.max(Math.abs(b.min.x), Math.abs(b.max.x)),
      Math.max(Math.abs(b.min.y), Math.abs(b.max.y)),
    )
    b.setFromPoints(first.path.map(([x, y, z]) => new Vector3(x, -y, z))).expandByScalar(radius)
  } else return
  for (const step of steps) {
    if (step.kind === 'array')
      b.union(b.clone().translate(new Vector3(step.dx, -step.dy, step.dz).multiplyScalar(step.count - 1)))
    if (step.kind === 'mirror') {
      const n = Math.max(Math.abs(b.min[step.axis]), Math.abs(b.max[step.axis]))
      b.min[step.axis] = -n
      b.max[step.axis] = n
    }
  }
  return b
}

function bodies(item, docs, issue, limits) {
  const def = docs.get(item.definitionId)
  const bodies = []
  const bounds3 = new Box3()
  const matrix = new Matrix4().fromArray(item.matrix)
  const basis = new Matrix3().setFromMatrix4(matrix)
  let incomplete = false
  function box(label, x, y, z, w, d, h) {
    if (!(Math.min(w, d, h) > 0)) return
    const center = new Vector3(x, y, z)
    const size = new Vector3(w, d, h)
    const aabb = new Box3().setFromCenterAndSize(center, size).applyMatrix4(matrix)
    bounds3.union(aabb)
    // A seating face touching another face is not a penetration. Remove only
    // numerical noise at contact, including after nested rotations.
    const solid = new OBB(center.applyMatrix4(matrix), size.multiplyScalar(0.5).addScalar(-1e-7), basis)
    bodies.push({ label, aabb, solid })
  }
  if (item.kind === 'board') {
    const { width, depth, thickness } = def.board
    box('PCB', 0, 0, -thickness / 2, width, depth, thickness)
    for (const c of def.components) {
      if (['VIA', 'HOLE'].includes(c.kind) || !c.h) continue
      const b = bounds(c)
      box(c.ref, c.x - width / 2, depth / 2 - c.y, c.h / 2, b.right - b.left, b.bottom - b.top, c.h)
    }
  } else if (item.kind === 'enclosure') shellBoxes(def, docs, box, limits)
  else {
    const part = def.resolved
    const local = partBounds(part)
    const native = def.part?.native
    if (local && !local.isEmpty()) {
      const size = local.getSize(new Vector3())
      if (!native || Math.min(...size.toArray()) > 2e-7)
        box(native ? '导入件' : '零件', ...local.getCenter(new Vector3()).toArray(), ...size.toArray())
    }
    if (native) {
      limits.add('导入件按原生几何的整体包围盒初筛，未扣除曲面凹陷、孔洞或多实体之间的空隙。')
      const { valid, solids, volume, mixed } = native.stats
      incomplete = !bodies.length || !valid || !solids || !(volume > 0) || !!mixed
      if (incomplete)
        issue(
          'warning',
          'GEOMETRY_INCOMPLETE',
          item.path +
            (mixed
              ? ' 含未封闭的曲面，无法完整检查实体干涉。'
              : ' 缺少可复核的封闭实体，曲面不能给出实体干涉结论。'),
          [item.path],
        )
    } else if (
      !bodies.length ||
      part?.features?.some((f) => ['boolean', 'draft', 'solidcraft', 'thread'].includes(f.kind))
    )
      issue('warning', 'GEOMETRY_INCOMPLETE', item.path + ' 包含未能完整计算的几何特征，需实体复核。', [
        item.path,
      ])
  }
  return { item, bodies, bounds3, incomplete }
}

export function checkGeometry(items, docs, issue, limits) {
  const all = items.map((item) => bodies(item, docs, issue, limits))
  if (all.length < 2) limits.add('有效实例不足两个，无法比对实例间干涉。')
  else limits.add('按旋转包围盒初筛实例间干涉，未精算孔、倒角、引脚和加工公差。结果需用实体模型复核。')
  let comparisons = 0
  let overlaps = 0
  for (let i = 0; i < all.length; i++) {
    const a = all[i]
    outer: for (let j = i + 1; j < all.length; j++) {
      const b = all[j]
      if (!a.bounds3.intersectsBox(b.bounds3)) continue
      for (const left of a.bodies)
        for (const right of b.bodies) {
          if (++comparisons > 1500000) {
            issue(
              'warning',
              'SCREENING_LIMIT',
              '装配规模超出快速检查预算，部分实例未比对。请按子装配复核。',
              [],
            )
            return { overlaps, complete: false }
          }
          if (!left.aabb.intersectsBox(right.aabb) || !left.solid.intersectsOBB(right.solid)) continue
          overlaps++
          issue(
            'warning',
            'POSSIBLE_INTERFERENCE',
            a.item.path +
              '（' +
              left.label +
              '）与 ' +
              b.item.path +
              '（' +
              right.label +
              '）包围盒重叠。',
            [a.item.path, b.item.path],
          )
          continue outer
        }
    }
  }
  return { overlaps, complete: all.length >= 2 && all.every((a) => a.bodies.length > 0 && !a.incomplete) }
}
