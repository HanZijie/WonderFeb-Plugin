import { tr } from './i18n.mjs'
import { BufferGeometry, Float32BufferAttribute, Matrix4, Vector3 } from 'three'

// The same native definition can occur many times and in multiple viewports.
// Share immutable response data, never the renderer-owned GPU resources.
const memory = new Map()
const inFlight = new Map()
const keyOf = (project, geometry, tolerance) => JSON.stringify([project, geometry, tolerance])
const maxValues = 4_000_000
const maxIdleMs = 15 * 60 * 1000
let values = 0
// Reopening an assembly may require OCCT to rebuild several independent
// definitions. Bound the number of outstanding decodes per workbench.
let running = 0
const queued = []
async function requestMesh(request) {
  if (running < 2) running++
  else await new Promise((resolve) => queued.push(resolve))
  try {
    return await request()
  } finally {
    const next = queued.shift()
    if (next) next()
    else running--
  }
}

function validate(geometryId, payload) {
  const { mesh, faces, stats } = payload || {}
  if (!geometryId || payload?.geometryId !== geometryId) throw Error(tr('零件几何已更新，请重新载入'))
  const { vertices, indices, faceIds } = mesh || {}
  if (
    !Array.isArray(vertices) ||
    vertices.length < 9 ||
    vertices.length % 3 ||
    !Array.isArray(indices) ||
    indices.length < 3 ||
    indices.length % 3 ||
    !Array.isArray(faceIds) ||
    faceIds.length !== indices.length / 3 ||
    !Array.isArray(faces) ||
    !faces.length ||
    !vertices.every((v) => Number.isFinite(v) && Number.isFinite(Math.fround(v))) ||
    !indices.every((i) => Number.isInteger(i) && i >= 0 && i < vertices.length / 3) ||
    !faceIds.every((i) => Number.isInteger(i) && i >= 0 && i < faces.length)
  )
    throw Error(tr('原生曲面的网格或面编号无效'))
  return { geometryId, mesh, faces, stats, warnings: payload.warnings || [] }
}

export function rememberNativeMesh(projectId, payload) {
  const data = validate(payload?.geometryId, payload)
  const key = keyOf(projectId, data.geometryId, data.stats?.tolerance)
  const size =
    data.mesh.vertices.length +
    data.mesh.indices.length +
    data.mesh.faceIds.length +
    32 * data.faces.length
  if (size > maxValues) return data
  values -= memory.get(key)?.size || 0
  memory.delete(key)
  memory.set(key, { data, size, touched: Date.now() })
  values += size
  while (values > maxValues || memory.size > 12) {
    const oldest = memory.keys().next().value
    values -= memory.get(oldest).size
    memory.delete(oldest)
  }
  return data
}

export async function fetchNativeMesh(product, doc, api, { warm = true } = {}) {
  const { id, revision } = product
  const { geometryId, stats } = doc.part.native
  const key = keyOf(id, geometryId, stats.tolerance)
  const cached = memory.get(key)
  if (cached) {
    memory.delete(key)
    if (Date.now() - cached.touched <= maxIdleMs) {
      cached.touched = Date.now()
      memory.set(key, cached)
      return cached.data
    }
    values -= cached.size
  }
  if (!inFlight.has(key)) {
    const path =
      '/' +
      encodeURIComponent(id) +
      '/geometry/' +
      encodeURIComponent(doc.id) +
      '?revision=' +
      revision +
      (warm ? '' : '&warm=0')
    const promise = requestMesh(() => api(path))
      .then((data) => {
        if (
          data?.geometryId !== geometryId ||
          (stats.tolerance != null && stats.tolerance !== data.stats?.tolerance)
        )
          throw Error(tr('零件几何已更新，请重新载入'))
        return rememberNativeMesh(id, data)
      })
      .finally(() => inFlight.delete(key))
    inFlight.set(key, promise)
  }
  return inFlight.get(key)
}

// OCCT vertices already use the part's own millimetre frame. Don't translate
// the centroid or flip Y like the sketch adapter. Preserve triangle order.
export function nativeGeometry(mesh) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(mesh.vertices, 3))
  geometry.setIndex(mesh.indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  return geometry
}

// The matrix is transient. An exploded or moving occurrence has a different
// screen pose, but saved picks must remain in the true assembly coordinate frame.
export function worldProjection(hit, precise) {
  const { nativeMatrix, ...reference } = hit
  const frame = new Matrix4().fromArray(nativeMatrix)
  return {
    ...reference,
    localPoint: precise.point,
    localNormal: precise.normal,
    point: new Vector3().fromArray(precise.point).applyMatrix4(frame).toArray(),
    normal: new Vector3().fromArray(precise.normal).transformDirection(frame).toArray(),
    faceIndex: precise.faceIndex ?? hit.faceIndex,
    uv: precise.uv,
  }
}
