import { tr } from './i18n.mjs'
import { useEffect, useRef, useState, useCallback } from 'react'
import { mergeView } from '../src/product.mjs'
import { api } from './Workspace.jsx'

// Exactly one revision queue for the entire product. Canvas updates may be
// optimistic, but only the store assigns final design version numbers.
export default function useProduct(initial, message, adoptScope) {
  const [product, show] = useState(initial),
    [busy, write] = useState(false),
    [fault, fail] = useState('')
  const undo = useRef([]),
    redo = useRef([]),
    latest = useRef(product),
    queue = useRef(Promise.resolve()),
    pending = useRef(0),
    blocked = useRef(false)
  const base = '/' + product.id + '/product'
  const set = (next) => {
    latest.current = next
    show(next)
  }
  const saved = (before, next) => {
    if (before.revision + 1 === next.revision)
      undo.current = [...undo.current.slice(-79), before.revision]
    else undo.current = []
    redo.current = []
  }
  const refresh = useCallback(async () => {
    const data = await api(base)
    blocked.current = false
    fail('')
    undo.current = []
    redo.current = []
    queue.current = Promise.resolve()
    set(data)
  }, [base])
  useEffect(() => {
    let live = true
    const t = setInterval(async () => {
      if (
        document.hidden ||
        document.activeElement?.matches('input,textarea,select') ||
        document.querySelector('[role=dialog]') ||
        blocked.current ||
        pending.current
      )
        return
      try {
        const before = latest.current
        const rev = (await api(base + '/head')).revision
        if (rev > before.revision) {
          const data = await api(base)
          if (live && latest.current === before && !pending.current && !blocked.current) {
            undo.current = []
            redo.current = []
            queue.current = Promise.resolve()
            set(data)
            message(data.author + tr(' 已更新项目 · v') + data.revision)
          }
        }
      } catch {}
    }, 2200)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [base, message])
  const change = (tab, next, note) => {
    if (blocked.current) {
      message(tr('请先处理未保存的修改'))
      return false
    }
    const before = latest.current
    if (next.id !== before.id || next.revision !== before.revision) {
      message(tr('设计有更新，请重试'))
      return false
    }
    const scope = { ...next.scope }
    let optimistic
    try {
      optimistic = mergeView(before, next, scope)
      if (optimistic.enclosures.length > before.enclosures.length)
        scope.enclosureId = optimistic.enclosures[0].id
      if (optimistic.simulations.length > before.simulations.length)
        scope.simulationId = optimistic.simulations[0].id
    } catch (e) {
      message(e.message)
      return false
    }
    set({ ...before, ...optimistic, revision: before.revision + 1 })
    adoptScope(tab, scope)
    pending.current++
    write(true)
    queue.current = queue.current
      .then(async () => {
        if (blocked.current) return
        await api('/' + before.id, 'PUT', {
          revision: before.revision,
          project: { ...next, editSheetId: tab.view === 'schematic' ? tab.sheet : undefined },
          note: typeof note === 'string' ? note : tr('编辑设计'),
        })
        saved(before, { revision: before.revision + 1 })
        if (pending.current === 1) {
          const canonical = await api(base + '?revision=' + (before.revision + 1))
          if (latest.current.revision === canonical.revision) set(canonical)
        }
      })
      .catch((e) => {
        blocked.current = true
        fail(e.message)
      })
      .finally(() => {
        if (!--pending.current) write(false)
      })
    return true
  }
  const atomic = async (fn) => {
    if (pending.current || blocked.current) throw Error(tr('请先完成当前设计的保存'))
    const before = latest.current
    if (before.revision !== product.revision) throw Error(tr('项目版本已变化，请重试'))
    pending.current++
    write(true)
    try {
      const data = await fn(before)
      set(data)
      return data
    } catch (e) {
      if (e.status === 409) await refresh()
      throw e
    } finally {
      pending.current--
      write(false)
    }
  }
  const mutate = (url, body) =>
    atomic(async (before) => {
      const data = await api(base + url, 'POST', { revision: before.revision, ...body })
      saved(before, data)
      return data
    })
  const onEdit = (operations, note) => mutate('', { operations, note })
  const restore = (restore, doc) => mutate('/restore', { restore, doc })
  const adopted = async (next, tab) => {
    if (next.id !== product.id) return
    try {
      const data = next.schemaVersion === 2 ? next : await api(base + '?revision=' + next.revision)
      if (latest.current.revision >= data.revision) return
      saved(latest.current, data)
      if (next.scope && tab) adoptScope(tab, next.scope)
      set(data)
      message(tr('已应用 v') + data.revision + tr(' · 可撤销'))
    } catch (e) {
      blocked.current = true
      fail(e.message)
    }
  }
  const travel = async (back) => {
    const from = back ? undo : redo,
      to = back ? redo : undo
    if (!from.current.length) return
    try {
      await atomic(async (before) => {
        const data = await api(base + '/restore', 'POST', {
          revision: before.revision,
          restore: from.current.at(-1),
        })
        from.current.pop()
        to.current.push(before.revision)
        return data
      })
    } catch (e) {
      message(e.message)
    }
  }
  return {
    product,
    latest,
    busy,
    fault,
    change,
    onEdit,
    applyGeometry: (body) =>
      atomic(async (before) => {
        if (before.revision !== body.revision) throw Error(tr('项目版本已变化，请重新预览'))
        const updated = await api('/' + before.id + '/geometry', 'POST', { ...body, commit: true })
        saved(before, updated)
        return updated
      }),
    adopted,
    refresh,
    travel,
    restore,
    canUndo: !!undo.current.length,
    canRedo: !!redo.current.length,
    onHistory: (id) => api(base + '/history?doc=' + encodeURIComponent(id)),
    onRestore: (id, revision) => restore(revision, id),
  }
}
