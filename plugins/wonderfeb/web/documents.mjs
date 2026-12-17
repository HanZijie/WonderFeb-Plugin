import { kinds } from '../src/product-graph.mjs'
import { projectView, resolveScope, toProduct, validateProduct } from '../src/product.mjs'

export function indexDesigns(product) {
  return new Map(
    Object.entries(kinds).flatMap(([kind, group]) =>
      product[group].map((doc) => [doc.id, { kind, doc }]),
    ),
  )
}
export function ownerBoard(doc, kind) {
  return kind === 'board' ? doc.id : kind === 'enclosure' ? doc.boardIds[0] : doc?.boardId
}
export function boardScope(product, doc, kind, requested = {}) {
  const boardId = ownerBoard(doc, kind)
  if (!boardId) return null
  const scope = { boardId }
  if (kind === 'enclosure') scope.enclosureId = doc.id
  else if (kind === 'simulation' && requested.enclosureId === undefined) scope.enclosureId = null
  else if (
    requested.enclosureId === null ||
    product.enclosures.some((e) => e.id === requested.enclosureId && e.boardIds.includes(boardId))
  )
    scope.enclosureId = requested.enclosureId
  if (kind === 'simulation') scope.simulationId = doc.id
  else if (
    requested.simulationId === null ||
    product.simulations.some((s) => s.id === requested.simulationId && s.boardId === boardId)
  )
    scope.simulationId = requested.simulationId
  return resolveScope(product, scope)
}
export function projection(product, scope) {
  if (!scope?.boardId) return null
  const { id, name, revision, updatedAt, author, note } = product
  return {
    ...projectView(product, scope),
    id,
    name,
    revision,
    updatedAt,
    author,
    note,
    boardName: product.boards.find((b) => b.id === scope.boardId)?.name,
    boardCount: product.boards.length,
    sheets: product.schematics.filter((s) => s.boardId === scope.boardId),
    enclosureName: product.enclosures.find((e) => e.id === scope.enclosureId)?.name,
    simulationName: product.simulations.find((s) => s.id === scope.simulationId)?.name,
  }
}
export function defaultId(p) {
  return (
    p.assemblies.find((a) => !a.cadBoardId)?.id ??
    p.boards[0]?.id ??
    p.assemblies[0]?.id ??
    p.parts[0]?.id ??
    p.enclosures[0]?.id ??
    p.assets[0]?.id ??
    '$empty'
  )
}
const special = {
  $checks: { id: '$checks', name: '项目验证', kind: 'checks' },
  $empty: { id: '$empty', name: '开始设计', kind: 'empty' },
  $settings: { id: '$settings', name: '引擎管理', kind: 'settings' },
}
export const homeView = {
  board: 'pcb',
  part: 'cad',
  enclosure: 'cad',
  assembly: 'scene',
  variant: 'scene',
  simulation: 'simulation',
  schematic: 'schematic',
  asset: 'asset',
  checks: 'system',
  empty: 'empty',
  settings: 'engines',
}
const allowed = {
  board: ['pcb', 'schematic', 'cad', 'model', 'assembly', 'simulation', 'checks', 'engines'],
  part: ['cad', 'model', 'assembly', 'checks', 'engines', 'shape', 'features'],
  enclosure: ['cad', 'model', 'assembly', 'checks', 'engines', 'shape', 'features'],
  assembly: ['scene', 'links', 'motion', 'system'],
  variant: ['scene', 'links', 'motion', 'system'],
  simulation: ['simulation', 'engines', 'wave', 'data', 'acceptance'],
  schematic: ['pcb', 'schematic', 'cad', 'model', 'assembly', 'checks', 'engines', 'simulation'],
}
export function makeTab(product, id, opt = {}, old) {
  const entry = indexDesigns(product).get(id)
  const kind = entry?.kind ?? special[id]?.kind
  if (!kind) return null
  const doc = entry?.doc ?? special[id]
  const scope = boardScope(product, doc, kind, opt.scope ?? old?.scope)
  let view = opt.view ?? old?.view ?? homeView[kind]
  if (!allowed[kind]?.includes(view)) view = homeView[kind]
  if (!scope && ['part', 'enclosure'].includes(kind) && !['cad', 'shape', 'features'].includes(view))
    view = 'cad'
  const first = kind === 'part' ? doc.part.id : kind === 'enclosure' ? 'base' : null
  const ref = Object.hasOwn(opt, 'ref') ? opt.ref : (old?.ref ?? first)
  const key = opt.key ?? old?.key ?? id
  const assemblyId =
    kind === 'assembly' ? id : kind === 'variant' ? doc.assemblyId : (opt.assemblyId ?? old?.assemblyId)
  return {
    key,
    id,
    kind,
    title: doc.name,
    view,
    scope,
    ref,
    assemblyId,
    generation: old?.generation,
    views: old?.views,
    visibility: old?.visibility,
    cadDraft: old?.cadDraft,
    preset: old?.preset,
    localEdit: old?.localEdit,
    path: opt.path ?? old?.path ?? '',
    sheet: opt.sheet ?? old?.sheet ?? (kind === 'schematic' ? id : ''),
    engine:
      opt.engine ??
      old?.engine ??
      (kind === 'settings' ? 'manage' : kind === 'simulation' ? 'ngspice' : 'review'),
    tool: old?.tool ?? 'select',
    tools: old?.tools ?? {},
    hidden: old?.hidden ?? new Set(),
    exploded: old?.exploded ?? false,
    previewJob: opt.previewJob ?? old?.previewJob,
    jump: opt.ref ? { ref: opt.ref } : old?.jump,
    visited: [...new Set([...(old?.visited ?? []), view])],
  }
}
export function initialTab(p, params) {
  const requested = params.get('view'),
    engine = params.get('engine'),
    previewJob = params.get('previewJob')
  const scope = Object.fromEntries(
    ['boardId', 'enclosureId', 'simulationId']
      .filter((k) => params.has(k))
      .map((k) => [k, params.get(k) || null]),
  )
  let id = params.get('doc')
  if (!id || (!special[id] && !indexDesigns(p).has(id))) {
    if (['product', 'scene', 'motion', 'links'].includes(requested)) id = p.assemblies[0]?.id
    else if (requested === 'system') id = '$checks'
    else if (engine === 'manage') id = '$settings'
    else if (['wave', 'data', 'acceptance'].includes(requested))
      id = scope.simulationId || p.simulations[0]?.id
    else if (requested || scope.boardId)
      id = p.boards.find((b) => b.id === scope.boardId)?.id ?? p.boards[0]?.id
  }
  return makeTab(p, id ?? defaultId(p), {
    view: previewJob ? 'cad' : engine ? 'engines' : requested || undefined,
    engine,
    previewJob,
    scope,
    sheet: params.get('sheet') ?? undefined,
    path: params.get('path') || '',
    assemblyId: params.get('assemblyId') || undefined,
  })
}
export function editTabs(state, action) {
  if (action.type === 'workspace') return action.value
  if (action.type === 'reset') return { tabs: [action.tab], active: action.tab.key, pair: null }
  const { tabs, active, pair } = state
  if (action.type === 'patch')
    return { ...state, tabs: tabs.map((t) => (t.key === action.key ? { ...t, ...action.patch } : t)) }
  if (action.type === 'sync') {
    const p = action.product
    const next = tabs
      .map((tab) => makeTab(p, tab.id, {}, tab))
      .filter((t) => t && (t.kind !== 'empty' || defaultId(p) === '$empty'))
    if (!next.length) return editTabs(state, { type: 'reset', tab: makeTab(p, defaultId(p)) })
    const has = (k) => next.some((t) => t.key === k)
    return {
      tabs: next,
      active: has(active) ? active : next[0].key,
      pair: pair?.every(has) ? pair : null,
    }
  }
  if (action.type === 'close') {
    const i = tabs.findIndex((t) => t.key === action.key)
    const next = tabs.filter((t) => t.key !== action.key)
    if (!next.length) return editTabs(state, { type: 'reset', tab: action.fallback })
    return {
      tabs: next,
      active:
        active === action.key
          ? (pair?.find((k) => k !== active) ?? next[Math.min(i, next.length - 1)].key)
          : active,
      pair: pair?.includes(action.key) ? null : pair,
    }
  }
  if (action.type === 'split') return { ...state, pair: action.key ? [active, action.key] : null }
  if (action.type === 'focus' || action.type === 'open') {
    const k = action.tab?.key ?? action.key
    const next = action.tab
      ? tabs.some((t) => t.key === k)
        ? tabs.map((t) => (t.key === k ? action.tab : t))
        : [...tabs.filter((t) => t.kind !== 'empty'), action.tab]
      : tabs
    return {
      tabs: next,
      active: k,
      pair: pair && !pair.includes(k) ? pair.map((i) => (i === active ? k : i)) : pair,
    }
  }
  return state
}
export function importOperations(product, raw) {
  const incoming = raw.schemaVersion === 2 ? validateProduct(raw) : toProduct(raw)
  const taken = new Set(indexDesigns(product).keys())
  const mapping = new Map()
  for (const id of indexDesigns(incoming).keys()) {
    let target = id
    for (let n = 2; taken.has(target); n++) target = id.slice(0, 85) + '_' + n
    taken.add(target)
    mapping.set(id, target)
  }
  const idFor = (id) => mapping.get(id) ?? id
  const ops = []
  for (const [id, { kind, doc }] of indexDesigns(incoming)) {
    const { revision, resolved, locked, cadBoardId, ...fields } = doc
    fields.id = idFor(id)
    for (const key of ['boardId', 'parentId', 'assemblyId'])
      if (fields[key]) fields[key] = idFor(fields[key])
    if (fields.boardIds) fields.boardIds = fields.boardIds.map(idFor)
    if (fields.instances)
      fields.instances = fields.instances.map((i) => ({ ...i, definitionId: idFor(i.definitionId) }))
    ops.push({ op: 'create', kind, ...fields })
    if (locked) ops.push({ op: 'update', id: fields.id, patch: { locked: true } })
  }
  if (!ops.length) throw Error('文件没有可导入的设计')
  return ops
}
