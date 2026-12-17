import { tr } from './i18n.mjs'
import { indexPickMeshes, castVisible, frameHover, showPickTip } from './fastPick.mjs'
import { PointToggle } from './PointMode.jsx'
import { installOrbitGestures } from './orbitGestures.mjs'
import { registerSpace, hitNormal } from './referenceSpace.mjs'
import { useViewField, useOrbitState } from './viewState.mjs'
import { frameCanvas } from './canvasFrame.mjs'
import { orientations } from './viewPreset.mjs'
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { SVGRenderer } from 'three/addons/renderers/SVGRenderer.js'
import { Box, Blend, ChevronsUpDown, Scan, Minus, Plus, AlertTriangle, Slice } from 'lucide-react'
import { useVisibility, isHidden } from './visibility.mjs'
import './solid-preview.css'

const palette = {
  pcb: '#21715a',
  base: '#809aaf',
  lid: '#afcede',
  component: '#465263',
  copper: '#dea540',
}
const captions = { pcb: '电路板', base: '底壳', lid: '上盖', copper: '铜层' }
const angles = { 等轴: [0.58, -1.22, 1.24], 俯视: [0, -0.00001, 1], 前视: [0, -1, 0] }
const isShell = (role) => role === 'base' || role === 'lid'
const screenName = (part) =>
  part.role === 'component' || part.role === 'native'
    ? part.name
    : part.role === 'copper'
      ? part.name + tr(' 铜层')
      : tr(captions[part.role])
const asSize = (box) =>
  box
    .getSize(new T.Vector3())
    .toArray()
    .map((v) => +v.toFixed(2))
    .join(' × ') + ' mm'

// All vertices come from the engine's own BRep tessellation. The preview only
// adds edges and changes display offsets. It never regenerates project geometry.
function partMesh(part, webgl) {
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(part.vertices, 3))
  geometry.setIndex(part.indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  const color = new T.Color(/^#[0-9a-f]{6}$/i.test(part.color) ? part.color : palette[part.role])
  const settings = { color, side: T.DoubleSide, flatShading: part.role !== 'native' }
  const material = webgl
    ? new T.MeshStandardMaterial({
        ...settings,
        roughness: part.role === 'copper' ? 0.35 : 0.68,
        metalness: part.role === 'copper' ? 0.26 : 0.03,
      })
    : new T.MeshLambertMaterial(settings)
  // The lower face of each body meets the PCB top at z=0. A depth-bias
  // keeps those coplanar triangles stable when the section exposes a back face.
  if (part.role === 'component') {
    material.polygonOffset = true
    material.polygonOffsetFactor = -1
    material.polygonOffsetUnits = -1
  }
  material.shadowSide = T.BackSide
  const body = new T.Mesh(geometry, material)
  indexPickMeshes(body)
  body.castShadow = body.receiveShadow = true
  body.userData = {
    name: part.name,
    sourceId: part.sourceId,
    geometryId: part.geometryId,
    faceIds: part.faceIds,
    candidate: part.candidate,
    hidden: part.hidden,
    role: part.role,
    color,
  }
  // Dense StepUp copper already has a physical perimeter. Avoid rebuilding
  // hundreds of thousands of topology edges on large tessellations.
  if (part.role !== 'copper' && part.indices.length < 300000) {
    body.add(
      new T.LineSegments(
        new T.EdgesGeometry(geometry, 35),
        new T.LineBasicMaterial({
          color: '#16293d',
          transparent: true,
          opacity: 0.32,
          depthWrite: false,
        }),
      ),
    )
  }
  return body
}

// The bore is part of the PCB's topology. Its annotation is a separate,
// non-pickable child so the eye never removes material or fills a hole.
function holeMarker(hole, webgl) {
  const radius = hole.diameter / 2
  const marker = new T.Mesh(
    new T.RingGeometry(radius + 0.04, radius + 0.21, 48),
    new T.MeshBasicMaterial({ color: '#dcf7ee', side: T.DoubleSide }),
  )
  marker.position.set(hole.x, hole.y, 0.045)
  marker.userData = hole
  if (webgl) {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 56
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f3fffa'
    ctx.textAlign = 'center'
    ctx.font = 'bold 42px monospace'
    ctx.fillText(hole.name, 80, 42, 154)
    const map = new T.CanvasTexture(canvas)
    map.colorSpace = T.SRGBColorSpace
    const label = new T.Mesh(
      new T.PlaneGeometry(3.3, 1.16),
      new T.MeshBasicMaterial({ map, transparent: true, alphaTest: 0.15, depthWrite: false }),
    )
    label.position.y = hole.y > 0 ? -(radius + 0.95) : radius + 0.95
    marker.add(label)
  }
  return marker
}
function createPreview(container, tooltip, meshes, click, holes) {
  const scene = new T.Scene()
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true })
  const renderer = gl
    ? new T.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true })
    : new SVGRenderer()
  if (gl) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
  } else renderer.setPrecision(2)
  const el = renderer.domElement
  container.appendChild(el)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1)
  camera.up.set(0, 0, 1)
  camera.position.set(...angles['等轴'])
  const controls = new OrbitControls(camera, el)
  controls.enableDamping = false
  const gestures = installOrbitGestures(controls, {
    cancel: () => {
      start = null
      hideTip()
    },
  })
  controls.minZoom = 0.005
  controls.maxZoom = 2000
  const sun = new T.DirectionalLight('#fff4de', gl ? 2.4 : 0.8)
  const fill = new T.DirectionalLight('#d9edff', gl ? 1.55 : 0.55)
  fill.position.set(0.65, 0.45, -0.6)
  scene.add(sun, sun.target, fill, new T.AmbientLight('#f2f7ff', gl ? 1.34 : 0.7))
  const objects = meshes.map((m) => partMesh(m, gl))
  const board = objects.find((body) => body.userData.role === 'pcb')
  const annotations = board ? holes.map((hole) => holeMarker(hole, gl)) : []
  if (annotations.length) board.add(...annotations)
  const drawables = [...objects, ...annotations]
  let shellShown = true
  function applyVisibility(overrides) {
    let changed = false
    for (const object of drawables) {
      const show = (!isShell(object.userData.role) || shellShown) && !isHidden(overrides, object.userData)
      if (object.visible !== show) {
        object.visible = show
        changed = true
      }
    }
    if (changed) {
      hideTip()
      draw()
    }
  }
  scene.add(...objects)
  const all = new T.Box3()
  for (const o of objects) all.union(o.geometry.boundingBox)
  const size = all.getSize(new T.Vector3())
  const span = Math.max(size.length(), 1)
  const explodeDistance = Math.max(size.z * 1.12, Math.min(size.x, size.y) * 0.57)
  let shadow,
    clipping = null,
    separated = false
  if (gl) {
    sun.castShadow = true
    sun.shadow.mapSize.set(1536, 1536)
    sun.shadow.radius = 5
    sun.shadow.normalBias = span * 0.00025
    sun.shadow.bias = -0.0001
    const ext = span * 1.14
    Object.assign(sun.shadow.camera, {
      left: -ext,
      right: ext,
      top: ext,
      bottom: -ext,
      near: span * 0.01,
      far: span * 6,
    })
    sun.shadow.camera.updateProjectionMatrix()
    shadow = new T.Mesh(
      new T.PlaneGeometry(span * 3, span * 3),
      new T.ShadowMaterial({
        opacity: 0.085,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      }),
    )
    shadow.receiveShadow = true
    shadow.renderOrder = -1
    scene.add(shadow)
  }
  let width = 0,
    height = 0,
    frame = 0,
    lastLayout = ''
  function draw() {
    if (frame || !width || !height) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (shadow) shadow.visible = !clipping && !separated && camera.position.z > controls.target.z
      renderer.render(scene, camera)
      space.draw()
    })
  }
  function fit(view) {
    if (!width || !height) return
    const bounds = new T.Box3()
    for (const o of objects)
      if (o.visible) bounds.union(o.geometry.boundingBox.clone().translate(o.position))
    if (bounds.isEmpty()) return
    const center = bounds.getCenter(new T.Vector3())
    const direction = view ? new T.Vector3(...angles[view]) : camera.position.clone().sub(controls.target)
    camera.position.copy(center).addScaledVector(direction.normalize(), span * 3)
    controls.target.copy(center)
    camera.lookAt(center)
    camera.near = span * 0.01
    camera.far = span * 8
    const inverse = camera.quaternion.clone().invert()
    let xSize = 0.001,
      ySize = 0.001
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) {
          const p = new T.Vector3(x, y, z).sub(center).applyQuaternion(inverse)
          xSize = Math.max(xSize, 2 * Math.abs(p.x))
          ySize = Math.max(ySize, 2 * Math.abs(p.y))
        }
    frameCanvas(camera, controls, container, width, height, { x: xSize, y: ySize, fill: 0.9, top: 58 })
    controls.update()
    sun.position.copy(center).addScaledVector(new T.Vector3(-0.74, -0.58, 1.7), span)
    sun.target.position.copy(center)
    if (shadow) shadow.position.set(center.x, center.y, bounds.min.z - span * 0.012)
    draw()
  }
  function resize() {
    const w = container.clientWidth,
      h = container.clientHeight
    if (!w || !h || (w === width && h === height)) return
    const first = !(width && height)
    width = w
    height = h
    Object.assign(camera, { left: -width / 2, right: width / 2, top: height / 2, bottom: -height / 2 })
    renderer.setSize(width, height)
    if (first) fit()
    else {
      frameCanvas(camera, controls, container, w, h)
      draw()
    }
  }
  const observer = new ResizeObserver(resize)
  observer.observe(container)
  controls.addEventListener('change', draw)
  resize()

  const ray = new T.Raycaster()
  let lastPick
  function pick(e) {
    if (lastPick?.event === e) return lastPick.hit
    const rect = el.getBoundingClientRect()
    ray.setFromCamera(
      {
        x: (2 * (e.clientX - rect.left)) / rect.width - 1,
        y: 1 - (2 * (e.clientY - rect.top)) / rect.height,
      },
      camera,
    )
    const visible = castVisible(ray, objects, false, clipping)
    const hit =
      (e.altKey ? visible[0] : visible.find(({ object }) => !object.material.transparent)) || visible[0]
    lastPick = { event: e, hit }
    return hit
  }
  const space = registerSpace(
    el,
    controls,
    (e) => {
      const hit = pick(e)
      if (!hit) return null
      const o = hit.object,
        data = o.userData
      const ref =
        data.role === 'pcb' ? 'board' : isShell(data.role) ? data.role : data.sourceId || data.name
      // Persist native tessellation coordinates, never the exploded display offset.
      return {
        kind: 'surface',
        space: data.geometryId ? 'native-mm' : 'solid-mm',
        ...(data.geometryId
          ? { geometryId: data.geometryId, faceIndex: data.faceIds?.[hit.faceIndex] }
          : {}),
        ref,
        body: objects.indexOf(o),
        point: o.worldToLocal(hit.point.clone()).toArray(),
        normal: hitNormal(hit),
      }
    },
    (r, p) => {
      const o = objects[r.body]
      if (!o?.visible || o.userData.candidate || o.userData.geometryId !== r.geometryId) return false
      o.localToWorld(p)
      return !clipping || clipping.distanceToPoint(p) >= -1e-5
    },
  )
  let start = null
  const hideTip = () => {
    tipFrame.cancel()
    tooltip.hidden = true
  }
  el.onpointerdown = (e) => {
    if (gestures.consumed(e)) return
    hideTip()
    start = e.button === 0 ? [e.clientX, e.clientY] : null
  }
  el.onpointermove = (e) => {
    if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) >= 4) start = null
    if (e.buttons || e.pointerType === 'touch') return
    tipFrame.move(e)
  }
  const tipFrame = frameHover((e) => {
    const picked = pick(e)
    const hit = picked?.object
    const rect = el.getBoundingClientRect()
    el.style.cursor = ['component', 'native'].includes(hit?.userData.role) ? 'pointer' : 'grab'
    if (!hit) return hideTip()
    const text = hit.userData.geometryId
      ? screenName(hit.userData) + tr(' · 面 ') + (1 + hit.userData.faceIds[picked.faceIndex])
      : screenName(hit.userData) + ' · ' + asSize(hit.geometry.boundingBox)
    showPickTip(tooltip, text, e.clientX - rect.left, e.clientY - rect.top, width, height)
  })
  el.onpointerup = (e) => {
    if (gestures.consumed(e)) return
    if (start && e.button === 0 && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 4) {
      const hit = space.select(e)
      if (hit || !pick(e)) click(hit?.ref || '')
    }
    start = null
  }
  el.onpointercancel = () => {
    start = null
    hideTip()
  }
  el.onpointerleave = hideTip
  const guides = []
  let tracking = false
  return {
    orbit: { camera, controls, element: container, draw },
    fit,
    pose: () => ({ eye: camera.position.clone(), target: controls.target.clone(), zoom: camera.zoom }),
    resume({ eye, target, zoom }) {
      camera.position.copy(eye)
      controls.target.copy(target)
      camera.zoom = zoom
      camera.updateProjectionMatrix()
      controls.update()
      draw()
    },
    move(preview) {
      if (!tracking && !preview) return
      tracking = !!preview
      for (const object of objects) {
        const { name, sourceId, role } = object.userData
        if (role !== 'component') continue
        const delta = preview?.deltas.get(sourceId ?? name)
        object.position.x = delta?.[0] ?? 0
        object.position.y = delta?.[1] ?? 0
      }
      const slots = preview?.openings ?? []
      for (let i = 0; i < Math.max(slots.length, guides.length); i++) {
        if (!guides[i]) {
          const box = new T.BoxGeometry(1, 1, 1)
          const guide = new T.LineSegments(
            new T.EdgesGeometry(box),
            new T.LineBasicMaterial({ color: 0xf88d19, depthTest: false, transparent: true }),
          )
          box.dispose()
          guide.renderOrder = 10
          scene.add(guide)
          guides.push(guide)
        }
        const g = guides[i],
          slot = slots[i]
        g.visible = !!slot
        if (slot) {
          g.position.set(...slot.center)
          g.scale.set(...slot.size)
          if (separated) g.position.z += slot.side === 'lid' ? explodeDistance : -explodeDistance
        }
      }
      draw()
    },
    applyVisibility,
    fallback: !gl,
    zoom(factor) {
      camera.zoom = T.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom)
      camera.updateProjectionMatrix()
      draw()
    },
    section(axis, offset) {
      if (!gl) return
      // Visual clipping only. Keep the CAD worker's submitted geometry intact.
      clipping = axis === null ? null : new T.Plane(new T.Vector3().setComponent(axis, -1), offset)
      renderer.clippingPlanes = clipping ? [clipping] : []
      sun.castShadow = !clipping
      draw()
    },
    update(show, ghost, explode, selected, errors) {
      separated = explode
      shellShown = show
      for (const body of objects) {
        const { role, name, color } = body.userData
        const shell = isShell(role)
        const marked = role === 'component' && errors.has(name)
        const focused = role === 'component' && name === selected
        body.position.z = shell && explode ? (role === 'lid' ? 1 : -1) * explodeDistance : 0
        const transparent = shell && ghost
        body.castShadow = body.receiveShadow = !transparent
        body.renderOrder = transparent ? (role === 'base' ? 1 : 2) : 0
        const mat = body.material
        mat.color.copy(color)
        if (marked || focused) mat.color.set(focused ? '#ffad22' : '#df5343')
        if (mat.transparent !== transparent) {
          mat.transparent = transparent
          mat.needsUpdate = true
        }
        mat.opacity = transparent ? (role === 'lid' ? 0.12 : 0.2) : 1
        mat.depthWrite = !transparent
        const edges = body.children[0]
        if (edges?.isLineSegments) {
          edges.material.color.set(marked ? '#c72b24' : focused ? '#a85604' : '#19384a')
          edges.material.opacity = marked || focused ? 0.95 : transparent ? 0.36 : 0.3
          edges.material.depthTest = !(focused || marked)
          edges.renderOrder = focused || marked ? 5 : 3
        }
      }
      const layout = String(explode)
      if (lastLayout !== layout) {
        lastLayout = layout
        fit()
      }
      draw()
    },
    dispose() {
      observer.disconnect()
      controls.removeEventListener('change', draw)
      space.dispose()
      gestures.dispose()
      controls.dispose()
      cancelAnimationFrame(frame)
      el.onpointermove = el.onpointerdown = el.onpointerup = el.onpointerleave = el.onpointercancel = null
      scene.traverse((o) => {
        o.geometry?.dispose()
        o.material?.map?.dispose()
        o.material?.dispose()
      })
      sun.shadow.dispose()
      renderer.dispose?.()
      renderer.forceContextLoss?.()
      el.remove()
      hideTip()
    },
  }
}

const none = []
export default function SolidPreview({
  viewState,
  preset,
  meshes = none,
  issues = none,
  onSelect,
  selectedRef,
  visibility,
  markerProject,
  livePreview,
}) {
  const overrides = useVisibility(visibility)
  const holes = useMemo(
    () =>
      markerProject
        ? markerProject.components
            .filter((c) => c.kind === 'HOLE')
            .map((c) => ({
              name: c.ref,
              diameter: c.w,
              x: c.x - markerProject.board.width / 2,
              y: markerProject.board.depth / 2 - c.y,
              hidden: !!markerProject.mechanical?.nodes?.[c.ref]?.hidden,
            }))
        : none,
    [markerProject],
  )
  const savedPose = useRef(null)
  const host = useRef(),
    tip = useRef(),
    viewer = useRef(),
    callback = useRef()
  const [visible, setVisible] = useViewField(viewState, 'cad', 'visible', preset?.shell ?? true)
  const [transparent, setTransparent] = useViewField(
    viewState,
    'cad',
    'transparent',
    preset?.transparent ?? true,
  )
  const [exploded, setExploded] = useViewField(viewState, 'cad', 'exploded', preset?.exploded ?? false)
  const [selected, choose] = useState('')
  const [simple, fallback] = useState(false)
  const [clipped, clip] = useViewField(viewState, 'cad', 'clipped', !!preset?.section)
  const [axis, plane] = useViewField(
    viewState,
    'cad',
    'axis',
    preset?.section ? 'xyz'.indexOf(preset.section.axis) : 2,
  )
  const [ratio, slide] = useViewField(viewState, 'cad', 'ratio', (preset?.section?.ratio ?? 0.5) * 1000)
  const solids = useMemo(
    () => meshes.filter((m) => m.vertices?.length >= 9 && m.indices?.length >= 3),
    [meshes],
  )
  const hasShell = solids.some((m) => isShell(m.role))
  const limits = useMemo(() => {
    let min = Infinity,
      max = -Infinity
    for (const m of solids) {
      if (!visible && isShell(m.role)) continue
      for (let i = axis; i < m.vertices.length; i += 3) {
        min = Math.min(min, m.vertices[i])
        max = Math.max(max, m.vertices[i])
      }
    }
    return min <= max ? [min, max] : [0, 1]
  }, [solids, axis, visible])
  const offset = limits[0] + ((limits[1] - limits[0]) * ratio) / 1000
  const parts = solids.filter((m) => m.role === 'component' && !isHidden(overrides, m))
  const selection = selectedRef ?? selected
  const active = parts.some((m) => m.name === selection) ? selection : ''
  const marks = useMemo(
    () => new Set(issues.filter((i) => i.severity === 'error').flatMap((i) => i.refs || [])),
    [issues],
  )
  callback.current = (ref) => {
    choose(ref)
    onSelect?.(ref || null)
  }
  useLayoutEffect(() => {
    if (!solids.length) return
    const v = createPreview(host.current, tip.current, solids, (ref) => callback.current(ref), holes)
    viewer.current = v
    fallback(v.fallback)
    return () => {
      savedPose.current = v.pose()
      v.dispose()
      viewer.current = null
    }
    // Geometry (including drill coordinates) is immutable for this mesh set.
    // The display mask below must not change the renderer's lifetime.
  }, [solids])
  useLayoutEffect(() => {
    viewer.current?.update(hasShell && visible, transparent, hasShell && exploded, active, marks)
  }, [solids, visible, transparent, exploded, marks, active, hasShell])
  useLayoutEffect(() => {
    viewer.current?.applyVisibility(overrides)
  }, [solids, visible, overrides])
  useLayoutEffect(() => {
    viewer.current?.section(clipped ? axis : null, offset)
  }, [solids, clipped, axis, offset])
  useLayoutEffect(() => {
    if (savedPose.current && viewer.current) {
      viewer.current.resume(savedPose.current)
      savedPose.current = null
    } else if (preset && viewer.current) {
      if (preset.camera) viewer.current.fit(orientations[preset.camera])
      if (preset.zoom) viewer.current.zoom(preset.zoom)
    }
  }, [solids])
  useLayoutEffect(() => viewer.current?.move(livePreview), [solids, livePreview, exploded])
  const navigate = useOrbitState(viewState, 'cad', viewer, hasShell && visible && exploded, solids)
  if (!solids.length) return <div className="wf-solid-empty">{tr('此次计算未返回可显示的实体')}</div>
  return (
    <div className={clipped ? 'wf-solid wf-clipped' : 'wf-solid'}>
      <div ref={host} className="wf-solid-surface" aria-label={tr('机械引擎实体预览')} />
      {!solids[0]?.candidate && <PointToggle />}
      <div ref={tip} className="wf-solid-tooltip" hidden />
      {hasShell && (
        <div className="wf-solid-bar wf-solid-shell">
          <button
            aria-label={tr('外壳')}
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
            title={tr('显示外壳')}
          >
            <Box />
            <span>{tr('外壳')}</span>
          </button>
          <button
            disabled={!visible}
            aria-label={tr('透明')}
            aria-pressed={transparent}
            onClick={() => setTransparent(!transparent)}
            title={tr('透明外壳')}
          >
            <Blend />
            <span>{tr('透明')}</span>
          </button>
          <button
            disabled={!visible}
            aria-label={tr('爆炸图')}
            aria-pressed={exploded}
            onClick={() => {
              clip(false)
              setExploded(!exploded)
            }}
            title={tr('分离上下盖和电路板')}
          >
            <ChevronsUpDown />
            <span>{tr('爆炸图')}</span>
          </button>
        </div>
      )}
      <div className="wf-solid-bar wf-solid-angle">
        {Object.keys(angles).map((v) => (
          <button key={v} onClick={() => navigate('fit', v)}>
            {tr(v)}
          </button>
        ))}
        <button aria-label={tr('缩小')} title={tr('缩小')} onClick={() => navigate('zoom', 0.8)}>
          <Minus />
        </button>
        <button aria-label={tr('放大')} title={tr('放大')} onClick={() => navigate('zoom', 1.25)}>
          <Plus />
        </button>
        <button aria-label={tr('适应窗口')} title={tr('适应窗口')} onClick={() => navigate('fit')}>
          <Scan />
        </button>
      </div>
      <div className="wf-solid-bar wf-solid-parts">
        {!!parts.length && (
          <>
            {marks.has(active) && <AlertTriangle />}
            <select
              aria-label={tr('选择实体元件')}
              value={active}
              onChange={(e) => callback.current(e.target.value)}
            >
              <option value="">{tr('选择元件')}</option>
              {parts.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name}
                  {marks.has(m.name) ? tr(' · 检查异常') : ''}
                </option>
              ))}
            </select>
          </>
        )}
        {!simple && (
          <button
            title={tr('只改变显示，切口不填充')}
            aria-pressed={clipped}
            onClick={() => {
              setExploded(false)
              clip(!clipped)
            }}
          >
            <Slice />
            {tr('剖切')}
          </button>
        )}
        {clipped && !simple && (
          <>
            <select
              value={axis}
              aria-label={tr('剖切轴')}
              onChange={(e) => plane(Number(e.target.value))}
            >
              {['X', 'Y', 'Z'].map((a, i) => (
                <option key={a} value={i}>
                  {a}
                </option>
              ))}
            </select>
            <input
              type="range"
              min="0"
              max="1000"
              aria-label={tr('移动剖切面')}
              value={ratio}
              onChange={(e) => slide(Number(e.target.value))}
            />
            <span>{offset.toFixed(2)} mm</span>
          </>
        )}
      </div>
      <div className="wf-solid-tip">
        {simple ? tr('简化显示 · WebGL 不可用') : tr('拖动旋转 · 双指平移或缩放')}
      </div>
    </div>
  )
}
