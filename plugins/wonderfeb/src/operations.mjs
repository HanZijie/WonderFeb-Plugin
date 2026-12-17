import { landsOn } from './stackup.mjs'
import { padAt } from './geometry.mjs'
export function move(p, ref, x, y, rotation) {
  const c = p.components.find((c) => c.ref === ref)
  if (!c) return p
  const next = { ...c, x, y, rotation: (((rotation ?? c.rotation) % 360) + 360) % 360 }
  const contacts = c.pads.map((pad) => ({ pad, from: padAt(c, pad), to: padAt(next, pad) }))
  const traces = p.traces.map((t) => ({
    ...t,
    points: t.points.map(([a, b], i) => {
      if (i !== 0 && i !== t.points.length - 1) return [a, b]
      const hit = contacts.find(
        ({ pad, from }) =>
          pad.net === t.net &&
          landsOn(p.board, c, pad, t.layer) &&
          Math.hypot(a - from[0], b - from[1]) < 0.001,
      )
      return hit ? hit.to : [a, b]
    }),
  }))
  return { ...p, components: p.components.map((o) => (o === c ? next : o)), traces }
}
export function remove(p, id) {
  return {
    ...p,
    components: p.components.filter((c) => c.ref !== id),
    traces: p.traces.filter((t) => t.id !== id),
  }
}
export function rename(p, ref, newRef) {
  if (ref === newRef) return p
  if (
    !/^[A-Za-z][a-zA-Z0-9_-]{0,29}$/.test(newRef) ||
    p.components.some((o) => o.ref === newRef) ||
    p.traces.some((o) => o.id === newRef)
  )
    throw Error('位号须以字母开头，且不能与现有对象重名')
  return { ...p, components: p.components.map((o) => (o.ref === ref ? { ...o, ref: newRef } : o)) }
}
