// Product references use stable document IDs. Poses and harness endpoints belong
// to the assembly, so two instances can reference the same design independently.
import { plain } from './parts-sketch.mjs'

export const collections = [
  'boards',
  'enclosures',
  'parts',
  'schematics',
  'simulations',
  'assemblies',
  'variants',
  'assets',
]
export const kinds = Object.fromEntries(
  collections.map((k) => [k === 'assemblies' ? 'assembly' : k.slice(0, -1), k]),
)
export function need(condition, message) {
  if (!condition) throw Error('产品设计 · ' + message)
}
export const validId = (id) =>
  typeof id === 'string' &&
  /^[a-zA-Z0-9_-]{1,96}$/.test(id) &&
  !['__proto__', 'constructor', 'prototype'].includes(id)
export function title(name) {
  need(
    typeof name === 'string' && name.trim().length && name.length <= 100 && !/[\x00-\x1f\x7f]/.test(name),
    '名称不能为空或超过 100 字',
  )
  return name.trim()
}
export function keys(obj, allowed) {
  need(plain(obj), '需要对象')
  for (const k of Object.keys(obj)) need(allowed.includes(k), '不支持字段 ' + k)
}
export function array(a, max) {
  need(Array.isArray(a) && a.length <= max, '列表无效或超过 ' + max + ' 项')
  return a
}
function add(map, item) {
  need(plain(item) && validId(item.id) && !map.has(item.id), '编号无效或重复 ' + item?.id)
  map.set(item.id, item)
}
const fields = {
  boards: ['board', 'components', 'traces', 'mechanical'],
  enclosures: ['boardIds', 'enclosure', 'mechanical'],
  parts: ['boardId', 'part', 'resolved'],
  schematics: ['boardId', 'parentId', 'refs'],
  simulations: ['boardId', 'simulation'],
  assemblies: ['instances', 'connections', 'cadBoardId'],
  variants: ['assemblyId'],
  assets: ['text'],
}
export function indexDocuments(product) {
  const ids = new Map()
  for (const group of collections) {
    for (const doc of array(product[group], 512)) {
      add(ids, doc)
      keys(doc, ['id', 'name', 'revision', 'locked', ...fields[group]])
      need(doc.locked === undefined || typeof doc.locked === 'boolean', '设计锁定状态无效')
      doc.name = title(doc.name)
      doc.revision ??= 1
      need(Number.isSafeInteger(doc.revision) && doc.revision > 0, '版本号无效')
    }
  }
  need(ids.size <= 1024, '一个项目最多 1024 份设计文档')
}
function chain(doc, lookup, key, limit) {
  const visited = new Set([doc.id])
  while (doc[key] != null) {
    doc = lookup.get(doc[key])
    need(doc, '引用的对象不存在')
    need(!visited.has(doc.id), '循环引用 ' + doc.id)
    visited.add(doc.id)
    need(visited.size <= limit, '引用超过 ' + limit + ' 层')
  }
  return doc
}
export function validateGraph(product) {
  const boards = new Map(
    product.boards.map((b) => [b.id, new Set(array(b.components, 5000).map((c) => c.ref))]),
  )
  const sheets = new Map(product.schematics.map((s) => [s.id, s]))
  for (const s of sheets.values()) {
    const refs = boards.get(s.boardId)
    need(refs, '原理图引用的 PCB 不存在')
    if (s.parentId != null)
      need(sheets.get(s.parentId)?.boardId === s.boardId, '上级原理图须属于同一 PCB')
    chain(s, sheets, 'parentId', 32)
    need(
      new Set(array(s.refs, 5000)).size === s.refs.length && s.refs.every((r) => refs.has(r)),
      '原理图存在重复或未知的元件位号',
    )
  }
  for (const a of product.assets)
    need(typeof a.text === 'string' && a.text.length <= 100000, '文档最多 10 万字')
  const assemblies = new Map(product.assemblies.map((a) => [a.id, a]))
  const definitions = new Set([
    ...boards.keys(),
    ...product.enclosures.map((d) => d.id),
    ...product.parts.map((d) => d.id),
    ...assemblies.keys(),
  ])
  for (const v of product.variants) need(assemblies.has(v.assemblyId), '备选方案引用的装配体不存在')
  const index = new Map()
  for (const a of assemblies.values()) {
    const local = new Map()
    for (const i of array(a.instances, 256)) {
      add(local, i)
      keys(i, ['id', 'name', 'definitionId', 'relativeTo', 'x', 'y', 'z', 'rx', 'ry', 'rz', 'locked'])
      need(i.locked === undefined || typeof i.locked === 'boolean', '实例锁定状态无效')
      need(definitions.has(i.definitionId), '装配引用的设计不存在 ' + i.definitionId)
      i.name = title(i.name ?? i.id)
      for (const axis of ['x', 'y', 'z', 'rx', 'ry', 'rz']) {
        if (i[axis] === undefined) i[axis] = 0
        need(Number.isFinite(i[axis]) && Math.abs(i[axis]) <= 100000, '实例位置或旋转角度无效')
      }
    }
    if (a.cadBoardId != null)
      need(
        boards.has(a.cadBoardId) && local.get('board')?.definitionId === a.cadBoardId,
        '关联的 CAD 实例不存在',
      )
    for (const i of local.values()) chain(i, local, 'relativeTo', 64)
    array(a.connections, 4096)
    index.set(a.id, local)
  }
  // Count every occurrence, including repeated subassemblies. A bounded input
  // graph alone does not bound the number of objects it generates.
  const memo = new Map()
  function measure(id, stack = new Set()) {
    need(!stack.has(id), '装配循环引用 ' + id)
    need(stack.size < 12, '装配层级超过 12 层')
    if (memo.has(id)) return memo.get(id)
    const a = assemblies.get(id)
    const cost = { count: a.instances.length, wires: a.connections.length, depth: 1 }
    stack.add(id)
    for (const i of a.instances)
      if (assemblies.has(i.definitionId)) {
        const child = measure(i.definitionId, stack)
        cost.count += child.count
        cost.wires += child.wires
        cost.depth = Math.max(cost.depth, 1 + child.depth)
        need(
          cost.count <= 256 && cost.wires <= 4096 && cost.depth <= 12,
          '装配展开后超过 256 个实例、4096 条连接或 12 层',
        )
      }
    stack.delete(id)
    memo.set(id, cost)
    return cost
  }
  for (const a of assemblies.values()) {
    measure(a.id)
    const connections = new Map()
    for (const c of a.connections) {
      add(connections, c)
      keys(c, ['id', 'from', 'to'])
      for (const end of [c.from, c.to]) {
        keys(end, ['path', 'ref', 'pin'])
        need(
          typeof end.path === 'string' &&
            end.path.length <= 1164 &&
            /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(end.ref) &&
            typeof end.ref === 'string' &&
            Number.isInteger(end.pin) &&
            end.pin >= 1 &&
            end.pin <= 150,
          '连接端点格式无效',
        )
        let id = a.id
        for (const segment of end.path.split('/')) {
          id = index.get(id)?.get(segment)?.definitionId
          need(id, '连接引用的实例不存在 ' + end.path)
        }
        // A removed pad is reported by the electrical check. A dangling
        // placement path cannot be interpreted at all.
        need(boards.has(id), '连接端点须指向 PCB 实例')
      }
    }
  }
}
