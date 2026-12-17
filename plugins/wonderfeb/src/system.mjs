import { Euler, Matrix4, MathUtils } from 'three'
import { checkConnections } from './system-electrical.mjs'
import { checkGeometry } from './system-geometry.mjs'

// One rigid transformation per occurrence. References are resolved inside
// the current occurrence of the parent assembly, never at definition scope.
function expand(product, assemblyId) {
  const docs = new Map()
  const kinds = new Map()
  for (const kind of ['board', 'enclosure', 'part', 'assembly']) {
    for (const doc of product[kind === 'assembly' ? 'assemblies' : kind + 's'] || []) {
      if (docs.has(doc.id)) throw Error('装配定义编号重复 ' + doc.id)
      docs.set(doc.id, doc)
      kinds.set(doc.id, kind)
    }
  }
  if (kinds.get(assemblyId) !== 'assembly') throw Error('未找到装配 ' + assemblyId)
  const items = []
  const links = []
  const pending = new Set()
  let count = 0
  function visit(assembly, parent, prefix) {
    if (pending.has(assembly.id)) throw Error('子装配循环引用 ' + assembly.id)
    if (pending.size >= 12) throw Error('装配层级过深')
    pending.add(assembly.id)
    const list = assembly.instances
    count += list.length
    if (count > 256) throw Error('展开后的装配超过 256 个实例')
    const siblings = new Map(list.map((i) => [i.id, i]))
    if (siblings.size !== list.length) throw Error('装配内的实例编号重复')
    const poses = new Map()
    const visiting = new Set()
    function pose(i) {
      if (poses.has(i.id)) return poses.get(i.id)
      if (visiting.has(i.id)) throw Error('实例定位循环引用 ' + prefix + i.id)
      visiting.add(i.id)
      const { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, relativeTo } = i
      if (![x, y, z, rx, ry, rz].every(Number.isFinite)) throw Error('实例位姿参数无效 ' + prefix + i.id)
      if (relativeTo && !siblings.has(relativeTo))
        throw Error('找不到相对定位实例 ' + prefix + relativeTo)
      const anchor = relativeTo ? pose(siblings.get(relativeTo)) : parent
      const rotation = new Euler(...[rx, ry, rz].map(MathUtils.degToRad), 'XYZ')
      const world = new Matrix4().makeRotationFromEuler(rotation).setPosition(x, y, z).premultiply(anchor)
      visiting.delete(i.id)
      poses.set(i.id, world)
      return world
    }
    for (const i of list) {
      const path = prefix + i.id
      const definition = docs.get(i.definitionId)
      if (!definition) throw Error('装配实例 ' + path + ' 缺少设计定义 ' + i.definitionId)
      const world = pose(i)
      const kind = kinds.get(i.definitionId)
      if (kind === 'assembly') visit(definition, world, path + '/')
      else
        items.push({
          path,
          definitionId: definition.id,
          revision: definition.revision,
          kind,
          name: i.name || definition.name,
          matrix: world.toArray(),
        })
    }
    for (const link of assembly.connections ?? []) {
      if (links.length >= 4096) throw Error('展开后的跨板连接超过 4096 条')
      const qualify = (pin) => ({ ...pin, path: prefix + pin.path })
      links.push({ id: prefix + link.id, from: qualify(link.from), to: qualify(link.to) })
    }
    pending.delete(assembly.id)
  }
  visit(docs.get(assemblyId), new Matrix4(), '')
  return { docs, items, links }
}

export function checkSystem(product, assemblyId) {
  const { docs, items, links } = expand(product, assemblyId)
  const issues = []
  const electrical = new Set(),
    mechanical = new Set()
  let errors = 0,
    warnings = 0
  function issue(severity, code, message, refs) {
    if (severity === 'error') errors++
    else warnings++
    if (issues.length < 200) issues.push({ severity, code, message, refs })
  }
  if (!items.length) issue('warning', 'EMPTY_ASSEMBLY', '此装配尚未放置任何实体。', [])
  else if (items.length === 1)
    issue('warning', 'SINGLE_OCCURRENCE', '只有一个实体实例，尚无法检查实例间干涉。', [items[0].path])
  const connections = checkConnections(docs, items, links, issue, electrical)
  const geometry = checkGeometry(items, docs, issue, mechanical)
  const total = errors + warnings
  const general = total > issues.length ? ['结果过多，仅列出前 200 项。'] : []
  const summary = [
    items.length + ' 个实例',
    connections.length + ' 条跨板连接',
    total ? total + ' 项待复核' : '初筛未见异常',
  ].join(' · ')
  return {
    assemblyId,
    projectRevision: product.revision,
    items,
    connections,
    issues,
    summary,
    limitations: [...electrical, ...mechanical, ...general],
    limitsByDomain: { electrical: [...electrical, ...general], mechanical: [...mechanical, ...general] },
    metrics: { errors, warnings, links: links.length, ...geometry },
    mode: 'screening',
  }
}
