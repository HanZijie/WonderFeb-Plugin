import { bounds } from './geometry.mjs'
import {
  requireValue as need,
  numeric,
  plain,
  resolveSketch,
  sizeOf,
  validName,
} from './parts-sketch.mjs'
import { partPresets, resolveFeatures, validateData } from './parts-features.mjs'
export const builtins = ['board', 'base', 'lid']
export const groups = ['enclosure', 'internal', 'mount', 'custom']
const round = (n) => Number(n.toFixed(7))
const format = (v) => typeof v === 'string' && v.trim() && v.length <= 100
export function nodeState(p, id) {
  const node = p.mechanical?.parts?.find((x) => x.id === id) ?? p.mechanical?.nodes?.[id] ?? {}
  const material = id === 'board' ? 'FR4' : ['base', 'lid'].includes(id) ? 'ABS' : '电子元件'
  return {
    locked: !!node.locked,
    hidden: !!node.hidden,
    material: node.material ?? material,
    ...(node.color ? { color: node.color } : {}),
  }
}
function flags(node) {
  need(plain(node), '零件属性不合法')
  for (const k of ['hidden', 'locked'])
    need(node[k] === undefined || typeof node[k] === 'boolean', '显示和锁定状态应为布尔值')
  if (node.material !== undefined) need(format(node.material), '无效材料名称')
  if (node.color !== undefined)
    need(typeof node.color === 'string' && /^#[a-f0-9]{6}$/i.test(node.color), '颜色需为 #RRGGBB')
}
function componentPose(c) {
  const b = bounds(c)
  return {
    x: c.x,
    y: c.y,
    z: 0,
    w: c.w,
    d: c.d,
    h: c.h,
    width: b.right - b.left,
    depth: b.bottom - b.top,
    height: c.h,
    rotation: c.rotation,
    ...b,
  }
}
function rotated(x, y, angle) {
  const a = (angle * Math.PI) / 180
  return [round(x * Math.cos(a) - y * Math.sin(a)), round(y * Math.cos(a) + x * Math.sin(a))]
}
function place(p, components, part, sketch, features, resolvePart, lookup, e) {
  const b = p.board
  const { width, depth } = sizeOf(sketch)
  const h = features[0].height ?? (features[0].kind === 'revolve' ? depth : undefined)
  const height = h ?? (features[0].path ? Math.max(...features[0].path.map((pt) => pt[2])) : undefined)
  let x = numeric(part.x ?? b.width / 2, lookup, 'X'),
    y = numeric(part.y ?? b.depth / 2, lookup, 'Y'),
    z = numeric(part.z ?? 0, lookup, 'Z')
  let rotation = numeric(part.rotation ?? 0, lookup, '旋转角度', -36000, 36000)
  const a = part.anchor
  let anchor
  if (a != null) {
    need(plain(a), '装配约束格式不正确')
    const ref = a.ref ?? a.target ?? 'board'
    const pose =
      ref === 'board'
        ? { x: b.width / 2, y: b.depth / 2, z: 0, rotation: 0, height: 0 }
        : ref === 'base' || ref === 'lid'
          ? {
              x: b.width / 2,
              y: b.depth / 2,
              z: -b.thickness - e.standoff + (ref === 'lid' ? e.height : 0),
              rotation: 0,
              height: 0,
            }
          : components.has(ref)
            ? componentPose(components.get(ref))
            : resolvePart(ref)
    const kind = a.kind ?? 'fixed'
    need(['fixed', 'coincident', 'concentric', 'hinge', 'slider'].includes(kind), '无效的装配约束')
    need(a.followRotation === undefined || typeof a.followRotation === 'boolean', '跟随旋转应为布尔值')
    const follow = a.followRotation !== false
    let dx = numeric(a.dx ?? 0, lookup, '约束偏移 X'),
      dy = numeric(a.dy ?? 0, lookup, '约束偏移 Y'),
      dz = numeric(a.dz ?? 0, lookup, '约束偏移 Z')
    anchor = { kind, ref, dx, dy, dz, followRotation: follow }
    if (kind === 'hinge' || kind === 'slider') {
      const axis = a.axis ?? (kind === 'hinge' ? 'z' : 'x')
      need(
        kind === 'hinge' ? axis === 'z' : ['x', 'y', 'z'].includes(axis),
        '铰链仅支持 Z 轴，滑动轴可选 X/Y/Z',
      )
      const min = numeric(a.min ?? 0, lookup, '最小行程'),
        max = numeric(a.max ?? (kind === 'hinge' ? 180 : 20), lookup, '最大行程')
      need(max >= min, '运动范围下限超过上限')
      const value = numeric(a.value ?? min, lookup, '运动位置', min, max)
      Object.assign(anchor, { axis, min, max, value })
      if (kind === 'hinge') {
        ;[dx, dy] = rotated(dx, dy, value)
        rotation += value
      } else if (axis === 'x') dx += value
      else if (axis === 'y') dy += value
      else dz += value
    }
    if (follow) {
      ;[dx, dy] = rotated(dx, dy, pose.rotation)
      rotation += pose.rotation
    }
    x = pose.x + dx
    y = pose.y + dy
    z = pose.z + dz
  }
  for (const d of [x, y, z]) need(Math.abs(d) <= 10000, '装配后坐标越界')
  rotation = ((rotation % 360) + 360) % 360
  return {
    id: part.id,
    name: part.name ?? part.id,
    preset: part.preset ?? 'custom',
    group: part.group ?? 'custom',
    ...nodeState(p, part.id),
    x: round(x),
    y: round(y),
    z: round(z),
    rotation,
    sketch,
    features,
    width,
    depth,
    ...(height != null ? { height } : {}),
    ...(anchor ? { anchor } : {}),
  }
}
function openings(p, e, specifications, components, lookup) {
  const occupied = new Set()
  const manual = (e.cutouts ?? []).filter((c) => !c.linkId)
  const linked = specifications.map((o, i) => {
    need(plain(o) && validName(o.id) && !occupied.has(o.id), '无效或重复的开窗编号')
    occupied.add(o.id)
    const c = components.get(o.ref)
    need(c && c.kind !== 'HOLE' && c.kind !== 'VIA', '开窗引用的元件不存在 ' + o.ref)
    const b = p.board,
      pose = componentPose(c)
    const side = o.side
    need(['left', 'right', 'back', 'front', 'lid'].includes(side), '无效开窗方向')
    const clearance = numeric(o.clearance ?? 0.5, lookup, '开窗余量', 0, 100)
    const lateral = side === 'right' || side === 'left'
    const width = numeric(
      o.width ?? (lateral ? pose.depth : pose.width) + 2 * clearance,
      lookup,
      '开窗宽',
      0.05,
      2000,
    )
    const height = numeric(
      o.height ?? (side === 'lid' ? pose.depth : pose.height) + 2 * clearance,
      lookup,
      '开窗高',
      0.05,
      2000,
    )
    const offset =
      (lateral ? c.y - b.depth / 2 : c.x - b.width / 2) + numeric(o.offset ?? 0, lookup, '开窗偏移')
    const z =
      (side === 'lid' ? c.y - b.depth / 2 : e.standoff + b.thickness + c.h / 2) +
      numeric(o.dz ?? 0, lookup, '开窗高度偏移')
    return {
      side,
      width: round(width),
      height: round(height),
      offset: round(offset),
      z: round(z),
      linkId: o.id,
      ref: o.ref,
    }
  })
  need(manual.length + linked.length <= 40, '外壳开窗总数超过 40')
  return [...manual, ...linked]
}
export function model(project) {
  const p = project,
    m = p.mechanical ?? {}
  need(plain(m), 'mechanical 需要对象')
  validateData(m)
  const { parameters = {}, parts = [], nodes = {} } = m
  need(plain(parameters) && Object.keys(parameters).length <= 100, '最多 100 个全局参数')
  need(Array.isArray(parts) && parts.length <= 100, '最多 100 个独立零件')
  need(plain(nodes), '内置零件树无效')
  const components = new Map(p.components.map((c) => [c.ref, c]))
  for (const [id, node] of Object.entries(nodes)) {
    need(builtins.includes(id) || components.has(id), '内置节点不存在 ' + id)
    flags(node)
    need(
      Object.keys(node).every((k) => ['hidden', 'locked', 'material', 'color'].includes(k)),
      '内置节点中含不支持的属性',
    )
  }
  if (m.nextId !== undefined)
    need(Number.isSafeInteger(m.nextId) && m.nextId > 0 && m.nextId < 100000000, '零件序号超限')
  const traces = new Set(p.traces.map((t) => t.id))
  const byId = new Map()
  for (const part of parts) {
    flags(part)
    need(
      validName(part.id) &&
        !byId.has(part.id) &&
        !traces.has(part.id) &&
        !components.has(part.id) &&
        !builtins.includes(part.id),
      '无效或重复的零件编号 ' + part.id,
    )
    if (part.name !== undefined) need(format(part.name), '无效零件名称')
    if (part.group !== undefined) need(groups.includes(part.group), '无效零件分类')
    if (part.preset !== undefined)
      need(
        partPresets.some((t) => t.id === part.preset),
        '无效零件模板',
      )
    byId.set(part.id, part)
  }
  const cache = new Map(),
    pending = new Set()
  function memo(k, fn) {
    if (cache.has(k)) return cache.get(k)
    need(!pending.has(k), '存在循环依赖 ' + [...pending, k].join(' → '))
    need(pending.size < 32, '参数依赖超过 32 层')
    pending.add(k)
    const result = fn()
    pending.delete(k)
    cache.set(k, result)
    return result
  }
  const e = { ...p.enclosure }
  function resolvePart(id) {
    need(byId.has(id), '未找到依赖零件 ' + id)
    return memo('parts.' + id, () => {
      const raw = byId.get(id)
      const sketch = resolveSketch(raw.sketch, lookup)
      const features = resolveFeatures(raw.features, lookup, resolvePart)
      return place(p, components, raw, sketch, features, resolvePart, lookup, e)
    })
  }
  function parameter(k) {
    need(validName(k) && Object.hasOwn(parameters, k), '参数不存在 ' + k)
    return memo(k, () => numeric(parameters[k], lookup, k, -1e7, 1e7))
  }
  let buildingShell = false
  function lookup(ref) {
    const [kind, id, key, ...rest] = ref.split('.')
    need(!rest.length, '不支持的引用 ' + ref)
    if (!id) return parameter(kind)
    if (
      kind === 'board' &&
      !key &&
      ['width', 'depth', 'thickness', 'minWidth', 'clearance', 'edgeClearance'].includes(id)
    )
      return p.board[id]
    if (
      kind === 'enclosure' &&
      !key &&
      ['width', 'depth', 'height', 'wall', 'standoff', 'margin'].includes(id)
    ) {
      need(!buildingShell, '外壳参数不能循环引用外壳')
      return e[id]
    }
    if ((kind === 'parameters' || kind === 'params') && !key) return parameter(id)
    if (kind === 'parts' && key) {
      need(!buildingShell, '外壳参数不能依赖附加零件')
      const part = resolvePart(id)
      if (['x', 'y', 'z', 'width', 'depth', 'height', 'rotation'].includes(key)) return part[key]
    }
    if (kind === 'components' && components.has(id) && key) return componentPose(components.get(id))[key]
    throw Error('机械设计 · 无效引用 ' + ref)
  }
  if (m.enclosure != null) {
    need(plain(m.enclosure), '外壳绑定无效')
    buildingShell = true
    const spec = m.enclosure,
      b = p.board
    const gap = numeric(spec.gap ?? 2, lookup, '围板间距', 0, 500)
    const topGap = numeric(spec.topGap ?? 2, lookup, '盖板净空', 0, 500)
    const standoff = numeric(spec.standoff ?? e.standoff, lookup, '支撑高度', 0, 500)
    const wall = numeric(spec.wall ?? e.wall, lookup, '壁厚', 0.1, 100)
    const top = Math.max(0, ...p.components.map((c) => c.h))
    Object.assign(e, {
      width: round(b.width + 2 * gap),
      depth: round(b.depth + 2 * gap),
      height: round(standoff + b.thickness + top + topGap),
      wall,
      standoff,
    })
    buildingShell = false
  }
  for (const k of Object.keys(parameters)) parameter(k)
  if (m.openings !== undefined) {
    need(Array.isArray(m.openings) && m.openings.length <= 40, '最多 40 个关联开窗')
    e.cutouts = openings(p, e, m.openings, components, lookup)
  }
  return {
    parts: parts.map((part) => resolvePart(part.id)),
    enclosure: e,
    parameters: Object.fromEntries(Object.keys(parameters).map((k) => [k, parameter(k)])),
  }
}
