import { tr } from './i18n.mjs'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hostFetch, onHostClose } from './host.mjs'
import { hydrateWorkspace, snapshotWorkspace } from './workspaceSnapshot.mjs'

export async function workspaceRequest(id, key, { action = '', body, since } = {}) {
  const q = new URLSearchParams()
  if (key) q.set('binding', key)
  if (since != null) q.set('since', since)
  const raw = body ? JSON.stringify(body) : undefined
  const response = await hostFetch(
    '/api/projects/' + id + '/workspace' + action + (q.size ? '?' + q : ''),
    {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-WonderFeb': '1' },
      body: raw,
      keepalive: !!raw && new TextEncoder().encode(raw).length < 60000,
    },
  )
  const data = await response.json()
  if (!response.ok) throw Object.assign(Error(data.error), { status: response.status })
  return data
}
function randomId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) =>
    x.toString(16).padStart(8, '0'),
  ).join('')
}
// A live editor owns one serial write queue. Independent clients never write
// over a newer checkpoint. Receiving a checkpoint is not itself an edit.
export function useSharedWorkspace({
  initial,
  product,
  workspace,
  ui,
  selection,
  references,
  cadByTab,
  views,
  busy,
  editing,
  replace,
  pause,
}) {
  const current = useRef(null)
  const [error, report] = useState(null)
  const [status, mark] = useState('saved')
  const [controller] = useState(() => {
    const id = product.id,
      key = initial.record.binding?.key
    const clientId = randomId()
    let version = initial.record.version,
      previous = JSON.stringify(initial.record.state),
      next = null
    let writing = null,
      disposed = false,
      conflict = false,
      timer,
      checking = false
    let active = !initial.record.state || initial.explicit
    const send = (options) => workspaceRequest(id, key, options)
    const fault = (e) => {
      if (disposed) return
      conflict = e.status === 409
      report({ text: e.message, conflict })
      mark('error')
    }
    function capture() {
      if (!active || disposed || current.current.busy) return
      const state = snapshotWorkspace(current.current)
      const json = JSON.stringify(state)
      if (json === previous && !writing) {
        next = null
        return
      }
      if (next?.json !== json) next = { state, json }
    }
    function flush() {
      clearTimeout(timer)
      capture()
      if (conflict) return Promise.reject(Error(tr('存在工作区冲突，请先处理')))
      if (writing) return writing.then(() => flush())
      if (!next || disposed) return Promise.resolve()
      const item = next
      next = null
      if (item.json === previous) return Promise.resolve()
      mark('saving')
      writing = send({ body: { version, clientId, state: item.state } })
        .then((reply) => {
          version = reply.version
          previous = item.json
          if (!disposed) {
            report(null)
            mark('saved')
          }
        })
        .catch((e) => {
          next ??= item
          fault(e)
          throw e
        })
        .finally(() => {
          writing = null
        })
      return writing
    }
    const schedule = () => {
      if (disposed || !active || current.current.busy || conflict) return
      capture()
      clearTimeout(timer)
      if (next) timer = setTimeout(() => flush().catch(() => {}), 110)
    }
    function accept(record) {
      const state = current.current
      const restored = hydrateWorkspace(state.product, record)
      if (!restored) throw Error(tr('工作区无有效文档，请刷新后重试'))
      clearTimeout(timer)
      active = false
      next = null
      conflict = false
      version = record.version
      previous = JSON.stringify(record.state)
      report(null)
      mark('saved')
      state.replace(restored)
    }
    async function poll() {
      if (
        disposed ||
        checking ||
        writing ||
        next ||
        conflict ||
        document.hidden ||
        current.current.busy ||
        current.current.editing
      )
        return
      checking = true
      try {
        const record = await send({ since: version })
        if (disposed || writing || next || conflict || current.current.busy || current.current.editing)
          return
        if (!record.enabled) {
          current.current.pause(record)
          return
        }
        if (
          record.version > version &&
          record.state &&
          record.state.revision <= current.current.product.revision
        ) {
          if (record.clientId === clientId) {
            version = record.version
            previous = JSON.stringify(record.state)
          } else accept(record)
        }
      } catch (e) {
        if (e.status === 409) fault(e)
      } finally {
        checking = false
      }
    }
    const leave = () => {
      flush().catch(() => {})
    }
    const visibility = () => (document.hidden ? leave() : poll())
    const intent = () => {
      active = true
    }
    const events = ['pointerdown', 'wheel', 'keydown', 'input', 'change', 'drop']
    return {
      schedule,
      intent,
      flush,
      poll,
      async retry(overwrite = false) {
        if (conflict) {
          const record = await send({})
          if (!record.enabled) {
            current.current.pause(record)
            return
          }
          if (!overwrite) {
            accept(record)
            return
          }
          if (record.state?.revision > current.current.product.revision)
            throw Error(tr('请等设计更新后再次保存'))
          version = record.version
          previous = JSON.stringify(record.state)
          conflict = false
        }
        active = true
        await flush()
      },
      async disable() {
        await flush()
        const record = await send({ action: '/switch', body: { enabled: false } })
        current.current.pause(record)
      },
      listen() {
        disposed = false
        const release = onHostClose(flush)
        for (const type of events)
          document.addEventListener(type, intent, { capture: true, passive: true })
        window.addEventListener('pagehide', leave)
        document.addEventListener('visibilitychange', visibility)
        window.addEventListener('focus', poll)
        const ticker = setInterval(poll, 1350)
        return () => {
          release()
          for (const type of events) document.removeEventListener(type, intent, true)
          clearInterval(ticker)
          clearTimeout(timer)
          window.removeEventListener('pagehide', leave)
          document.removeEventListener('visibilitychange', visibility)
          window.removeEventListener('focus', poll)
          disposed = true
        }
      },
    }
  })
  useLayoutEffect(() => {
    current.current = {
      product,
      workspace,
      selection,
      references,
      ui,
      cadByTab: cadByTab.current,
      views: views.current,
      busy,
      editing,
      replace,
      pause,
    }
  })
  useEffect(() => controller.listen(), [controller])
  useLayoutEffect(() => {
    const off = []
    const kept = new Set(workspace.tabs.map((t) => t.key))
    for (const [key, view] of views.current) {
      if (!kept.has(key)) {
        views.current.delete(key)
        continue
      }
      off.push(view.subscribe(controller.schedule))
      const mask = cadByTab.current.get(key)?.visibility
      if (mask) off.push(mask.subscribe(controller.schedule))
    }
    controller.schedule()
    return () => off.forEach((fn) => fn())
  }, [controller, workspace, ui, selection, references, busy, views, cadByTab])
  return {
    error,
    status,
    intent: controller.intent,
    flush: controller.flush,
    retry: controller.retry,
    disable: controller.disable,
  }
}
