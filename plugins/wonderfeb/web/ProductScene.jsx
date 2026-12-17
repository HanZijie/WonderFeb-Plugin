import { tr } from './i18n.mjs'
import { indexPickMeshes, castVisible } from './fastPick.mjs'
import { PointToggle } from './PointMode.jsx'
import { installOrbitGestures } from './orbitGestures.mjs'
import { registerSpace, hitNormal } from './referenceSpace.mjs'
import { useViewField, useOrbitState } from './viewState.mjs'
import { frameCanvas } from './canvasFrame.mjs'
import React, { useLayoutEffect, useRef, useState } from 'react'
import { EyeOff, Eye, Focus, Box, Cable, Minus, Plus, Scan, ScanSearch } from 'lucide-react'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { SVGRenderer } from 'three/addons/renderers/SVGRenderer.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { makeBoard } from './boardModel.mjs'
import { shellGeometry } from './enclosure.mjs'
import { geometry, tint } from './outlinePreview.mjs'
import { partBounds, shellSource } from '../src/system-geometry.mjs'
import { dragFrame } from './scenePose.mjs'
import { checkSystem } from '../src/system.mjs'
import { editProduct } from '../src/product.mjs'
import { api } from './Workspace.jsx'
import { fetchNativeMesh, nativeGeometry } from './nativeMesh.mjs'
import './product-scene.css'

function release(root) {
  const resources = new Set()
  root.traverse((node) => {
    if (node.geometry) resources.add(node.geometry)
    if (node.material)
      for (const mat of [node.material].flat()) {
        resources.add(mat)
        if (mat.map) resources.add(mat.map)
      }
  })
  for (const resource of resources) resource.dispose()
  root.removeFromParent()
}

function body(group, shape, color, opacity = 1) {
  const mesh = new T.Mesh(
    shape,
    new T.MeshStandardMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      depthWrite: opacity === 1,
      roughness: 0.54,
      metalness: 0.12,
      side: T.DoubleSide,
    }),
  )
  group.add(mesh)
  // EdgesGeometry performs a CPU-side adjacency search. Dense imported
  // surfaces already carry their silhouette and a triangle-to-face map.
  if (shape.index?.count > 180000) return mesh
  const edges = new T.LineSegments(
    new T.EdgesGeometry(shape, 28),
    new T.LineBasicMaterial({
      color: 0x435b69,
      transparent: true,
      opacity: opacity < 1 ? 0.42 : 0.6,
    }),
  )
  edges.raycast = () => {}
  mesh.add(edges)
  return mesh
}

// A detailed PCB can contain thousands of pad and package meshes. In a
// repeated, dense assembly, retain the outline and component volumes but batch
// packages into a single mesh per definition to keep orbit and selection usable.
function compactBoard(def) {
  const { width, depth } = def.board
  const group = makeBoard({ ...def, components: [] }, true)
  const packages = []
  for (const c of def.components) {
    if (!c.h || c.kind === 'HOLE' || c.kind === 'VIA' || def.mechanical?.nodes?.[c.ref]?.hidden) continue
    packages.push(
      new T.BoxGeometry(c.w, c.d, c.h)
        .rotateZ((-c.rotation * Math.PI) / 180)
        .translate(c.x - width / 2, depth / 2 - c.y, c.h / 2),
    )
  }
  if (packages.length) {
    group.add(new T.Mesh(mergeGeometries(packages), new T.MeshStandardMaterial({ color: '#394750' })))
    for (const g of packages) g.dispose()
  }
  return group
}

function mechanicalPart(def) {
  const group = new T.Group()
  const part = def.resolved
  const patterns = part?.features.filter((f) => f.kind === 'array' || f.kind === 'mirror') ?? []
  const pattern = patterns[0]
  const simplePattern = !pattern || (patterns.length === 1 && pattern === part.features.at(-1))
  let shapes
  if (part && simplePattern) {
    try {
      shapes = geometry(part)
    } catch {
      /* Show an explicit bounds-only preview. */
    }
  }
  if (shapes) {
    for (const shape of shapes) body(group, shape, tint(part, '#a0b4c8'))
    if (pattern) {
      const original = group.clone()
      for (let i = 1; i < (pattern.count ?? 2); i++) {
        const copy = original.clone()
        if (pattern.kind === 'array') copy.position.set(i * pattern.dx, -i * pattern.dy, i * pattern.dz)
        else copy.scale[pattern.axis] = -1
        group.add(copy)
      }
    }
  } else {
    const bounds = partBounds(part)
    if (bounds) {
      const size = bounds.getSize(new T.Vector3())
      body(group, new T.BoxGeometry(size.x, size.y, size.z), '#dda75f', 0.32).position.copy(
        bounds.getCenter(new T.Vector3()),
      )
    }
    group.userData.omitted = true
  }
  return group
}

function shell(def, docs) {
  const group = new T.Group()
  const source = shellSource(docs, def)
  const { wall, height } = source.enclosure
  for (const side of ['base', 'lid']) {
    const color = tint(def.mechanical?.nodes?.[side] ?? {}, '#91b2be')
    const mesh = body(group, shellGeometry(source, side), color, side === 'base' ? 0.23 : 0.1)
    if (side === 'lid') mesh.rotation.x = Math.PI
    mesh.position.z = side === 'base' ? -wall : height + wall
  }
  return group
}

function selectedBy(target, path, template) {
  return target && (target === '@' + template.id || path === target || path.startsWith(target + '/'))
}

function mount(parent, selection) {
  const scene = new T.Scene()
  const model = new T.Group()
  scene.add(model)
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true })
  const renderer = context
    ? new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true })
    : new SVGRenderer()
  renderer.setPixelRatio?.(Math.min(2, window.devicePixelRatio))
  renderer.setPrecision?.(2)
  const dom = renderer.domElement
  parent.appendChild(dom)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 10000)
  camera.up.set(0, 0, 1)
  camera.position.set(0.69, -1.5, 1.9)
  const controls = new OrbitControls(camera, dom)
  controls.minZoom = 0.00001
  controls.maxZoom = 10000
  const gestures = installOrbitGestures(controls, {
    cancel: () => {
      if (drag) reset()
      start = null
    },
  })
  const key = new T.DirectionalLight(0xfff8e6, context ? 2.24 : 0.68)
  key.position.set(-0.7, -0.5, 1.6)
  const rim = new T.DirectionalLight(0xdfefff, context ? 1.56 : 0.43)
  rim.position.set(0.83, 0.51, -0.37)
  scene.add(key, rim, new T.HemisphereLight(0xf4f8ff, 0xd0e4f8, context ? 1.66 : 0.82))
  let frame,
    w,
    h,
    active,
    lines,
    first = true
  const templates = new Map()
  const copies = new Map()
  function draw() {
    if (frame || !w || !h) return
    frame = requestAnimationFrame(() => {
      frame = null
      renderer.render(scene, camera)
      space.draw()
    })
  }
  controls.addEventListener('change', draw)
  function focus(view, target) {
    if (!w || !h || !copies.size) return
    const bounds = new T.Box3()
    for (const [path, item] of copies) {
      if (target && !selectedBy(target, path, item.template)) continue
      bounds.union(item.template.bounds.clone().applyMatrix4(item.object.matrix))
    }
    if (bounds.isEmpty()) return
    camera.userData.fitted = true
    const center = bounds.getCenter(new T.Vector3())
    const radius = Math.max(0.1, bounds.getSize(new T.Vector3()).length())
    const direction = view ? new T.Vector3(...view) : camera.position.clone().sub(controls.target)
    camera.position.copy(center).addScaledVector(direction.normalize(), radius * 2)
    controls.target.copy(center)
    camera.near = radius * 0.001
    camera.far = radius * 6
    camera.lookAt(center)
    const inverse = camera.quaternion.clone().invert()
    let spanX = 0,
      spanY = 0
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) {
          const v = new T.Vector3(x, y, z).sub(center).applyQuaternion(inverse)
          spanX = Math.max(spanX, 2 * Math.abs(v.x))
          spanY = Math.max(spanY, 2 * Math.abs(v.y))
        }
    frameCanvas(camera, controls, parent, w, h, { x: spanX, y: spanY, fill: 0.87, top: 58 })
    controls.update()
    draw()
  }
  function resize() {
    const initial = !camera.userData.fitted
    const width = parent.clientWidth,
      height = parent.clientHeight
    if (!width || !height || (width === w && height === h)) return
    w = width
    h = height
    renderer.setSize(w, h)
    Object.assign(camera, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 })
    camera.updateProjectionMatrix()
    if (initial) focus()
    else {
      frameCanvas(camera, controls, parent, w, h)
      draw()
    }
  }
  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(parent)
  resize()

  let start,
    drag,
    pending = false,
    activeReport,
    modelData,
    explosion = 0
  const ray = new T.Raycaster()
  function aim(e) {
    const r = dom.getBoundingClientRect()
    ray.setFromCamera(
      { x: (2 * (e.clientX - r.left)) / r.width - 1, y: 1 - (2 * (e.clientY - r.top)) / r.height },
      camera,
    )
  }
  function intersect(e) {
    aim(e)
    let ghost
    for (const hit of castVisible(ray, [model])) {
      let el = hit.object
      if (!el.isMesh || el.material?.opacity === 0) continue
      while (el?.visible && !el.userData.path) el = el.parent
      if (!el?.visible || !el.userData.path) continue
      const match = { hit, path: el.userData.path }
      if (el.userData.kind === 'enclosure') ghost ??= match
      else return match
    }
    return ghost
  }
  const space = registerSpace(
    dom,
    controls,
    (e) => {
      const result = intersect(e)
      if (!result) return null
      const { hit, path } = result
      const copy = copies.get(path)
      if (!copy) return null
      const local = copy.object.worldToLocal(hit.point.clone())
      const point = local.clone().applyMatrix4(copy.base)
      const { geometryId, faceIds } = copy.template
      return {
        kind: 'surface',
        space: 'assembly-mm',
        ref: copy.template.id,
        instancePath: path,
        point: point.toArray(),
        normal: hitNormal(hit),
        ...(geometryId && {
          geometryId,
          faceIndex: faceIds[hit.faceIndex],
          localPoint: local.toArray(),
          localNormal: hit.face.normal.toArray(),
          nativeMatrix: copy.base.toArray(),
        }),
      }
    },
    (r, p) => {
      const copy = copies.get(r.instancePath)
      if (
        !copy?.object.visible ||
        (r.geometryId && (!copy.template.faceIds || r.geometryId !== copy.template.geometryId))
      )
        return false
      p.applyMatrix4(copy.base.clone().invert())
      copy.object.localToWorld(p)
      return true
    },
  )
  function pick(e) {
    return intersect(e)?.path ?? ''
  }
  function pose(copy, matrix) {
    matrix.decompose(copy.object.position, copy.object.quaternion, copy.object.scale)
    copy.object.updateMatrix()
  }
  function reset() {
    const id = drag?.id
    drag = start = null
    controls.enabled = true
    if (id != null && dom.hasPointerCapture(id)) dom.releasePointerCapture(id)
    if (selection.current.hint?.current) selection.current.hint.current.hidden = true
    for (const copy of copies.values()) pose(copy, copy.shown)
    refreshLines()
    draw()
  }
  const escape = (e) => {
    if (e.key === 'Escape' && drag) {
      e.stopPropagation()
      reset()
    }
  }
  window.addEventListener('keydown', escape, true)
  dom.addEventListener(
    'pointerdown',
    (e) => {
      if (gestures.consumed(e) || drag || !e.isPrimary || e.button !== 0) return
      const path = pick(e)
      start = { path, x: e.clientX, y: e.clientY }
      const ctx = selection.current
      if (
        !path ||
        !ctx.onMove ||
        ctx.locked ||
        e.altKey ||
        e.shiftKey ||
        explosion ||
        pending ||
        !ctx.active
      )
        return
      const frame = dragFrame(modelData, active, path, copies.get(path).base)
      if (!frame || frame.instance.locked) return
      const plane = new T.Plane().setFromNormalAndCoplanarPoint(
        camera.getWorldDirection(new T.Vector3()),
        copies.get(path).object.position,
      )
      const point = ray.ray.intersectPlane(plane, new T.Vector3())
      if (!point) return
      e.stopImmediatePropagation()
      controls.enabled = false
      drag = { id: e.pointerId, frame, plane, point, rotate: ctx.tool === 'rotate', path }
      dom.setPointerCapture(e.pointerId)
    },
    true,
  )
  dom.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return
    const dx = e.clientX - start.x,
      dy = e.clientY - start.y
    if (!drag.patch && Math.hypot(dx, dy) < 4) return
    const { frame, plane, point, rotate } = drag
    aim(e)
    const hit = ray.ray.intersectPlane(plane, new T.Vector3())
    if (!hit) return
    drag.patch = rotate
      ? { rz: +((frame.instance.rz + dx / 2) % 360).toFixed(2) }
      : frame.translation(hit.sub(point))
    const transform = frame.change(drag.patch)
    for (const [key, copy] of copies)
      if (frame.affected(key)) pose(copy, copy.base.clone().premultiply(transform))
    const tip = selection.current.hint.current
    if (tip) {
      tip.hidden = false
      tip.textContent =
        Object.entries(drag.patch)
          .map(([k, n]) => k.toUpperCase() + ' ' + n.toFixed(2))
          .join('   ') +
        (rotate ? '°' : ' mm') +
        tr('  ·  Esc 取消')
    }
    refreshLines()
    draw()
  }
  dom.onpointerup = async (e) => {
    if (gestures.consumed(e) || !start || (drag && drag.id !== e.pointerId)) return
    const { path, patch } = drag ?? start
    const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 4
    const ctx = selection.current
    if (!drag && moved) {
      start = null
      return
    }
    const previous = modelData
    start = drag = null
    controls.enabled = true
    if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId)
    if (ctx.hint.current) ctx.hint.current.hidden = true
    if (!moved && path && dom.closest('.wfDocument')?.dataset.view === 'cad') space.select(e)
    ctx.onSelect?.(path)
    if (!patch) return
    pending = true
    try {
      await ctx.onMove(path, patch)
    } catch (error) {
      ctx.onError?.(error.message)
    } finally {
      pending = false
      if (activeReport && previous === modelData) reset()
    }
  }
  dom.onpointercancel = dom.onlostpointercapture = () => {
    if (drag) reset()
  }
  dom.ondblclick = (e) => {
    const path = pick(e)
    if (path) selection.current.onOpen?.(copies.get(path).template.id)
  }

  function refreshLines() {
    if (!lines) return
    const pos = lines.geometry.attributes.position
    let n = 0
    for (const connection of activeReport?.connections ?? []) {
      const a = copies.get(connection.from.path),
        b = copies.get(connection.to.path)
      if (!a?.object.visible || !b?.object.visible) continue
      for (const pin of [connection.from, connection.to]) {
        const copy = copies.get(pin.path)
        const p = new T.Vector3(...pin.position)
          .applyMatrix4(copy.inverse)
          .applyMatrix4(copy.object.matrix)
        pos.setXYZ(n++, p.x, p.y, p.z)
      }
    }
    lines.geometry.setDrawRange(0, n)
    pos.needsUpdate = true
    const distance = lines.geometry.attributes.lineDistance
    for (let i = 0; i < n; i += 2) {
      distance.setX(i, 0)
      distance.setX(
        i + 1,
        new T.Vector3()
          .fromBufferAttribute(pos, i)
          .distanceTo(new T.Vector3().fromBufferAttribute(pos, i + 1)),
      )
    }
    distance.needsUpdate = true
  }
  function select(path) {
    for (const [ref, copy] of copies) {
      const { object, template } = copy
      const chosen = !!selectedBy(path, ref, template) && (!template.geometryId || !!template.faceIds)
      if (chosen && !copy.marker && !template.bounds.isEmpty()) {
        const marker = new T.Box3Helper(template.bounds.clone().expandByScalar(0.2), 0xcc7307)
        marker.material.depthTest = false
        marker.material.transparent = true
        marker.material.opacity = 0.9
        marker.renderOrder = 20
        object.add(marker)
        copy.marker = marker
      }
      if (copy.marker) copy.marker.visible = chosen
    }
    draw()
  }
  // Clones share geometry, materials and textures with the definition.
  // Only the selection helper is owned by this occurrence.
  function detach(copy) {
    if (copy.marker) release(copy.marker)
    copy.object.removeFromParent()
  }
  function reportNative() {
    let loading = 0
    const errors = []
    for (const template of templates.values()) {
      if (template.loading) loading++
      if (template.error) errors.push(template.error)
    }
    selection.current.nativeStatus({ loading, error: errors.slice(0, 3).join(' · ') })
  }
  // Reserve the actual OCCT bounds at initial fit. The async mesh goes into
  // the existing occurrence groups, so changing the camera, hiding a copy,
  // or moving an instance during a request cannot undo the user's action.
  async function loadNative(key, template) {
    if (template.loading || template.faceIds) return
    template.loading = true
    template.error = null
    const { id, revision } = modelData
    const doc = modelData.parts.find((part) => part.id === template.id)
    try {
      const data = await fetchNativeMesh({ id, revision }, doc, api, { warm: false })
      if (templates.get(key) !== template) return
      const shape = nativeGeometry(data.mesh)
      const mesh = body(template.root, shape, tint(doc.part, '#92abc3'))
      indexPickMeshes(mesh)
      template.faceIds = data.mesh.faceIds
      for (const copy of copies.values()) {
        if (copy.template === template) copy.object.add(mesh.clone())
      }
      select(selection.current.selected)
    } catch (error) {
      template.error = doc.name + tr(' 未显示 · ') + error.message
    } finally {
      template.loading = false
      if (templates.get(key) === template) reportNative()
    }
  }
  return {
    orbit: { camera, controls, element: parent, draw },
    focus,
    retryNative() {
      for (const [key, template] of templates) if (template.error) loadNative(key, template)
      reportNative()
    },
    zoom(factor) {
      camera.zoom = T.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom)
      camera.updateProjectionMatrix()
      draw()
    },
    update(product, id, report) {
      if ((drag || pending) && product === modelData && active === id) return
      if (drag) reset()
      const docs = new Map(
        [...product.boards, ...product.enclosures, ...product.parts].map((d) => [d.id, d]),
      )
      const used = new Set()
      const keys = new Map()
      const paths = new Set()
      const omitted = new Set()
      const placements = report.items.filter((i) => i.kind === 'board')
      const compact =
        placements.reduce(
          (total, p) =>
            total +
            (docs.get(p.definitionId)?.components.reduce((n, c) => n + 1 + c.pads.length, 0) ?? 0),
          0,
        ) > 5000
      const simple =
        !context || new Set(placements.map((i) => i.definitionId)).size > 6 || placements.length > 20
      const refit = report.items.length !== copies.size || report.items.some((i) => !copies.has(i.path))
      for (const item of report.items) {
        const def = docs.get(item.definitionId)
        if (!def) continue
        // Optimistic edits can change geometry before document versions
        // advance. Ignore incidental metadata and hash each definition once.
        if (!keys.has(def.id)) {
          const driver = docs.get(def.boardIds?.[0])
          const source = def.board
            ? [
                def.name,
                def.board,
                def.components.map(({ sx, sy, spice, ...c }) => c),
                def.traces,
                def.mechanical?.nodes,
                simple,
                compact,
              ]
            : def.enclosure
              ? [
                  def.enclosure,
                  def.mechanical?.nodes,
                  driver?.board,
                  driver?.components.filter((c) => c.kind === 'HOLE'),
                ]
              : def.part?.native
                ? [def.part.native.geometryId, def.part.native.stats.tolerance, tint(def.part, '#92abc3')]
                : def.resolved
          keys.set(
            def.id,
            JSON.stringify([def.id, source], (key, v) => (key === 'locked' ? undefined : v)),
          )
        }
        const key = keys.get(def.id)
        used.add(key)
        paths.add(item.path)
        const native = def.part?.native
        if (native && !templates.has(key)) {
          templates.set(key, {
            id: def.id,
            root: new T.Group(),
            geometryId: native.geometryId,
            bounds: partBounds(def.resolved) ?? new T.Box3(),
          })
        }
        if (!templates.has(key)) {
          const root =
            item.kind === 'board'
              ? compact
                ? compactBoard(def)
                : makeBoard(def, simple)
              : item.kind === 'enclosure'
                ? shell(def, docs)
                : mechanicalPart(def)
          indexPickMeshes(root)
          templates.set(key, { id: def.id, root, bounds: new T.Box3().setFromObject(root) })
        }
        const template = templates.get(key)
        if (template.root.userData.omitted === true) omitted.add(def.name)
        let copy = copies.get(item.path)
        if (copy?.template !== template) {
          if (copy) detach(copy)
          const object = template.root.clone()
          Object.assign(object.userData, { path: item.path, kind: item.kind })
          model.add(object)
          copy = { template, object }
          copies.set(item.path, copy)
        }
        const pose = item.matrix ? new T.Matrix4().fromArray(item.matrix) : new T.Matrix4()
        copy.base = pose
        copy.inverse = pose.clone().invert()
        copy.shown = pose.clone()
        pose.decompose(copy.object.position, copy.object.quaternion, copy.object.scale)
        copy.object.updateMatrix()
        copy.keys = [def.id, item.path]
        const path = item.path.split('/')
        let owner = product.assemblies.find((a) => a.id === id)
        for (let i = 0; i < path.length - 1; i++) {
          const ref = owner?.instances.find((inst) => inst.id === path[i])?.definitionId
          copy.keys.push(path.slice(0, i + 1).join('/'), ref)
          owner = product.assemblies.find((a) => a.id === ref)
        }
      }
      for (const [path, copy] of copies)
        if (!paths.has(path)) {
          detach(copy)
          copies.delete(path)
        }
      for (const [key, template] of templates)
        if (!used.has(key)) {
          release(template.root)
          templates.delete(key)
        }
      activeReport = report
      modelData = product
      for (const [key, template] of templates)
        if (template.geometryId && !template.error) loadNative(key, template)
      reportNative()
      const n = report.connections?.length ?? 0
      if (n && (!lines || lines.geometry.attributes.position.count < n * 2)) {
        if (lines) release(lines)
        const shape = new T.BufferGeometry()
        shape.setAttribute('position', new T.Float32BufferAttribute(new Float32Array(n * 6), 3))
        shape.setAttribute('lineDistance', new T.Float32BufferAttribute(new Float32Array(n * 2), 1))
        lines = new T.LineSegments(
          shape,
          new T.LineDashedMaterial({
            color: 0xe67a08,
            transparent: true,
            opacity: 0.95,
            depthTest: false,
            dashSize: 2,
            gapSize: 1,
          }),
        )
        lines.frustumCulled = false
        lines.renderOrder = 10
        scene.add(lines)
      }
      if (active !== id || first || refit || !copies.size) {
        active = id
        first = !copies.size
        focus()
      }
      draw()
      const notes = []
      if (compact) notes.push(tr('大型装配已简化元件，省略焊盘和钻孔。'))
      if (omitted.size)
        notes.push([...omitted].slice(0, 3).join('、') + tr(' 含复杂特征，预览仅显示可计算的包围盒。'))
      return notes
    },
    display(showShell, showWires, selected, hidden, isolate, exploded, enabled) {
      if (!enabled && drag) reset()
      const explode = Number(exploded) || 0
      const center = new T.Vector3()
      for (const copy of copies.values()) center.add(new T.Vector3().setFromMatrixPosition(copy.base))
      center.divideScalar(copies.size || 1)
      let index = 0
      for (const [path, copy] of copies) {
        const { object, template, base } = copy
        const isCase = object.userData.kind === 'enclosure'
        object.visible =
          (!isCase || showShell) &&
          !copy.keys.some((k) => hidden?.has(k)) &&
          (!isolate || selectedBy(isolate, path, template))
        copy.shown = base.clone()
        if (explode) {
          const p = new T.Vector3().setFromMatrixPosition(base)
          const direction = p.clone().sub(center)
          if (direction.length() < 0.01) direction.set(0, 0, index % 2 ? 1 : -1)
          const distance = Math.max(12, template.bounds.getSize(new T.Vector3()).length() * 0.4)
          p.addScaledVector(isCase ? new T.Vector3(0, 0, -1) : direction.normalize(), explode * distance)
          copy.shown.setPosition(p)
        }
        if (!drag && !pending) pose(copy, copy.shown)
        index++
      }
      if (lines) lines.visible = showWires
      refreshLines()
      if (explosion !== explode) focus()
      explosion = explode
      select(selected)
    },
    destroy() {
      window.removeEventListener('keydown', escape, true)
      activeReport = null
      resizeObserver.disconnect()
      space.dispose()
      gestures.dispose()
      controls.dispose()
      cancelAnimationFrame(frame)
      for (const copy of copies.values()) detach(copy)
      for (const t of templates.values()) release(t.root)
      templates.clear()
      copies.clear()
      release(scene)
      renderer.dispose?.()
      dom.remove()
    },
  }
}

export default function ProductScene({
  viewState,
  preset,
  product,
  assemblyId,
  report,
  selected,
  onSelect,
  onOpen,
  onMove,
  hidden,
  toggleHidden,
  exploded = false,
  active = true,
  locked = false,
  tool = 'select',
  onError,
}) {
  const host = useRef(),
    live = useRef(),
    selection = useRef()
  const hint = useRef()
  const [nativeStatus, setNativeStatus] = useState({ loading: 0, error: '' })
  selection.current = {
    selected,
    onSelect,
    onOpen,
    onMove,
    locked,
    tool,
    active,
    onError,
    hint,
    nativeStatus: (next) =>
      setNativeStatus((old) => (old.loading === next.loading && old.error === next.error ? old : next)),
  }
  const [isolate, setIsolate] = useViewField(
    viewState,
    'scene',
    'isolate',
    preset?.isolate ? selected : '',
  )
  const [ownHidden, hide] = useViewField(viewState, 'scene', 'hidden', [])
  const layer = React.useMemo(
    () => (toggleHidden ? (hidden ?? new Set(ownHidden)) : new Set([...(hidden ?? []), ...ownHidden])),
    [hidden, ownHidden, !!toggleHidden],
  )
  const hidePath =
    toggleHidden ??
    ((path) =>
      hide((old) => {
        const next = new Set(old)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return [...next]
      }))
  const target = selected?.startsWith('@') ? selected.slice(1) : selected
  const [showShell, setShowShell] = useViewField(viewState, 'scene', 'showShell', preset?.shell ?? true)
  const [showWires, setShowWires] = useViewField(viewState, 'scene', 'showWires', preset?.wires ?? true)
  const [omitted, setOmitted] = useState([])
  const hasShell = report.items.some((i) => i.kind === 'enclosure')
  const hasWires = !!report.connections?.length
  useLayoutEffect(() => {
    live.current = mount(host.current, selection)
    return () => live.current.destroy()
  }, [])
  useLayoutEffect(() => {
    const names = live.current.update(product, assemblyId, report)
    if (!names) return
    setOmitted((old) =>
      old.length === names.length && old.every((s, i) => s === names[i]) ? old : names,
    )
  }, [product, assemblyId, report])
  useLayoutEffect(() => {
    live.current.display(showShell, showWires, selected, layer, isolate, exploded, active)
  }, [showShell, showWires, selected, report, product, layer, isolate, exploded, active])
  const positioned = useRef(false)
  useLayoutEffect(() => {
    if (!active || !preset || positioned.current) return
    positioned.current = true
    if (preset.camera)
      live.current.focus(
        { iso: [0.69, -1.5, 1.9], top: [0, -0.00001, 1], front: [0, -1, 0] }[preset.camera],
        preset.isolate ? selected : undefined,
      )
    if (preset.zoom) live.current.zoom(preset.zoom)
  }, [active, preset])
  const navigate = useOrbitState(viewState, 'scene', live, exploded)
  return (
    <div className="wfAssemblyScene">
      <div ref={host} className="wfAssemblyCanvas" aria-label={tr('产品装配三维视图')} />
      <PointToggle />
      {!!report.items.length && (
        <div className="wfAssemblyTools">
          <div>
            {target && (
              <button
                title={layer.has(target) ? tr('显示选中实例') : tr('隐藏选中实例')}
                aria-label={layer.has(target) ? tr('显示选中实例') : tr('隐藏选中实例')}
                onClick={() => hidePath(target)}
              >
                {layer.has(target) ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
            )}
            {(selected || isolate) && (
              <button
                aria-label={isolate ? tr('退出隔离') : tr('隔离')}
                title={isolate ? tr('退出隔离') : tr('隔离')}
                aria-pressed={!!isolate}
                onClick={() => setIsolate(isolate ? '' : selected)}
              >
                <Focus size={14} />
                <span>{isolate ? tr('退出隔离') : tr('隔离')}</span>
              </button>
            )}
            {hasShell && (
              <button
                aria-label={tr('外壳')}
                title={tr('外壳')}
                aria-pressed={showShell}
                onClick={() => setShowShell(!showShell)}
              >
                <Box size={14} />
                <span>{tr('外壳')}</span>
              </button>
            )}
            {hasWires && (
              <button
                aria-label={tr('连线示意')}
                aria-pressed={showWires}
                onClick={() => setShowWires(!showWires)}
                title={tr('直线只标识连接关系，不代表实际布线路径')}
              >
                <Cable size={14} />
                <span>{tr('连线示意')}</span>
              </button>
            )}
          </div>
          <div>
            {Object.entries({ 等轴: [0.69, -1.5, 1.9], 俯视: [0, -0.00001, 1], 前视: [0, -1, 0] }).map(
              ([name, view]) => (
                <button key={name} onClick={() => navigate('focus', view)}>
                  {tr(name)}
                </button>
              ),
            )}
            <button aria-label={tr('缩小')} title={tr('缩小')} onClick={() => navigate('zoom', 0.8)}>
              <Minus size={15} />
            </button>
            <button aria-label={tr('放大')} title={tr('放大')} onClick={() => navigate('zoom', 1.25)}>
              <Plus size={15} />
            </button>
            <button aria-label={tr('适应窗口')} title={tr('适应窗口')} onClick={() => navigate('focus')}>
              <Scan size={15} />
            </button>
            {selected && (
              <button
                aria-label={tr('聚焦选中实例')}
                title={tr('聚焦选中实例')}
                onClick={() => navigate('focus', undefined, selected)}
              >
                <ScanSearch size={15} />
              </button>
            )}
          </div>
        </div>
      )}
      <div ref={hint} hidden className="wfDragReadout" />
      {(!!omitted.length || !!nativeStatus.loading || !!nativeStatus.error) && (
        <div className="wfAssemblyLimit" role="status">
          {omitted.join(' ')}
          {!!nativeStatus.loading && (
            <span>
              {tr('正在载入 ')}
              {nativeStatus.loading}
              {tr(' 份原生几何…')}
            </span>
          )}
          {nativeStatus.error && (
            <span>
              {nativeStatus.error}
              <button
                type="button"
                className="btn"
                style={{ pointerEvents: 'auto' }}
                onClick={() => live.current.retryNative()}
              >
                {tr('重新载入模型')}
              </button>
            </span>
          )}
        </div>
      )}
      {!!report.items.length && (
        <div className="wfAssemblyHint">
          {exploded
            ? tr('爆炸预览 · 原始装配不变')
            : onMove
              ? tool === 'rotate'
                ? tr('横向拖动实例旋转 · Esc 取消')
                : tr('拖动实例移动 · 拖动空白处旋转 · 双击编辑原件')
              : tr('拖动旋转 · 双指平移或缩放')}
        </div>
      )}
    </div>
  )
}

// Previews use the same occurrence edit as a committed drag, including the
// isolation of a shared nested branch and any sibling anchors it carries.
export function MotionStudy({
  product,
  assemblyId,
  tab,
  onEdit,
  selectPath,
  openDoc,
  busy,
  message,
  hidden,
}) {
  return (
    <Study
      key={assemblyId}
      {...{ product, assemblyId, tab, onEdit, selectPath, openDoc, busy, message, hidden }}
    />
  )
}
function Study({ product, assemblyId, tab, onEdit, selectPath, openDoc, busy, message, hidden }) {
  const source = React.useMemo(() => checkSystem(product, assemblyId), [product, assemblyId])
  const [chosen, choose] = useState(tab.path || source.items[0]?.path)
  const [axis, setAxis] = useState('z')
  const [amount, setAmount] = useState(0)
  const [scan, setScan] = useState(null)
  useLayoutEffect(() => {
    choose(tab.path || source.items[0]?.path)
    setAmount(0)
    setScan(null)
  }, [tab.path, product.revision])
  const item = source.items.find((i) => i.path === chosen) ?? source.items[0]
  const target = item && dragFrame(product, assemblyId, item.path, new T.Matrix4().fromArray(item.matrix))
  const angular = axis.startsWith('r')
  const limit = angular ? 180 : 50
  function study(value) {
    if (!target || !value) return { report: source }
    const op = {
      op: 'edit_occurrence',
      assemblyId,
      path: item.path,
      patch: { [axis]: target.instance[axis] + value },
    }
    try {
      return { op, report: checkSystem(editProduct(product, [op]), assemblyId) }
    } catch (e) {
      return { error: e.message, report: source }
    }
  }
  const trial = React.useMemo(() => study(amount), [product, assemblyId, item?.path, axis, amount])
  function select(path) {
    if (!path) return
    selectPath(path)
    choose(path)
    setAmount(0)
    setScan(null)
  }
  function sweep() {
    const samples = []
    for (let step = 0; step <= 10; step++) {
      const value = +((amount * step) / 10).toFixed(3)
      const { report, error } = study(value)
      const uncertain =
        error || !report.metrics.complete || report.issues.some((i) => i.code === 'GEOMETRY_INCOMPLETE')
      samples.push({ value, overlaps: report.metrics.overlaps, uncertain })
    }
    setScan(samples)
  }
  if (!target) return <div className="wfSweepEmpty">{tr('请先添加装配实例。')}</div>
  return (
    <div className="wfSweep">
      <div className="wfSweepBar">
        <select
          aria-label={tr('运动实例')}
          className="field"
          value={item.path}
          onChange={(e) => select(e.target.value)}
        >
          {source.items.map((i) => (
            <option key={i.path} value={i.path}>
              {i.name} · {i.path}
            </option>
          ))}
        </select>
        <select
          aria-label={tr('局部运动轴')}
          className="field"
          value={axis}
          onChange={(e) => {
            setAxis(e.target.value)
            setAmount(0)
            setScan(null)
          }}
        >
          {['x', 'y', 'z', 'rx', 'ry', 'rz'].map((k) => (
            <option key={k} value={k}>
              {k.startsWith('r') ? tr('旋转 ') : tr('平移 ')}
              {k.slice(-1).toUpperCase()}
            </option>
          ))}
        </select>
        <input
          aria-label={tr('相对位移')}
          type="range"
          min={-limit}
          max={limit}
          step={angular ? 1 : 0.1}
          value={amount}
          onChange={(e) => {
            setAmount(+e.target.value)
            setScan(null)
          }}
        />
        <output>
          {amount}
          {angular ? '°' : ' mm'}
        </output>
        <button className="btn" disabled={!trial.op} onClick={sweep}>
          {tr('行程初筛')}
        </button>
        <button
          className="btn"
          disabled={!amount}
          onClick={() => {
            setAmount(0)
            setScan(null)
          }}
        >
          {tr('复位')}
        </button>
        <button
          className="btn primary"
          disabled={busy || !trial.op}
          onClick={async () => {
            try {
              await onEdit([trial.op], tr('应用运动位置 · ') + item.name)
            } catch (e) {
              message(e.message)
            }
          }}
        >
          {tr('应用位置')}
        </button>
      </div>
      <div
        className={
          'wfSweepStatus' +
          (trial.error || trial.report.metrics.overlaps || !trial.report.metrics.complete
            ? ' wfWarn'
            : '')
        }
      >
        {trial.error ||
          (!trial.report.metrics.complete
            ? tr('包围盒初筛不完整')
            : tr('预览 · ') + trial.report.metrics.overlaps + tr(' 组包围盒重叠'))}
        {scan ? (
          <>
            <span>{tr('11 个采样点，未覆盖点间运动')}</span>
            {scan.map((s) => (
              <button
                key={s.value}
                className={s.overlaps ? 'hit' : s.uncertain ? 'unknown' : ''}
                onClick={() => setAmount(s.value)}
                title={
                  s.value +
                  (angular ? '°' : ' mm') +
                  ' · ' +
                  (s.uncertain ? tr('检查不完整') : s.overlaps + tr(' 组重叠'))
                }
              >
                {s.value}
              </button>
            ))}
          </>
        ) : (
          <span>{tr('以当前位姿为起点，按所选轴的相对增量预览')}</span>
        )}
      </div>
      <ProductScene
        product={product}
        report={trial.report}
        assemblyId={assemblyId}
        selected={item.path}
        onSelect={select}
        hidden={hidden}
        onOpen={openDoc}
      />
    </div>
  )
}
