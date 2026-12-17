import { MeshBVH } from 'three-mesh-bvh'

// Share one index across all instances of an immutable mesh. Never reorder its
// triangles: their original numbers address the kernel's triangle-to-face map.
const trees = new WeakMap()
function dropTree({ target }) {
  trees.delete(target)
  target.removeEventListener('dispose', dropTree)
}
function indexMesh(mesh) {
  if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh) return
  const g = mesh.geometry
  if ((g.index?.count ?? g.attributes.position?.count ?? 0) < 3072 || trees.has(g)) return
  const tree = new MeshBVH(g, { indirect: true })
  trees.set(g, tree)
  g.addEventListener('dispose', dropTree)
}
export function indexPickMeshes(root) {
  root.traverse(indexMesh)
}

const byDistance = (a, b) => a.distance - b.distance
export function castVisible(ray, roots, recursive = true, clip = null) {
  const hits = []
  // A section can expose the second or a later crossing of the same body.
  // Restrict only the BVH query, leaving the caller's raycaster unchanged.
  const query = { ray: ray.ray, near: ray.near, far: ray.far, firstHitOnly: !clip }
  const visit = (el) => {
    if (!el.isMesh || !el.visible || !el.layers.test(ray.layers)) return
    const tree = trees.get(el.geometry)
    if (tree) tree.raycastObject3D(el, query, hits)
    else el.raycast(ray, hits)
  }
  for (const root of roots) {
    if (recursive) root.traverseVisible(visit)
    else visit(root)
  }
  return (clip ? hits.filter((h) => clip.distanceToPoint(h.point) >= 0) : hits).sort(byDistance)
}

// Keep the original PointerEvent for the canvas and the reference layer so
// their per-event hit cache stays shared. A click must never wait for a frame.
export function frameHover(draw) {
  let pending, frame
  return {
    move(e) {
      pending = e
      if (frame != null) return
      frame = requestAnimationFrame(() => {
        frame = null
        const current = pending
        pending = null
        draw(current)
      })
    },
    cancel() {
      if (frame != null) cancelAnimationFrame(frame)
      pending = frame = null
    },
  }
}

// Percentages inside translate() use the label's own size. Clamp against
// the viewport without synchronous layout reads on each pointer move.
export function showPickTip(tip, text, x, y, w, h) {
  if (tip.hidden) tip.hidden = false
  if (tip.textContent !== text) tip.textContent = text
  tip.style.left = tip.style.top = '0'
  tip.style.transform =
    'translate(clamp(4px,' +
    (x + 12) +
    'px,calc(' +
    (w - 4) +
    'px - 100%)),clamp(4px,' +
    (y + 12) +
    'px,calc(' +
    (h - 4) +
    'px - 100%)))'
}
