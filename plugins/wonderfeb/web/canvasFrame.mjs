// Fit inside the visible area, without cutting off the canvas or changing
// hit testing. Resize relative to the fit zoom, so repeatedly switching
// aspect ratios doesn't accumulate shrinkage or reset a user's zoom.
export function frameCanvas(camera, controls, element, width, height, bounds) {
  const previous = camera.userData.canvasFit
  const fit = bounds ?? previous
  if (!fit) return
  const scale = bounds ? 1 : camera.zoom / previous.zoom
  const narrow = width < 366 && !element.closest('.engines')
  const top = Math.min(height * 0.32, narrow ? 127 : fit.top)
  const bottom = Math.min(height * 0.32, fit.top)
  const shift = (bottom - top) / 2
  const zoom = Math.min((width * fit.fill) / fit.x, (height - top - bottom) / fit.y)
  camera.userData.canvasFit = { ...fit, zoom }
  camera.zoom = Math.max(controls.minZoom, Math.min(controls.maxZoom, zoom * scale))
  if (shift) camera.setViewOffset(width, height, 0, shift, width, height)
  else camera.clearViewOffset()
  camera.updateProjectionMatrix()
}
