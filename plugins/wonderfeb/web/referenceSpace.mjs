import { Vector3 } from 'three'

// Adapters stay with the existing renderer. A reference never owns the mesh or
// triggers a second scene render. The overlay is updated after the camera draws.
const surfaces = new WeakMap()
const sampleReaders = new WeakMap()
export function setSampleReader(el, read) {
  if (el) sampleReaders.set(el, read)
}
export function registerSpace(el, controls, pick, locate) {
  const camera = controls.object
  el.setAttribute('data-wf-space', '')
  const adapter = {
    read(e) {
      const hit = pick(e)
      if (hit) return hit
      const rect = el.getBoundingClientRect()
      const p = new Vector3(
        (2 * (e.clientX - rect.left)) / rect.width - 1,
        1 - (2 * (e.clientY - rect.top)) / rect.height,
        controls.target.clone().project(camera).z,
      ).unproject(camera)
      return { kind: 'point', space: 'focal-mm', point: p.toArray() }
    },
    project(r, rect) {
      const p = new Vector3(...r.point)
      if (r.space !== 'focal-mm' && !locate(r, p)) return null
      p.project(camera)
      if (Math.abs(p.z) > 1) return null
      return [rect.left + ((p.x + 1) * rect.width) / 2, rect.top + ((1 - p.y) * rect.height) / 2]
    },
  }
  surfaces.set(el, adapter)
  return {
    draw() {
      el.dispatchEvent(new Event('wf-draw', { bubbles: true }))
    },
    select(e) {
      const hit = pick(e)
      if (hit)
        el.dispatchEvent(
          new CustomEvent('wf-surface-hit', {
            bubbles: true,
            detail: { hit, x: e.clientX, y: e.clientY },
          }),
        )
      return hit
    },
    dispose() {
      surfaces.delete(el)
    },
  }
}

export function hitNormal(hit) {
  return hit.face.normal.clone().transformDirection(hit.object.matrixWorld).toArray()
}

export const canvasSelector = '[data-wf-space],.bl-surface,[data-wf-plot]'
function matrix(el) {
  return (el.matches('.bl-surface') ? el.querySelector(':scope > g[transform]') : el)?.getScreenCTM()
}
export function referenceAt(el, e) {
  if (surfaces.has(el)) return surfaces.get(el).read(e)
  if (el.matches('.engDiagram')) {
    const rect = el.getBoundingClientRect()
    return {
      kind: 'point',
      space: 'canvas',
      plot: 'diagram',
      point: [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height],
    }
  }
  const transform = matrix(el)
  if (!transform) return null
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(transform.inverse())
  const point = [p.x, p.y]
  if (el.matches('.bl-surface,.engBoard')) {
    const target = e.target?.closest('[data-ref],[data-trace]')
    const ref = target?.dataset.ref ?? target?.dataset.trace
    return {
      kind: ref ? 'object' : 'point',
      ref,
      point,
      plot: el.dataset.wfPlot || undefined,
      space: el.closest('.bl-pcb,.engBoard') ? 'board-mm' : 'schematic',
    }
  }
  return {
    kind: 'point',
    space: 'chart',
    point,
    plot: el.dataset.wfPlot || undefined,
    sample: sampleReaders
      .get(el)?.(p.x)
      ?.replace(/[\u0000-\u001f\u007f]/g, ' ')
      .slice(0, 240),
  }
}
export function projectReference(el, r, rect) {
  if (surfaces.has(el)) return surfaces.get(el).project(r, rect)
  if (el.matches('.engDiagram'))
    return [rect.left + rect.width * r.point[0], rect.top + rect.height * r.point[1]]
  const transform = matrix(el)
  if (!transform || (r.plot && r.plot !== el.dataset.wfPlot)) return null
  const p = new DOMPoint(...r.point).matrixTransform(transform)
  return [p.x, p.y]
}
