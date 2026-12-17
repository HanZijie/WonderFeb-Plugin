import { useSyncExternalStore } from 'react'

// View state is local to the mounted project. Only the tree, property toggle
// and active renderer subscribe. A click never replays a design command.
const empty = new Map()
const initial = () => empty
const noop = () => () => {}
export function createVisibility() {
  let overrides = empty
  const listeners = new Set()
  const publish = (next) => {
    overrides = next
    for (const fn of listeners) fn()
  }
  return {
    read: () => overrides,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    hide(id, hidden, baseline = false) {
      const next = new Map(overrides)
      if (hidden === baseline) next.delete(id)
      else next.set(id, hidden)
      publish(next)
    },
    replace(entries) {
      if (JSON.stringify([...overrides]) !== JSON.stringify(entries)) publish(new Map(entries))
    },
    reset() {
      if (overrides.size) publish(empty)
    },
  }
}
export function useVisibility(store) {
  return useSyncExternalStore(store?.subscribe ?? noop, store?.read ?? initial, initial)
}
export function isHidden(overrides, body) {
  return overrides.get(body.sourceId ?? body.name) ?? !!body.hidden
}
