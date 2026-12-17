import { copperIds } from '../src/stackup.mjs'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { closestTrack, samePoint } from './editorTools.mjs'
import { frameCanvas } from './canvasFrame.mjs'

// Only user-facing view fields cross the persistence boundary. Never serialize
// a renderer, a project, a selected mesh, a browser event or an entire tab.
const keys = ['pcb', 'schematic', 'scene', 'model', 'cad']
const range = (v, min, max) => Number.isFinite(v) && v >= min && v <= max
const position = (v) => range(v, -1e9, 1e9)
const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(position)
const layerKeys = [...copperIds, 'air', 'bodies', 'silk', 'issues', 'grid']
const freeze = Object.freeze

function cleanCamera(raw, flat) {
  if (flat && raw === null) return null
  if (!raw || typeof raw !== 'object') return
  if (flat) {
    const { x, y, scale } = raw
    if (position(x) && position(y) && range(scale, 1e-8, 1e5)) return freeze({ x, y, scale })
    return
  }
  const { eye, target, zoom, near, far, fit } = raw
  if (
    !vector(eye) ||
    !vector(target) ||
    !range(zoom, 1e-5, 1e4) ||
    !range(near, 1e-8, 1e9) ||
    !range(far, 1e-8, 1e10) ||
    near >= far ||
    Math.hypot(...eye.map((v, i) => v - target[i])) < 1e-8
  )
    return
  if (
    !fit ||
    !range(fit.x, 1e-12, 1e9) ||
    !range(fit.y, 1e-12, 1e9) ||
    !range(fit.zoom, 1e-12, 1e12) ||
    !range(fit.fill, 0.01, 1) ||
    !range(fit.top, 0, 256)
  )
    return
  return freeze({
    eye: freeze([...eye]),
    target: freeze([...target]),
    zoom,
    near,
    far,
    fit: freeze({ x: fit.x, y: fit.y, zoom: fit.zoom, fill: fit.fill, top: fit.top }),
  })
}

// An unfinished route needs its anchor and bend coordinates only. Never
// replay a cached net name, trust a stale pad index or resume on another PCB.
function routeSnapshot(raw, schematic) {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object') return
  const { revision, boardId, sheet, points, ref, index, traceId } = raw
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof boardId !== 'string' ||
    boardId.length > 96 ||
    typeof sheet !== 'string' ||
    sheet.length > 96 ||
    !Array.isArray(points) ||
    points.length < 1 ||
    points.length > (schematic ? 1 : 4000) ||
    !points.every((v) => Array.isArray(v) && v.length === 2 && v.every(position))
  )
    return
  const draft = { revision, boardId, sheet, points: freeze(points.map((v) => freeze([...v]))) }
  if (
    typeof ref === 'string' &&
    /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(ref) &&
    Number.isInteger(index) &&
    range(index, 0, 149)
  )
    return freeze({ ...draft, ref, index })
  if (!schematic && typeof traceId === 'string' && traceId.length > 0 && traceId.length <= 80)
    return freeze({ ...draft, traceId })
}
export function restorePath(route, project, pins, schematic, sheet, layer) {
  if (
    !route ||
    route.revision !== project.revision ||
    route.boardId !== (project.scope?.boardId ?? '') ||
    route.sheet !== (schematic ? (sheet?.id ?? '') : '')
  )
    return null
  const start = route.traceId
    ? closestTrack(
        project.traces.filter((t) => t.id === route.traceId),
        route.points[0],
        1e6,
        layer,
      )
    : pins.find((p) => p.ref === route.ref && p.index === route.index)
  if (
    !start ||
    !samePoint(start.point, route.points[0]) ||
    (!schematic && !start.traceId && !(start.layers?.includes(layer) ?? (layer === 'F' || start.drill)))
  )
    return null
  return { start, points: route.points }
}

function fields(name, value) {
  const result = {}
  if (!value || typeof value !== 'object') return result
  const flat = name === 'pcb' || name === 'schematic'
  const camera = cleanCamera(value.camera, flat)
  if (camera !== undefined) result.camera = camera
  const flags = {
    pcb: ['reverse'],
    schematic: ['reverse'],
    model: ['ghost', 'lid', 'show', 'moving', 'explode'],
    cad: ['visible', 'transparent', 'exploded', 'clipped'],
    scene: ['showShell', 'showWires'],
  }
  for (const key of flags[name]) if (typeof value[key] === 'boolean') result[key] = value[key]
  if (flat) {
    const schematic = name === 'schematic'
    const route = routeSnapshot(value.route, schematic)
    if (route !== undefined) result.route = route
    if (
      (schematic ? ['select', 'pan', 'route'] : ['select', 'pan', 'route', 'via', 'measure']).includes(
        value.tool,
      )
    )
      result.tool = value.tool
    if (copperIds.includes(value.layer)) result.layer = value.layer
    if ((schematic ? [0.5, 1, 2, 5] : [0.05, 0.1, 0.25, 0.5, 1, 1.27, 2.54]).includes(value.grid))
      result.grid = value.grid
    if (range(value.lineWidth, 0.01, 100)) result.lineWidth = value.lineWidth
    if (value.layers && typeof value.layers === 'object') {
      const layers = {}
      for (const k of layerKeys) if (typeof value.layers[k] === 'boolean') layers[k] = value.layers[k]
      if (Object.keys(layers).length) result.layers = freeze(layers)
    }
  }
  if (name === 'scene') {
    if (typeof value.isolate === 'string' && /^@?[a-zA-Z0-9_/-]{0,1164}$/.test(value.isolate))
      result.isolate = value.isolate
    if (Array.isArray(value.hidden))
      result.hidden = freeze(
        value.hidden
          .filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_/-]{1,1164}$/.test(id))
          .slice(0, 256),
      )
  }
  if (name === 'cad') {
    if ([0, 1, 2].includes(value.axis)) result.axis = value.axis
    if (range(value.ratio, 0, 1000)) result.ratio = value.ratio
  }
  return result
}

export function cleanViewState(raw) {
  const next = {}
  for (const name of keys) {
    const value = fields(name, raw?.[name])
    if (Object.keys(value).length) next[name] = freeze(value)
  }
  return freeze(next)
}

const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b)
function listeners() {
  const set = new Set()
  return {
    subscribe(fn) {
      set.add(fn)
      return () => set.delete(fn)
    },
    publish(...args) {
      for (const fn of set) fn(...args)
    },
  }
}
export function createViewState(initial = {}) {
  let data = cleanViewState(initial),
    timer
  const writes = listeners(),
    renders = listeners(),
    incoming = listeners()
  return {
    read: () => data,
    get: (name) => (keys.includes(name) ? data[name] : undefined),
    subscribe: writes.subscribe,
    onReplace: incoming.subscribe,
    onRender: renders.subscribe,
    set(name, value) {
      if (!keys.includes(name)) return
      const delta = fields(name, value)
      const changes = Object.entries(delta).filter(([k, v]) => !equal(data[name]?.[k], v))
      if (!changes.length) return
      data = freeze({ ...data, [name]: freeze({ ...data[name], ...Object.fromEntries(changes) }) })
      if (!timer)
        timer = setTimeout(() => {
          timer = null
          writes.publish()
        }, 80)
      if (changes.some(([key]) => key !== 'camera') || name === 'pcb' || name === 'schematic')
        renders.publish()
    },
    replace(value) {
      const next = cleanViewState(value)
      if (equal(data, next)) return
      clearTimeout(timer)
      timer = null
      const previous = data
      data = next
      // A workspace loaded from another session must not become a local save.
      incoming.publish(data, previous)
      renders.publish()
    },
  }
}

const none = () => () => {}
export function useViewField(store, name, key, initial) {
  const [fallback, assign] = useState(initial)
  const read = () => store?.get(name)?.[key] ?? fallback
  const value = useSyncExternalStore(store?.onRender ?? none, read, read)
  return [
    value,
    (next) => {
      if (!store) {
        assign(next)
        return
      }
      const change = typeof next === 'function' ? next(read()) : next
      store.set(name, { [key]: change })
    },
  ]
}

export function saveOrbit(view) {
  const { camera, controls } = view
  const fit = camera.userData.canvasFit
  if (!fit) return
  return cleanCamera(
    {
      eye: camera.position.toArray(),
      target: controls.target.toArray(),
      zoom: camera.zoom,
      near: camera.near,
      far: camera.far,
      fit,
    },
    false,
  )
}
export function restoreOrbit(view, pose) {
  const p = cleanCamera(pose, false)
  if (!p) return false
  const { element, camera, controls, draw } = view
  if (!element.clientWidth || !element.clientHeight || !camera.userData.canvasFit) return false
  camera.position.fromArray(p.eye)
  controls.target.fromArray(p.target)
  camera.near = p.near
  camera.far = p.far
  camera.zoom = p.zoom
  camera.userData.canvasFit = p.fit
  frameCanvas(camera, controls, element, element.clientWidth, element.clientHeight)
  controls.update()
  draw()
  return true
}

// Register after the first automatic fit. Capture the user's navigation only,
// so hiding a canvas or a remote restore never publishes a spurious change.
export function useOrbitState(store, name, viewer, layout, geometry) {
  const lastLayout = useRef(layout)
  const replacing = useRef(false)
  // Explosion and the first shell display cause automatic framing. Its new
  // target and scale must travel with the flag that triggered that framing.
  useLayoutEffect(() => {
    if (lastLayout.current !== layout && !replacing.current && store && viewer.current) {
      store.set(name, { camera: saveOrbit(viewer.current.orbit) })
    }
    lastLayout.current = layout
  }, [layout, store, name, viewer])
  useLayoutEffect(() => {
    const instance = viewer.current
    if (!instance || !store) return
    replacing.current = false
    const { controls, element } = instance.orbit
    let navigating = false,
      observer,
      frame
    const capture = () => {
      if (navigating) store.set(name, { camera: saveOrbit(instance.orbit) })
    }
    const start = () => {
      navigating = true
    }
    const end = () => {
      capture()
      navigating = false
    }
    const apply = (pose) => {
      observer?.disconnect()
      if (!pose || restoreOrbit(instance.orbit, pose)) return
      // Initially inactive tabs have no dimensions until first revealed.
      observer = new ResizeObserver(() => {
        if (restoreOrbit(instance.orbit, pose)) observer.disconnect()
      })
      observer.observe(element)
    }
    apply(store.get(name)?.camera)
    const unsubscribe = store.onReplace((incoming, old) => {
      if (equal(incoming[name], old[name])) return
      replacing.current = true
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        replacing.current = false
        if (!navigating) apply(store.get(name)?.camera)
      })
    })
    controls.addEventListener('start', start)
    controls.addEventListener('change', capture)
    controls.addEventListener('end', end)
    return () => {
      controls.removeEventListener('start', start)
      controls.removeEventListener('change', capture)
      controls.removeEventListener('end', end)
      cancelAnimationFrame(frame)
      observer?.disconnect()
      unsubscribe()
    }
  }, [store, name, viewer, geometry])
  return (method, ...args) => {
    const instance = viewer.current
    if (!instance) return
    instance[method](...args)
    if (store) store.set(name, { camera: saveOrbit(instance.orbit) })
  }
}
