import { sameScope } from '../src/scope.mjs'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './Workspace.jsx'
import { pending, reviewStatus } from '../src/verification.mjs'

// A single project-scoped subscription keeps the navigation, result view,
// and completion announcement in sync, even after leaving the review page.
export function useReview(project, onMessage) {
  const id = project?.id,
    revision = project?.revision
  const [data, set] = useState(null)
  const sequence = useRef(0)
  const last = useRef(null)
  const sync = useCallback(async () => {
    if (!id) return
    const token = ++sequence.current
    try {
      const runs = await api('/' + id + '/runs')
      if (token === sequence.current) set({ id, runs })
    } catch (e) {
      if (token === sequence.current) set({ id, runs: [], error: e.message })
    }
  }, [id])
  const visible = !!id && data?.id === id
  const runs = visible ? data.runs.filter((r) => sameScope(r.options?.scope, project.scope)) : []
  const scanning = visible && data.runs.some(pending)
  useEffect(() => {
    if (!id) return
    sync()
    const poll = () => {
      if (!document.hidden) sync()
    }
    document.addEventListener('visibilitychange', poll)
    const t = setInterval(poll, scanning ? 850 : 4500)
    return () => {
      sequence.current++
      clearInterval(t)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [sync, scanning, revision])
  const result = useMemo(
    () => (id ? reviewStatus(runs, { id, revision }) : null),
    [data, id, revision, project?.scope],
  )
  useEffect(() => {
    if (!result || !visible || data.error) return
    const prior = last.current
    if (prior?.batch === result.batch && prior?.running && result.finished) {
      onMessage('v' + revision + ' · ' + result.title)
    }
    last.current = result
  }, [result, visible, data, revision, onMessage])
  return {
    runs,
    allRuns: visible ? data.runs : [],
    sync,
    result,
    loading: !visible,
    error: visible && data.error,
  }
}
