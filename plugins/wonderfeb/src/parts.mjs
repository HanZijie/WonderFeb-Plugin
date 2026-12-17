import { fitMounts } from './fit-mounts.mjs'
import { validateOutline } from './outline.mjs'
import { newComponent } from './projects.mjs'
import { partPresets, featureKinds, validateData } from './parts-features.mjs'
import { builtins, model, nodeState } from './parts-model.mjs'
import { plain, requireValue as need, validName } from './parts-sketch.mjs'
export { partPresets, featureKinds, nodeState }
export const mechanicalOps = [
  'create_part',
  'update_part',
  'remove_part',
  'restore_part',
  'edit_sketch',
  'modify_feature',
  'rollback_feature',
  'set_parameter',
  'create_enclosure',
  'update_enclosure',
  'create_mounting_structure',
  'align_part_to_pcb',
  'create_connector_cutout',
  'set_outline',
  'bind_part',
  'set_motion',
  'add_constraint',
  'remove_constraint',
]
export function validateMechanical(project) {
  if (project.mechanical !== undefined) {
    need(plain(project.mechanical), '机械数据结构无效')
    model(project)
  }
}
export function resolveParts(project) {
  return project.mechanical ? model(project).parts : []
}
export function resolveParameters(project) {
  return project.mechanical ? model(project).parameters : {}
}
export function recompute(project) {
  if (!project.mechanical) return project
  return { ...project, enclosure: model(project).enclosure }
}
const allowedFlags = ['material', 'color', 'hidden', 'locked']
const editable = [...allowedFlags, 'name', 'group', 'x', 'y', 'z', 'rotation', 'anchor']
function checked(values, fields) {
  need(plain(values), '需要属性对象')
  for (const key of Object.keys(values)) need(fields.includes(key), '不允许修改 ' + key)
  return values
}
function next(items, prefix, serial = 1) {
  const ids = new Set(items.map((item) => item.id))
  let i = serial
  while (ids.has(prefix + i)) i++
  return prefix + i
}
function equal(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  )
}
function geometry(p, id, resolvedParts) {
  const flags = nodeState(p, id)
  if (id === 'board') return [flags.material, flags.color, p.board, p.traces]
  if (id === 'base' || id === 'lid')
    return [
      flags.material,
      flags.color,
      p.board,
      p.enclosure,
      p.components.filter((c) => c.kind === 'HOLE'),
    ]
  const c = p.components.find((c) => c.ref === id)
  if (c) return [flags.material, flags.color, c]
  const part = p.mechanical?.parts?.find((q) => q.id === id)
  if (!part) return null
  // Visibility changes do not change a part's mechanical position.
  const { hidden, locked, ...data } = part
  const resolved = resolvedParts.get(id)
  const { hidden: h, locked: l, ...shape } = resolved
  return [data, shape]
}
export function enforceLocks(before, after) {
  const m = before.mechanical
  if (!m) return
  const ids = [
    ...(m.parts || []).filter((p) => p.locked).map((p) => p.id),
    ...Object.entries(m.nodes || {})
      .filter(([, n]) => n.locked)
      .map(([id]) => id),
  ]
  if (!ids.length) return
  const beforeParts = new Map(resolveParts(before).map((p) => [p.id, p]))
  const afterParts = new Map(resolveParts(after).map((p) => [p.id, p]))
  for (const id of ids)
    need(
      equal(geometry(before, id, beforeParts), geometry(after, id, afterParts)),
      id + ' 已锁定，请先单独解锁',
    )
}
function closest(c, b) {
  if (c.kind === 'DISPLAY') return 'lid'
  return [
    ['left', c.x],
    ['right', b.width - c.x],
    ['back', c.y],
    ['front', b.depth - c.y],
  ].sort((a, b) => a[1] - b[1])[0][0]
}
function create(p, m, a) {
  const preset = partPresets.find((t) => t.id === (a.preset ?? 'custom'))
  need(preset, '未知零件模板')
  const id =
    a.id ??
    next([...m.parts, ...p.components.map((c) => ({ id: c.ref })), ...p.traces], 'P', m.nextId ?? 1)
  if (/^P[0-9]{1,8}$/.test(id)) m.nextId = Math.max(m.nextId ?? 1, Number(id.slice(1)) + 1)
  const part = {
    ...structuredClone(preset),
    id,
    preset: preset.id,
    hidden: false,
    locked: false,
    x: p.board.width / 2,
    y: p.board.depth / 2,
    z: 0,
    rotation: 0,
  }
  for (const k of [...editable, 'sketch', 'features'])
    if (a[k] !== undefined) part[k] = structuredClone(a[k])
  if (a.height !== undefined) part.features[0].height = a.height
  for (const k of ['width', 'depth', 'radius', 'diameter']) if (a[k] !== undefined) part.sketch[k] = a[k]
  need(Array.isArray(part.features), '特征需为数组')
  part.features = part.features.map((f, i) => ({ ...f, id: f.id ?? 'f' + (i + 1) }))
  m.parts.push(part)
}
function modifyFeature(part, a) {
  const list = part.features
  const i = list.findIndex((f, j) => (f.id ?? 'f' + (j + 1)) === a.featureId)
  if (a.op === 'rollback_feature') {
    need(i >= 0, '回滚目标特征不存在')
    list.splice(i + 1)
  } else if (a.action === 'add') {
    need(plain(a.feature), '需要新特征')
    list.push({ ...a.feature, id: a.feature.id ?? next(list, 'f') })
  } else {
    need(i >= 0, '特征不存在 ' + a.featureId)
    if (a.action === 'remove') list.splice(i, 1)
    else {
      need(!a.action || a.action === 'update', '不支持的特征操作')
      const fields = a.values ?? a.feature
      need(
        plain(fields) && (!fields.id || fields.id === a.featureId),
        '请提供特征参数，不可重命名特征编号',
      )
      list[i] = { ...list[i], ...fields, id: a.featureId }
    }
  }
}
// All commands work on a private copy. Resolve expressions and constraints
// before returning so an invalid operation can never mutate its source.
export function applyMechanical(project, command) {
  need(plain(command) && mechanicalOps.includes(command.op), '未知机械操作')
  validateData(command)
  const a = structuredClone(command),
    p = structuredClone(project)
  const m = (p.mechanical ??= {})
  m.parts ??= []
  m.parameters ??= {}
  m.nodes ??= {}
  const { op, id } = a
  const part = m.parts.find((q) => q.id === id)
  const builtin = builtins.includes(id) || p.components.some((c) => c.ref === id)
  const locked = part?.locked || (builtin && nodeState(p, id).locked)
  if (locked && op !== 'update_part') throw Error(id + ' 已锁定，请先解锁')
  switch (op) {
    case 'set_outline': {
      if (a.outline == null) delete p.board.outline
      else p.board.outline = a.outline
      validateOutline(p.board)
      if (a.fitMounts === true) fitMounts(p)
      break
    }
    case 'set_parameter':
      need(
        validName(a.name) &&
          !['board', 'components', 'enclosure', 'parts', 'parameters', 'params'].includes(a.name),
        '全局参数名无效',
      )
      if (a.value === null) delete m.parameters[a.name]
      else m.parameters[a.name] = a.value
      break
    case 'update_enclosure':
    case 'create_enclosure': {
      p.enclosure.enabled = true
      const previous = op === 'update_enclosure' ? m.enclosure : null
      p.enclosure.followBoard = a.followBoard ?? (previous ? p.enclosure.followBoard : undefined) ?? true
      need(typeof p.enclosure.followBoard === 'boolean', 'followBoard 应为布尔值')
      m.enclosure = {
        gap: a.gap ?? previous?.gap ?? 2,
        wall: a.wall ?? previous?.wall ?? p.enclosure.wall,
        topGap: a.topGap ?? previous?.topGap ?? p.enclosure.margin,
        standoff: a.standoff ?? previous?.standoff ?? p.enclosure.standoff,
      }
      break
    }
    case 'create_mounting_structure': {
      const e = p.enclosure
      e.enabled = true
      const level = a.standoff ?? e.standoff
      if (m.enclosure) m.enclosure.standoff = level
      else {
        need(Number.isFinite(level) && level >= 0 && level <= 500, '支撑高度无效')
        e.standoff = level
      }
      const holes = p.components.filter((c) => c.kind === 'HOLE')
      if (a.ref) {
        const hole = holes.find((c) => c.ref === a.ref)
        need(hole, '未找到安装孔 ' + a.ref)
        if (a.x != null) hole.x = a.x
        if (a.y != null) hole.y = a.y
      } else if (!holes.length) {
        const inset = a.inset ?? 4,
          diameter = a.diameter ?? 3.2
        need(
          Number.isFinite(inset) &&
            Number.isFinite(diameter) &&
            diameter > 0 &&
            inset > diameter / 2 &&
            2 * inset + diameter < Math.min(p.board.width, p.board.depth),
          '自动安装孔的边距或直径无效',
        )
        for (const x of [inset, p.board.width - inset])
          for (const y of [inset, p.board.depth - inset]) {
            const c = newComponent(p, 13, x, y)
            c.w = c.d = diameter
            p.components.push(c)
          }
      }
      break
    }
    case 'create_connector_cutout': {
      m.openings ??= []
      const c = p.components.find((c) => c.ref === a.ref)
      const current = m.openings.findIndex((o) => (id ? id === o.id : o.ref === a.ref))
      if (a.remove === true) {
        need(current >= 0, '开窗关联不存在')
        m.openings.splice(current, 1)
        break
      }
      need(c, '开窗元件不存在 ' + a.ref)
      const opening = {
        id: id ?? m.openings[current]?.id ?? next(m.openings, 'O'),
        ref: c.ref,
        side: a.side ?? closest(c, p.board),
      }
      for (const key of ['clearance', 'offset', 'dz', 'width', 'height'])
        if (a[key] != null) opening[key] = a[key]
      if (current >= 0) m.openings[current] = opening
      else m.openings.push(opening)
      p.enclosure.enabled = true
      break
    }
    case 'create_part':
      create(p, m, a)
      break
    case 'restore_part': {
      need(!builtin && plain(a.part) && a.part.id === id, '还原的零件编号必须与目标一致')
      if (part) m.parts[m.parts.indexOf(part)] = a.part
      else m.parts.push(a.part)
      break
    }
    case 'update_part': {
      need(part || builtin, '没有对应的零件 ' + id)
      const fields = checked(a.values, locked ? ['locked', 'hidden'] : builtin ? allowedFlags : editable)
      if (part) {
        if (part.anchor && ['x', 'y', 'z'].some((key) => key in fields) && fields.anchor !== null) {
          throw Error('已约束的零件请调整约束偏移，或先将 anchor 设为 null')
        }
        Object.assign(part, fields)
      } else m.nodes[id] = { ...m.nodes[id], ...fields }
      break
    }
    default: {
      need(part, '未找到独立零件 ' + id)
      if (op === 'remove_part') m.parts.splice(m.parts.indexOf(part), 1)
      if (op === 'edit_sketch') part.sketch = a.sketch
      if (op === 'modify_feature' || op === 'rollback_feature') modifyFeature(part, a)
      if (op === 'add_constraint') {
        need(plain(a.constraint), '请提供草图约束')
        ;(part.sketch.constraints ??= []).push(a.constraint)
      }
      if (op === 'remove_constraint') {
        need(Number.isInteger(a.index) && part.sketch.constraints?.[a.index], '未找到草图约束')
        part.sketch.constraints.splice(a.index, 1)
      }
      if (op === 'align_part_to_pcb' || op === 'bind_part') {
        const { op, id, ...binding } = a
        part.anchor = { ...binding, ref: a.ref ?? a.target ?? 'board' }
      }
      if (op === 'set_motion') {
        need(['hinge', 'slider'].includes(part.anchor?.kind), '请先添加铰链或滑动约束')
        part.anchor.value = a.value
      }
    }
  }
  const nextProject = recompute(p)
  enforceLocks(project, nextProject)
  return nextProject
}
