import { viaDepth, spanOf } from '../src/stackup.mjs'
import { filledZones } from '../src/pours.mjs'
import { applyPresentation } from './outlinePreview.mjs'
import { outlinePoints, outlineProbe, capsulePoints, isShaped } from '../src/outline.mjs'
import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { padAt, bounds } from '../src/geometry.mjs'

// The board surface is a printed texture in real board coordinates. The board
// body, cut-outs, pads and component packages are separate physical geometry.
function printLayer(project, layer) {
  const {
    board: { width, depth },
    components,
    traces,
    name,
  } = project
  const canvas = document.createElement('canvas')
  const scale = Math.min(48, 2048 / Math.max(width, depth))
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(depth * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(canvas.width / width, canvas.height / depth)
  const mask = ctx.createLinearGradient(0, 0, width, depth)
  mask.addColorStop(0, '#075447')
  mask.addColorStop(0.45, '#014237')
  mask.addColorStop(1, '#003a31')
  ctx.fillStyle = mask
  ctx.fillRect(0, 0, width, depth)
  ctx.lineJoin = ctx.lineCap = 'round'
  for (const z of filledZones(project))
    if (z.layer === layer) {
      ctx.beginPath()
      for (const ring of z.rings) {
        ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
        ctx.closePath()
      }
      ctx.fillStyle = '#208369'
      ctx.fill('evenodd')
    }
  for (const trace of traces) {
    if (trace.layer !== layer) continue
    ctx.beginPath()
    trace.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.strokeStyle = '#02291f'
    ctx.lineWidth = trace.width + 0.11
    ctx.stroke()
    ctx.strokeStyle = '#218968'
    ctx.lineWidth = trace.width
    ctx.stroke()
  }
  if (layer === 'F') {
    ctx.save()
    ctx.shadowColor = '#00180ed0'
    ctx.shadowBlur = 0.65 * scale
    ctx.shadowOffsetX = 0.2 * scale
    ctx.shadowOffsetY = -0.12 * scale
    ctx.fillStyle = '#00180ec0'
    for (const c of components) {
      if (c.h < 0.2) continue
      const b = bounds(c)
      ctx.fillRect(b.left, b.top, b.right - b.left, b.bottom - b.top)
    }
    ctx.restore()
  }
  ctx.lineWidth = 0.095
  ctx.strokeStyle = ctx.fillStyle = '#c9e3d3'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const blocked = components.map((c) => bounds(c))
  const free = (x, y, w, h) =>
    x - w / 2 > 0.2 &&
    y - h / 2 > 0.2 &&
    x + w / 2 < width - 0.2 &&
    y + h / 2 < depth - 0.2 &&
    !blocked.some(
      (b) =>
        b.left - 0.35 < x + w / 2 &&
        b.right + 0.35 > x - w / 2 &&
        b.top - 0.35 < y + h / 2 &&
        b.bottom + 0.35 > y - h / 2,
    )
  function label(text, x, y, w, h) {
    if (!free(x, y, w, h)) return false
    ctx.font = '500 ' + h + 'px ui-monospace, Menlo, sans-serif'
    ctx.fillText(text, x, y, w)
    blocked.push({ left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 })
    return true
  }
  if (layer === 'F') {
    for (const c of components) {
      if (c.kind === 'VIA') continue
      if (c.kind === 'HOLE') {
        ctx.beginPath()
        ctx.arc(c.x, c.y, c.w / 2 + 0.5, 0, Math.PI * 2)
        ctx.stroke()
        continue
      }
      const { top, bottom, left, right } = bounds(c)
      const w = Math.max(2.3, Math.min(8, c.ref.length * 0.78))
      const horizontal = () =>
        label(c.ref, c.x, top - 1.65, w, 1.2) || label(c.ref, c.x, bottom + 1.65, w, 1.2)
      const vertical = () =>
        label(c.ref, right + 1 + w / 2, c.y, w, 1.2) || label(c.ref, left - 1 - w / 2, c.y, w, 1.2)
      if (bottom - top > right - left && c.kind !== 'HEADER') vertical() || horizontal()
      else horizontal() || vertical()
      if (c.kind === 'HEADER' && c.pads.length === 1) continue
      ctx.save()
      ctx.translate(c.x, c.y)
      ctx.rotate((c.rotation * Math.PI) / 180)
      ctx.strokeRect(-c.w / 2 - 0.35, -c.d / 2 - 0.35, c.w + 0.7, c.d + 0.7)
      if (['IC', 'HEADER', 'LED', 'D'].includes(c.kind) && c.pads.length) {
        const p = c.pads[0]
        ctx.beginPath()
        ctx.arc(p.x - p.diameter / 2 - 0.65, p.y, 0.23, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }
    label(name, width / 2, depth - 3.15, Math.min(24, width * 0.48), 1.7)
    label('WONDERFEB   /   2L', width / 2, depth - 1.28, Math.min(16, width * 0.4), 0.93)
  } else {
    ctx.save()
    ctx.translate(0, depth)
    ctx.scale(1, -1)
    ctx.font = 'bold 1.3px Menlo, sans-serif'
    ctx.fillText('WONDERFEB   •   B.Cu', width / 2, depth - 2, Math.min(19, width * 0.6))
    ctx.restore()
  }
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

function boardShape({ board, components }) {
  const { width, depth } = board
  const w = width / 2,
    d = depth / 2
  const shape = new T.Shape()
  const loop = (points) => points.map(([x, y]) => new T.Vector2(x - w, d - y))
  shape.setFromPoints(loop(outlinePoints(board)))
  shape.closePath()
  const probe = isShaped(board) ? outlineProbe(board) : null
  for (const slot of board.outline?.slots || []) {
    const path = new T.Path(loop(capsulePoints(slot)).reverse())
    path.closePath()
    shape.holes.push(path)
  }
  const drills = []
  function drill(px, py, r) {
    const x = px - w,
      y = d - py
    // ExtrudeGeometry requires contained, disjoint holes. Illegal locations
    // remain in project data and are reported independently by the DRC.
    if (
      (probe && probe([px, py]) <= r + 0.01) ||
      Math.abs(x) + r >= w ||
      Math.abs(y) + r >= d ||
      drills.some((p) => (x - p.x) ** 2 + (y - p.y) ** 2 <= (p.r + r) ** 2)
    )
      return
    const hole = new T.Path()
    hole.absarc(x, y, r, 0, Math.PI * 2, true)
    shape.holes.push(hole)
    drills.push({ x, y, r })
  }
  for (const c of components) {
    if (c.kind === 'HOLE') drill(c.x, c.y, c.w / 2)
    for (const pad of c.pads)
      if (pad.drill && spanOf(c).type === 'through') drill(...padAt(c, pad), pad.drill / 2)
  }
  return shape
}

function packagePrint(text, w, d) {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = Math.max(32, Math.min(128, Math.round((256 * d) / w)))
  const ctx = canvas.getContext('2d')
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = 'bold ' + Math.round(canvas.height * 0.76) + 'px Menlo, monospace'
  ctx.fillStyle = '#ebeee5'
  ctx.fillText(text, 128, canvas.height / 2, 240)
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  return new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false })
}

export function makeBoard(project, simple = false) {
  const {
    board: { width, depth, thickness },
    components,
  } = project
  const board = new T.Group()
  board.name = 'PCB'
  const cache = new Map()
  const shared = (key, create) => {
    if (!cache.has(key)) cache.set(key, create())
    return cache.get(key)
  }
  function coating(color, metalness = 0.05, roughness = 0.46) {
    return shared(
      [color, metalness, roughness].join('/'),
      () => new T.MeshStandardMaterial({ color, metalness, roughness }),
    )
  }
  const silver = coating('#d1d9dc', 0.82, 0.32),
    black = coating('#23272a'),
    gold = coating('#ffc358', 0.82, 0.31)
  const white = coating('#eeeada'),
    slate = coating('#3d474e')
  function add(parent, geometry, material, x, y, z) {
    const mesh = new T.Mesh(geometry, material)
    mesh.castShadow = mesh.receiveShadow = true
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  const outline = boardShape(project)
  const base = new T.ExtrudeGeometry(outline, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 12,
  })
  // Extrusion creates non-indexed caps, separated by their opposite normals.
  const caps = base.groups[0],
    uv = base.attributes.uv,
    pos = base.attributes.position
  for (let i = 0; i < caps.count; i++) uv.setXY(i, pos.getX(i) / width + 0.5, pos.getY(i) / depth + 0.5)
  const side = base.groups[1]
  base.clearGroups()
  base.addGroup(0, caps.count / 2, 0)
  base.addGroup(caps.count / 2, caps.count / 2, 1)
  base.addGroup(side.start, side.count, 2)
  const face = (layer) =>
    simple
      ? coating('#075649')
      : new T.MeshStandardMaterial({ map: printLayer(project, layer), roughness: 0.52, metalness: 0.53 })
  const pcb = add(board, base, [face('B'), face('F'), coating('#977649', 0.09, 0.6)], 0, 0, -thickness)
  pcb.userData.board = true
  const rim = new T.LineSegments(
    new T.EdgesGeometry(base, 22),
    new T.LineBasicMaterial({ color: '#efdda8', transparent: true, opacity: 0.57 }),
  )
  pcb.add(rim)

  const packageCount = components.length
  for (const c of components) {
    const group = new T.Group()
    group.position.set(c.x - width / 2, depth / 2 - c.y, 0)
    group.rotation.z = (-c.rotation * Math.PI) / 180
    group.userData.part = c
    board.add(group)
    const { w, d, h, kind, pads } = c
    function box(x, y, z, bw, bd, bh, mat, r = 0.08) {
      const geometry = shared(['box', bw, bd, bh, r].join('/'), () =>
        simple || r === 0 || packageCount > 150
          ? new T.BoxGeometry(bw, bd, bh)
          : new RoundedBoxGeometry(bw, bd, bh, 1, r),
      )
      return add(group, geometry, mat, x, y, z)
    }
    function cylinder(x, y, z, r, dh, mat) {
      const geometry = shared(['cyl', r, dh].join('/'), () =>
        new T.CylinderGeometry(r, r, dh, simple ? 12 : 36).rotateX(Math.PI / 2),
      )
      return add(group, geometry, mat, x, y, z)
    }
    function marking(text, w, d, z) {
      if (!text || simple) return
      const glyph = add(group, new T.PlaneGeometry(w, d), packagePrint(text, w, d), 0, 0, z + 0.008)
      glyph.castShadow = false
    }
    if (kind === 'HOLE') {
      const ring = add(group, new T.RingGeometry(w / 2, w / 2 + 0.28, 48), white, 0, 0, 0.008)
      ring.castShadow = false
      // Make the opening itself pickable without filling it in the preview.
      const target = add(
        group,
        new T.CircleGeometry(w / 2, 36),
        new T.MeshBasicMaterial({ side: T.DoubleSide, transparent: true, opacity: 0, depthWrite: false }),
        0,
        0,
        0,
      )
      target.castShadow = false
      continue
    }
    for (const pad of pads) {
      const { x, y, diameter, drill = 0 } = pad
      const padGeo = shared(['pad', drill, diameter].join('/'), () =>
        drill ? new T.RingGeometry(drill / 2, diameter / 2, 32) : new T.CircleGeometry(diameter / 2, 32),
      )
      const { top, bottom, height } = c.via
        ? viaDepth(project.board, c)
        : { top: 0, bottom: thickness, height: thickness }
      if (!top) add(group, padGeo, gold, x, -y, 0.019).castShadow = false
      if (c.via && c.via.type !== 'through' && (c.via.from === 'F' || c.via.to === 'B')) {
        const cap = add(
          group,
          shared('bore/' + drill, () => new T.CircleGeometry(drill / 2, 24)),
          black,
          x,
          -y,
          top === 0 ? 0.018 : -thickness - 0.018,
        )
        if (top) cap.rotation.x = Math.PI
      }
      if (drill) {
        const back = add(group, padGeo, gold, x, -y, -bottom - 0.019)
        back.visible = spanOf(c).to === 'B'
        back.rotation.x = Math.PI
        back.castShadow = false
        if (kind === 'VIA') {
          const barrel = shared('barrel/' + drill + '/' + height, () =>
            new T.CylinderGeometry(drill * 0.499, drill * 0.499, height, 24, 1, true).rotateX(
              Math.PI / 2,
            ),
          )
          const plating = shared(
            'plating',
            () =>
              new T.MeshStandardMaterial({
                color: '#ba8c44',
                metalness: 0.65,
                roughness: 0.48,
                side: T.DoubleSide,
              }),
          )
          add(group, barrel, plating, x, -y, -(top + bottom) / 2)
        }
      }
    }
    if (h <= 0 || kind === 'VIA') continue
    if (kind === 'HEADER') {
      if (h < 0.3) continue // exposed test point
      const foot = Math.min(2.3, h * 0.4)
      box(0, 0, foot / 2, w, d, foot, black, 0.19)
      for (const p of pads) {
        const size = Math.min(0.64, (p.drill || p.diameter) * 0.7)
        box(p.x, -p.y, h / 2, size, size, h, gold, 0.045)
        if (p.drill) box(p.x, -p.y, -thickness / 2, size, size, thickness, gold, 0.035)
      }
    } else if (kind === 'IC' || kind === 'SW') {
      for (const p of pads) {
        const dx = Math.max(0, Math.abs(p.x) - w / 2),
          dy = Math.max(0, Math.abs(p.y) - d / 2)
        const sw = Math.min(0.4, p.diameter * 0.6)
        const x = p.x - Math.sign(p.x) * dx,
          y = -p.y + Math.sign(p.y) * dy
        box((x + p.x) / 2, (y - p.y) / 2, h * 0.065, sw + dx, sw + dy, h * 0.13, silver, 0.025)
        box(x, y, h * 0.24, sw, sw, h * 0.46, silver, 0.04)
      }
      if (kind === 'IC') {
        box(0, 0, h * 0.56, w, d, h * 0.88, black, 0.26)
        cylinder(-w * 0.36, d * 0.35, h, 0.16, 0.01, slate)
        marking(c.value, w * 0.75, d * 0.22, h)
      } else {
        box(0, 0, h * 0.32, w, d, h * 0.64, slate, 0.16)
        box(0, 0, h * 0.66, w * 0.98, d * 0.98, h * 0.12, silver, 0.18)
        for (const x of [-0.38, 0.38])
          for (const y of [-0.38, 0.38])
            cylinder(x * w, y * d, h * 0.735, Math.min(w, d) * 0.055, h * 0.09, black)
        cylinder(0, 0, h * 0.86, Math.min(w, d) * 0.28, h * 0.28, black)
      }
    } else if (['R', 'C', 'LED', 'L', 'D'].includes(kind)) {
      const material =
        kind === 'C' ? coating('#bd7842') : kind === 'LED' ? white : kind === 'L' ? slate : black
      const bodyHeight = kind === 'LED' ? h * 0.6 : h
      box(0, 0, bodyHeight * 0.54, w * 0.82, d * 0.98, bodyHeight * 0.92, material, 0.12)
      for (const s of [-1, 1]) box(s * w * 0.413, 0, bodyHeight / 2, w * 0.174, d, bodyHeight, silver)
      if (kind === 'R' || kind === 'L') marking(c.value, w * 0.62, d * 0.64, h)
      if (kind === 'D') box(w * 0.24, 0, h * 0.99, w * 0.08, d * 0.86, h * 0.04, white)
      if (kind === 'LED') {
        const tint = /red|红/i.test(c.value)
          ? '#f45237'
          : /blue|蓝/i.test(c.value)
            ? '#5294ff'
            : '#acea43'
        box(0, 0, h * 0.78, w * 0.57, d * 0.85, h * 0.44, coating(tint, 0.04, 0.17), 0.16)
        box(w * 0.23, 0, h * 0.997, w * 0.06, d * 0.68, h * 0.012, black)
      }
    } else if (kind === 'USB') {
      box(0, 0, h * 0.5, w, d, h, silver, 0.42)
      box(-w * 0.493, 0, h * 0.5, w * 0.02, d * 0.9, h * 0.75, black, 0.3)
      box(-w * 0.497, 0, h * 0.5, w * 0.02, d * 0.72, h * 0.22, slate, 0.14)
      for (const s of [-1, 1])
        box(-w * 0.17, s * d * 0.22, h * 0.995, w * 0.2, d * 0.14, h * 0.012, black, 0.14)
    } else if (kind === 'DISPLAY') {
      box(0, 0, h * 0.4, w, d, h * 0.29, coating('#164878'), 0.2)
      box(0, -d * 0.073, h * 0.76, w * 0.965, d * 0.79, h * 0.44, black, 0.3)
      box(0, -d * 0.073, h * 0.98, w * 0.9, d * 0.7, h * 0.04, coating('#0b2033', 0.52, 0.14), 0.22)
      for (const p of pads) box(p.x, -p.y, h * 0.31, 0.63, 0.63, h * 0.62, gold)
    } else {
      box(0, 0, h / 2, w, d, h, slate, 0.15)
      marking(c.value, w * 0.81, d * 0.26, h)
    }
  }
  applyPresentation(project, board)
  return board
}

// Use a detached hierarchy so changing coordinates for glTF does not rotate
// the live viewport. Leave out picking aids, construction lines and net data.
export async function modelGLB(design) {
  const root = design.clone()
  root.scale.setScalar(0.001)
  root.rotation.x = -Math.PI / 2
  root.traverse((node) => {
    if (node.userData.part) node.name = node.userData.part.ref
    if (node.userData.board) node.name = 'Substrate'
    node.userData = {}
    if (node.isLine || node.material?.opacity === 0) node.visible = false
  })
  const data = await new GLTFExporter().parseAsync(root, { binary: true })
  return new Blob([data], { type: 'model/gltf-binary' })
}
