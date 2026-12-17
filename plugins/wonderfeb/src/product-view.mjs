import { defaults, makeProject } from './projects.mjs'
import { validate } from './validate.mjs'
import { resolveNative } from './native-schema.mjs'
import { model } from './parts-model.mjs'
import { enforceLocks } from './parts.mjs'
import { plain } from './parts-sketch.mjs'
import { collections, need, keys, array } from './product-graph.mjs'

const blank = makeProject('PCB', 'blank')
export const shellNode = (key) => key === 'base' || key === 'lid'
export const byId = (array, id) => array.find((d) => d.id === id)
export function unused(product, base) {
  const ids = new Set(collections.flatMap((group) => product[group].map((d) => d.id)))
  let id = base
  for (let n = 2; ids.has(id); n++) id = base + (/\d$/.test(base) ? '_' : '') + n
  return id
}
function pick(docs, id, type) {
  if (id === undefined) return docs[0]?.id ?? null
  need(id === null || byId(docs, id), type + ' 不存在或未关联当前 PCB ' + id)
  return id
}
export function resolveScope(product, scope = {}) {
  keys(scope, ['boardId', 'enclosureId', 'simulationId'])
  const boardId = pick(product.boards, scope.boardId, 'PCB')
  need(boardId || !product.boards.length, '请选择 PCB')
  const enclosures = boardId ? product.enclosures.filter((e) => e.boardIds.includes(boardId)) : []
  const simulations = boardId ? product.simulations.filter((s) => s.boardId === boardId) : []
  return {
    boardId,
    enclosureId: pick(enclosures, scope.enclosureId, '外壳'),
    simulationId: pick(simulations, scope.simulationId, '仿真任务'),
  }
}

// Compose a transient editor input. Only the first associated board drives
// expressions, openings and standoffs in the enclosure. The other boards see
// the evaluated dimensions, never expressions evaluated against another PCB.
function input(product, pcb, shell, sim) {
  const pm = pcb?.mechanical
  const sm = shell?.boardIds[0] === pcb?.id ? shell?.mechanical : null
  const parts = pcb ? product.parts.filter((d) => d.boardId === pcb.id).map((d) => d.part) : []
  const mechanical =
    pm || sm || parts.length
      ? {
          parts,
          ...(pm ?? { parameters: {}, nodes: {} }),
          ...sm,
          ...(pm?.nodes || sm?.nodes ? { nodes: { ...pm?.nodes, ...sm?.nodes } } : {}),
        }
      : null
  return {
    name: product.name,
    board: pcb?.board ?? blank.board,
    enclosure: shell?.enclosure ?? { ...defaults, enabled: false },
    simulation: sim?.simulation ?? blank.simulation,
    components: pcb?.components ?? [],
    traces: pcb?.traces ?? [],
    ...(mechanical ? { mechanical } : {}),
  }
}
export function projectView(product, request = {}) {
  const scope = resolveScope(product, request)
  if (!scope.boardId) return { name: product.name, scope }
  const p = input(
    product,
    byId(product.boards, scope.boardId),
    byId(product.enclosures, scope.enclosureId),
    byId(product.simulations, scope.simulationId),
  )
  return structuredClone({ ...validate(p), scope })
}

// Validate free-standing parts without a substitute board or enclosure from
// which an expression could silently read made-up physical dimensions.
function independent(part) {
  const item = { x: 0, y: 0, z: 0, ...part }
  need(!item.anchor, '独立零件应在装配体中添加定位关系')
  return { board: {}, enclosure: {}, components: [], traces: [], mechanical: { parts: [item] } }
}
export function rebuild(product) {
  const boards = new Map(product.boards.map((b) => [b.id, b]))
  for (const pcb of product.boards) {
    need(plain(pcb.board), '缺少板框')
    if (pcb.mechanical !== undefined) {
      keys(pcb.mechanical, ['parameters', 'nodes', 'nextId'])
      need(!Object.keys(pcb.mechanical.nodes ?? {}).some(shellNode), '外壳节点应属于外壳设计')
    }
  }
  for (const p of product.parts) {
    need(plain(p.part), '缺少零件草图和特征')
    if (p.part.name !== undefined || p.name !== p.part.id) p.part.name = p.name
    if (p.part.native) p.resolved = resolveNative(p)
    else if (p.boardId == null) p.resolved = model(independent(p.part)).parts[0]
    else need(boards.has(p.boardId), '零件关联的 PCB 不存在')
  }
  for (const e of product.enclosures) {
    need(plain(e.enclosure), '缺少外壳尺寸')
    need(
      new Set(array(e.boardIds, 512)).size === e.boardIds.length &&
        e.boardIds.every((id) => boards.has(id)),
      '外壳关联的 PCB 重复或不存在',
    )
    if (e.mechanical !== undefined) {
      keys(e.mechanical, ['nodes', 'enclosure', 'openings'])
      need(Object.keys(e.mechanical.nodes ?? {}).every(shellNode), '外壳只能配置底壳和上盖节点')
      if (!e.boardIds.length)
        need(!e.mechanical.enclosure && !e.mechanical.openings?.length, '联动外壳需要关联 PCB')
    }
    const candidate = input(product, boards.get(e.boardIds[0]), e)
    e.enclosure = validate(candidate).enclosure
  }
  for (const s of product.simulations) {
    need(boards.has(s.boardId), '仿真关联的 PCB 不存在')
    need(plain(s.simulation), '缺少仿真配置')
    validate({ ...blank, simulation: s.simulation })
  }
  for (const pcb of product.boards) {
    const primary = product.enclosures.find((e) => e.boardIds.includes(pcb.id))
    const view = validate(input(product, pcb, primary))
    if (view.mechanical?.parts.length) {
      const parts = model(view).parts
      const docs = product.parts.filter((p) => p.boardId === pcb.id)
      docs.forEach((doc, i) => (doc.resolved = parts[i]))
    }
  }
}
function splitMechanical(m) {
  if (!m) return {}
  const { parts, enclosure, openings, nodes, ...pm } = m
  const sm = {}
  if (nodes) {
    const entries = Object.entries(nodes)
    pm.nodes = Object.fromEntries(entries.filter(([k]) => !shellNode(k)))
    if (entries.some(([k]) => shellNode(k)))
      sm.nodes = Object.fromEntries(entries.filter(([k]) => shellNode(k)))
  }
  if (enclosure != null) sm.enclosure = enclosure
  if (openings !== undefined) sm.openings = openings
  return { pm, sm: Object.keys(sm).length ? sm : null }
}
function mechanical(doc, data) {
  if (data) doc.mechanical = data
  else delete doc.mechanical
}
function syncParts(product, boardId, parts) {
  const current = product.parts.filter((p) => p.boardId === boardId)
  const roots = new Map(current.map((p) => [p.part.id, p]))
  const keep = new Set(parts.map((p) => p.id))
  product.parts = product.parts.filter((p) => p.boardId !== boardId || keep.has(p.part.id))
  for (const part of parts) {
    let doc = roots.get(part.id)
    if (!doc) {
      // Legacy part IDs never contain '-'. A namespaced fallback cannot
      // capture the ID of another local part (for example, P1 and P12).
      const taken = collections.some((group) => byId(product[group], part.id))
      const id = taken ? unused(product, 'cad-' + part.id) : part.id
      doc = { id, revision: 1, boardId }
      product.parts.push(doc)
    }
    doc.name = part.name ?? part.id
    doc.part = part
  }
}
export function mergeDocuments(product, legacy, request) {
  const { boardId, enclosureId, simulationId } = resolveScope(product, request)
  const pcb = byId(product.boards, boardId)
  need(pcb, '当前产品没有 PCB')
  const view = structuredClone(validate(legacy))
  const { pm, sm } = splitMechanical(view.mechanical)
  product.name = view.name
  const before = new Set(pcb.components.map((c) => c.ref))
  const after = new Set(view.components.map((c) => c.ref))
  // The canvas emits a ref-only rename as a board edit. Remap curated pages
  // and cable ends only for a one-to-one rename with unchanged geometry.
  if (before.size === after.size && pcb.components.length === view.components.length) {
    const changes = pcb.components.flatMap((old, i) => {
      const current = view.components[i]
      return old.ref !== current.ref &&
        !before.has(current.ref) &&
        !after.has(old.ref) &&
        same({ ...old, ref: current.ref }, current)
        ? [[old.ref, current.ref]]
        : []
    })
    if (changes.length) {
      const renamed = new Map(changes)
      const assemblies = new Map(product.assemblies.map((a) => [a.id, a]))
      for (const a of product.assemblies)
        for (const wire of a.connections)
          for (const pin of [wire.from, wire.to]) {
            if (!renamed.has(pin.ref)) continue
            let owner = a.id
            for (const id of pin.path.split('/'))
              owner = assemblies.get(owner)?.instances.find((i) => i.id === id)?.definitionId
            if (owner === boardId) pin.ref = renamed.get(pin.ref)
          }
      for (const page of product.schematics.filter((s) => s.boardId === boardId))
        page.refs = page.refs.map((ref) => renamed.get(ref) ?? ref)
      for (const [old, ref] of changes) {
        before.delete(old)
        before.add(ref)
      }
    }
  }
  for (const sheet of product.schematics.filter((s) => s.boardId === boardId)) {
    // Keep a whole-board root sheet in sync. A user-curated sheet retains
    // only its own surviving references; no unrelated pages are replaced.
    const whole =
      !sheet.parentId && sheet.refs.length === before.size && sheet.refs.every((r) => before.has(r))
    sheet.refs = sheet.refs.filter((r) => after.has(r))
    if (whole) sheet.refs.push(...[...after].filter((r) => !before.has(r)))
  }
  const firstLoad = !pcb.board
  Object.assign(pcb, { board: view.board, components: view.components, traces: view.traces })
  // Do not dirty the PCB when a shell- or part-only change introduced
  // an otherwise empty mechanical envelope for this editor.
  if (
    !firstLoad &&
    pm &&
    !pcb.mechanical &&
    !pm.nextId &&
    !Object.keys(pm.nodes ?? {}).length &&
    !Object.keys(pm.parameters ?? {}).length
  ) {
    delete pcb.mechanical
  } else mechanical(pcb, pm)
  syncParts(product, boardId, view.mechanical?.parts ?? [])
  let e = byId(product.enclosures, enclosureId)
  if (!e && (view.enclosure.enabled || sm || !same(view.enclosure, { ...defaults, enabled: false }))) {
    e = {
      id: unused(product, 'shell'),
      name: '外壳 ' + (product.enclosures.length + 1),
      revision: 1,
      boardIds: [boardId],
    }
    product.enclosures.unshift(e)
  }
  if (e) {
    if (e.boardIds[0] !== boardId)
      need(same(e.enclosure, view.enclosure) && !sm, '请从关联的首块 PCB 修改此外壳')
    else {
      e.enclosure = view.enclosure
      mechanical(e, sm)
    }
  }
  let s = byId(product.simulations, simulationId)
  if (!s && !same(view.simulation, blank.simulation)) {
    s = {
      id: unused(product, 'sim'),
      name: '仿真 ' + (product.simulations.length + 1),
      revision: 1,
      boardId,
    }
    product.simulations.unshift(s)
  }
  if (s) s.simulation = view.simulation
}

function same(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  )
}
function locked(doc) {
  return Object.values(doc.mechanical?.nodes ?? {}).some((n) => n.locked)
}
function checkFrozen(before, after) {
  if (!before.locked) return
  // Unlocking is a separate action. Including a geometry/name patch in
  // the same transaction cannot be used to bypass an existing lock.
  const content = ({ locked, revision, ...value }) => value
  need(after && same(content(before), content(after)), before.name + ' 已锁定，请先单独解锁')
}
export function enforceProductLocks(before, after) {
  for (const group of collections) {
    const next = new Map(after[group].map((doc) => [doc.id, doc]))
    for (const doc of before[group]) {
      const current = next.get(doc.id)
      checkFrozen(doc, current)
      if (group === 'assemblies') {
        for (const i of doc.instances)
          if (i.locked) checkFrozen(i, current && byId(current.instances, i.id))
      }
    }
  }
  // The editor stores schematic layout and electrical attributes with the
  // PCB. A frozen sheet also protects those fields for its component refs.
  for (const s of before.schematics.filter((s) => s.locked)) {
    const sheetData = (product) => {
      const components = byId(product.boards, s.boardId).components
      const refs = new Set(s.refs)
      return components.filter((c) => refs.has(c.ref)).map(({ x, y, rotation, ...rest }) => rest)
    }
    need(same(sheetData(before), sheetData(after)), s.name + ' 已锁定，请先解锁原理图')
  }

  for (const pcb of before.boards) {
    if (!locked(pcb)) continue
    const next = byId(after.boards, pcb.id)
    need(next, pcb.name + ' 含已锁定的零件')
    enforceLocks(input(before, pcb), input(after, next))
  }
  for (const e of before.enclosures) {
    if (!locked(e)) continue
    const next = byId(after.enclosures, e.id)
    need(next && next.boardIds[0] === e.boardIds[0], e.name + ' 含已锁定的零件')
    const id = e.boardIds[0]
    enforceLocks(input(before, byId(before.boards, id), e), input(after, byId(after.boards, id), next))
  }
  function geometry(d) {
    const strip = ({ hidden, locked, ...rest }) => rest
    return [d.boardId, strip(d.part), strip(d.resolved)]
  }
  for (const d of before.parts.filter((d) => d.part.locked)) {
    const next = byId(after.parts, d.id)
    need(next && same(geometry(d), geometry(next)), d.name + ' 已锁定，请先解锁')
  }
}
