import { z } from 'zod'
import { Matrix4, MathUtils } from 'three'
import { check } from './analysis.mjs'
import { occurrencePaths } from './occurrences.mjs'
import { editProduct, projectView } from './product.mjs'
import { kinds, need } from './product-graph.mjs'
import { checkSystem } from './system.mjs'
import { localPose } from '../web/scenePose.mjs'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)
const path = z
  .string()
  .max(1164)
  .regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/)
const project = {
  id: z.string().uuid(),
  revision: z.number().int().positive().optional().describe('省略时读取最新产品版本'),
}
const assembly = { ...project, assemblyId: key }
const write = {
  ...assembly,
  revision: z.number().int().positive(),
  commit: z.boolean().default(false).describe('默认只生成候选操作并初筛，true 提交一个整机版本'),
}
const axes = ['x', 'y', 'z', 'rx', 'ry', 'rz']
const xyz = axes.slice(0, 3)
const coordinates = (fields) =>
  z.object(Object.fromEntries(fields.map((axis) => [axis, z.number().finite().optional()]))).strict()
const pose = coordinates(axes)
const endpoint = z
  .object({
    path,
    ref: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,29}$/),
    pin: z.number().int().min(1).max(150),
  })
  .strict()
const round = (n) => Number(n.toFixed(10))
const axisObject = (values) => Object.fromEntries(axes.map((axis, i) => [axis, round(values[i])]))
const rawPose = (i) => Object.fromEntries(axes.map((axis) => [axis, i[axis]]))
function asPose(matrix) {
  // Recover XYZ angles without rounding a near-vertical rotation to
  // a singular pose. Exactly vertical matrices have many equivalent triples.
  const m = matrix.elements
  const cosY = Math.hypot(m[0], m[4])
  const angles = [
    cosY > 1e-12 ? Math.atan2(-m[9], m[10]) : Math.atan2(m[6], m[5]),
    Math.atan2(m[8], cosY),
    cosY > 1e-12 ? Math.atan2(-m[4], m[0]) : 0,
  ]
  return axisObject([...m.slice(12, 15), ...angles.map(MathUtils.radToDeg)])
}
const prefixOf = (path) => path.slice(0, path.lastIndexOf('/') + 1)
const groupOf = (doc) =>
  doc.instances ? 'assembly' : doc.board ? 'board' : doc.part ? 'part' : 'enclosure'
const idsOf = (p) => Object.entries(kinds).flatMap(([kind, k]) => p[k].map((doc) => ({ kind, doc })))
function assemblyOf(p, id) {
  const a = p.assemblies.find((o) => o.id === id)
  need(a, '找不到装配体 ' + id)
  return a
}
function tree(p, assemblyId) {
  const entries = occurrencePaths(p, assemblyId)
  const byPath = new Map(entries.map((r) => [r.path, r]))
  const lookup = (path) => {
    const row = byPath.get(path)
    need(row, '找不到实例 ' + path)
    return row
  }
  const cache = new Map()
  function world(path) {
    if (!path) return new Matrix4()
    if (cache.has(path)) return cache.get(path)
    const { instance } = lookup(path)
    const prefix = prefixOf(path)
    const anchor = instance.relativeTo ? prefix + instance.relativeTo : prefix.slice(0, -1)
    const transform = world(anchor).clone().multiply(localPose(instance))
    cache.set(path, transform)
    return transform
  }
  function describe(path) {
    const { instance, owner, definition } = lookup(path)
    return {
      path,
      ownerId: owner.id,
      name: instance.name,
      locked: !!instance.locked,
      definitionId: definition.id,
      definitionName: definition.name,
      kind: groupOf(definition),
      definitionRevision: definition.revision,
      definitionLocked: !!definition.locked,
      relativeTo: instance.relativeTo ?? null,
      local: rawPose(instance),
      world: asPose(world(path)),
    }
  }
  return { entries, lookup, world, describe }
}
function impact(p, designId) {
  const docs = idsOf(p)
  const source = docs.find((o) => o.doc.id === designId)
  need(source, '未找到该设计 ' + designId)
  const direct = [],
    placements = [],
    variants = []
  for (const { kind, doc } of docs) {
    if (
      doc.boardId === designId ||
      doc.boardIds?.includes(designId) ||
      doc.parentId === designId ||
      doc.assemblyId === designId ||
      doc.instances?.some((i) => i.definitionId === designId)
    )
      direct.push({ kind, id: doc.id, name: doc.name, locked: !!doc.locked })
  }
  const nested = new Set(p.assemblies.flatMap((a) => a.instances.map((i) => i.definitionId)))
  let count = 0
  for (const a of p.assemblies) {
    if (nested.has(a.id) && !p.variants.some((v) => v.assemblyId === a.id)) continue
    const uses = occurrencePaths(p, a.id).filter((row) => row.definition.id === designId)
    if (uses.length || a.id === designId)
      for (const v of p.variants.filter((v) => v.assemblyId === a.id))
        variants.push({
          id: v.id,
          name: v.name,
          assemblyId: a.id,
          uses: a.id === designId ? 1 : uses.length,
        })
    if (nested.has(a.id)) continue
    count += uses.length
    for (const row of uses.slice(0, Math.max(0, 256 - placements.length)))
      placements.push({
        assemblyId: a.id,
        path: row.path,
        name: row.instance.name,
        locked: !!row.instance.locked,
      })
  }
  return {
    designId,
    kind: source.kind,
    name: source.doc.name,
    locked: !!source.doc.locked,
    direct,
    variants,
    count,
    placements,
    truncated: placements.length < count,
  }
}
function brief(p, assemblyId) {
  const r = checkSystem(p, assemblyId)
  const counted = r.items.reduce(
    (acc, item) => acc.set(item.definitionId, (acc.get(item.definitionId) ?? 0) + 1),
    new Map(),
  )
  return {
    assemblyId,
    mode: r.mode,
    summary: r.summary,
    metrics: r.metrics,
    definitions: Object.fromEntries(counted),
    validLinks: r.connections.length,
    issues: r.issues,
    limitations: r.limitations,
  }
}
function read(summary, shape, fn) {
  return {
    summary,
    schema: z.object(shape).strict(),
    run: (args, ctx) => {
      const p = ctx.store().readProduct(args.id, args.revision)
      return { id: p.id, revision: p.revision, ...fn(p, args) }
    },
  }
}
function change(summary, shape, plan) {
  return {
    summary,
    schema: z.object({ ...write, ...shape }).strict(),
    run: (args, ctx) => {
      const store = ctx.store(),
        p = store.readProduct(args.id)
      need(p.revision === args.revision, '整机版本已变化，重新读取并检查候选')
      const a = assemblyOf(p, args.assemblyId)
      const { operations, details, inspect } = plan(p, args, a)
      const next = editProduct(p, operations)
      const before = brief(p, a.id),
        after = brief(next, a.id)
      const extra = inspect?.(next)
      // Guard the same version again inside Store's BEGIN IMMEDIATE.
      const saved = args.commit
        ? store.editProduct(p.id, p.revision, operations, 'CLI', summary + ' · ' + a.name)
        : null
      return {
        id: p.id,
        assemblyId: a.id,
        sourceRevision: p.revision,
        revision: saved?.revision ?? p.revision,
        saved: !!saved,
        operations,
        before,
        after,
        ...details,
        ...extra,
      }
    },
  }
}
function position(p, args) {
  const { assemblyId, path, delta, pose, frame } = args
  need(!(delta && pose), 'pose 和 delta 选其一')
  const rows = tree(p, assemblyId)
  const { instance } = rows.lookup(path)
  const old = instance.relativeTo ?? null
  const relativeTo = args.relativeTo === undefined ? old : args.relativeTo
  const prefix = prefixOf(path)
  const parent = relativeTo ? prefix + relativeTo : prefix.slice(0, -1)
  const base = rows.world(parent)
  const matrix = rows.world(path)
  const local = relativeTo === old ? rawPose(instance) : asPose(base.clone().invert().multiply(matrix))
  const coords = frame === 'world' ? asPose(matrix) : local
  const updates = delta
    ? Object.fromEntries(Object.entries(delta).map(([k, v]) => [k, coords[k] + v]))
    : pose
  need(
    relativeTo !== old || Object.entries(updates ?? {}).some(([k, v]) => v !== coords[k]),
    '请给出位姿变化或新的定位基准',
  )
  const target = { ...coords, ...updates }
  let patch = target
  if (frame === 'world') {
    const desired = Object.keys(updates ?? {}).some((k) => k.startsWith('r'))
      ? localPose(target)
      : matrix.clone().setPosition(target.x, target.y, target.z)
    patch = asPose(base.clone().invert().multiply(desired))
  }
  if (relativeTo !== old) patch.relativeTo = relativeTo
  return {
    operations: [{ op: 'edit_occurrence', assemblyId, path, patch }],
    details: { from: rows.describe(path) },
    inspect: (next) => ({ to: tree(next, assemblyId).describe(path) }),
  }
}
function resize(p, { assemblyId, path, fields, shared, newId, name }) {
  const { definition: d } = tree(p, assemblyId).lookup(path)
  need(!d.part?.native, '导入件请通过 hybrid_model 修改原生几何')
  need(!d.instances, '选中的是子装配，请指定板卡、外壳或零件的完整路径')
  need(
    shared ? !newId && !name : !!newId,
    '默认仅修改当前实例并需要 newId，修改共享定义时请只指定 shared=true',
  )
  const spec = d.board ?? d.mechanical?.enclosure ?? d.enclosure
  const source = d.part
    ? {
        ...(d.part.sketch.kind === 'circle'
          ? { diameter: d.part.sketch.diameter }
          : d.part.sketch.kind === 'rect'
            ? { width: d.part.sketch.width, depth: d.part.sketch.depth }
            : {}),
        height: d.part.features[0].height,
      }
    : spec
  need(Object.keys(fields).length, '缺少尺寸字段')
  for (const k of Object.keys(fields))
    need(Number.isFinite(source?.[k]), '该字段未定义或由参数驱动，不能直接修改 ' + k)
  need(
    Object.entries(fields).some(([k, v]) => v !== source[k]),
    '尺寸未改变',
  )
  const patch = d.board
    ? { board: fields }
    : d.part
      ? fields
      : d.mechanical?.enclosure
        ? { mechanical: { ...d.mechanical, enclosure: { ...source, ...fields } } }
        : { enclosure: fields }
  const operations = []
  if (!shared)
    operations.push({ op: 'detach_occurrence', assemblyId, path, newId, ...(name ? { name } : {}) })
  const id = shared ? d.id : newId
  operations.push({ op: 'update', id, patch })
  return {
    operations,
    details: { shared, original: impact(p, d.id) },
    inspect: (next) => {
      const result = { updated: impact(next, id) }
      if (d.board) result.boardIssues = check(projectView(next, { boardId: id, enclosureId: null }))
      return result
    },
  }
}
function array(p, { assemblyId, definitionId, count, step, origin, prefix, start, relativeTo, name }) {
  const d = idsOf(p).find((row) => row.doc.id === definitionId)?.doc
  need(d && (d.board || d.part || d.enclosure || d.instances), '请提供可放置的设计定义')
  need(count === 1 || Object.values(step).some(Boolean), '多个实例需要非零步距')
  const operations = Array.from({ length: count }, (_, index) => {
    const instance = {
      id: prefix + (start + index),
      definitionId,
      name: (name ?? d.name) + ' ' + (start + index),
      relativeTo: relativeTo ?? null,
    }
    for (const axis of axes) instance[axis] = round((origin[axis] ?? 0) + index * (step[axis] ?? 0))
    return { op: 'add_instance', assemblyId, instance }
  })
  return { operations }
}
function wire(p, { action, wireId, from, to }, a) {
  const links = a.connections.slice()
  const index = links.findIndex((c) => c.id === wireId)
  need(action === 'add' ? index < 0 : index >= 0, '连接编号已占用或未找到 ' + wireId)
  if (action === 'remove') {
    need(!from && !to, '移除连接时只需指定 wireId')
    links.splice(index, 1)
  } else {
    const rows = tree(p, a.id)
    const link = { id: wireId, from: from ?? links[index]?.from, to: to ?? links[index]?.to }
    need((from || to) && link.from && link.to, '添加连接需要两个端点，编辑时至少指定一个端点')
    need(link.from.path !== link.to.path, '端点必须属于不同的板实例')
    for (const pin of [link.from, link.to]) {
      const { definition: d } = rows.lookup(pin.path)
      const pad = d.components?.find((c) => c.ref === pin.ref)?.pads[pin.pin - 1]
      need(pad, '未找到板卡端点 ' + pin.path + '/' + pin.ref + '.' + pin.pin)
    }
    if (action === 'add') links.push(link)
    else links[index] = link
  }
  return { operations: [{ op: 'update', id: a.id, patch: { connections: links } }] }
}

// Group siblings in the owner's frame. Harness paths can originate above
// the changed owner, and must be remapped in every referring assembly.
function group(p, { newId, instanceId, instanceIds, name, origin }, owner) {
  const ids = new Set(instanceIds)
  const inside = owner.instances.filter((i) => ids.has(i.id))
  need(ids.size === inside.length && ids.size === instanceIds.length, '请选择同一层级中不同且存在的实例')
  need(!owner.instances.some((i) => i.id === instanceId), '新组实例编号已占用')
  for (const i of owner.instances) {
    if (i.relativeTo)
      need(
        ids.has(i.id) === ids.has(i.relativeTo),
        '分组将拆开相对定位关系，请一并选择或先解除 ' + i.id + ' → ' + i.relativeTo,
      )
  }
  const children = inside.map((i) =>
    i.relativeTo
      ? i
      : { ...i, ...Object.fromEntries(xyz.map((axis) => [axis, round(i[axis] - (origin[axis] ?? 0))])) },
  )
  const collection = new Map(p.assemblies.map((a) => [a.id, a]))
  function rewire(a, pin) {
    const parts = pin.path.split('/')
    for (let j = 0; j < parts.length; j++) {
      if (a === owner && ids.has(parts[j])) {
        parts.splice(j, 0, instanceId)
        return { ...pin, path: parts.join('/') }
      }
      a = collection.get(a.instances.find((i) => i.id === parts[j])?.definitionId)
    }
    return pin
  }
  const internal = [],
    updates = []
  for (const a of p.assemblies) {
    let changed = false
    const connections = []
    for (const c of a.connections) {
      const from = rewire(a, c.from),
        to = rewire(a, c.to)
      if (from !== c.from || to !== c.to) changed = true
      if (a === owner && from !== c.from && to !== c.to) internal.push(c)
      else connections.push({ ...c, from, to })
    }
    if (changed) updates.push({ op: 'update', id: a.id, patch: { connections } })
  }
  const operations = [
    { op: 'create', kind: 'assembly', id: newId, name, instances: children, connections: internal },
    ...inside.map((i) => ({ op: 'remove_instance', assemblyId: owner.id, id: i.id })),
    {
      op: 'add_instance',
      assemblyId: owner.id,
      instance: { id: instanceId, definitionId: newId, name, ...origin },
    },
    ...updates,
  ]
  return {
    operations,
    details: {
      ownerImpact: impact(p, owner.id),
      grouped: inside.map((i) => instanceId + '/' + i.id),
      rewired: updates.map((o) => o.id),
      internalLinks: internal.length,
      ...(owner.cadBoardId && ids.has('board')
        ? { notice: '分组后原单板装配不再自动同步默认 CAD 放置。' }
        : {}),
    },
  }
}
function motion(p, { assemblyId, path, axis, amount, samples }) {
  const { instance } = tree(p, assemblyId).lookup(path)
  need(amount !== 0, '运动行程不能为零')
  const limits = new Set(['仅在离散位置检查整机包围盒，采样点间的干涉及精确实体需单独复核。'])
  const results = []
  let operations
  for (let i = 0; i < samples; i++) {
    const offset = round((amount * i) / (samples - 1))
    const value = round(instance[axis] + offset)
    operations = [{ op: 'edit_occurrence', assemblyId, path, patch: { [axis]: value } }]
    const state = i === 0 ? p : editProduct(p, operations)
    const report = checkSystem(state, assemblyId)
    for (const msg of report.limitsByDomain.mechanical) limits.add(msg)
    const uncertain =
      !report.metrics.complete ||
      report.issues.some((o) => o.code === 'GEOMETRY_INCOMPLETE') ||
      report.metrics.errors + report.metrics.warnings > report.issues.length
    const pairs = report.issues.filter((o) => o.code === 'POSSIBLE_INTERFERENCE').map((o) => o.refs)
    results.push({ offset, value, overlaps: report.metrics.overlaps, uncertain, pairs })
  }
  return {
    assemblyId,
    path,
    axis,
    unit: axis.length === 2 ? 'deg' : 'mm',
    samples: results,
    overlapSamples: results.filter((r) => r.overlaps).length,
    uncertainSamples: results.filter((r) => r.uncertain).length,
    limitations: [...limits],
    endOperations: operations,
    mode: 'screening',
  }
}
function compare(p, { left, right }) {
  function info(id) {
    const a = assemblyOf(p, p.variants.find((v) => v.id === id)?.assemblyId ?? id)
    const summary = brief(p, a.id)
    return { id, name: p.variants.find((v) => v.id === id)?.name ?? a.name, ...summary }
  }
  const first = info(left),
    second = info(right)
  const ids = new Set([...Object.keys(first.definitions), ...Object.keys(second.definitions)])
  const delta = Object.fromEntries(
    [...ids].map((id) => [id, (second.definitions[id] ?? 0) - (first.definitions[id] ?? 0)]),
  )
  return { left: first, right: second, definitionDelta: delta }
}
export const commands = {
  assembly_tree: read(
    '列出装配实例、定位基准、世界位姿与当前层线束',
    { ...assembly, path: path.optional() },
    (p, a) => {
      const owner = assemblyOf(p, a.assemblyId),
        rows = tree(p, a.assemblyId)
      const items = a.path ? [rows.describe(a.path)] : rows.entries.map((r) => rows.describe(r.path))
      return {
        assemblyId: owner.id,
        name: owner.name,
        assemblyRevision: owner.revision,
        locked: !!owner.locked,
        items,
        connections: owner.connections,
      }
    },
  ),
  design_impact: read(
    '查看定义的直接依赖、根装配引用与方案使用范围',
    { ...project, designId: key },
    (p, args) => impact(p, args.designId),
  ),
  position_instance: change(
    '移动、旋转或修改实例定位基准',
    {
      path,
      relativeTo: key
        .nullable()
        .optional()
        .describe('同级实例 ID，null 解除定位。仅更改基准时保留世界位姿'),
      frame: z.enum(['local', 'world']).default('local').describe('局部基准或所选装配的世界坐标系'),
      pose: pose.optional().describe('绝对位置 mm，XYZ 欧拉角 °'),
      delta: pose.optional().describe('相对于当前值的增量，与 pose 互斥'),
    },
    position,
  ),
  resize_instance: change(
    '独立调整所选实例或修改所有共享定义尺寸',
    {
      path,
      fields: coordinates([
        'width',
        'depth',
        'height',
        'thickness',
        'wall',
        'gap',
        'topGap',
        'standoff',
        'diameter',
        'margin',
      ]).describe('仅直接修改数值尺寸，单位 mm'),
      shared: z.boolean().default(false).describe('默认独立化，true 修改共享原设计'),
      newId: key.optional().describe('新定义编号，仅独立化时必填'),
      name: z.string().min(1).max(100).optional(),
    },
    resize,
  ),
  assembly_array: change(
    '按等步距在装配中插入同一设计的多个实例',
    {
      definitionId: key,
      prefix: key.describe('实例编号前缀'),
      count: z.number().int().min(1).max(256),
      start: z.number().int().min(0).max(999999).default(1),
      origin: pose.default({}),
      step: pose.default({}).describe('每步沿基准轴的平移和角度增量'),
      name: z.string().min(1).max(90).optional(),
      relativeTo: key.optional(),
    },
    array,
  ),
  group_instances: change(
    '把同层实例组成新的子装配并更新线束路径',
    {
      instanceIds: z.array(key).min(2).max(256),
      newId: key.describe('新子装配定义编号'),
      instanceId: key.describe('新组实例编号'),
      name: z.string().min(1).max(100),
      origin: coordinates(xyz).default({}).describe('新子装配原点，父级坐标 mm'),
    },
    group,
  ),
  wire_assembly: change(
    '按实例路径与引脚编号维护跨板连接',
    {
      action: z.enum(['add', 'update', 'remove']),
      wireId: key,
      from: endpoint.optional(),
      to: endpoint.optional(),
    },
    wire,
  ),
  sample_motion: read(
    '对装配实例做离散行程干涉初筛并生成终点操作',
    {
      ...assembly,
      path,
      axis: z.enum(axes),
      amount: z.number().finite().min(-100000).max(100000).describe('相对局部位移 mm 或角度 °'),
      samples: z.number().int().min(2).max(51).default(11),
    },
    motion,
  ),
  compare_variants: read(
    '比较两个装配或备选方案的实例数量、跨板连接和装配初筛',
    {
      ...project,
      left: key.describe('基准方案或装配编号'),
      right: key.describe('对照方案或装配编号'),
    },
    compare,
  ),
}
