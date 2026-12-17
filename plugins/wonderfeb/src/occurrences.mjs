// Paths are relative to an assembly definition. Instances are deliberately
// never assigned global IDs: a nested occurrence keeps its path after editing.
import { Euler, Matrix4, MathUtils } from 'three'
import { collections, keys, need, validId } from './product-graph.mjs'
import { byId } from './product-view.mjs'

export function occurrencePaths(product, assemblyId) {
  const docs = new Map(collections.flatMap((k) => product[k].map((doc) => [doc.id, doc])))
  const result = []
  function visit(owner, prefix, depth) {
    need(depth <= 12 && owner?.instances, '装配路径无效')
    for (const instance of owner.instances) {
      const path = prefix + instance.id
      const definition = docs.get(instance.definitionId)
      need(definition && result.length < 256, '装配引用无效或展开实例过多')
      result.push({ path, assemblyId, instance, definition, owner })
      if (definition.instances) visit(definition, path + '/', depth + 1)
    }
  }
  visit(docs.get(assemblyId), '', 1)
  return result
}

const copyName = (name) => name.slice(0, 96) + ' 副本'
function allocator(p, requested) {
  const taken = new Set(collections.flatMap((group) => p[group].map((d) => d.id)))
  if (requested !== undefined) {
    need(validId(requested) && !taken.has(requested), '新设计编号无效或已存在 ' + requested)
    taken.add(requested)
  }
  return (base) => {
    const stem = base.slice(0, 88)
    let value = stem
    for (let n = 2; taken.has(value); n++) value = stem + '_' + n
    taken.add(value)
    return value
  }
}
function duplicate(list, source, id, name) {
  need(list.length < 512, '设计文档数量超过上限')
  const d = { ...structuredClone(source), id, name, revision: 1 }
  delete d.locked
  list.push(d)
  return d
}
function copyBoardLinks(p, sourceId, newId, allocate) {
  const sheets = p.schematics.filter((s) => s.boardId === sourceId)
  const remap = new Map(sheets.map((s) => [s.id, allocate(newId + '_' + s.id)]))
  for (const s of sheets) {
    const next = duplicate(p.schematics, s, remap.get(s.id), s.name)
    next.boardId = newId
    if (s.parentId) next.parentId = remap.get(s.parentId)
  }
  for (const s of p.simulations.filter((s) => s.boardId === sourceId))
    duplicate(p.simulations, s, allocate(newId + '_' + s.id), s.name).boardId = newId
  const parts = p.parts.filter((d) => d.boardId === sourceId)
  for (const d of parts) {
    // Local part IDs and intra-board expressions keep their spelling. Only
    // document IDs and the owner change.
    duplicate(p.parts, d, allocate(newId + '_' + d.id), d.name).boardId = newId
  }
  const source = byId(p.boards, sourceId)
  const dependsOnCase =
    parts.some((d) => ['lid', 'base'].includes(d.part.anchor?.ref ?? d.part.anchor?.target)) ||
    /\benclosure\./.test(JSON.stringify([source.mechanical?.parameters, ...parts.map((d) => d.part)]))
  if (dependsOnCase) {
    const shell = p.enclosures.find((d) => d.boardIds.includes(sourceId))
    if (shell) {
      const d = duplicate(p.enclosures, shell, allocate(newId + '_' + shell.id), copyName(shell.name))
      d.boardIds = shell.boardIds.map((id) => (id === sourceId ? newId : id))
    }
  }
}
function copyDesign(p, id, newId, name, allocate, localId) {
  const group = collections.find((k) => byId(p[k], id))
  need(group && validId(newId), '请提供来源设计和有效的新设计编号')
  const source = byId(p[group], id)
  const next = duplicate(p[group], source, newId, name ?? copyName(source.name))
  if (group === 'boards') copyBoardLinks(p, id, newId, allocate)
  if (group === 'parts') {
    next.part.id = localId(p, newId, byId(p.boards, next.boardId))
    next.part.name = next.name
    delete next.part.locked
  }
  // Copy an assembly's layout and harness, but keep references to its
  // definitions. Only the original legacy layout follows its CAD editor.
  if (group === 'assemblies') delete next.cadBoardId
  return next
}

function matrix(i) {
  return new Matrix4()
    .makeRotationFromEuler(new Euler(...[i.rx ?? 0, i.ry ?? 0, i.rz ?? 0].map(MathUtils.degToRad), 'XYZ'))
    .setPosition(i.x ?? 0, i.y ?? 0, i.z ?? 0)
}
function removeOccurrence(p, owner, target) {
  // Only cut wires that actually terminate on this occurrence or a child.
  // Starting at each harness owner also handles wires from outside the
  // assembly currently being edited, e.g. a cable in a higher-level module.
  const assemblies = new Map(p.assemblies.map((a) => [a.id, a]))
  function attached(start, path) {
    let a = start
    for (const id of path.split('/')) {
      if (!a) return false
      if (a === owner && id === target.id) return true
      a = assemblies.get(byId(a.instances, id)?.definitionId)
    }
    return false
  }
  for (const a of p.assemblies) {
    a.connections = a.connections.filter((c) => !attached(a, c.from.path) && !attached(a, c.to.path))
  }
  // Collapse one relative frame while retaining each dependent's world pose.
  for (const i of owner.instances.filter((s) => s.relativeTo === target.id)) {
    need(!i.locked, i.name + ' 已锁定，无法更换定位基准')
    const transform = matrix(target).multiply(matrix(i))
    const angles = new Euler().setFromRotationMatrix(transform, 'XYZ')
    const round = (n) => Number(n.toFixed(10))
    const [x, y, z] = transform.elements.slice(12, 15).map(round)
    const [rx, ry, rz] = [angles.x, angles.y, angles.z].map(MathUtils.radToDeg).map(round)
    Object.assign(i, { x, y, z, rx, ry, rz, relativeTo: target.relativeTo ?? null })
  }
  owner.instances = owner.instances.filter((i) => i !== target)
}

function shared(p, id) {
  if (p.variants.some((v) => v.assemblyId === id)) return true
  let n = 0
  for (const a of p.assemblies)
    for (const i of a.instances) if (i.definitionId === id && ++n > 1) return true
  return false
}
function writablePath(p, assemblyId, path, allocate, splitLocks) {
  need(typeof path === 'string' && path.length <= 1164, '实例路径无效')
  const ids = path.split('/')
  need(ids.length <= 12 && ids.every(validId), '实例路径无效')
  let owner = byId(p.assemblies, assemblyId)
  for (const [k, id] of ids.entries()) {
    need(owner, '找不到装配体 ' + assemblyId)
    need(!owner.locked, owner.name + ' 已锁定，请先解锁装配体')
    const target = byId(owner.instances, id)
    need(target, '未找到实例 ' + path)
    if (k === ids.length - 1) return { owner, target }
    need(!target.locked, target.name + ' 已锁定，请先解锁实例')
    let child = byId(p.assemblies, target.definitionId)
    need(child, '路径中的对象不是装配体 ' + id)
    need(!child.locked, child.name + ' 已锁定，请先解锁装配体')
    // Split a shared branch before descending. If that made a deeper child
    // shared, it is detected on the next iteration. Local IDs do not change,
    // so harness paths and relative mates still point to the same occurrences.
    if (shared(p, child.id)) {
      const local = allocate(child.id.slice(0, 80) + '_local')
      child = duplicate(p.assemblies, child, local, copyName(child.name))
      delete child.cadBoardId
      // Keep locks active for the entire transaction even when the parent
      // was just split and previously had no history under the new ID.
      const frozen = child.instances.filter((i) => i.locked)
      if (frozen.length) splitLocks.push({ id: local, instances: structuredClone(frozen) })
      target.definitionId = child.id
    }
    owner = child
  }
}
const poseFields = ['name', 'x', 'y', 'z', 'rx', 'ry', 'rz', 'relativeTo', 'locked']
export const occurrenceOps = [
  'copy_design',
  'edit_occurrence',
  'copy_occurrence',
  'detach_occurrence',
  'remove_occurrence',
]
export const productOps = [
  'create',
  'update',
  'delete',
  'rename',
  'add_instance',
  'update_instance',
  'remove_instance',
  ...occurrenceOps,
]
export function occurrenceEdit(p, command, localId, splitLocks) {
  const { op, id, newId, name, assemblyId, path, patch } = command
  const allocate = allocator(p, ['copy_design', 'detach_occurrence'].includes(op) ? newId : undefined)
  if (op === 'copy_design') return copyDesign(p, id, newId, name, allocate, localId)
  const { owner, target } = writablePath(p, assemblyId, path, allocate, splitLocks)
  if (op === 'copy_occurrence') {
    need(validId(newId) && !byId(owner.instances, newId), '新实例编号无效或已存在')
    const next = { ...target, id: newId, name: name ?? copyName(target.name) }
    delete next.locked
    if (patch !== undefined) {
      keys(patch, poseFields)
      Object.assign(next, patch)
    }
    owner.instances.push(next)
    return
  }
  if (target.locked) {
    need(
      op === 'edit_occurrence' && patch?.locked === false && Object.keys(patch).length === 1,
      target.name + ' 已锁定，请先单独解锁',
    )
  }
  if (op === 'edit_occurrence') {
    keys(patch, [...poseFields, 'definitionId'])
    Object.assign(target, patch)
  } else if (op === 'detach_occurrence') {
    target.definitionId = copyDesign(p, target.definitionId, newId, name, allocate, localId).id
  } else if (op === 'remove_occurrence') removeOccurrence(p, owner, target)
}
