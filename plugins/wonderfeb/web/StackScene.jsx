import { tr } from './i18n.mjs'
import React, { useLayoutEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Layers } from 'lucide-react'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { installOrbitGestures } from './orbitGestures.mjs'
import { Modal } from './primitives.jsx'
import { copper } from './Board.jsx'
import { stackProfile, padLayers, spanOf, stackOf } from '../src/stackup.mjs'
import { outlinePoints, capsulePoints } from '../src/outline.mjs'
import { padAt } from '../src/geometry.mjs'
import { filledZones } from '../src/pours.mjs'

// One texture per copper plane. Reposition existing meshes while scrubbing;
// the actual filled islands and the holes are shared with the PCB editor.
function layerTexture(project, layer, zones) {
  const { width: w, depth: d } = project.board
  const canvas = document.createElement('canvas')
  const scale = Math.min(32, (project.board.stackup.copper.length > 16 ? 1024 : 1536) / Math.max(w, d))
  canvas.width = Math.ceil(w * scale)
  canvas.height = Math.ceil(d * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(canvas.width / w, canvas.height / d)
  function path(points, closed = true) {
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    if (closed) ctx.closePath()
  }
  const disk = ([x, y], r, color) => {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.beginPath()
  path(outlinePoints(project.board))
  for (const slot of project.board.outline?.slots ?? []) path(capsulePoints(slot))
  ctx.fillStyle = '#4f97a436'
  ctx.strokeStyle = copper[layer]
  ctx.lineWidth = 0.1
  ctx.fill('evenodd')
  ctx.stroke()
  ctx.clip('evenodd')
  for (const region of zones)
    if (region.layer === layer) {
      ctx.beginPath()
      region.rings.forEach((r) => path(r))
      ctx.globalAlpha = 0.72
      ctx.fillStyle = copper[layer]
      ctx.fill('evenodd')
      ctx.globalAlpha = 1
    }
  for (const t of project.traces)
    if (t.layer === layer) {
      ctx.strokeStyle = copper[layer]
      ctx.beginPath()
      path(t.points, false)
      ctx.lineWidth = t.width
      ctx.stroke()
    }
  for (const c of project.components) {
    if (c.kind === 'HOLE') disk([c.x, c.y], c.w / 2, '#122830')
    for (const p of c.pads)
      if (padLayers(project.board, c, p).includes(layer)) {
        const pt = padAt(c, p)
        disk(pt, p.diameter / 2, '#ffc36d')
        if (p.drill) disk(pt, p.drill / 2, '#122830')
      }
  }
  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}
function Scene({ project, close }) {
  const div = useRef(),
    refresh = useRef(),
    [spacing, setSpacing] = useState(75),
    [focus, setFocus] = useState('')
  const layers = stackOf(project.board).copper
  useLayoutEffect(() => {
    const el = div.current,
      { width: w, depth: d, thickness } = project.board
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
    renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    el.appendChild(renderer.domElement)
    const scene = new T.Scene(),
      cam = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 20000)
    cam.up.set(0, 0, 1)
    const radius = Math.hypot(w, d)
    cam.position.set(0.95 * radius, -1.8 * radius, 1.05 * radius)
    const ctl = new OrbitControls(cam, renderer.domElement)
    const gesture = installOrbitGestures(ctl)
    const render = () => renderer.render(scene, cam)
    ctl.addEventListener('change', render)
    const rows = stackProfile(project.board).filter((x) => x.kind === 'copper')
    const zones = filledZones(project)
    const plane = new T.PlaneGeometry(w, d)
    const meshes = rows.map((l) => {
      const m = new T.Mesh(
        plane,
        new T.MeshBasicMaterial({
          map: layerTexture(project, l.id, zones),
          side: T.DoubleSide,
          transparent: true,
          depthWrite: false,
          alphaTest: 0.01,
        }),
      )
      scene.add(m)
      return m
    })
    const holes = project.components.flatMap((c) =>
      c.pads
        .filter((p) => p.drill > 0)
        .map((p) => {
          const [x, y] = padAt(c, p),
            v = spanOf(c)
          return {
            x: x - w / 2,
            y: d / 2 - y,
            from: rows.findIndex((l) => l.id === v.from),
            to: rows.findIndex((l) => l.id === v.to),
            drill: p.drill,
          }
        }),
    )
    const barrels = new T.InstancedMesh(
      new T.CylinderGeometry(0.5, 0.5, 1, 16).rotateX(Math.PI / 2),
      new T.MeshBasicMaterial({ color: '#d4a361' }),
      holes.length,
    )
    barrels.frustumCulled = false
    scene.add(barrels)
    const obj = new T.Object3D()
    refresh.current = (spacing, focus) => {
      const pos = rows.map((l) =>
        focus
          ? 0
          : thickness / 2 - l.center + ((0.5 - l.index / (rows.length - 1)) * radius * spacing) / 100,
      )
      meshes.forEach((m, i) => {
        m.visible = !focus || rows[i].id === focus
        m.position.z = pos[i]
      })
      barrels.visible = !focus
      holes.forEach((p, i) => {
        obj.position.set(p.x, p.y, (pos[p.from] + pos[p.to]) / 2)
        obj.scale.set(p.drill, p.drill, pos[p.from] - pos[p.to])
        obj.updateMatrix()
        barrels.setMatrixAt(i, obj.matrix)
      })
      barrels.instanceMatrix.needsUpdate = true
      render()
    }
    const resize = () => {
      const { clientWidth: x, clientHeight: y } = el
      if (!x || !y) return
      const h = radius * Math.max(0.64, (0.62 * y) / x)
      Object.assign(cam, { left: (-h * x) / y, right: (h * x) / y, top: h, bottom: -h })
      cam.updateProjectionMatrix()
      renderer.setSize(x, y, false)
      render()
    }
    const obs = new ResizeObserver(resize)
    obs.observe(el)
    resize()
    return () => {
      obs.disconnect()
      gesture.dispose()
      ctl.dispose()
      for (const m of meshes) {
        m.material.map.dispose()
        m.material.dispose()
      }
      plane.dispose()
      barrels.geometry.dispose()
      barrels.material.dispose()
      barrels.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [project])
  useLayoutEffect(() => refresh.current?.(spacing, focus), [project, spacing, focus])
  return (
    <Modal wide title={tr('叠层透视')} close={close}>
      <div className="wfStackScene" ref={div} aria-label={tr('铜层与过孔三维视图')}>
        <div className="wfLayerLegend">
          {layers.map((l) => (
            <button
              key={l.id}
              aria-pressed={focus === l.id}
              title={l.name}
              onClick={() => setFocus(focus === l.id ? '' : l.id)}
            >
              <b style={{ background: copper[l.id] }} />
              {l.id}.Cu
            </button>
          ))}
        </div>
      </div>
      <div className="wfStackTools">
        <label>
          {tr('聚焦铜层')}
          <select value={focus} onChange={(e) => setFocus(e.target.value)}>
            <option value="">
              {tr('全部 ')}
              {layers.length}
              {tr(' 层')}
            </option>
            {layers.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('展开间距')}
          <input
            type="range"
            value={spacing}
            min="0"
            max="100"
            disabled={!!focus}
            onChange={(e) => setSpacing(+e.target.value)}
          />
        </label>
        <span>
          {focus
            ? project.traces.filter((t) => t.layer === focus).length + tr(' 条走线')
            : spacing
              ? tr('展开示意')
              : tr('实际层距')}{' '}
          {tr('· 板厚 ')}
          {project.board.thickness} mm
        </span>
      </div>
    </Modal>
  )
}
export function StackSceneButton({ project }) {
  const [open, set] = useState(false)
  return (
    <>
      <button className="btn" onClick={() => set(true)}>
        <Layers size={15} />
        {tr('叠层透视')}
      </button>
      {open && createPortal(<Scene project={project} close={() => set(false)} />, document.body)}
    </>
  )
}
