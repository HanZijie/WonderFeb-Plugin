import { readReferences } from '../src/canvas-references.mjs'
import { makeTab, initialTab, editTabs } from './documents.mjs'
import { scopeQuery } from '../src/scope.mjs'
import { editBatch } from '../src/edit.mjs'
import { engineIds } from '../src/engines/catalog.mjs'

const text = (x) => (typeof x === 'string' && x.length <= 1200 ? x : '')
const viewTabs = new Set(['pcb', 'schematic', 'scene', 'cad', 'model', 'assembly'])
const tools = ['select', 'pan', 'move', 'rotate', 'measure', 'via', 'route']
const validDraft = (raw) => {
  if (!raw || !Number.isSafeInteger(raw.revision) || raw.revision < 1) return
  const ops = editBatch.safeParse(raw.ops)
  if (!ops.success) return
  return {
    revision: raw.revision,
    ops: ops.data,
    before: raw.before === true,
    job: text(raw.job) || undefined,
  }
}
export function visibilityEntries(entries) {
  return Array.isArray(entries)
    ? entries.filter((a) => Array.isArray(a) && a.length === 2 && text(a[0]) && typeof a[1] === 'boolean')
    : []
}
export function hydrateWorkspace(product, record) {
  const state = record?.state
  if (!state || state.schema !== 1 || !Array.isArray(state.tabs)) return null
  const tabs = []
  for (const raw of state.tabs) {
    if (!raw || !text(raw.id) || !text(raw.key) || tabs.some((t) => t.key === raw.key)) continue
    const t = makeTab(product, raw.id, {
      key: raw.key,
      view: raw.view,
      ref: text(raw.ref) || null,
      path: text(raw.path),
      sheet: text(raw.sheet),
      scope: raw.scope ?? undefined,
      assemblyId: text(raw.assemblyId),
      engine: [...engineIds, 'manage', 'review', 'quick'].includes(raw.engine) ? raw.engine : undefined,
    })
    if (!t) continue
    t.jump = null
    t.tool = tools.includes(raw.tool) ? raw.tool : 'select'
    t.tools = Object.fromEntries(
      Object.entries(raw.tools ?? {}).filter(([k, v]) => viewTabs.has(k) && tools.includes(v)),
    )
    t.hidden = new Set((raw.hidden ?? []).filter(text))
    t.exploded = !!raw.exploded
    t.views = raw.views
    t.visibility = visibilityEntries(raw.visibility)
    t.cadDraft =
      t.scope && raw.cadDraft && scopeQuery(raw.scope) === scopeQuery(t.scope)
        ? validDraft(raw.cadDraft)
        : undefined
    const edit = raw.localEdit
    if (
      edit &&
      text(edit.id) &&
      text(edit.path) &&
      Number.isSafeInteger(edit.revision) &&
      edit.fields &&
      typeof edit.fields === 'object' &&
      Object.values(edit.fields).every((x) => typeof x === 'string' || Number.isFinite(x))
    )
      t.localEdit = edit
    tabs.push(t)
  }
  if (!tabs.length) return null
  const active = tabs.some((t) => t.key === state.active) ? state.active : tabs[0].key
  const pair =
    state.pair?.length === 2 &&
    state.pair.includes(active) &&
    state.pair.every((k) => tabs.some((t) => t.key === k))
      ? state.pair
      : null
  const ui = state.ui ?? {}
  return { tabs, active, pair, focus: !!ui.focus, ui, references: readReferences(state.references) }
}
// Direct links may request another document in the same workspace. An
// explicit preview or incompatible scope must not displace a pending draft.
export function launchWorkspace(product, record, params, explicit) {
  const saved = hydrateWorkspace(product, record)
  const fresh = explicit ?? editTabs(null, { type: 'reset', tab: initialTab(product, params) })
  if (!saved) return fresh
  if (
    params.has('resume') ||
    (!explicit &&
      ![
        'doc',
        'view',
        'path',
        'engine',
        'previewJob',
        'boardId',
        'sheet',
        'simulationId',
        'enclosureId',
      ].some((k) => params.has(k)))
  )
    return saved
  const used = new Set()
  const requested = fresh.tabs.map((next) => {
    const existing = saved.tabs.find((t) => t.key === next.key)
    if (!existing) return next
    const compatible = scopeQuery(existing.scope) === scopeQuery(next.scope)
    if ((existing.cadDraft || existing.localEdit) && (!compatible || next.previewJob || explicit)) {
      let n = 2
      while (saved.tabs.some((t) => t.key === next.id + '~' + n) || used.has(next.id + '~' + n)) n++
      return { ...next, key: next.id + '~' + n }
    }
    used.add(existing.key)
    if (explicit) return next
    const merged = makeTab(
      product,
      next.id,
      {
        key: next.key,
        view: next.view,
        scope:
          params.has('boardId') || params.has('enclosureId') || params.has('simulationId')
            ? next.scope
            : existing.scope,
        path: params.has('path') ? next.path : existing.path,
        sheet: params.has('sheet') ? next.sheet : existing.sheet,
        engine: next.engine,
        previewJob: next.previewJob,
        assemblyId: next.assemblyId,
      },
      existing,
    )
    return merged
  })
  const byKey = new Map(requested.map((t) => [t.key, t]))
  const tabs = saved.tabs
    .map((t) => byKey.get(t.key) ?? t)
    .concat(requested.filter((t) => !used.has(t.key)))
  const mapped = (k) => requested[fresh.tabs.findIndex((t) => t.key === k)]?.key
  const active = mapped(fresh.active)
  const pair = explicit
    ? (fresh.pair?.map(mapped) ?? null)
    : saved.pair?.includes(active)
      ? saved.pair
      : null
  return { ...saved, tabs, active, pair, focus: explicit?.focus ?? saved.focus }
}
export function snapshotWorkspace({
  product,
  workspace,
  selection,
  ui,
  cadByTab,
  views,
  references = [],
}) {
  const { active, pair } = workspace
  const tabs = workspace.tabs.map((t) => {
    const {
      key,
      id,
      view,
      ref,
      scope,
      assemblyId,
      path,
      tool,
      tools,
      sheet,
      engine,
      exploded,
      localEdit,
    } = t
    const cad = cadByTab.get(key)
    return {
      key,
      id,
      view,
      ref,
      scope,
      assemblyId,
      path,
      tool,
      tools,
      sheet,
      engine,
      exploded,
      localEdit,
      hidden: [...t.hidden],
      views: views.get(key)?.read() ?? t.views,
      visibility: cad ? [...cad.visibility.read()] : t.visibility,
      cadDraft: cad ? cad.savedDraft : t.cadDraft,
    }
  })
  const tab = tabs.find((t) => t.key === active)
  return {
    schema: 1,
    references,
    revision: product.revision,
    active,
    pair,
    tabs,
    ui,
    selection: { ...selection, draft: { ...selection.draft, operations: undefined } },
    scope: tab?.scope,
    view: tab?.view,
    selected: tab?.ref,
    engine: tab?.engine,
    split: !!pair,
  }
}
