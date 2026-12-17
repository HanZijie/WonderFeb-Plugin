import { tr } from './i18n.mjs'
import { profilePoints } from '../src/outline.mjs'
import { mountingPostLayout } from '../src/posts.mjs'
import { BufferGeometry, Float32BufferAttribute, Mesh, ShapeUtils, Vector2 } from 'three'
import { STLExporter } from 'three/addons/exporters/STLExporter.js'

// Both parts are defined opening upward at z=0 for printing. The assembled
// model turns the cap over, so its skirt never intrudes into the cavity.
export const lidGap = 0.25
const circle = (x, y, r, phase) =>
  Array.from({ length: 48 }, (_, i) => {
    const angle = (2 * Math.PI * i) / 48 + phase
    return new Vector2(x + r * Math.cos(angle), y + r * Math.sin(angle))
  })

function rectangle(w, d, r) {
  const path = []
  for (const [i, [sx, sy]] of [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ].entries()) {
    for (let j = 0; j <= 12; j++) {
      const a = (Math.PI / 2) * (i + j / 12)
      path.push(new Vector2(sx * (w / 2 - r) + r * Math.cos(a), sy * (d / 2 - r) + r * Math.sin(a)))
    }
  }
  return path
}

// Join floor, skirt and posts at shared boundary loops to avoid internal faces
// and overlapping solids in the STL. All input loops are counterclockwise.
export function shellGeometry(project, part) {
  const { width, depth, wall, height, standoff } = project.enclosure
  if (!['base', 'lid'].includes(part) || ![width, depth, wall, height].every((n) => n > 0)) {
    throw new Error(tr('请检查外壳尺寸和壁厚'))
  }
  const isLid = part === 'lid'
  const offset = isLid ? wall + lidGap : 0
  const top = wall + (isLid ? Math.min(height, wall * 2) : height)
  // Inside corners of the base are square to keep the usable cavity equal
  // to the dimensions used by the enclosure fit checker.
  const follow = !!project.enclosure.followBoard
  function profile(delta) {
    const b = project.board
    const pts = profilePoints(b, (width - b.width) / 2 + delta, (depth - b.depth) / 2 + delta).map(
      ([x, y]) => new Vector2(x - b.width / 2, (isLid ? 1 : -1) * (y - b.depth / 2)),
    )
    // Cap is flipped by 180° around X in the assembled view.
    return isLid ? pts : pts.reverse()
  }
  const inner = follow
    ? profile(offset)
    : isLid
      ? rectangle(width + 2 * offset, depth + 2 * offset, offset)
      : [
          [1, 1],
          [-1, 1],
          [-1, -1],
          [1, -1],
        ].map(([x, y]) => new Vector2((x * width) / 2, (y * depth) / 2))
  const outer = follow
    ? profile(wall + offset)
    : rectangle(width + 2 * (wall + offset), depth + 2 * (wall + offset), wall + offset)
  const posts = isLid
    ? []
    : mountingPostLayout(project).posts.map((p, i) => {
        const phase = 0.013 + i * 0.008
        return {
          outer: circle(p.x, p.y, p.radius, phase),
          bore: circle(p.x, p.y, p.boreRadius, phase),
        }
      })
  const vertices = []
  function plane(path, holes, z, down = false) {
    const all = [path, ...holes].flat()
    for (const tri of ShapeUtils.triangulateShape(path, holes)) {
      if (down) tri.reverse()
      for (const i of tri) vertices.push(all[i].x, all[i].y, z)
    }
  }
  function sides(path, z0, z1) {
    for (let i = 0; i < path.length; i++) {
      const a = path[i],
        b = path[(i + 1) % path.length]
      vertices.push(a.x, a.y, z0, b.x, b.y, z0, a.x, a.y, z1, b.x, b.y, z0, b.x, b.y, z1, a.x, a.y, z1)
    }
  }
  plane(
    outer,
    posts.map((p) => p.bore),
    0,
    true,
  )
  sides(outer, 0, top)
  // Triangulate the rim along corresponding corners rather than using a
  // hole bridge, since the tangents and inner corners are collinear.
  const corner = (i) => inner[Math.floor((i * inner.length) / outer.length)]
  if (follow) plane(outer, [inner], top)
  else
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length
      const ring = [outer[i], outer[j], corner(i)]
      if (corner(i) !== corner(j)) ring.push(outer[j], corner(j), corner(i))
      for (const v of ring) vertices.push(v.x, v.y, top)
    }
  sides(inner, top, wall)
  plane(
    inner,
    posts.map((p) => p.outer),
    wall,
  )
  for (const p of posts) {
    sides(p.outer, wall, wall + standoff)
    plane(p.outer, [p.bore], wall + standoff)
    sides(p.bore, wall + standoff, 0)
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
  geometry.computeVertexNormals()
  return geometry
}

export function shellSTL(project, part) {
  const mesh = new Mesh(shellGeometry(project, part))
  try {
    const data = new STLExporter().parse(mesh, { binary: true })
    return new Blob([data], { type: 'model/stl' })
  } finally {
    mesh.geometry.dispose()
    mesh.material.dispose()
  }
}
