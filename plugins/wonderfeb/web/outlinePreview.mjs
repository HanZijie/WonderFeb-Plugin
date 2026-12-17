import * as T from 'three'
import { nodeState, resolveParts } from '../src/parts.mjs'
import { sketchSegments, flattenSegments } from '../src/outline.mjs'

// Non-kernel viewport. Hide unknown feature chains instead of leaving an
// obsolete solid on screen. Exact BRep operations run in the CAD adapters.
const colors = {
  Aluminum: '#a0abb8',
  Brass: '#cea247',
  ABS: '#92a8c0',
  PA: '#99b4be',
  Silicone: '#a694b7',
  Steel: '#8092a5',
  FR4: '#126151',
}
export function tint(node, fallback) {
  const shade = node.color || node.material
  return /^#[0-9a-f]{6}$/i.test(shade) ? shade : Object.hasOwn(colors, shade) ? colors[shade] : fallback
}

const loop = (s, x = 0, y = 0) =>
  flattenSegments(sketchSegments(s)).map(([u, v]) => new T.Vector2(x + u, -y - v))
const circle = (d) => ({ kind: 'circle', diameter: d })
const arc = (p, f) => {
  if ((p.sketch.kind === 'rect' && !p.sketch.radius) || p.sketch.kind === 'polygon') {
    const s = p.sketch
    const rad = (f.diameter ?? s.width * 2) / 2,
      h = f.height ?? s.depth
    const values =
      s.kind === 'rect'
        ? [
            [0, 0],
            [rad, 0],
            [rad, h],
            [0, h],
            [0, 0],
          ]
        : [...s.points, s.points[0]]
    if (values.some((v) => v[0] < 0) || f.angle !== 360) return null
    return new T.LatheGeometry(
      values.map(([x, y]) => new T.Vector2(x, y)),
      64,
    ).rotateX(Math.PI / 2)
  }
  return null
}
export function geometry(part) {
  const [first, ...steps] = part.features,
    s = part.sketch
  const modifiers = steps.filter((f) => !['array', 'mirror'].includes(f.kind))
  if (first.kind === 'revolve' && !modifiers.length) {
    const lathe = arc(part, first)
    return lathe ? [lathe] : null
  }
  if (first.kind !== 'extrude') return null
  const height = first.height
  let outline = s
  const cuts = []
  for (const f of modifiers) {
    if (f.kind === 'hole' || f.kind === 'cut') {
      cuts.push({
        x: f.x,
        y: f.y,
        shape: f.kind === 'cut' ? f.sketch : circle(f.diameter),
        z: Math.max(0, height - (f.height ?? height)),
      })
    } else if (
      f.kind === 'fillet' &&
      s.kind === 'rect' &&
      !s.radius &&
      f.radius <= Math.min(s.width, s.depth) / 2
    ) {
      outline = { ...s, radius: f.radius }
    } else if (
      f.kind === 'shell' &&
      s.kind === 'rect' &&
      !s.radius &&
      !cuts.length &&
      f.thickness < Math.min(s.width / 2, s.depth / 2, height)
    ) {
      cuts.push({
        x: 0,
        y: 0,
        shape: { kind: 'rect', width: s.width - 2 * f.thickness, depth: s.depth - 2 * f.thickness },
        z: f.thickness,
      })
    } else return null
  }
  const result = []
  if (
    cuts.length &&
    outline.kind === 'rect' &&
    !outline.radius &&
    cuts.every((c) => c.shape.kind === 'rect' && !c.shape.radius)
  ) {
    // The built-in heat sink and cable channel have open-sided slots. Split
    // that orthogonal profile into cells to avoid invalid touching polygon holes.
    const lines = (k, dim) => {
      const half = outline[dim] / 2,
        points = [-half, half]
      for (const cut of cuts)
        for (const sign of [-1, 1]) {
          const v = cut[k] + (sign * cut.shape[dim]) / 2
          if (Math.abs(v) < half - 1e-6) points.push(v)
        }
      return [...new Set(points)].sort((a, b) => a - b)
    }
    const xx = lines('x', 'width'),
      yy = lines('y', 'depth')
    if (xx.length * yy.length > 500) return null
    for (let i = 1; i < xx.length; i++)
      for (let j = 1; j < yy.length; j++) {
        const x = (xx[i] + xx[i - 1]) / 2,
          y = (yy[j] + yy[j - 1]) / 2
        let h = height
        for (const c of cuts)
          if (Math.abs(x - c.x) < c.shape.width / 2 && Math.abs(y - c.y) < c.shape.depth / 2)
            h = Math.min(h, c.z)
        if (h > 0)
          result.push(new T.BoxGeometry(xx[i] - xx[i - 1], yy[j] - yy[j - 1], h).translate(x, -y, h / 2))
      }
  } else {
    const boundary = loop(outline)
    const polygons = cuts.map((c) => ({ z: c.z, path: loop(c.shape, c.x, c.y) }))
    // Inner rings must remain strictly inside their outer ring and separate.
    const contains = (p, points) => {
      let inside = false
      for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
        const u = points[a],
          v = points[b]
        if (u.y > p.y !== v.y > p.y && p.x < ((v.x - u.x) * (p.y - u.y)) / (v.y - u.y) + u.x)
          inside = !inside
      }
      return inside
    }
    if (
      polygons.length > 24 ||
      polygons.some((poly, i) =>
        poly.path.some(
          (pt) =>
            !contains(pt, boundary) || polygons.some((other, k) => i !== k && contains(pt, other.path)),
        ),
      )
    )
      return null
    const zz = [...new Set([0, height, ...polygons.map((c) => c.z)])].sort((a, b) => a - b)
    for (let i = 1; i < zz.length; i++) {
      const shape = new T.Shape(boundary)
      shape.holes = polygons.filter((c) => c.z <= zz[i - 1]).map((c) => new T.Path([...c.path].reverse()))
      result.push(
        new T.ExtrudeGeometry(shape, { bevelEnabled: false, depth: zz[i] - zz[i - 1] }).translate(
          0,
          0,
          zz[i - 1],
        ),
      )
    }
  }
  return result.length ? result : null
}
export function addQuickParts(group, project) {
  const parts = resolveParts(project),
    issues = []
  const hiddenTools = new Set(
    parts.flatMap((p) => p.features.filter((f) => f.kind === 'boolean').map((f) => f.target)),
  )
  for (const part of parts) {
    if (part.hidden || hiddenTools.has(part.id)) continue
    const pattern = part.features.find((f) => ['mirror', 'array'].includes(f.kind))
    if (pattern && part.features.at(-1) !== pattern) {
      issues.push(part.id)
      continue
    }
    let partsGeo
    try {
      partsGeo = geometry(part)
    } catch {
      /* Warning below for unrenderable chains. */
    }
    const count = pattern?.count ?? (pattern ? 2 : 1)
    if (!partsGeo || partsGeo.length * count > 1024) {
      partsGeo?.forEach((g) => g.dispose())
      issues.push(part.id)
      continue
    }
    const m = new T.MeshStandardMaterial({
      color: tint(part, '#91a6ba'),
      roughness: 0.52,
      metalness: ['Steel', 'Brass', 'Aluminum'].includes(part.material) ? 0.5 : 0.04,
      side: T.DoubleSide,
    })
    for (let i = 0; i < count; i++) {
      const item = new T.Group()
      item.name = part.id
      item.userData.part = {
        ref: part.id,
        value: part.name,
        h: part.height ?? 0,
        x: part.x,
        y: part.y,
        custom: true,
      }
      item.position.set(part.x - project.board.width / 2, project.board.depth / 2 - part.y, part.z)
      item.rotation.z = (-part.rotation * Math.PI) / 180
      if (i && pattern.kind === 'array')
        item.position.add(new T.Vector3(i * pattern.dx, -i * pattern.dy, i * pattern.dz))
      if (i && pattern.kind === 'mirror')
        item.applyMatrix4(
          new T.Matrix4().makeScale(...['x', 'y', 'z'].map((axis) => (pattern.axis === axis ? -1 : 1))),
        )
      for (const geometry of partsGeo) {
        const mesh = new T.Mesh(geometry, m)
        mesh.castShadow = mesh.receiveShadow = true
        item.add(mesh)
      }
      group.add(item)
    }
  }
  group.userData.omitted = issues
}
export function applyPresentation(project, board) {
  const flags = project.mechanical?.nodes
  if (flags) {
    for (const part of board.children) {
      const id = part.userData.board ? 'board' : part.userData.part?.ref
      if (!id || !Object.hasOwn(flags, id)) continue
      const state = nodeState(project, id)
      part.visible = !state.hidden
      if (!state.color && !state.material) continue
      const shade = tint(state, null)
      if (!shade) continue
      part.traverse((node) => {
        if (!node.isMesh) return
        const recolor = (mat) => {
          if (mat.opacity === 0 || (mat.map && !part.userData.board)) return mat
          const clone = mat.clone()
          clone.color.set(shade)
          return clone
        }
        node.material = Array.isArray(node.material) ? node.material.map(recolor) : recolor(node.material)
      })
    }
  }
  if (project.mechanical?.parts?.length) addQuickParts(board, project)
}
