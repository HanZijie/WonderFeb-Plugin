import { tr } from './i18n.mjs'
import { sameScope, scopeQuery } from '../src/scope.mjs'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createVisibility } from './visibility.mjs'
import { geometryKey, lockOnly } from '../src/cad-key.mjs'
import { api } from './Workspace.jsx'
import { preview } from '../src/edit.mjs'
import { resolveParts } from '../src/parts.mjs'
import { pending } from '../src/verification.mjs'

// The draft is an ordered command list bound to a single immutable revision.
// A completed native rebuild is adoptable only for the same command list.
export function useCad({
  previewJob,
  initialHidden,
  initialDraft,
  initialVisibility,
  project: p,
  mode,
  selected,
  onSelect,
  go,
  onMessage,
  busy,
  afterApply,
  review,
}) {
  const id = p ? p.id + '/' + scopeQuery(p.scope) : null,
    path = '/' + p?.id + '/runs'
  const [edit, draft] = useState(() => (initialDraft && id ? { id, ...initialDraft } : null)),
    [history, redo] = useState([]),
    [render, display] = useState(null),
    [error, fail] = useState(''),
    [waiting, wait] = useState(false)
  const [before, compare] = useState(!!initialDraft?.before),
    [dialog, modal] = useState(null)
  const serial = useRef(0),
    last = useRef(null)
  const ops = edit && edit.id === id ? edit.ops : []
  const baseline = useMemo(
    () => p && JSON.stringify([p.board, p.components, p.traces, p.mechanical, p.enclosure, p.simulation]),
    [p],
  )
  const stale = !!(ops.length && edit.revision !== p.revision && edit.baseline !== baseline)
  const current = render && render.id === id && render?.revision === p?.revision ? render : null
  const visibility = useMemo(() => {
    const state = createVisibility()
    if (initialVisibility) state.replace(initialVisibility)
    else for (const k of initialHidden ?? []) state.hide(k, true)
    return state
  }, [id])
  const key = useMemo(() => geometryKey(ops), [edit, id])
  const operationsKey = JSON.stringify(ops)
  const evaluated = useMemo(() => {
    if (!p || stale || !ops.length) return { model: p }
    try {
      return { model: preview(p, ops) }
    } catch (e) {
      return { model: p, invalid: e.message }
    }
  }, [p, operationsKey, stale])
  const { model, invalid } = evaluated
  const objects = useMemo(() => (model ? resolveParts(model) : []), [model])
  const exact = current?.key === key ? current : null
  const ready = exact?.run.state === 'done' && exact.run.result
  const onlyLocks = !!ops.length && key === '[]'
  const canApply = !!ops.length && !invalid && !stale && (onlyLocks || !!ready?.candidate)
  const [active, setActive] = useState(null)
  const opened = useRef('')
  const restoring = useRef(!!initialDraft)
  useEffect(() => {
    serial.current++
    display((prev) => (prev?.id === id ? prev : null))
    if (edit?.id === id && edit.revision !== p.revision && !stale)
      draft({ ...edit, revision: p.revision, baseline })
    fail('')
    setActive(null)
    wait(false)
    last.current = null
    modal(null)
    if (!restoring.current) compare(false)
    if (edit?.id !== id) {
      draft(null)
      redo([])
    }
  }, [id, p?.revision])
  const stage = (commands, replace = false) => {
    try {
      if (stale && !replace) throw Error(tr('请先放弃过期草稿'))
      if (replace && ops.length) throw Error(tr('已有机械草稿，请先采用或放弃'))
      const additions = Array.isArray(commands) ? commands : [commands]
      const list = replace ? additions : ops.concat(additions)
      const next = preview(p, list)
      if (JSON.stringify(next) === JSON.stringify(model)) throw Error(tr('没有变化'))
      draft({ id, revision: p.revision, baseline, ops: list })
      redo([])
      fail('')
      if (additions.every(lockOnly)) return true
      compare(false)
      const op = additions.at(-1)
      if (op.op === 'create_part') onSelect(next.mechanical.parts.at(-1).id)
      else if (op.op === 'remove_part') onSelect('board')
      else if (op.op === 'set_outline') onSelect('board')
      else if (op.op === 'create_enclosure') onSelect('base')
      else if (op.id) onSelect(op.id)
      go('cad')
      return true
    } catch (e) {
      fail(e.message)
      onMessage(e.message)
      return false
    }
  }
  const reset = () => {
    draft(null)
    redo([])
    fail('')
    compare(false)
    last.current = null
  }
  const undo = () => {
    if (!ops.length || stale) return
    redo([...history, ops.at(-1)])
    draft({ ...edit, ops: ops.slice(0, -1) })
    compare(false)
  }
  const restore = () => {
    if (!history.length || stale || edit?.revision !== p.revision) return
    draft({ ...edit, ops: ops.concat(history.at(-1)) })
    redo(history.slice(0, -1))
    compare(false)
  }
  const loadJob = async (run, token) => {
    while (pending(run)) {
      if (serial.current !== token) return
      setActive(run.job)
      await new Promise((r) => setTimeout(r, 550))
      if (serial.current !== token) return
      run = await api(path + '/' + run.job + '?detail=0')
    }
    if (run.state !== 'done') throw Error(run.summary || tr('实体重建失败'))
    return api(path + '/' + run.job)
  }
  // Pre-0.4.2 results omitted initially hidden bodies entirely. Refresh that
  // geometry once when opening the legacy result, never on an eye click.
  const cacheComplete = (result) => {
    if (!result?.bodies) return true
    const names = new Set(result.meshes?.map((o) => o.name))
    return result.bodies.every((b) => !b.hidden || names.has(b.name))
  }
  const importJob = async (jobId) => {
    if (!jobId || ops.length || waiting) return
    const token = ++serial.current
    wait(true)
    fail('')
    try {
      const run = await api(path + '/' + jobId + '?detail=0')
      if (
        !sameScope(p.scope, run.options?.scope) ||
        run.engine !== 'solidcraft' ||
        run.revision !== p.revision ||
        !run.options?.operations?.length
      )
        throw Error(tr('提案已过期或不属于此版本'))
      const finished = await loadJob(run, token)
      if (serial.current !== token) return
      if (!finished.result?.candidate) throw Error(tr('没有可用的候选方案'))
      const list = finished.options.operations
      preview(p, list)
      draft({ id, revision: p.revision, baseline, ops: list })
      if (cacheComplete(finished.result))
        display({ id, revision: p.revision, key: geometryKey(list), run: finished })
      else {
        display(null)
        last.current = null
      }
      compare(false)
      redo([])
      modal(null)
    } catch (e) {
      if (serial.current === token) {
        fail(e.message)
        onMessage(e.message)
      }
    } finally {
      if (serial.current === token) {
        wait(false)
        setActive(null)
      }
    }
  }
  const run = async (force = true, motion = null) => {
    if (waiting || busy || stale || invalid || !p) return
    const token = ++serial.current
    wait(true)
    fail('')
    if (!restoring.current) compare(false)
    restoring.current = false
    const signature = id + '/' + p.revision + '/' + key
    last.current = signature
    try {
      let job
      if (!force) {
        job = review.runs.find(
          (x) =>
            x.revision === p.revision &&
            x.engine === 'solidcraft' &&
            !x.options?.motion &&
            (x.state === 'done' || pending(x)) &&
            geometryKey(x.options?.operations ?? []) === key &&
            (key === '[]' || x.options?.verify !== false),
        )
      }
      if (!job)
        job = await api(path, 'POST', {
          engine: 'solidcraft',
          scope: p.scope,
          revision: p.revision,
          options: { operations: ops, verify: true, ...(motion ? { motion } : {}) },
        })
      let finished = await loadJob(job, token)
      if (serial.current !== token) return
      if (!cacheComplete(finished.result)) {
        const fresh = await api(path, 'POST', {
          engine: 'solidcraft',
          scope: p.scope,
          revision: p.revision,
          options: { operations: ops, verify: true },
        })
        finished = await loadJob(fresh, token)
        if (serial.current !== token) return
        if (!cacheComplete(finished.result)) throw Error(tr('旧服务未提供隐藏实体，请更新工作台服务'))
      }
      display({ id, revision: p.revision, key, run: finished })
      review.sync()
    } catch (e) {
      if (serial.current === token) fail(e.message)
    } finally {
      if (serial.current === token) {
        wait(false)
        setActive(null)
      }
    }
  }
  useEffect(() => {
    if (mode !== 'cad' || !p || busy || waiting || stale || invalid || review.loading || ready) return
    if (previewJob && opened.current !== previewJob) {
      opened.current = previewJob
      importJob(previewJob)
      return
    }
    if (last.current === id + '/' + p.revision + '/' + key) return
    const timer = setTimeout(() => run(false), ops.length ? 700 : 100)
    return () => clearTimeout(timer)
  }, [mode, id, p?.revision, key, busy, waiting, stale, review.loading, ready])
  const cancel = async () => {
    if (active)
      try {
        await api(path + '/' + active + '/cancel', 'POST', {})
      } catch (e) {
        onMessage(e.message)
      }
  }
  const commit = async () => {
    if (busy || waiting || !canApply) return
    wait(true)
    try {
      const next = onlyLocks
        ? await api('/' + p.id, 'PUT', {
            revision: p.revision,
            project: model,
            note: tr('更新零件锁定状态'),
          })
        : await api(path + '/' + exact.run.job + '/apply', 'POST', {
            revision: p.revision,
            operations: ops,
          })
      reset()
      afterApply(next)
      if (!exact) return
      display({
        id,
        revision: next.revision,
        key: '[]',
        run: { ...exact.run, result: { ...ready, candidate: null, previousMeshes: null } },
      })
    } catch (e) {
      fail(e.message)
      onMessage(e.message)
    } finally {
      wait(false)
    }
  }
  return {
    savedDraft: ops.length
      ? { revision: stale ? edit.revision : p.revision, ops, before, job: exact?.run?.job }
      : undefined,
    importJob,
    visibility,
    canApply,
    ops,
    stale,
    model,
    objects,
    ready,
    render: render?.id === id ? render : null,
    rebase: () => {
      if (!stale) return
      try {
        preview(p, ops)
        draft({ ...edit, baseline, revision: p.revision })
        redo([])
        fail('')
        last.current = null
        onMessage(tr('已在当前设计上重放草稿，请重新确认'))
      } catch (e) {
        onMessage(e.message)
      }
    },
    waiting,
    error: invalid || error,
    active,
    run,
    cancel,
    commit,
    stage,
    reset,
    undo,
    restore,
    canRedo: history.length > 0,
    dialog,
    modal,
    before,
    compare,
    selected: selected || 'board',
    onSelect,
  }
}
