import { outlineProbe, isShaped } from './outline.mjs'
// Centered on the PCB, +Y upward, matching the 3D scene and STL coordinates.
export function mountingPostLayout({ components, board, enclosure }) {
  const posts = [],
    skipped = []
  if (enclosure.standoff <= 0) return { posts, skipped }
  const probe = isShaped(board) ? outlineProbe(board) : null
  const shell = enclosure.followBoard
    ? outlineProbe(board, (enclosure.width - board.width) / 2, (enclosure.depth - board.depth) / 2, false)
    : null
  for (const c of components) {
    if (c.kind !== 'HOLE') continue
    const x = c.x - board.width / 2,
      y = board.depth / 2 - c.y
    // Nominal pilot diameter = 80% of the mounting hole diameter.
    const radius = c.w / 2 + Math.min(1.2, enclosure.wall)
    if (
      (probe && probe([c.x, c.y]) <= c.w / 2 + 0.001) ||
      (shell && shell([c.x, c.y]) <= radius + 0.01) ||
      Math.abs(x) + radius >= enclosure.width / 2 ||
      Math.abs(y) + radius >= enclosure.depth / 2 ||
      posts.some((p) => Math.hypot(x - p.x, y - p.y) <= radius + p.radius + 0.01)
    ) {
      skipped.push(c.ref)
      continue
    }
    posts.push({ ref: c.ref, x, y, radius, boreRadius: c.w * 0.4 })
  }
  return { posts, skipped }
}
