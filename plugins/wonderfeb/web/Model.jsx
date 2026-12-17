import { tr } from './i18n.mjs'
import { stackProfile } from '../src/stackup.mjs'
import { StackSceneButton } from './StackScene.jsx'
import { indexPickMeshes, castVisible, frameHover, showPickTip } from './fastPick.mjs'
import { PointToggle } from './PointMode.jsx'
import { installOrbitGestures } from './orbitGestures.mjs'
import { registerSpace, hitNormal } from './referenceSpace.mjs'
import { useViewField, useOrbitState } from './viewState.mjs'
import { frameCanvas } from './canvasFrame.mjs'
import { orientations } from './viewPreset.mjs'
import { nodeState } from '../src/parts.mjs'
import { tint } from './outlinePreview.mjs'
import { useVisibility } from './visibility.mjs'
import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  Box,
  Layers,
  ChevronsUpDown,
  Blend,
  Scan,
  Move,
  Minus,
  Plus,
  Download,
  ChevronDown,
} from 'lucide-react'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { SVGRenderer } from 'three/addons/renderers/SVGRenderer.js'
import { makeBoard, modelGLB } from './boardModel.mjs'
import { shellGeometry, shellSTL } from './enclosure.mjs'
import { mountingPostLayout } from '../src/posts.mjs'
import { move } from '../src/operations.mjs'
import { download as saveFile } from './primitives.jsx'
import './model.css'

function dispose(root) {
  const items = new Set()
  root.traverse((obj) => {
    if (obj.geometry) items.add(obj.geometry)
    if (obj.material)
      for (const mat of [obj.material].flat()) {
        items.add(mat)
        if (mat.map) items.add(mat.map)
      }
  })
  for (const item of items) item.dispose()
  root.removeFromParent()
}

// Build both halves and the (normally invisible) guide lines together.
// Toggling a layer below never invokes the solid or triangulation routines.
function makeShell(project) {
  const { board, enclosure: e } = project
  const shell = new T.Group()
  shell.name = 'Enclosure'
  const gap = Math.max(board.depth * 0.72, e.height * 1.7)
  for (const part of ['base', 'lid']) {
    const geometry = shellGeometry(project, part)
    const body = new T.Mesh(geometry, new T.MeshStandardMaterial({ metalness: 0.09, roughness: 0.6 }))
    body.name = part === 'lid' ? 'Lid' : 'Base'
    if (part === 'lid') body.rotation.x = Math.PI
    body.add(
      new T.LineSegments(
        new T.EdgesGeometry(geometry, 18),
        new T.LineBasicMaterial({ color: '#455d70', transparent: true }),
      ),
    )
    shell.add(body)
  }
  const guides = []
  for (const p of mountingPostLayout(project).posts) {
    guides.push(p.x, p.y, -gap - board.thickness, p.x, p.y, 0)
  }
  if (guides.length) {
    const guide = new T.LineSegments(
      new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(guides, 3)),
      new T.LineDashedMaterial({ color: '#31816e', dashSize: 1, gapSize: 0.65 }),
    )
    guide.computeLineDistances()
    shell.add(guide)
  }
  return shell
}
function hidden(project, overrides, id) {
  return overrides?.get(id) ?? nodeState(project, id).hidden
}
function presentShell(shell, project, overrides, show, lid, ghost, explode) {
  const { board, enclosure: e } = project
  const z = -board.thickness - e.standoff - e.wall
  const gap = explode ? Math.max(board.depth * 0.72, e.height * 1.7) : 0
  shell.visible = show
  for (const [index, part] of ['base', 'lid'].entries()) {
    const body = shell.children[index]
    const cap = part === 'lid'
    body.visible = (!cap || lid) && !hidden(project, overrides, part)
    body.userData.displayOffset = cap ? gap : -gap
    body.position.z = (cap ? z + e.height + 2 * e.wall : z) + body.userData.displayOffset
    body.castShadow = body.receiveShadow = !ghost
    const mat = body.material
    const fallback = ghost ? '#a1baca' : cap ? '#e1e8e9' : '#687785'
    mat.color.set(tint(project.mechanical?.nodes?.[part] || {}, fallback))
    if (mat.transparent !== ghost) {
      mat.transparent = ghost
      mat.needsUpdate = true
    }
    mat.opacity = ghost ? (cap ? 0.19 : 0.34) : 1
    mat.depthWrite = !ghost
    body.children[0].material.opacity = ghost ? 0.3 : 0.48
  }
  const guides = shell.children[2]
  if (guides) guides.visible = explode && shell.children[0].visible
}

// Standalone makeBoard() intentionally omits hidden custom parts. Cache
// complete geometry only in this interactive viewer. Keep the original
// visibility and lock metadata in the project used for display and picking.
function geometryProject(project) {
  const m = project.mechanical
  if (!m) return project
  const parts = (m.parts || []).map(({ hidden, locked, ...data }) => data)
  const nodes = Object.fromEntries(
    Object.entries(m.nodes || {})
      .filter(([, v]) => v.material || v.color)
      .map(([id, { hidden, locked, ...display }]) => [id, display]),
  )
  const mechanical = { ...m, parts, nodes }
  return { ...project, mechanical }
}

// Immutable project data can change much less often than view controls. Keep
// geometric invalidation independent from visibility and material controls.
export function createQuickAssembly(simple = false) {
  const design = new T.Group()
  let pcb, shell, previous, boardKey, shellKey, layoutKey
  let framedShell = false,
    framedExplosion = false
  function update(project, show, lid, ghost, explode, overrides) {
    let refit = false
    if (previous !== project) {
      const { board: b, components, traces, enclosure: e } = project
      const geometry = geometryProject(project)
      const substrate = [project.id, b.width, b.depth, b.thickness, b.outline]
      const shellShape = [...substrate, e.followBoard, e.width, e.depth, e.height, e.standoff, e.wall]
      const nextShell = JSON.stringify([...shellShape, components.filter((c) => c.kind === 'HOLE')])
      const nextBoard = JSON.stringify([
        ...substrate,
        project.name,
        geometry.mechanical,
        e,
        components,
        traces,
      ])
      const nextLayout = JSON.stringify([...shellShape, geometry.mechanical?.parts || []])
      if (nextBoard !== boardKey) {
        if (pcb) dispose(pcb)
        pcb = makeBoard(geometry, simple)
        design.add(pcb)
        boardKey = nextBoard
      }
      if (nextShell !== shellKey) {
        if (shell) dispose(shell)
        shell = null
        shellKey = nextShell
        framedShell = false
      }
      refit = nextLayout !== layoutKey
      layoutKey = nextLayout
      previous = project
    }
    for (const item of pcb.children) {
      const id = item.userData.board ? 'board' : item.userData.part?.ref
      if (id) item.visible = !hidden(project, overrides, id)
    }
    if (show && !shell) {
      shell = makeShell(project)
      design.add(shell)
    }
    if (shell) presentShell(shell, project, overrides, show, lid, ghost, explode)
    // Fit on initial display and genuine layout transitions only. A pan or
    // zoom must survive hiding a layer, re-showing it or changing opacity.
    if (show) {
      refit ||= !framedShell || framedExplosion !== explode
      framedShell = true
      framedExplosion = explode
    }
    return { pcb, shell, refit }
  }
  return { design, update }
}

// Box3.setFromObject includes invisible children. Only frame visible meshes,
// so a cached hidden shell never affects explicit fit or orthographic views.
export function visibleBounds(design) {
  const bounds = new T.Box3(),
    scratch = new T.Box3()
  design.updateMatrixWorld(true)
  design.traverseVisible((o) => {
    if (!o.isMesh || o.material?.opacity === 0) return
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
    bounds.union(scratch.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld))
  })
  return bounds
}

function mark(project, selected, issues, assembly) {
  const markers = new T.Group()
  const { width, depth, thickness } = project.board
  const collisions = new Set(
    issues.filter((issue) => issue.domain === 'Assembly').flatMap((issue) => issue.refs),
  )
  for (const c of project.components) {
    if (!collisions.has(c.ref) && c.ref !== selected) continue
    const b = new T.BoxGeometry(c.w + 0.45, c.d + 0.45, c.h + 0.45)
    const color = collisions.has(c.ref) ? '#ec4730' : '#ffad15'
    const box = new T.Mesh(
      b,
      new T.MeshBasicMaterial({ color, opacity: 0.22, transparent: true, depthWrite: false }),
    )
    box.position.set(c.x - width / 2, depth / 2 - c.y, c.h / 2)
    box.rotation.z = (-c.rotation * Math.PI) / 180
    const outline = new T.LineSegments(
      new T.EdgesGeometry(b),
      new T.LineBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false }),
    )
    outline.renderOrder = 99
    box.add(outline)
    box.userData.ref = c.ref
    markers.add(box)
  }
  for (const group of assembly?.children || []) {
    const part = group.userData.part
    if (!part?.custom || (!collisions.has(part.ref) && part.ref !== selected)) continue
    const bounds = new T.Box3().setFromObject(group).expandByScalar(0.18)
    const lines = new T.Box3Helper(bounds, collisions.has(part.ref) ? 0xec4730 : 0xd78c10)
    lines.material.depthTest = false
    lines.renderOrder = 99
    lines.userData.ref = part.ref
    markers.add(lines)
  }
  const trace = project.traces.find((t) => t.id === selected)
  if (trace) {
    const points = trace.points.map(
      ([x, y]) =>
        new T.Vector3(
          x - width / 2,
          depth / 2 - y,
          trace.layer === 'F'
            ? 0.04
            : trace.layer === 'B'
              ? -thickness - 0.04
              : -stackProfile(project.board).find((l) => l.id === trace.layer).center,
        ),
    )
    markers.add(
      new T.Line(
        new T.BufferGeometry().setFromPoints(points),
        new T.LineBasicMaterial({ color: '#ffcf51' }),
      ),
    )
  }
  return markers
}
function showMarks(markers, project, overrides) {
  for (const marker of markers.children)
    marker.visible = !hidden(project, overrides, marker.userData.ref || 'board')
}

// Tiny camera-relative axis triad. It shares the model's Z-up orientation.
function axes(canvas, camera) {
  const ctx = canvas.getContext('2d')
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.clearRect(0, 0, 72, 72)
  const inverse = camera.quaternion.clone().invert()
  const colors = ['#cd4a3e', '#11815c', '#447bca']
  const points = [0, 1, 2].map((i) => ({
    i,
    v: new T.Vector3().setComponent(i, 1).applyQuaternion(inverse),
  }))
  for (const { i, v } of points.sort((a, b) => a.v.z - b.v.z)) {
    const x = 36 + v.x * 25,
      y = 36 - v.y * 25
    if (Math.hypot(v.x, v.y) < 0.08) continue
    ctx.lineWidth = 1.7
    ctx.strokeStyle = ctx.fillStyle = colors[i]
    ctx.beginPath()
    ctx.moveTo(36, 36)
    ctx.lineTo(x, y)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, 7, 0, Math.PI * 2)
    ctx.fill()
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 10px system-ui'
    ctx.fillStyle = 'white'
    ctx.fillText('XYZ'[i], x, y)
  }
}

const views = {
  等轴: [1, -1, 1],
  俯视: [0, -0.00001, 1],
  前视: [0, -1, 0],
  底视: [0, -0.00001, -1],
}

// A soft studio contact shadow, separate from the exported design.
function studioShadow() {
  const surface = document.createElement('canvas')
  surface.width = 768
  surface.height = 512
  const ctx = surface.getContext('2d')
  ctx.filter = 'blur(20px)'
  ctx.fillStyle = '#0b2334'
  ctx.fillRect(72, 64, 624, 384)
  const map = new T.CanvasTexture(surface)
  map.colorSpace = T.SRGBColorSpace
  const plane = new T.Mesh(
    new T.PlaneGeometry(1, 1),
    new T.MeshBasicMaterial({
      transparent: true,
      map,
      opacity: 0.2,
      depthWrite: false,
    }),
  )
  plane.renderOrder = -1
  return plane
}

function mount(container, triad, hover, callbacks) {
  const scene = new T.Scene()
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true })
  const renderer = gl
    ? new T.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true })
    : new SVGRenderer()
  const dom = renderer.domElement
  container.appendChild(dom)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 10000)
  camera.up.set(0, 0, 1)
  camera.position.set(0.72, -1.4, 1.38)
  const controls = new OrbitControls(camera, dom)
  controls.minZoom = 0.02
  controls.maxZoom = 1300
  const gestures = installOrbitGestures(controls, {
    cancel: () => {
      finishDrag(false)
      start = null
      hideTip()
    },
  })
  let environment
  const key = new T.DirectionalLight(0xfff9e9, gl ? 2.35 : 0.72)
  scene.add(key, key.target, new T.AmbientLight(0xe7f4ff, gl ? 0.67 : 0.75))
  const rim = new T.DirectionalLight(0xdfefff, gl ? 1.91 : 0.46)
  rim.position.set(1, 0.32, -0.5)
  scene.add(rim)
  const shadow = gl && studioShadow()
  if (gl) {
    scene.add(shadow)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.bias = -0.00022
    key.shadow.normalBias = 0.025
    key.shadow.radius = 5
    const pmrem = new T.PMREMGenerator(renderer)
    const studio = new RoomEnvironment()
    environment = pmrem.fromScene(studio, 0.04)
    scene.environment = environment.texture
    scene.environmentIntensity = 0.53
    studio.dispose()
    pmrem.dispose()
  } else {
    renderer.setPrecision(2)
  }

  const assembly = createQuickAssembly(!gl)
  const { design } = assembly
  scene.add(design)
  let pcb, shell, highlights, lastProject, lastOverrides
  let w = 0,
    h = 0,
    frame
  const draw = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = null
      renderer.render(scene, camera)
      space.draw()
      axes(triad, camera)
    })
  }
  function fit(view) {
    if (!pcb || !w || !h) return
    const bounds = visibleBounds(design)
    if (bounds.isEmpty()) return
    const center = bounds.getCenter(new T.Vector3())
    const radius = bounds.getSize(new T.Vector3()).length()
    const direction = view ? new T.Vector3(...views[view]) : camera.position.clone().sub(controls.target)
    camera.position.copy(center).add(direction.normalize().multiplyScalar(radius * 2))
    camera.near = radius * 0.01
    camera.far = radius * 6
    controls.target.copy(center)
    camera.lookAt(center)
    const inverse = camera.quaternion.clone().invert()
    let ww = 0,
      hh = 0
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) {
          const corner = new T.Vector3(x, y, z).sub(center).applyQuaternion(inverse)
          ww = Math.max(ww, 2 * Math.abs(corner.x))
          hh = Math.max(hh, 2 * Math.abs(corner.y))
        }
    frameCanvas(camera, controls, container, w, h, { x: ww, y: hh, fill: 0.88, top: 68 })
    controls.update()
    key.position.copy(center).addScaledVector(new T.Vector3(-0.72, -0.46, 1.45), radius)
    key.target.position.copy(center)
    const shadows = key.shadow.camera
    Object.assign(shadows, {
      left: -radius * 0.68,
      right: radius * 0.68,
      top: radius * 0.68,
      bottom: -radius * 0.68,
      near: 0.1,
      far: radius * 4,
    })
    shadows.updateProjectionMatrix()
    draw()
  }
  function resize() {
    const nextW = container.clientWidth,
      nextH = container.clientHeight
    if (!nextW || !nextH) return
    const initial = !w || !h
    if (w === nextW && h === nextH) return
    w = nextW
    h = nextH
    renderer.setSize(w, h)
    Object.assign(camera, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 })
    if (initial) fit()
    else {
      frameCanvas(camera, controls, container, w, h)
      draw()
    }
  }
  controls.addEventListener('change', draw)
  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  resize()

  const ray = new T.Raycaster()
  function aim(e) {
    const rect = dom.getBoundingClientRect()
    ray.setFromCamera(
      {
        x: ((e.clientX - rect.left) * 2) / rect.width - 1,
        y: 1 - ((e.clientY - rect.top) * 2) / rect.height,
      },
      camera,
    )
  }
  let lastHit
  function intersect(e) {
    if (!pcb) return
    if (lastHit?.event === e) return lastHit.hit
    aim(e)
    const objects = shell?.visible ? [pcb, shell] : [pcb]
    const hits = castVisible(ray, objects)
    const hit =
      (e.altKey
        ? hits[0]
        : hits.find((h) => h.object.parent !== shell || !h.object.material.transparent)) ?? hits[0]
    lastHit = { event: e, hit }
    return hit
  }
  const space = registerSpace(
    dom,
    controls,
    (e) => {
      const hit = intersect(e)
      if (!hit) return null
      const group = hit.object.parent
      const ref =
        group.userData.part?.ref ||
        (group === shell ? (hit.object === shell.children[0] ? 'base' : 'lid') : 'board')
      const point = hit.point.toArray()
      point[2] -= hit.object.userData.displayOffset ?? 0
      return {
        kind: group.userData.part ? 'object' : 'surface',
        space: 'model-mm',
        ref,
        point,
        normal: hitNormal(hit),
      }
    },
    (r, p) => {
      if (r.space !== 'model-mm' || !lastProject || hidden(lastProject, lastOverrides, r.ref))
        return false
      if (r.ref === 'base' || r.ref === 'lid') {
        const obj = shell?.children[r.ref === 'base' ? 0 : 1]
        if (!shell?.visible || !obj?.visible) return false
        p.z += obj.userData.displayOffset
      }
      return true
    },
  )
  function pick(e) {
    const hit = intersect(e)
    return hit?.object.parent.userData.part ? hit.object.parent : null
  }
  function tooltip(e, text) {
    const rect = dom.getBoundingClientRect()
    showPickTip(hover, text, e.clientX - rect.left, e.clientY - rect.top, w, h)
  }
  const tipFrame = frameHover((e) => {
    const part = pick(e)?.userData.part
    if (part) tooltip(e, [part.ref, part.value, part.h + ' mm'].join('  ·  '))
    else hover.hidden = true
    dom.style.cursor = part ? (callbacks.current.moving ? 'move' : 'pointer') : 'grab'
  })
  function hideTip() {
    tipFrame.cancel()
    hover.hidden = true
  }
  // During a move only the package is previewed. On release the same operation
  // used by the 2D editor moves the pads and their attached trace endpoints.
  const plane = new T.Plane(new T.Vector3(0, 0, 1), 0)
  let start, drag
  function finishDrag(commit) {
    if (!drag) return
    const { id, group, origin, x, y } = drag
    const part = group.userData.part
    drag = start = null
    hideTip()
    controls.enabled = true
    if (dom.hasPointerCapture(id)) dom.releasePointerCapture(id)
    group.position.copy(origin)
    draw()
    if (!commit) return
    if (x !== part.x || y !== part.y)
      callbacks.current.onChange(move(lastProject, part.ref, x, y), tr('移动 ') + part.ref)
    callbacks.current.onSelect(part.ref)
  }
  function cancelDrag(e) {
    if (e.key === 'Escape' && drag) {
      e.stopPropagation()
      finishDrag(false)
    }
  }
  window.addEventListener('keydown', cancelDrag, true)
  dom.addEventListener(
    'pointerdown',
    (e) => {
      if (gestures.consumed(e) || drag) return
      hideTip()
      start = [e.clientX, e.clientY]
      if (e.button !== 0 || !callbacks.current.moving || !pcb) return
      const group = pick(e)
      if (!group) return
      e.stopImmediatePropagation()
      const hit = group.userData.part
      if (hit.custom || nodeState(lastProject, hit.ref).locked) {
        callbacks.current.onSelect(hit.ref)
        callbacks.current.onMessage(hit.custom ? tr('请在零件属性中编辑位置或约束') : tr('该元件已锁定'))
        return
      }
      if (Math.abs(ray.ray.direction.z) < 0.08) {
        callbacks.current.onMessage(tr('请切换到俯视或等轴视图再移动元件'))
        return
      }
      const { x, y } = group.userData.part
      const anchor = ray.ray.intersectPlane(plane, new T.Vector3())
      drag = { id: e.pointerId, group, origin: group.position.clone(), anchor, x, y }
      dom.setPointerCapture(e.pointerId)
      controls.enabled = false
    },
    true,
  )
  dom.onpointerup = (e) => {
    if (gestures.consumed(e)) return
    if (drag) {
      if (e.pointerId === drag.id) finishDrag(true)
      return
    }
    if (start && e.button === 0 && Math.hypot(start[0] - e.clientX, start[1] - e.clientY) < 4)
      callbacks.current.onSelect(pick(e)?.userData.part.ref || null)
    start = null
  }
  dom.onpointercancel = dom.onlostpointercapture = () => finishDrag(false)
  dom.onpointerleave = () => {
    hideTip()
  }
  dom.onpointermove = (e) => {
    if (drag && e.pointerId === drag.id) {
      if (Math.hypot(start[0] - e.clientX, start[1] - e.clientY) < 3) return
      aim(e)
      const delta = ray.ray.intersectPlane(plane, new T.Vector3()).sub(drag.anchor)
      const part = drag.group.userData.part
      drag.x = Math.round(10 * (part.x + delta.x)) / 10
      drag.y = Math.round(10 * (part.y - delta.y)) / 10
      drag.group.position.set(drag.origin.x + drag.x - part.x, drag.origin.y - drag.y + part.y, 0)
      tooltip(e, part.ref + '  ·  ' + drag.x + ', ' + drag.y + ' mm')
      draw()
      return
    }
    if (e.buttons || !pcb || e.pointerType === 'touch') return
    tipFrame.move(e)
  }
  return {
    orbit: { camera, controls, element: container, draw },
    simple: !gl,
    omissions: () =>
      (pcb?.userData?.omitted || []).filter((id) => !hidden(lastProject, lastOverrides, id)),
    fit,
    exportGLB: () => modelGLB(design),
    zoom(factor) {
      camera.zoom = T.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom)
      camera.updateProjectionMatrix()
      draw()
    },
    update(project, visible, lid, ghost, explode, overrides) {
      const { board, enclosure } = project
      const next = assembly.update(project, visible, lid, ghost, explode, overrides)
      if (drag && (pcb !== next.pcb || !drag.group.visible)) finishDrag(false)
      lastProject = project
      lastOverrides = overrides
      if (pcb !== next.pcb) indexPickMeshes(next.pcb)
      if (next.shell && shell !== next.shell) indexPickMeshes(next.shell)
      pcb = next.pcb
      shell = next.shell
      if (highlights) showMarks(highlights, project, overrides)
      if (shadow) {
        const baseVisible = visible && shell.children[0].visible
        const { width, depth } = baseVisible ? enclosure : board
        const inset = baseVisible ? 2 * enclosure.wall : 0
        shadow.visible = baseVisible || !hidden(project, overrides, 'board')
        const size = Math.min(width, depth)
        shadow.scale.set(((width + inset) * 768) / 624, ((depth + inset) * 512) / 384, 1)
        shadow.position.set(
          size * 0.014,
          -size * 0.015,
          (baseVisible ? shell.children[0].position.z : -board.thickness) - size * 0.024,
        )
        shadow.material.opacity = visible && ghost ? 0.095 : 0.21
      }
      if (next.refit) fit()
      hideTip()
      draw()
    },
    highlight(project, selected, issues) {
      if (highlights) dispose(highlights)
      highlights = mark(project, selected, issues, pcb)
      showMarks(highlights, project, lastOverrides)
      scene.add(highlights)
      draw()
    },
    destroy() {
      window.removeEventListener('keydown', cancelDrag, true)
      resizeObserver.disconnect()
      cancelAnimationFrame(frame)
      hideTip()
      space.dispose()
      gestures.dispose()
      controls.dispose()
      dispose(scene)
      environment?.dispose()
      key.shadow.dispose()
      renderer.dispose?.()
      dom.remove()
    },
  }
}

export default function Model({
  viewState,
  tab,
  project,
  cad,
  selected,
  onSelect,
  onChange,
  onMessage,
  issues = [],
  mode = 'model',
  showModelShortcut = true,
  go,
}) {
  const container = useRef(),
    triad = useRef(),
    hover = useRef(),
    current = useRef(),
    callbacks = useRef()
  const overrides = useVisibility(cad?.visibility)
  const [omissions, setOmissions] = useState([])
  const [moving, setMoving] = useViewField(viewState, 'model', 'moving', false)
  callbacks.current = { moving, onSelect, onChange, onMessage }
  const assembly = mode === 'assembly'
  const [show, setShow] = useViewField(viewState, 'model', 'show', tab?.preset?.shell ?? assembly)
  const [ghost, setGhost] = useViewField(viewState, 'model', 'ghost', tab?.preset?.transparent ?? true)
  const [lid, setLid] = useViewField(viewState, 'model', 'lid', true)
  const [explode, setExplode] = useViewField(
    viewState,
    'model',
    'explode',
    tab?.preset?.exploded ?? false,
  )
  const [simple, setSimple] = useState(false)
  const [menu, setMenu] = useState(false)
  const [exporting, setExporting] = useState(false)
  const enabled = project.enclosure.enabled
  const visible = show && enabled
  useLayoutEffect(() => {
    current.current = mount(container.current, triad.current, hover.current, callbacks)
    setSimple(current.current.simple)
    return () => current.current.destroy()
  }, [])
  const previousMode = useRef(tab?.view)
  useLayoutEffect(() => {
    const next = tab?.view ?? mode
    if (next !== 'model' && next !== 'assembly') return
    if (previousMode.current && previousMode.current !== next) {
      setShow(tab?.preset?.shell ?? assembly)
      setMoving(false)
      setMenu(false)
    }
    previousMode.current = next
  }, [tab?.view, mode, project.id])
  useLayoutEffect(() => {
    current.current.update(project, visible, lid, ghost, explode, overrides)
    const omitted = current.current.omissions()
    setOmissions((old) =>
      old.length === omitted.length && old.every((n, i) => n === omitted[i]) ? old : omitted,
    )
  }, [project, visible, lid, ghost, explode, overrides])
  useLayoutEffect(() => {
    current.current.highlight(project, selected, issues)
  }, [project, selected, issues])

  const positioned = useRef(false)
  useLayoutEffect(() => {
    if (!tab?.preset || positioned.current || tab.preset.view !== mode) return
    positioned.current = true
    if (tab.preset.camera) current.current.fit(orientations[tab.preset.camera])
    if (tab.preset.zoom) current.current.zoom(tab.preset.zoom)
  }, [tab?.preset, mode])
  const navigate = useOrbitState(
    viewState,
    'model',
    current,
    visible ? (explode ? 'explode' : 'shell') : 'board',
  )
  function toggleShell() {
    if (!enabled) onChange({ ...project, enclosure: { ...project.enclosure, enabled: true } })
    setShow(!visible)
  }
  async function download(part) {
    try {
      if (part === 'glb') {
        setExporting(true)
        saveFile(project.name + '.glb', await current.current.exportGLB())
      } else saveFile(project.name + '-' + part + '.stl', shellSTL(project, part))
      setMenu(false)
    } catch (error) {
      onMessage(error.message)
    } finally {
      setExporting(false)
    }
  }
  const skipped = mountingPostLayout(project).skipped
  return (
    <div
      className="bl-model"
      onPointerDown={(e) => {
        if (!e.target.closest('.model-export')) setMenu(false)
      }}
    >
      <div ref={container} className="model-canvas" aria-label={tr('PCB 三维视图')} />
      <PointToggle />
      <div className="model-toolbar model-options">
        {project.board.stackup && <StackSceneButton project={project} />}
        {showModelShortcut && (
          <button className="btn" onClick={() => go('cad')} title={tr('SolidCraft 零件树')}>
            <Box size={15} />
            {tr('3D 建模')}
          </button>
        )}
        <button
          className={'btn ' + (moving ? 'active' : '')}
          aria-pressed={moving}
          onClick={() => setMoving(!moving)}
          title={tr('在板面上拖放元件，步长 0.1 mm')}
        >
          <Move size={15} />
          {tr('移动')}
        </button>
        <i />
        <button
          className={'btn ' + (visible ? 'active' : '')}
          aria-pressed={visible}
          onClick={toggleShell}
          title={enabled ? tr('显示或隐藏外壳') : tr('启用并显示项目外壳')}
        >
          <Box size={15} />
          {enabled ? tr('外壳') : tr('启用外壳')}
        </button>
        {visible && (
          <>
            <button
              className={'btn ' + (lid ? 'active' : '')}
              aria-pressed={lid}
              onClick={() => setLid(!lid)}
            >
              <Layers size={15} />
              {tr('上盖')}
            </button>
            <button
              className={'btn ' + (ghost ? 'active' : '')}
              aria-pressed={ghost}
              onClick={() => setGhost(!ghost)}
            >
              <Blend size={15} />
              {tr('透明')}
            </button>
            <button
              className={'btn ' + (explode ? 'active' : '')}
              aria-pressed={explode}
              onClick={() => setExplode(!explode)}
            >
              <ChevronsUpDown size={15} />
              {tr('爆炸图')}
            </button>
          </>
        )}
      </div>
      <div className="model-export">
        <button className="btn" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Download size={15} />
          {tr('3D 导出')}
          <ChevronDown size={12} />
        </button>
        {menu && (
          <div className="model-downloads">
            <button className="btn" disabled={exporting} onClick={() => download('glb')}>
              {exporting ? tr('正在生成…') : tr('当前模型 · GLB')}
            </button>
            {enabled && (
              <>
                <button className="btn" onClick={() => download('base')}>
                  {tr('底壳 · STL')}
                </button>
                <button className="btn" onClick={() => download('lid')}>
                  {tr('上盖 · STL')}
                </button>
                <p>
                  {tr('STL 单位为 mm，外套盖单侧留隙 0.25 mm。未开接口孔，支柱导孔直径为安装孔的 80%。')}
                </p>
                {skipped.length > 0 && (
                  <p className="model-warning">
                    {tr('空间不足，已略过支柱 ')}
                    {skipped.join('、')}。
                  </p>
                )}
              </>
            )}
            {issues.some((i) => i.domain === 'Assembly') && (
              <p className="model-warning">{tr('存在装配问题，请核对后再加工。')}</p>
            )}
          </div>
        )}
      </div>
      {(omissions.length > 0 || (visible && project.enclosure.cutouts?.length > 0)) && (
        <div
          style={{
            position: 'absolute',
            left: 14,
            top: 64,
            maxWidth: 'calc(100% - 28px)',
            background: '#fffbebed',
            color: '#835114',
            padding: '7px 10px',
            borderRadius: 6,
            fontSize: 11,
            pointerEvents: 'none',
          }}
        >
          {omissions.length > 0
            ? tr('快速预览省略 ') +
              omissions.slice(0, 4).join('、') +
              (omissions.length > 4 ? tr(' 等零件') : '') +
              '。'
            : ''}
          {visible && project.enclosure.cutouts?.length > 0 ? tr('快速预览不显示接口开孔。') : ''}
          {tr('请用实体引擎核对。')}
        </div>
      )}
      <div ref={hover} className="model-hover" hidden />
      <canvas ref={triad} className="model-triad" width="144" height="144" aria-hidden="true" />
      <div className="model-toolbar model-views">
        {Object.keys(views).map((v) => (
          <button className="btn" key={v} onClick={() => navigate('fit', v)}>
            {tr(v)}
          </button>
        ))}
        <i />
        <button
          className="btn icon"
          title={tr('缩小')}
          aria-label={tr('缩小')}
          onClick={() => navigate('zoom', 0.8)}
        >
          <Minus size={15} />
        </button>
        <button
          className="btn icon"
          title={tr('适应窗口')}
          aria-label={tr('适应窗口')}
          onClick={() => navigate('fit')}
        >
          <Scan size={15} />
        </button>
        <button
          className="btn icon"
          title={tr('放大')}
          aria-label={tr('放大')}
          onClick={() => navigate('zoom', 1.25)}
        >
          <Plus size={15} />
        </button>
      </div>
      <div className="model-hints">
        {moving
          ? tr('拖动元件 · 步长 0.1 mm · Esc 取消')
          : simple
            ? tr('简化显示 · WebGL 不可用')
            : tr('拖动旋转 · 双指平移或缩放')}
      </div>
    </div>
  )
}
