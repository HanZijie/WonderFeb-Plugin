// OrbitControls owns mouse orbiting, single-touch rotation and ordinary mouse
// wheels. The three orthographic canvases share a movable target. In particular
// pinching away from the centre must not move that target toward the cursor.
export function installOrbitGestures(controls, { cancel } = {}) {
  const el = controls.domElement
  const camera = controls.object
  const touches = new Map()
  let primary,
    pair,
    consumed = false,
    gestureScale = 0,
    panUntil = -1
  controls.zoomToCursor = false
  controls.screenSpacePanning = true

  function pan(dx, dy) {
    if (!controls.enablePan || !(dx || dy) || !el.clientWidth || !el.clientHeight) return
    camera.updateMatrixWorld()
    controls.pan(dx, dy)
  }
  function scale(factor) {
    if (controls.enableZoom && factor > 0 && Number.isFinite(factor) && factor !== 1)
      controls.dollyOut(factor)
  }
  // Match the lifecycle useOrbitState already observes. The controls perform
  // the zoom clamping and issue their normal change event to the renderer.
  const start = () => controls.dispatchEvent({ type: 'start' })
  const end = () => controls.dispatchEvent({ type: 'end' })
  function claim(e) {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  function wheel(e) {
    if (!controls.enabled || touches.size) return
    if (gestureScale) return claim(e) // WebKit may also emit a wheel while pinching.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1
    if (e.ctrlKey) {
      // Chromium sends trackpad magnification as a Ctrl+wheel in log space.
      claim(e)
      panUntil = -1
      start()
      scale(Math.exp(Math.max(-4, Math.min(4, -e.deltaY * unit * 0.01))))
      end()
      return
    }
    // A horizontal swipe often ends with vertical-only momentum samples.
    // Keep those in the same pan instead of unexpectedly zooming at release.
    const momentum = e.deltaMode === 0 && Math.abs(e.deltaY) < 50 && e.timeStamp <= panUntil
    if (e.deltaX || e.shiftKey || momentum) {
      claim(e)
      panUntil = e.timeStamp + 160
      const horizontal = e.shiftKey && !e.deltaX
      start()
      pan(-(horizontal ? e.deltaY : e.deltaX) * unit, horizontal ? 0 : -e.deltaY * unit)
      end()
    } else panUntil = -1
  }
  function gesture(e) {
    if (e.type === 'gesturestart') {
      if (!controls.enabled || touches.size || gestureScale) return
      panUntil = -1
      gestureScale = e.scale || 1
      start()
    }
    if (!gestureScale) return
    claim(e)
    if (e.type === 'gestureend') {
      gestureScale = 0
      end()
    } else if (controls.enabled && e.scale > 0) {
      scale(e.scale / gestureScale)
      gestureScale = e.scale
    }
  }
  function midpoint() {
    const [a, b] = touches.values()
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      zoom: camera.zoom,
    }
  }
  function down(e) {
    if (!touches.size) consumed = false
    if (e.pointerType !== 'touch' || gestureScale) return
    if (!touches.size) {
      if (!controls.enabled) return
      primary = e.pointerId
      panUntil = -1
    }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (touches.size === 1) return
    // The second pointer never starts a part drag or enters OrbitControls.
    // Cancel an existing part drag before re-capturing its released pointer.
    claim(e)
    if (!consumed) {
      consumed = true
      cancel?.()
    }
    if (touches.size === 2) start()
    for (const id of touches.keys()) {
      if (!el.hasPointerCapture(id)) el.setPointerCapture(id)
    }
    pair = touches.size === 2 ? midpoint() : null
  }
  function move(e) {
    if (!touches.has(e.pointerId)) return
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (!consumed) return
    claim(e)
    if (!pair || !controls.enabled) return
    const next = midpoint()
    // Browsers deliver the fingers one at a time. Refer both pan deltas to
    // the same initial scale so symmetric pinches have zero cumulative drift.
    const k = camera.zoom / pair.zoom
    pan((next.x - pair.x) * k, (next.y - pair.y) * k)
    scale((pair.zoom * next.distance) / (pair.distance * camera.zoom))
    pair.x = next.x
    pair.y = next.y
  }
  function up(e) {
    if (!touches.delete(e.pointerId) || !consumed) return
    // Let the first pointer reach OrbitControls' document-level release handler.
    // Caller checks consumed() for that release so it cannot commit a selection.
    if (e.pointerId !== primary) claim(e)
    pair = touches.size === 2 ? midpoint() : null
    if (!touches.size) end()
  }
  const handlers = {
    wheel,
    gesturestart: gesture,
    gesturechange: gesture,
    gestureend: gesture,
    pointerdown: down,
    pointermove: move,
    pointerup: up,
    pointercancel: up,
    lostpointercapture: up,
    click(e) {
      if (consumed) claim(e)
    },
    dblclick(e) {
      if (consumed) claim(e)
    },
  }
  for (const [type, handler] of Object.entries(handlers))
    el.addEventListener(type, handler, { capture: true, passive: false })
  return {
    consumed: () => consumed,
    dispose() {
      for (const [type, handler] of Object.entries(handlers)) el.removeEventListener(type, handler, true)
      for (const id of touches.keys()) if (el.hasPointerCapture(id)) el.releasePointerCapture(id)
      if (gestureScale || (consumed && touches.size)) end()
      touches.clear()
      pair = null
      consumed = false
    },
  }
}
