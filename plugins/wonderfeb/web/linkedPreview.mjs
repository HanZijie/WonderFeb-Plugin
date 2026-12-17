import { recompute } from '../src/parts.mjs'

// During a drag only transforms and guides change. The solid is rebuilt
// once after a successful save, against the saved document revision.
export function linkedPreview(source, drag) {
  if (!source || !drag || source.scope?.boardId !== drag.scope?.boardId) return null
  const byRef = new Map(drag.components.map((c) => [c.ref, c]))
  const deltas = new Map()
  const components = source.components.map((c) => {
    const moved = byRef.get(c.ref)
    if (!moved || (c.x === moved.x && c.y === moved.y)) return c
    deltas.set(c.ref, [moved.x - c.x, c.y - moved.y])
    return { ...c, x: moved.x, y: moved.y }
  })
  if (!deltas.size) return null
  const result = recompute({ ...source, components })
  const { board: b, enclosure: e } = result
  const bottom = -e.standoff - b.thickness
  const openings = (e.cutouts || [])
    .filter((h) => deltas.has(h.ref))
    .map((h) => {
      const { side, width, height, offset, z, ref } = h
      const sign = side === 'left' || side === 'front' ? -1 : 1
      const [center, size] =
        side === 'lid'
          ? [
              [offset, -z, bottom + e.height + e.wall / 2],
              [width, height, e.wall],
            ]
          : ['left', 'right'].includes(side)
            ? [
                [(sign * (e.width + e.wall)) / 2, -offset, bottom + z],
                [e.wall, width, height],
              ]
            : [
                [offset, (sign * (e.depth + e.wall)) / 2, bottom + z],
                [width, e.wall, height],
              ]
      return { side, ref, center, size, offset, z }
    })
  return { project: result, deltas, openings }
}
