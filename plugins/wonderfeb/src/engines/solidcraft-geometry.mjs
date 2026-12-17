import { spanOf, viaDepth } from '../stackup.mjs'
// Geometry-only compiler. No caller-supplied script, free-form command,
// filename, shell argument or external path passes through to SolidCraft.
import { outlineSegments, capsuleSegments, outlineProbe } from '../outline.mjs'
import { padAt } from '../geometry.mjs'
import { mountingPostLayout } from '../posts.mjs'

const materialColors = {
  Aluminum: '#a0abb8',
  Brass: '#cea247',
  ABS: '#92a8c0',
  PA: '#99b4be',
  Silicone: '#a694b7',
  Steel: '#8092a5',
}
const need = (ok, msg) => {
  if (!ok) throw Error('SolidCraft · ' + msg)
}
const finite = (value, name, min = -10000, max = 10000) => {
  need(Number.isFinite(value) && value >= min && value <= max, name + ' 数值越界')
  return value
}
const vec = (v, n = 3) => {
  need(Array.isArray(v) && v.length === n, '坐标长度不正确')
  return v.map((x) => finite(x, '坐标'))
}
const mm = (v, label) => finite(v, label, 0.0001, 5000)
const degree = (value) => finite(value, '角度', -3600, 3600) + ' deg'
const unit = (axis) => ({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] })[axis]
const asLocal = ([x, y]) => [x, -y]
const rect = (width, depth, radius = 0) => ({ kind: 'rect', width, depth, radius })
const plus = (a, b) => a.map((x, i) => x + b[i])
const EPS = 0.005

export function compileSolids(p, parts = [], options = {}) {
  const b = p.board,
    e = p.enclosure,
    t = b.thickness
  const clearance = finite(options.clearance ?? 0, '最小间隙', 0, 100)
  const commands = [],
    steps = [],
    issues = [],
    warnings = [],
    bodies = new Map(),
    refs = new Map(),
    used = new Set()
  const at = (x, y) => [x - b.width / 2, b.depth / 2 - y]
  let ref = 'board',
    serial = 0
  const emit = (command, params = {}) => {
    need(commands.length < 2500, '几何操作过多，请拆分组件')
    commands.push({ command, params })
    steps.push(ref)
  }
  const note = (severity, code, message, ...refs) => issues.push({ severity, code, message, refs })
  const register = (id, role, color, part = {}) => {
    ref = id
    const flags = p.mechanical?.nodes?.[id] || part
    const target = 'WF' + (bodies.size + 1)
    const hue = flags.color || flags.material
    const shade = /^#[0-9a-f]{6}$/i.test(hue) ? hue : materialColors[hue] || color
    bodies.set(target, {
      name: id,
      role,
      color: shade,
      hidden: !!flags.hidden,
      material: flags.material || '',
    })
    refs.set(id, target)
    return target
  }
  const identity = (target, operation = 'new') =>
    operation === 'new' ? { operation, body_name: target } : { operation, targets: [target] }
  const box = (target, center, w, d, h, op) =>
    emit('solid.box', { center, length: w, width: d, height: h, ...identity(target, op) })
  const cylinder = (target, base, diameter, height, op) =>
    emit('solid.cylinder', { base, diameter, height, ...identity(target, op) })
  const sketch = (z, draw, plane = 'XY') => {
    const name = 'WS' + ++serial
    emit('sketch.create', { plane, name, offset: z })
    draw()
    emit('sketch.finish')
    return name
  }
  const poly = (points) => emit('sketch.line', { points, closed: true })
  const circle = (center, diameter) => emit('sketch.circle.center', { center, radius: diameter / 2 })
  const profile = (segments) => {
    for (const { a, b, mid } of segments) {
      const start = at(...a),
        end = at(...b)
      if (mid) emit('sketch.arc.three_point', { start, end, through: at(...mid) })
      else emit('sketch.line', { points: [start, end] })
    }
  }
  const draw = (s, x = 0, y = 0) => {
    if (s.kind === 'rect') {
      const radius = s.radius || 0
      emit(radius ? 'sketch.rectangle.rounded' : 'sketch.rectangle.two_point', {
        p0: [x - s.width / 2, y - s.depth / 2],
        p1: [x + s.width / 2, y + s.depth / 2],
        ...(radius ? { radius } : {}),
      })
    } else if (s.kind === 'circle') circle([x, y], s.diameter)
    else if (s.kind === 'polygon') poly(s.points.map((pt) => plus(asLocal(pt), [x, y])))
    else need(false, '未支持草图 ' + s.kind)
  }
  const extrude = (target, z, height, drawing, op) =>
    emit('solid.extrude', {
      sketch: sketch(z, drawing),
      distance: height,
      ...identity(target, op),
    })
  const prism = (target, s, x, y, z, h, op) => {
    if (s.kind === 'rect' && !s.radius) box(target, [x, y, z + h / 2], s.width, s.depth, h, op)
    else if (s.kind === 'circle') cylinder(target, [x, y, z], s.diameter, h, op)
    else extrude(target, z, h, () => draw(s, x, y), op)
  }

  // A through-profile with inner loops avoids repeated per-drill booleans.
  const board = register('board', 'pcb', '#147660')
  const holes = [],
    partial = []
  for (const c of p.components) {
    if (c.kind === 'HOLE') holes.push({ name: c.ref, xy: [c.x, c.y], dia: c.w })
    else
      for (const pad of c.pads)
        if (pad.drill > 0)
          (spanOf(c).type === 'through' ? holes : partial).push({
            name: c.ref,
            xy: padAt(c, pad),
            dia: pad.drill,
          })
  }
  need(holes.length + partial.length <= 650, '单板钻孔超过 650 个')
  const edge = outlineProbe(b)
  for (const h of [...holes, ...partial])
    need(edge(h.xy) >= h.dia / 2 - 1e-7, h.name + ' 钻孔超出板边或进入通槽，无法生成有效实体')
  for (const [name, v] of [
    ['boardThickness', t],
    ['caseWall', e.wall],
  ])
    emit('parameters.add', { name, expression: v + ' mm' })
  extrude(board, '-boardThickness', 'boardThickness', () => {
    profile(outlineSegments(b))
    for (const slot of b.outline?.slots || []) profile(capsuleSegments(slot))
    for (const h of holes) circle(at(...h.xy), h.dia)
  })

  for (const hole of partial) {
    const { bottom, height } = viaDepth(
      b,
      p.components.find((c) => c.ref === hole.name),
    )
    cylinder(board, [...at(...hole.xy), -bottom], hole.dia, height, 'cut')
  }
  const posts = mountingPostLayout(p)
  if (e.enabled) {
    const { width: w, depth: d, wall, height, standoff } = e
    const bottom = -t - standoff,
      top = bottom + height,
      skirt = Math.min(height, 2 * wall)
    const g = wall + 0.25
    const shell = (target, expand, z, h, op) => {
      if (e.followBoard) {
        const dx = (w - b.width) / 2 + expand,
          dy = (d - b.depth) / 2 + expand
        need(dx >= 0 && dy >= 0, '随板外壳内腔尺寸小于 PCB，请调整外壳间隙')
        extrude(target, z, h, () => profile(outlineSegments(b, dx, dy)), op)
      } else prism(target, rect(w + expand * 2, d + expand * 2, expand), 0, 0, z, h, op)
    }
    const base = register('base', 'base', '#809aaf')
    shell(base, wall, bottom - wall, wall + height)
    shell(base, 0, bottom, height + 1, 'cut')
    for (const id of posts.skipped) note('warning', 'POST_SKIPPED', id + ' 的支柱间距不足，已略过', id)
    if (standoff > 0 && !posts.posts.length) note('warning', 'NO_POSTS', '没有支柱支撑板底', 'base')
    for (const post of posts.posts) {
      ref = post.ref
      cylinder(base, [post.x, post.y, bottom - EPS], post.radius * 2, standoff + EPS, 'join')
      cylinder(base, [post.x, post.y, bottom - wall - 1], post.boreRadius * 2, wall + standoff + 2, 'cut')
    }
    const lid = register('lid', 'lid', '#afcede')
    shell(lid, g + wall, top - skirt, skirt + wall)
    shell(lid, g, top - skirt - 1, skirt + 1, 'cut')
    for (const [i, cut] of (e.cutouts || []).entries()) {
      ref = '开孔 ' + (i + 1)
      const { side, offset: x, z, width: a, height: h } = cut
      if (side === 'lid') {
        box(lid, [x, -z, top + wall / 2], a, h, wall + 2, 'cut')
        continue
      }
      need(['front', 'back', 'left', 'right'].includes(side), '开窗面无效')
      const sideways = ['left', 'right'].includes(side)
      const sign = side === 'front' || side === 'left' ? -1 : 1
      const across = sideways ? w : d
      const clip = (target, delta, lo, hi) => {
        if (z + h / 2 <= lo || z - h / 2 >= hi) return false
        const center = sign * (across / 2 + delta + wall / 2)
        const pos = sideways ? [center, -x, bottom + z] : [x, center, bottom + z]
        box(target, pos, sideways ? wall + 0.1 : a, sideways ? a : wall + 0.1, h, 'cut')
        return true
      }
      const wallCut = clip(base, 0, -wall, height)
      const skirtCut = clip(lid, g, height - skirt, height + wall)
      if (!wallCut && !skirtCut) note('error', 'CUTOUT_EMPTY', ref + ' 不在外壳高度内', 'base', 'lid')
    }
  }

  // The package solids are deliberately simple. Board pads are not bodies.
  for (const c of p.components) {
    if (c.kind === 'HOLE' || c.kind === 'VIA' || c.h <= 0) continue
    const key = register(c.ref, 'component', '#485a68')
    const [x, y] = at(c.x, c.y)
    const rot = c.rotation % 180 !== 0
    box(key, [x, y, c.h / 2], rot ? c.d : c.w, rot ? c.w : c.d, c.h)
  }

  const placed = new Set(),
    visiting = new Set(),
    consumed = new Set()
  const build = (part) => {
    if (placed.has(part.id)) return
    need(!visiting.has(part.id), '布尔操作出现循环依赖')
    visiting.add(part.id)
    for (const f of part.features)
      if (f.kind === 'boolean') {
        const other = parts.find((k) => k.id === f.target)
        need(other, '找不到布尔工具实体 ' + f.target)
        build(other)
      }
    const key = register(part.id, 'component', '#91a6ba', part)
    const [x, y] = at(part.x, part.y)
    const s = part.sketch
    let height,
      world = false,
      copied = false
    const toWorld = () => {
      if (world) return
      world = true
      if (x || y || part.z || part.rotation)
        emit('solid.move', {
          bodies: [key],
          translate: [x, y, part.z],
          angle: degree(-part.rotation % 360),
          origin: [0, 0, 0],
        })
    }
    const inside = () => need(!world, part.id + ' 的局部特征必须在阵列、镜像和布尔操作之前')
    const requireHeight = () => {
      inside()
      need(Number.isFinite(height), part.id + ' 此步骤要求已经存在平顶实体')
    }
    const simple = () => need(s.kind === 'rect' && !s.radius, '该特征需要直角矩形截面')
    for (const f of part.features) {
      ref = part.id + ' / ' + f.id
      switch (f.kind) {
        case 'extrude': {
          height = f.height
          const param = 'height' + key
          emit('parameters.add', { name: param, expression: f.height + ' mm' })
          extrude(key, 0, param, () => draw(s))
          break
        }
        case 'cut':
        case 'hole': {
          requireHeight()
          const depth = f.height ?? height
          const shape = f.kind === 'hole' ? { kind: 'circle', diameter: f.diameter } : f.sketch
          prism(
            key,
            shape,
            f.x,
            -f.y,
            height - depth - (depth >= height ? EPS : 0),
            depth + EPS + (depth >= height ? EPS : 0),
            'cut',
          )
          break
        }
        case 'revolve': {
          const body = () => {
            if (s.kind === 'rect') {
              need(!s.radius, '旋转特征需要直角矩形或正半径截面')
              const r = f.diameter ? f.diameter / 2 : s.width
              height = f.height ?? s.depth
              poly([
                [0, 0],
                [r, 0],
                [r, -height],
                [0, -height],
              ])
            } else if (s.kind === 'polygon') {
              need(
                s.points.every((pt) => pt[0] >= 0),
                '旋转截面不能穿过轴线',
              )
              poly(s.points.map(asLocal))
            } else need(false, '旋转特征需要矩形或半径为非负值的多边形截面')
          }
          need(!f.axis || f.axis === 'z', '当前旋转轴仅支持局部 Z')
          emit('solid.revolve', {
            sketch: sketch(0, body, 'XZ'),
            axis: 'Z',
            angle: degree(f.angle),
            ...identity(key),
          })
          break
        }
        case 'loft': {
          height = f.height
          const a = sketch(0, () => draw(s)),
            b = sketch(height, () => draw(f.sketch, f.x || 0, -(f.y || 0)))
          emit('solid.loft', { sections: [{ sketch: a }, { sketch: b }], ...identity(key) })
          break
        }
        case 'sweep': {
          const pts = f.path.map(([x, y, z]) => [x, -y, z])
          need(
            pts[0].every((n) => n === 0) && !pts[1][0] && !pts[1][1] && pts[1][2] > 0,
            '扫掠路径应从局部原点沿 +Z 起步',
          )
          const section = sketch(0, () => draw(s)),
            route = 'WS' + ++serial
          emit('sketch.create3d', { name: route })
          emit('sketch.line3d', { points: pts })
          emit('sketch.finish')
          emit('solid.sweep', {
            sketch: section,
            path_sketch: route,
            path: pts.slice(1).map((p, i) => 'w' + (i + 1)),
            ...identity(key),
          })
          break
        }
        case 'chamfer':
        case 'fillet': {
          requireHeight()
          if (s.kind === 'rect') simple()
          need(s.kind !== 'circle', '圆柱侧边无法应用垂直棱边特征')
          const corners =
            s.kind === 'polygon'
              ? s.points.map(asLocal)
              : [
                  [-1, -1],
                  [-1, 1],
                  [1, -1],
                  [1, 1],
                ].map(([x, y]) => [(x * s.width) / 2, (y * s.depth) / 2])
          emit('solid.' + f.kind, {
            body: key,
            edges: corners.map((pt) => [...pt, height / 2]),
            ...(f.kind === 'fillet' ? { radius: f.radius } : { distance: f.distance }),
          })
          break
        }
        case 'shell':
          requireHeight()
          emit('solid.shell', { body: key, faces: [[0, 0, height]], thickness: f.thickness })
          break
        case 'draft':
          requireHeight()
          simple()
          emit('solid.draft', {
            body: key,
            faces: [
              [-s.width / 2, 0, height / 2],
              [s.width / 2, 0, height / 2],
              [0, -s.depth / 2, height / 2],
              [0, s.depth / 2, height / 2],
            ],
            angle: degree(f.angle),
            neutral: 'XY',
          })
          break
        case 'thread': {
          requireHeight()
          need(
            s.kind === 'circle' && s.diameter === f.diameter && f.height <= height,
            '螺纹直径须匹配圆柱，长度不超过柱高',
          )
          emit('solid.thread', {
            faces: [{ body: key, point: [f.diameter / 2, 0, height / 2] }],
            designation: 'M' + f.diameter + 'x' + f.pitch,
            length: f.height,
            modeled: true,
            from: [f.diameter / 2, 0, height],
          })
          break
        }
        case 'array': {
          toWorld()
          need(!copied, '一个零件仅可创建一组阵列或镜像')
          const vector = [f.dx, -f.dy, f.dz]
          emit('solid.pattern.rectangular', {
            bodies: [key],
            dir1: vector,
            count1: f.count,
            spacing1: Math.hypot(...vector),
            body_name_template: key + '_copy_{i}',
          })
          copied = true
          break
        }
        case 'mirror': {
          toWorld()
          need(!copied, '一个零件仅可创建一组阵列或镜像')
          const normal = unit(f.axis)
          need(Array.isArray(normal), '镜像轴无效')
          emit('solid.mirror', { bodies: [key], plane: { origin: [0, 0, 0], normal } })
          copied = true
          break
        }
        case 'boolean': {
          toWorld()
          need(!copied && !consumed.has(f.target), '阵列后无法执行布尔操作，或工具实体已被消耗')
          const target = refs.get(f.target)
          const op = { union: 'join', subtract: 'cut', intersect: 'intersect' }[f.mode]
          need(typeof op === 'string' && target, '布尔工具或操作无效')
          emit('solid.combine', { target: key, tools: [target], operation: op, keep_tools: false })
          consumed.add(f.target)
          break
        }
        case 'solidcraft': {
          inside()
          for (const entry of f.commands) {
            // Structured native primitives are rebuilt field by field. In
            // particular no caller may provide paths, expressions, or body selectors.
            const { command, params } = entry
            need(
              ['solid.box', 'solid.cylinder'].includes(command) && params && typeof params === 'object',
              '仅允许显式的 SolidCraft 盒体或圆柱命令',
            )
            const cube = command === 'solid.box'
            const allowed = cube
              ? ['length', 'width', 'height', 'center', 'operation']
              : ['diameter', 'height', 'base', 'operation']
            need(
              Object.keys(params).every((k) => allowed.includes(k)),
              '原生命令含未知选项',
            )
            const h = mm(params.height, '高度')
            const op = params.operation || 'new'
            need(
              used.has(key) ? ['cut', 'join', 'intersect'].includes(op) : op === 'new',
              '原生特征须先创建单体，再对其做布尔操作',
            )
            if (cube)
              box(
                key,
                vec(params.center ?? [0, 0, h / 2]),
                mm(params.length, '长度'),
                mm(params.width, '宽度'),
                h,
                op,
              )
            else cylinder(key, vec(params.base ?? [0, 0, 0]), mm(params.diameter, '直径'), h, op)
            used.add(key)
          }
          height = undefined
          break
        }
        default:
          need(false, '暂不支持特征 ' + f.kind)
      }
      used.add(key)
    }
    toWorld()
    placed.add(part.id)
    visiting.delete(part.id)
  }
  for (const part of parts) build(part)
  emit('inspect.measure')
  emit('inspect.clearance', {
    min_volume: 0.000001,
    clearance: Math.max(clearance, e.enabled ? e.margin : 0),
  })
  if (!p.components.some((c) => c.kind !== 'VIA' && c.kind !== 'HOLE'))
    warnings.push('此设计未包含电子元件本体。')
  else warnings.push('电子元件采用项目外形尺寸，未包含管脚、铜厚和插头运动空间。')
  return {
    commands,
    steps,
    bodies,
    issues,
    warnings,
    consumed,
    holes: holes.length + partial.length,
    posts: e.enabled ? posts.posts.length : 0,
  }
}
