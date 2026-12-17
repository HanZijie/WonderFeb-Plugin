// Coordinates are measured from the top left in millimetres, clockwise.
export function padAt(c, p) {
  const { x, y } = p
  const [dx, dy] = [
    [x, y],
    [-y, x],
    [-x, -y],
    [y, -x],
  ][(((c.rotation / 90) % 4) + 4) % 4]
  return [+(c.x + dx).toFixed(6), +(c.y + dy).toFixed(6)]
}
export function bounds(c) {
  const [w, d] = c.rotation % 180 ? [c.d, c.w] : [c.w, c.d]
  return { left: c.x - w / 2, top: c.y - d / 2, right: c.x + w / 2, bottom: c.y + d / 2 }
}
