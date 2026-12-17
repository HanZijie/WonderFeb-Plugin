import { orderedIds, stackThickness, makeStack, viaSpan, boardRuleFields } from './stackup.mjs'
// Bounded reader for the supported subset of KiCad's S-expression PCB format.
// https://dev-docs.kicad.org/en/file-formats/sexpr-pcb/
import { library, makeProject } from './projects.mjs'
import { padAt } from './geometry.mjs'
import { validate } from './validate.mjs'

function requireField(ok, message) {
  if (!ok) throw Error('KiCad 导入失败 · ' + message)
}

// Never evaluate source, resolve external paths or load footprint models.
function parse(text) {
  requireField(typeof text === 'string' && text.length <= 8 * 1024 * 1024, '文件过大或不是文本')
  const stack = [[]]
  let i = 0,
    count = 0
  while (i < text.length) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === ';' || ch === '#') {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end + 1
      continue
    }
    requireField(++count <= 300000, '文件过于复杂')
    const list = stack.at(-1)
    if (ch === '(') {
      requireField(stack.length <= 64, '嵌套深度超限')
      const child = []
      list.push(child)
      stack.push(child)
      i++
    } else if (ch === ')') {
      requireField(stack.length > 1 && typeof list[0] === 'string', '括号或字段名不合法')
      stack.pop()
      i++
    } else {
      const start = i
      if (ch === '"') {
        i++
        while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1
        requireField(i < text.length && i - start <= 16384, '字符串过长或未闭合')
        try {
          list.push(JSON.parse(text.slice(start, ++i)))
        } catch {
          throw Error('KiCad 导入失败 · 字符串转义无效')
        }
      } else {
        while (i < text.length && !/[\s()"]/.test(text[i])) i++
        requireField(i - start <= 16384, '字段过长')
        list.push(text.slice(start, i))
      }
    }
  }
  requireField(
    stack.length === 1 && stack[0].length === 1 && stack[0][0]?.[0] === 'kicad_pcb',
    '需要一个完整的 kicad_pcb 文件',
  )
  requireField(stack[0][0].slice(1).every(Array.isArray), '板级字段必须用括号包围')
  return stack[0][0]
}

const rows = (node, key) => node.filter((t) => Array.isArray(t) && t[0] === key)
function one(node, key, required = true) {
  const matches = rows(node, key)
  requireField(matches.length <= 1 && (!required || matches.length), '缺少或重复字段 ' + key)
  return matches[0]
}
function str(node, i = 1) {
  requireField(typeof node?.[i] === 'string', '字段缺少值 ' + (node?.[0] || ''))
  return node[i]
}
function number(s) {
  requireField(
    typeof s === 'string' &&
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) &&
      Number.isFinite(+s) &&
      Math.abs(+s) <= 1e6,
    '无效尺寸或坐标',
  )
  return +s
}
const val = (node, key) => number(str(one(node, key)))
const xy = (node) => [number(str(node)), number(str(node, 2))]
const round = (v) => +v.toFixed(6)
const match = (a, b) => a[0] === b[0] && a[1] === b[1]
const cu = (s) => typeof s === 'string' && s.endsWith('.Cu')

// Accept a single rectangle or four straight, connected axis-aligned sides.
// No bounding-box replacement of arcs, slots, cutouts or arbitrary outlines.
function outline(items) {
  const message = '仅支持单个闭合矩形板框，不能包含开槽、圆弧或其他 Edge.Cuts 图形'
  requireField(!items.some((i) => rows(i, 'radius').length || rows(i, 'corner_radius').length), message)
  let points
  if (items.length === 1 && items[0][0] === 'gr_rect') {
    points = ['start', 'end'].map((key) => xy(one(items[0], key)))
  } else {
    let edges
    if (items.length === 1 && items[0][0] === 'gr_poly') {
      const path = one(items[0], 'pts'),
        pts = rows(path, 'xy').map(xy)
      requireField(pts.length === path.length - 1, message)
      if (pts.length === 5 && match(pts[0], pts[4])) pts.pop()
      requireField(pts.length === 4, message)
      edges = pts.map((p, i) => [p, pts[(i + 1) % 4]])
    } else {
      requireField(items.length === 4 && items.every((item) => item[0] === 'gr_line'), message)
      edges = items.map((item) => ['start', 'end'].map((key) => xy(one(item, key))))
    }
    const corners = new Map(),
      sides = new Set()
    for (const [a, b] of edges) {
      requireField(!match(a, b) && (a[0] === b[0] || a[1] === b[1]), message)
      sides.add([a.join(','), b.join(',')].sort().join('|'))
      for (const p of [a, b]) corners.set(p.join(','), (corners.get(p.join(',')) || 0) + 1)
    }
    points = edges.flat()
    requireField(
      corners.size === 4 && sides.size === 4 && [...corners.values()].every((n) => n === 2),
      message,
    )
  }
  const xs = new Set(points.map((p) => p[0])),
    ys = new Set(points.map((p) => p[1]))
  requireField(xs.size === 2 && ys.size === 2, message)
  const x = Math.min(...xs),
    y = Math.min(...ys)
  return {
    width: round(Math.max(...xs) - x),
    depth: round(Math.max(...ys) - y),
    position: (node) => xy(node).map((v, i) => round(v - (i ? y : x))),
  }
}

function netReader(root) {
  const nets = new Map([['0', '']]),
    named = new Set()
  for (const t of rows(root, 'net')) {
    if (t.length === 2) {
      named.add(str(t))
      continue
    }
    const id = str(t),
      name = str(t, 2)
    requireField(
      /^\d+$/.test(id) &&
        (!nets.has(id) || nets.get(id) === name) &&
        (id === '0' || (name.trim().length && !named.has(name))),
      '网络编号或名称重复、缺失',
    )
    nets.set(id, name)
    named.add(name)
  }
  const direct = !rows(root, 'net').length && Number(one(root, 'version', false)?.[1]) >= 20250000
  return (item) => {
    const node = one(item, 'net', false)
    if (!node) return ''
    const id = str(node)
    if (direct && node.length === 2) return id
    if (!nets.has(id) && named.has(id) && node.length === 2) return id
    requireField(
      nets.has(id) && (node.length === 2 || str(node, 2) === nets.get(id)),
      '网络编号未定义或名称不匹配',
    )
    return nets.get(id)
  }
}

function both(layers) {
  return layers.includes('*.Cu') || (layers.includes('F.Cu') && layers.includes('B.Cu'))
}
function drillOf(item) {
  const drill = one(item, 'drill')
  requireField(drill.length === 2 && str(drill) !== 'oval' && number(str(drill)) > 0, '仅支持居中圆钻孔')
  return number(str(drill))
}
function readPad(p, net, ref) {
  const type = str(p, 2),
    shape = str(p, 3)
  const [diameter, d] = xy(one(p, 'size')),
    layers = one(p, 'layers').slice(1)
  requireField(shape === 'circle' && diameter === d, ref + ' 仅支持圆形焊盘')
  requireField(
    !one(p, 'padstack', false) &&
      !one(p, 'offset', false) &&
      !layers.some((l) => cu(l) && !['*.Cu', 'F.Cu', 'B.Cu'].includes(l)),
    ref + ' 的焊盘含分层、偏移或内层几何',
  )
  const smd = type === 'smd',
    hole = type === 'np_thru_hole'
  if (smd) {
    requireField(
      layers.includes('F.Cu') && !both(layers) && !one(p, 'drill', false),
      ref + ' 仅支持顶层贴片焊盘',
    )
  } else {
    requireField((hole || type === 'thru_hole') && both(layers), ref + ' 仅支持双面通孔和顶层贴片')
  }
  const [x, y] = xy(one(p, 'at')),
    drill = smd ? 0 : drillOf(p)
  requireField(!hole || (drill === diameter && !net(p)), ref + ' 非镀孔必须无网络且孔径等于焊盘尺寸')
  return { id: str(p), hole, pad: { x, y, diameter, drill, net: net(p) } }
}

function field(fp, key) {
  const prop = rows(fp, 'property').find((p) => str(p).toLowerCase() === key)
  const text = rows(fp, 'fp_text').find((p) => str(p) === key)
  return prop || text ? str(prop || text, 2) : ''
}
function inferKind(ref, count) {
  const prefix = ref.match(/^[a-z]+/i)?.[0].toUpperCase()
  if (count === 2 && ['R', 'L', 'C', 'D', 'LED', 'SW'].includes(prefix)) return prefix
  if (['J', 'P', 'TP'].includes(prefix)) return 'HEADER'
  return prefix === 'U' ? 'IC' : 'CUSTOM'
}
function foot(fp, ctx) {
  const { metadata, position, net, warn } = ctx
  const ref = field(fp, 'reference'),
    value = field(fp, 'value')
  requireField(/^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(ref), '缺少有效位号，请先在 KiCad 标注元件')
  requireField(str(one(fp, 'layer')) === 'F.Cu', ref + ' 位于背面或非顶层，暂不支持')
  const at = one(fp, 'at'),
    [x, y] = position(at)
  const angle = at.length > 3 ? number(str(at, 3)) : 0
  requireField(angle % 90 === 0, ref + ' 的旋转角需为 90° 的整数倍')
  const list = rows(fp, 'pad')
  requireField(list.length <= 150, ref + ' 超过 150 个焊盘')
  const pins = list.map((p) => readPad(p, net, ref))
  const id = str(fp).match(/^WonderFeb:([A-Z]+)$/)?.[1]
  const known = library.some((c) => c.kind === id)
  const hole = pins.some((p) => p.hole)
  const kind = hole ? 'HOLE' : known ? id : inferKind(ref, pins.length)
  requireField(
    kind !== 'HOLE' || (hole && pins.length === 1 && !pins[0].pad.x && !pins[0].pad.y),
    ref + ' 仅支持独立且居中的安装孔',
  )
  requireField(
    kind !== 'VIA' || (pins.length === 1 && pins[0].pad.drill && !pins[0].pad.x && !pins[0].pad.y),
    ref + ' 过孔必须使用单个居中通孔焊盘',
  )
  if (!hole) {
    const sorted = [...pins].sort((a, b) => Number(a.id) - Number(b.id))
    if (sorted.every((p, i) => p.id === String(i + 1))) pins.splice(0, pins.length, ...sorted)
    else warn('部分焊盘编号不连续或含字母，已按文件顺序从 1 重新编号。')
  }
  let pads = hole ? [] : pins.map((p) => p.pad)
  let w,
    d,
    h,
    sx,
    sy,
    rotation = 0
  if (known && metadata.has(ref)) {
    const data = metadata.get(ref).split(',')
    requireField(data.length === 6, ref + ' 的 WonderFeb 尺寸属性不完整')
    ;[w, d, h, rotation, sx, sy] = data.map(number)
    requireField(rotation % 90 === 0, ref + ' 的 WonderFeb 旋转角无效')
    // Our writer bakes the design rotation into each pad's offset. Undo it
    // before applying the rotation to the footprint in the editor.
    pads = pads.map((p) => {
      const [x, y] = padAt({ x: 0, y: 0, rotation: -rotation }, p)
      return { ...p, x, y }
    })
  } else if (!hole && kind !== 'VIA') {
    const template = library.find((t) => t.kind === kind && t.pads.length === pads.length)
    w = Math.max(1, ...pads.map((p) => 2 * Math.abs(p.x) + p.diameter))
    d = Math.max(1, ...pads.map((p) => 2 * Math.abs(p.y) + p.diameter))
    h = template?.h || 1
    if (template && known) {
      const a = [0, 90, 180, 270].find((rotation) =>
        template.pads.every((p, i) => match(padAt({ x: 0, y: 0, rotation }, p), [pads[i].x, pads[i].y])),
      )
      if (a !== undefined) {
        rotation = a
        w = template.w
        d = template.d
        pads = pads.map((p, i) => ({ ...p, x: template.pads[i].x, y: template.pads[i].y }))
      }
    }
    warn('部分元件的类型、本体尺寸或高度由位号和焊盘估算，原理图按网格排布，请核对装配。')
  }
  if (hole || kind === 'VIA') {
    w = d = pins[0].pad.diameter
    h = 0
  }
  // KiCad's positive rotation is counter-clockwise. The editor uses clockwise.
  rotation = (((rotation - angle) % 360) + 360) % 360
  return { kind, ref, value, x, y, rotation, w, d, h, sx, sy, pads }
}

function layout(components) {
  const placed = components.filter((c) => c.sx !== undefined)
  let rowY = placed.length ? Math.max(...placed.map((c) => c.sy)) + 80 : 0
  const fresh = components.filter((c) => c.sx === undefined)
  for (let i = 0; i < fresh.length; i += 4) {
    const batch = fresh.slice(i, i + 4)
    const height = Math.max(50, ...batch.map((c) => c.pads.length * 5 + 28))
    batch.forEach((c, j) => {
      c.sx = 68 * j
      c.sy = rowY + height / 2
    })
    rowY += height
  }
}

function readLayers(root, b, layers, ctx) {
  const { warn, position, net } = ctx
  const ids = orderedIds(layers.length)
  requireField(
    layers.every((l, i) => str(l) === ids[i] + '.Cu'),
    '仅支持标准两层板或按顺序命名的多层板',
  )
  const attrs = rows(root, 'property')
    .filter((p) => /^WF[.]PCB[.]\d+$/.test(str(p)))
    .sort((a, b) => +a[1].slice(7) - +b[1].slice(7))
  const info = attrs.length ? JSON.parse(attrs.map((p) => str(p, 2)).join('')) : {}
  for (const key of ['minWidth', 'clearance', 'edgeClearance', ...Object.keys(boardRuleFields)])
    if (key !== 'zones' && info.rules?.[key] !== undefined) b[key] = info.rules[key]
  const raw = one(one(root, 'setup', false) ?? [], 'stackup', false)
  if (raw || ids.length > 2 || layers.some((l) => l[3] || l[2] !== 'signal')) {
    const s = makeStack(ids.length, b.thickness, Math.min(0.035, b.thickness / (ids.length * 2)))
    s.copper.forEach((c, i) =>
      Object.assign(c, {
        name: layers[i][3] || c.name,
        type: str(layers[i], 2),
        material: info.copperMaterials?.[i] ?? 'Cu',
      }),
    )
    if (raw) {
      let i = 0,
        j = 0
      for (const row of rows(raw, 'layer')) {
        const name = str(row),
          type = str(one(row, 'type')).toLowerCase()
        if (type === 'copper' || cu(name)) {
          requireField(i === j && name === ids[i] + '.Cu', '叠层表与铜层定义不一致')
          s.copper[i++].thickness = val(row, 'thickness')
        } else if (['core', 'prepreg'].includes(type)) {
          requireField(i === j + 1 && j < s.dielectrics.length, '介质位置不正确')
          const plies = [[]]
          for (const item of row.slice(2)) {
            if (item === 'addsublayer' || item?.[0] === 'addsublayer') plies.push([])
            else plies.at(-1).push(item)
          }
          const [main, ...additional] = plies.map((node) => {
            const er = one(node, 'epsilon_r', false),
              loss = one(node, 'loss_tangent', false),
              mat = one(node, 'material', false)
            if (!er || !loss || !mat) warn('介质缺省值按 FR4、εr 4.3、损耗角正切 0.02 补全，请核对')
            return {
              type,
              thickness: val(node, 'thickness'),
              material: mat ? str(mat) : 'FR4',
              epsilonR: er ? number(str(er)) : 4.3,
              lossTangent: loss ? number(str(loss)) : 0.02,
            }
          })
          Object.assign(s.dielectrics[j++], main, additional.length ? { additional } : {})
        } else requireField(!/^dielectric /i.test(name), '不支持的介质类型 ' + type)
      }
      requireField(i === ids.length && j === i - 1, '叠层缺少铜层或介质')
      const total = stackThickness(s)
      if (Math.abs(b.thickness - total) > 0.00001)
        warn('标称板厚与叠层不符，已按铜层和介质的实际厚度重新计算')
      b.thickness = total
    } else warn('没有物理叠层表，已按板厚等分介质，请复核铜厚、材料和介电常数')
    b.stackup = s
  }
  const zones = rows(root, 'zone')
  if (zones.length || info.zoneIds)
    b.zones = zones.map((z, i) => {
      const polygons = rows(z, 'polygon'),
        layer = one(z, 'layer', false)?.[1],
        c = one(z, 'connect_pads', false) ?? [],
        fill = one(z, 'fill', false) ?? []
      requireField(
        polygons.length === 1 &&
          cu(layer) &&
          net(z) &&
          !rows(z, 'keepout').length &&
          !rows(z, 'layers').length,
        'zone 仅支持单层、单轮廓且有网络的实心铜区',
      )
      const path = one(polygons[0], 'pts'),
        points = rows(path, 'xy').map(position)
      requireField(
        points.length === path.length - 1 &&
          !c.includes('no') &&
          !fill.includes('no') &&
          !rows(fill, 'mode').some((m) => m[1] === 'hatch'),
        'zone 不支持圆弧边界、禁连、禁填或网格填充',
      )
      if (!c.includes('yes')) warn('zone 热焊盘连接改用实心直连，请在 KiCad 复核')
      requireField(points.length >= 3, 'zone 轮廓点数不足')
      if (match(points[0], points.at(-1))) points.pop()
      return {
        id: info.zoneIds?.[i] ?? 'Z' + (i + 1),
        net: net(z),
        layer: layer.slice(0, -3),
        points,
        priority: rows(z, 'priority').length ? val(z, 'priority') : 0,
        ...(rows(c, 'clearance').length ? { clearance: val(c, 'clearance') } : {}),
        ...(rows(z, 'min_thickness').length ? { minThickness: val(z, 'min_thickness') } : {}),
      }
    })
  return info
}
export function importBoard(text, name = 'KiCad 导入') {
  const root = parse(text),
    warnings = new Set(),
    warn = (s) => warnings.add(s)
  const layers = one(root, 'layers').slice(1)
  requireField(layers.every(Array.isArray), '图层表格式错误')
  const copperRows = layers.filter(
    (l) => cu(str(l)) || ['signal', 'power', 'mixed', 'jumper'].includes(l[2]),
  )
  const copper = copperRows.map((l) => str(l))
  const fps = rows(root, 'footprint'),
    vias = rows(root, 'via'),
    segments = rows(root, 'segment')
  requireField(fps.length + vias.length <= 5000 && segments.length <= 60000, '元件、过孔或线段数量超限')
  const edges = []
  for (const group of [root, ...fps]) {
    for (const item of group) {
      if (!Array.isArray(item)) continue
      const key = item[0]
      requireField(
        (key !== 'zone' || group === root) &&
          !['module', 'arc', 'target', 'generated', 'rule_area', 'padstack'].includes(key),
        '不支持 ' + key + '，请先移除铺铜、禁布区、弧线或旧版封装',
      )
      if (/^(gr_|fp_)/.test(key) || ['property', 'dimension', 'table'].includes(key)) {
        const layer = one(item, 'layer', false)?.[1]
        if (layer === 'Edge.Cuts') {
          requireField(group === root, '封装内包含板框或切口')
          edges.push(item)
        } else {
          requireField(!cu(layer), '铜层图形或文字无法转换为走线')
        }
      }
    }
  }
  const { width, depth, position } = outline(edges)
  const project = makeProject(name, 'blank')
  Object.assign(project.board, { width, depth, thickness: val(one(root, 'general'), 'thickness') })
  const net = netReader(root),
    metadata = new Map()
  for (const p of rows(root, 'property')) {
    if (str(p).startsWith('WonderFeb.')) {
      const ref = str(p).slice(10)
      requireField(!metadata.has(ref), '重复的元件几何属性')
      metadata.set(ref, str(p, 2))
    }
  }
  const ctx = { net, metadata, position, warn }
  const info = readLayers(root, project.board, copperRows, ctx)
  const { components, traces } = project
  const ids = new Set()
  function nextId(prefix) {
    let i = 1
    while (ids.has(prefix + i)) i++
    ids.add(prefix + i)
    return prefix + i
  }
  for (const fp of fps) {
    const c = foot(fp, ctx)
    requireField(!ids.has(c.ref), '位号重复 ' + c.ref)
    ids.add(c.ref)
    components.push(c)
  }
  for (const [vi, v] of vias.entries()) {
    const layers = one(v, 'layers').slice(1)
    requireField(
      !rows(v, 'padstack').length && layers.length === 2 && layers.every((l) => copper.includes(l)),
      '过孔跨度或焊盘叠层无效',
    )
    const [from, to] = layers.map((l) => l.slice(0, -3))
    let type = v.includes('micro')
      ? 'micro'
      : v.includes('buried')
        ? 'buried'
        : v.includes('blind')
          ? undefined
          : 'through'
    const span = viaSpan(project.board, from, to, type)
    requireField(!(v.includes('blind') && span.type === 'through'), '盲孔不能贯穿整板')
    const [x, y] = position(one(v, 'at')),
      w = val(v, 'size')
    const old = info.viaRefs?.[vi]
    const saved = old && x === old.x && y === old.y && !ids.has(old.ref) ? old : null
    if (saved) ids.add(saved.ref)
    components.push({
      kind: 'VIA',
      value: saved?.value ?? 'Via',
      ref: saved?.ref ?? nextId('VIA'),
      ...(saved ? { sx: saved.sx, sy: saved.sy } : {}),
      ...(span.type !== 'through' || saved?.explicit || (!saved && copper.length > 2)
        ? { via: span }
        : {}),
      w,
      d: w,
      h: 0,
      x,
      y,
      rotation: 0,
      pads: [{ x: 0, y: 0, diameter: w, drill: drillOf(v), net: net(v) }],
    })
  }
  layout(components)
  const contacts = new Set(components.flatMap((c) => c.pads.map((p) => padAt(c, p).join(','))))
  for (const s of segments) {
    const face = str(one(s, 'layer')),
      signal = net(s)
    requireField(copper.includes(face) && signal, '走线必须在已定义的铜层且有明确网络')
    const start = position(one(s, 'start')),
      end = position(one(s, 'end')),
      width = val(s, 'width')
    const prev = traces.at(-1)
    if (
      prev &&
      prev.net === signal &&
      prev.layer === face.slice(0, -3) &&
      prev.width === width &&
      match(prev.points.at(-1), start) &&
      !contacts.has(start.join(','))
    ) {
      prev.points.push(end)
    } else {
      requireField(traces.length < 30000, '走线超过 30000 条')
      traces.push({ id: nextId('T'), layer: face.slice(0, -3), net: signal, width, points: [start, end] })
    }
  }
  const signals = [
    ...new Set(components.flatMap((c) => c.pads.map((p) => p.net)).filter((n) => n && n !== 'GND')),
  ]
  const source = signals.find((s) => /^(IN|VIN|VCC|VDD|VBUS|\d+V)/i.test(s)) || signals[0] || ''
  const probe = signals.find((s) => /^(OUT|VOUT)/i.test(s)) || signals.find((s) => s !== source) || source
  Object.assign(project.simulation, { source, probe })
  const height = Math.max(
    16,
    project.board.thickness +
      project.enclosure.standoff +
      project.enclosure.margin +
      Math.max(0, ...components.map((c) => c.h)),
  )
  Object.assign(project.enclosure, { width: width + 4, depth: depth + 4, height })
  warn(
    '已将板框左上角作为原点，按连通线段重建走线。外壳与仿真采用初始设置，未随板保存的工程规则使用默认值，请复核。',
  )
  warn('未导入原丝印、阻焊与焊膏设置、3D 模型、锁定状态及自定义工艺属性。')
  return { project: validate(project), warnings: [...warnings] }
}
