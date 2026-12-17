import { makeRules, boardLayers, padLayers, spanOf } from './stackup.mjs'
import { checkLineRules } from './line-rules.mjs'
import { filledZones, zoneHasPoint } from './pours.mjs'
// Each copper island is a union of circular pads and round-ended tracks, in mm.
// Only assigned pads participate in the ratsnest. GND is a net like any other.
import { padAt, bounds } from './geometry.mjs'
import { mountingPostLayout } from './posts.mjs'

const EPS = 1e-8
const passive = (kind) => ['R', 'C', 'L'].includes(kind)
const pretty = (n) => Number(n.toFixed(4)) + ' mm'
const dot = ([x, y], [u, v]) => x * u + y * v
const diff = ([x, y], [u, v]) => [x - u, y - v]
const cross = ([x, y], [u, v]) => x * v - y * u
const clip = (x, lo, hi) => Math.max(lo, Math.min(hi, x))

function pointDistance(p, a, b) {
  const pa = diff(p, a),
    ba = diff(b, a)
  const t = clip(dot(pa, ba) / (dot(ba, ba) || 1), 0, 1)
  return Math.hypot(pa[0] - t * ba[0], pa[1] - t * ba[1])
}

function distance(a, b, c, d) {
  const ab = diff(b, a),
    cd = diff(d, c),
    ac = diff(c, a)
  const det = cross(ab, cd)
  if (det) {
    const t = cross(ac, cd) / det,
      u = cross(ac, ab) / det
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0
  }
  return Math.min(
    pointDistance(a, c, d),
    pointDistance(b, c, d),
    pointDistance(c, a, b),
    pointDistance(d, a, b),
  )
}

function root(node) {
  while (node.parent !== node) {
    node.parent = node.parent.parent
    node = node.parent
  }
  return node
}

function unite(a, b) {
  const u = root(a),
    v = root(b)
  if (u === v) return
  if (u.size < v.size) return unite(v, u)
  v.parent = u
  u.size += v.size
}

// Broad phase for both component bodies and copper capsules.
function pairs(shapes, clearance, visit) {
  shapes.sort((a, b) => a.left - b.left)
  for (let i = 0; i < shapes.length; ++i) {
    const a = shapes[i]
    for (let j = i + 1; j < shapes.length; ++j) {
      const b = shapes[j]
      if (b.left > a.right + clearance + EPS) break
      if (b.top > a.bottom + clearance + EPS || b.bottom + clearance + EPS < a.top) continue
      visit(a, b)
    }
  }
}

function physical(project, report) {
  const { board, components, traces } = project
  const { width, depth, minWidth, edgeClearance, clearance } = board
  const ids = boardLayers(board),
    bits = new Map(ids.map((key, i) => [key, 2 ** i])),
    rules = makeRules(board)
  const objects = [],
    shapes = [],
    nets = new Map()
  const issue = (code, message, ...refs) => report?.('DRC', code, message, refs)

  function add(ref, label, net, path, diameter, layer, type, drill = 0) {
    const node = {
      ref,
      label,
      net,
      path,
      layer,
      type,
      drill,
      r: diameter / 2,
      size: 1,
      connected: [false, false],
      index: objects.length,
    }
    node.parent = node
    objects.push(node)
    if (net && type === 'pad') {
      if (!nets.has(net)) nets.set(net, [])
      nets.get(net).push(node)
    }
    let edge = Infinity
    for (let i = 0; i < path.length; i++) {
      const b = path[i],
        [x, y] = b
      edge = Math.min(edge, x, y, width - x, depth - y)
      if (!i && path.length > 1) continue
      const a = i ? path[i - 1] : b,
        r = node.r
      shapes.push({
        node,
        a,
        b,
        left: Math.min(a[0], x) - r,
        right: Math.max(a[0], x) + r,
        top: Math.min(a[1], y) - r,
        bottom: Math.max(a[1], y) + r,
      })
    }
    edge -= node.r
    if (edge < -EPS) issue('OUTSIDE', label + ' 超出板边 ' + pretty(-edge), ref)
    else if (edge < edgeClearance - EPS) {
      issue(
        'EDGE_CLEARANCE',
        label + ' 距板边 ' + pretty(edge) + '，要求至少 ' + pretty(edgeClearance),
        ref,
      )
    }
  }

  for (const c of components) {
    if (c.kind === 'HOLE') {
      add(c.ref, c.ref, '', [[c.x, c.y]], c.w, 2 ** ids.length - 1, 'hole', c.w)
      continue
    }
    c.pads.forEach((p, i) => {
      const label = c.ref + '.' + (i + 1)
      if (p.drill < 0 || p.drill >= p.diameter)
        issue('DRILL', label + ' 的钻孔尺寸无效，请保留焊环', c.ref)
      const lands = padLayers(board, c, p, ids)
      add(
        c.ref,
        label,
        p.net,
        [padAt(c, p)],
        p.diameter,
        lands.reduce((m, k) => m + bits.get(k), 0),
        'pad',
        p.drill,
      )
      if (c.kind === 'VIA') Object.assign(objects.at(-1), { via: spanOf(c), landings: new Set() })
    })
  }
  for (const t of traces) {
    const label = (t.net || '未命名') + ' 走线'
    if (!t.net) issue('UNASSIGNED_TRACK', '走线未指定网络', t.id)
    else if (!nets.has(t.net)) issue('ORPHAN_TRACK', label + ' 找不到同名焊盘', t.id)
    const minWidth = rules.forNet(t.net).minWidth
    if (t.width < minWidth - EPS)
      issue('MIN_WIDTH', label + ' 宽度 ' + pretty(t.width) + '，要求至少 ' + pretty(minWidth), t.id)
    if (t.points.length < 2 || t.points.every((p) => Math.hypot(...diff(p, t.points[0])) < EPS)) {
      issue('EMPTY_TRACK', label + ' 长度为零', t.id)
      continue
    }
    add(t.id, label, t.net, t.points, t.width, bits.get(t.layer), 'track')
  }

  function markEnds(node, other, radius) {
    if (node.type !== 'track') return
    if (pointDistance(node.path[0], other.a, other.b) <= radius + EPS) node.connected[0] = true
    if (pointDistance(node.path.at(-1), other.a, other.b) <= radius + EPS) node.connected[1] = true
  }

  // A pair of traces can meet on many segments. Keep only the worst violation.
  const violations = new Map()
  pairs(shapes, rules.max, (a, b) => {
    const u = a.node,
      v = b.node
    if (u === v || !(u.layer & v.layer)) return
    const d = distance(a.a, a.b, b.a, b.b),
      gap = d - u.r - v.r
    const hole = u.type === 'hole' || v.type === 'hole'
    const same = u.net && u.net === v.net
    if (same && gap <= EPS) {
      if (u.via) u.landings.add(u.layer & v.layer)
      if (v.via) v.landings.add(u.layer & v.layer)
      unite(u, v)
      markEnds(u, b, u.r + v.r)
      markEnds(v, a, u.r + v.r)
    }
    const clearance = rules.clearance(u.net, v.net)
    if (!report || (gap > EPS && gap >= clearance - EPS)) return
    const drillOverlap = u.drill > 0 && v.drill > 0 && d < (u.drill + v.drill) / 2 - EPS
    if (
      same &&
      drillOverlap &&
      u.via &&
      v.via &&
      d < EPS &&
      (u.via.to === v.via.from || v.via.to === u.via.from)
    )
      return
    if (!drillOverlap && same) return
    const key = Math.min(u.index, v.index) + '/' + Math.max(u.index, v.index)
    if (violations.size >= 500 && !violations.has(key)) return
    if (!violations.has(key) || violations.get(key).gap > gap) {
      violations.set(key, { u, v, gap, hole, drillOverlap, clearance })
    }
  })
  for (const { u, v, gap, hole, drillOverlap, clearance } of violations.values()) {
    const label = u.label + ' 与 ' + v.label
    if (drillOverlap) issue('DRILL_OVERLAP', label + ' 的钻孔重叠', u.ref, v.ref)
    else if (gap <= EPS && hole) issue('HOLE_OVERLAP', label + ' 发生孔位干涉', u.ref, v.ref)
    else if (gap <= EPS) issue('SHORT', label + ' 意外导通，请检查网络', u.ref, v.ref)
    else
      issue('CLEARANCE', label + ' 间距 ' + pretty(gap) + '，要求至少 ' + pretty(clearance), u.ref, v.ref)
  }
  if (violations.size >= 500) issue('LIMIT', '铜箔冲突已列出 500 项，请修正后重新检查')
  const regions = filledZones(project),
    zones = []
  for (const region of regions) {
    const island = {
      ref: region.id,
      net: region.net,
      label: region.id,
      layer: bits.get(region.layer),
      size: 1,
    }
    island.parent = island
    const meets = (a, b, r) => {
      if (zoneHasPoint(region, a) || zoneHasPoint(region, b)) return true
      for (const path of region.rings)
        for (let i = 0; i < path.length; i++)
          if (distance(a, b, path[i], path[(i + 1) % path.length]) <= r + EPS) return true
      return false
    }
    for (const { node, a, b } of shapes) {
      if (!(node.layer & island.layer) || node.net !== region.net || !meets(a, b, node.r)) continue
      if (node.via) node.landings.add(node.layer & island.layer)
      unite(node, island)
      if (node.type === 'track') {
        for (const j of [0, 1]) {
          const pt = node.path.at(j ? -1 : 0)
          if (meets(pt, pt, node.r)) node.connected[j] = true
        }
      }
    }
    for (const item of zones) {
      if (item.island.net !== region.net || item.island.layer !== island.layer) continue
      const outer = item.region.rings[0]
      if (
        zoneHasPoint(item.region, region.rings[0][0]) ||
        outer.some((p, i) => meets(p, outer[(i + 1) % outer.length], 0))
      )
        unite(island, item.island)
    }
    zones.push({ island, region })
  }
  if (report) {
    for (const z of board.zones ?? [])
      if (!regions.some((r) => r.id === z.id)) issue('ZONE_EMPTY', z.id + ' 无可铺铜面积', z.id)
    for (const obj of objects)
      if (obj.via && ids.length > 2 && obj.landings.size < 2)
        report('DRC', 'VIA_DANGLING', obj.ref + ' 在过孔跨度内接通的铜层不足两层', [obj.ref], 'warning')
    const withPads = new Set(objects.filter((o) => o.type === 'pad').map(root))
    for (const { island } of zones)
      if (!withPads.has(root(island)))
        report('DRC', 'ZONE_ISLAND', island.ref + ' 含悬空铜岛', [island.ref], 'warning')
    const isolated = new Map()
    for (const node of objects) {
      if (node.type !== 'track' || !nets.has(node.net)) continue
      const island = root(node)
      if (!withPads.has(island)) {
        if (!isolated.has(island)) isolated.set(island, [])
        isolated.get(island).push(node.ref)
      }
      if (node.connected.includes(false)) {
        report('DRC', 'DANGLING', node.label + ' 存在未连接的端点', [node.ref], 'warning')
      }
    }
    for (const [island, refs] of isolated) {
      report('DRC', 'ISOLATED_TRACK', island.label + ' 未连到任何焊盘', refs, 'warning')
    }
    for (const [net, pads] of nets) {
      const groups = new Map(pads.map((p) => [root(p), p]))
      if (groups.size > 1) {
        issue(
          'UNROUTED',
          net + ' 分成 ' + groups.size + ' 个未互连的区域，至少还需 ' + (groups.size - 1) + ' 处连接',
          ...Array.from(groups.values(), (p) => p.ref),
        )
      }
    }
  }
  return nets
}

// Prim's algorithm with zero-cost edges inside each physically connected island.
export function ratsnest(project) {
  const links = []
  for (const [net, pads] of physical(project)) {
    const islands = new Map()
    for (const p of pads) {
      const key = root(p)
      if (!islands.has(key)) islands.set(key, [])
      islands.get(key).push(p)
    }
    let next = root(pads[0])
    while (islands.size > 1) {
      const added = islands.get(next)
      islands.delete(next)
      let best = Infinity,
        link
      for (const [island, members] of islands) {
        for (const p of members) {
          const to = p.path[0]
          for (const other of added) {
            const from = other.path[0]
            const d = Math.hypot(from[0] - to[0], from[1] - to[1])
            if (d < (p.nearest ?? Infinity)) {
              p.nearest = d
              p.from = from
            }
          }
          if (p.nearest < best) {
            best = p.nearest
            next = island
            link = { net, from: p.from, to }
          }
        }
      }
      links.push(link)
    }
  }
  return links
}

function assembly({ board, enclosure: e, components }, report) {
  const issue = (code, message, ...refs) => report('Assembly', code, message, refs)
  const shapes = components.filter((c) => c.kind !== 'VIA').map((c) => ({ ...bounds(c), c }))
  const { width, depth, thickness } = board
  const headroom = e.height - e.standoff - thickness
  if (e.enabled) {
    if (e.width < width - EPS || e.depth < depth - EPS) issue('CASE_XY', '外壳内腔小于 PCB 尺寸')
    if (headroom < -EPS) issue('CASE_Z', '支撑柱和板厚超过外壳内高 ' + pretty(-headroom))
    const { posts, skipped } = mountingPostLayout({ board, enclosure: e, components })
    for (const ref of skipped) {
      report(
        'Assembly',
        'SKIPPED_POST',
        ref + ' 的支撑柱与壳壁或其他支撑柱冲突，已略过',
        [ref],
        'warning',
      )
    }
    if (e.standoff > 0 && !posts.length) {
      report('Assembly', 'NO_POSTS', '没有可生成支撑柱的安装孔，请确认 PCB 固定方式', [], 'warning')
    }
    for (const c of components) {
      for (const [i, pad] of c.pads.entries()) {
        if (!(pad.drill > 0) || spanOf(c).to !== 'B') continue
        const [x, y] = padAt(c, pad)
        for (const post of posts) {
          const d = Math.hypot(x - width / 2 - post.x, depth / 2 - y - post.y)
          if (d < post.radius + pad.diameter / 2 - EPS && d + pad.diameter / 2 > post.boreRadius + EPS) {
            issue(
              'POST_PAD',
              post.ref + ' 的支撑柱覆盖通孔焊盘 ' + c.ref + '.' + (i + 1),
              c.ref,
              post.ref,
            )
          }
        }
      }
    }
    if (!e.standoff && components.some((c) => spanOf(c).to === 'B' && c.pads.some((p) => p.drill > 0))) {
      report('Assembly', 'FLOOR', '板底没有留出通孔焊点的安装空间', [], 'warning')
    }
  }
  for (const s of shapes) {
    const { ref, h, kind } = s.c
    if (kind === 'HOLE') continue
    if (s.left < -EPS || s.right > width + EPS || s.top < -EPS || s.bottom > depth + EPS) {
      report('Assembly', 'OVERHANG', ref + ' 的本体伸出板边，请确认是否有意悬伸', [ref], 'warning')
    }
    if (!e.enabled) continue
    const x0 = (width - e.width) / 2,
      y0 = (depth - e.depth) / 2
    if (
      s.left < x0 - EPS ||
      s.right > width - x0 + EPS ||
      s.top < y0 - EPS ||
      s.bottom > depth - y0 + EPS
    ) {
      issue('CASE_WALL', ref + ' 与外壳侧壁干涉', ref)
    }
    if (h > headroom + EPS) issue('CASE_LID', ref + ' 超出顶盖 ' + pretty(h - headroom), ref)
    else if (headroom - h < e.margin - EPS)
      issue(
        'CASE_MARGIN',
        ref + ' 顶部净空 ' + pretty(headroom - h) + '，要求至少 ' + pretty(e.margin),
        ref,
      )
  }
  pairs(shapes, 0, (a, b) => {
    if (a.c.kind === 'HOLE' && b.c.kind === 'HOLE') return // tested as drill overlap
    if (a.c.kind === 'HOLE' || b.c.kind === 'HOLE') {
      const [hole, box] = a.c.kind === 'HOLE' ? [a.c, b] : [b.c, a]
      const dx = hole.x - clip(hole.x, box.left, box.right)
      const dy = hole.y - clip(hole.y, box.top, box.bottom)
      if (Math.hypot(dx, dy) < hole.w / 2 - EPS)
        issue('MOUNT_HOLE', box.c.ref + ' 遮挡安装孔 ' + hole.ref, box.c.ref, hole.ref)
    } else if (a.right > b.left + EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS) {
      issue('BODY_OVERLAP', a.c.ref + ' 与 ' + b.c.ref + ' 的本体包围盒重叠', a.c.ref, b.c.ref)
    }
  })
}

import { outlineIssues } from './outline.mjs'
export function check(project) {
  const result = []
  function report(domain, code, message, refs, severity = 'error') {
    if (result.length < 1000) result.push({ domain, code, severity, message, refs: [...new Set(refs)] })
    else if (result.length === 1000)
      result.push({
        domain,
        code: 'LIMIT',
        severity: 'error',
        message: '问题超过 1000 项，仅显示前 1000 项',
        refs: [],
      })
  }
  const refs = new Set()
  if (!project.components.length) report('ERC', 'EMPTY', '项目中还没有元件', [], 'warning')
  for (const c of project.components) {
    const erc = (code, msg, severity) => report('ERC', code, c.ref + ' ' + msg, [c.ref], severity)
    if (refs.has(c.ref)) erc('DUPLICATE_REF', '位号重复')
    refs.add(c.ref)
    if (!c.pads.length && c.kind !== 'HOLE') erc('NO_PADS', '没有焊盘，请确认封装', 'warning')
    if (passive(c.kind)) {
      if (c.pads.length !== 2) erc('PIN_COUNT', '应有两个引脚')
      else if (c.pads[0].net && c.pads[0].net === c.pads[1].net) erc('BYPASS', '两端连接到同一网络')
      if (!parseValue(c)) erc('VALUE', '缺少有效的正数参数，无法仿真', 'warning')
    }
    c.pads.forEach((p, i) => {
      if (!p.net) erc('UNASSIGNED', '引脚 ' + (i + 1) + ' 未分配网络', 'warning')
    })
  }
  checkLineRules(project, report)
  const nets = physical(project, report)
  for (const [net, pads] of nets) {
    if (pads.length === 1)
      report('ERC', 'SINGLE_PIN', net + ' 仅连接 ' + pads[0].label, [pads[0].ref], 'warning')
  }
  assembly(project, report)
  return [...result, ...outlineIssues(project)]
}

const scales = new Map(
  Object.entries({
    '': 1,
    R: 1,
    r: 1,
    p: 1e-12,
    n: 1e-9,
    u: 1e-6,
    µ: 1e-6,
    μ: 1e-6,
    m: 1e-3,
    k: 1e3,
    K: 1e3,
    M: 1e6,
    G: 1e9,
    meg: 1e6,
    MEG: 1e6,
    Meg: 1e6,
  }),
)

export function parseValue({ kind, value }) {
  const unit = { R: /(?:Ω|Ω|ohms?)$/i, C: /F$/i, L: /H$/i }[kind]
  let s = String(value).trim().replace(unit, '').trim()
  const embedded = s.match(/^(\d*)([RrKkMmunpµμG])(\d+)$/)
  if (embedded) s = (embedded[1] || '0') + '.' + embedded[3] + embedded[2]
  const m = s.match(/^(\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?)\s*([A-Za-zµμ]*)$/)
  if (!m || (kind !== 'R' && /^r$/i.test(m[2]))) return null
  const n = Number(m[1]) * scales.get(m[2])
  return n >= 1e-18 && n <= 1e15 ? n : null
}

// Build from logical nets. Copper connectivity is checked separately, so this
// also works before routing. Unmodelled parts do not load any of their pins.
function circuit({ components, simulation }) {
  const { source, probe, voltage, durationMs } = simulation
  if (!source || source === 'GND') throw Error('请选择 GND 以外的输入网络')
  if (!probe) throw Error('请选择输出网络')
  if (!Number.isFinite(voltage) || !(durationMs > 0 && Number.isFinite(durationMs))) {
    throw Error('请设置有限的阶跃电压和大于零的仿真时长')
  }
  const parts = [],
    ignored = [],
    warnings = [],
    nodes = new Set()
  for (const c of components) {
    if (!passive(c.kind)) {
      if (!['HEADER', 'USB', 'HOLE', 'VIA'].includes(c.kind)) ignored.push(c.ref)
      continue
    }
    const [a, b] = c.pads.map((p) => p.net)
    const value = parseValue(c)
    if (!value) throw Error(c.ref + ' 参数无效，请使用正数，如 4.7k、100nF 或 1mH')
    if (c.pads.length !== 2 || !a || !b) throw Error(c.ref + ' 需要两个已分配网络的引脚')
    if (a === b) throw Error(c.ref + ' 两端连接到同一网络，请检查电路')
    parts.push({ ref: c.ref, kind: c.kind, a, b, value })
    nodes.add(a).add(b)
  }
  if (!parts.length) throw Error('没有可求解的电阻、电容或电感')
  if (!nodes.has('GND')) throw Error('请将线性电路的参考地命名为 GND')
  if (!nodes.has(source)) throw Error('输入 ' + source + ' 没有连接到 R、L 或 C')
  if (!nodes.has(probe)) throw Error('输出 ' + probe + ' 没有连接到 R、L 或 C')
  if (ignored.length) warnings.push('以下元件缺少线性模型，按开路处理：' + ignored.join('、'))
  nodes.delete(source)
  nodes.delete('GND')
  return { source, probe, voltage, durationMs, parts, nodes: [...nodes], warnings }
}

const vector = (n) => new Float64Array(n)
const matrix = (n) => Array.from({ length: n }, () => vector(n))
function multiply(a, b) {
  const n = a.length,
    c = matrix(n)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < n; k++) {
      if (!a[i][k]) continue
      for (let j = 0; j < n; j++) c[i][j] += a[i][k] * b[k][j]
    }
  }
  return c
}

// Scaled elimination with partial pivoting. Multiple RHSs are solved together.
// Inputs are private matrices; both are overwritten.
function solve(a, rhs, failure) {
  const n = a.length
  if (!n) return []
  const cols = rhs[0].length
  for (let i = 0; i < n; ++i) {
    const scale = Math.max(...a[i].map(Math.abs))
    if (!scale || !Number.isFinite(scale)) throw Error(failure)
    for (let j = 0; j < n; ++j) a[i][j] /= scale
    for (let j = 0; j < cols; ++j) rhs[i][j] /= scale
  }
  for (let k = 0; k < n; ++k) {
    let pivot = k
    for (let i = k + 1; i < n; ++i) if (Math.abs(a[i][k]) > Math.abs(a[pivot][k])) pivot = i
    if (Math.abs(a[pivot][k]) < 1e-14) throw Error(failure)
    if (pivot !== k) {
      ;[a[k], a[pivot]] = [a[pivot], a[k]]
      ;[rhs[k], rhs[pivot]] = [rhs[pivot], rhs[k]]
    }
    for (let i = 0; i < n; ++i) {
      if (i === k || !a[i][k]) continue
      const v = a[i][k] / a[k][k]
      for (let j = k + 1; j < n; ++j) a[i][j] -= v * a[k][j]
      for (let j = 0; j < cols; ++j) rhs[i][j] -= v * rhs[k][j]
      a[i][k] = 0
    }
  }
  return rhs.map((row, i) => row.map((x) => x / a[i][i]))
}

// Modified nodal equations E x' + A x = b u + f u', where u is a unit step.
// The unknowns are node voltages and inductor currents. Voltages of the two
// prescribed terminals (GND and source) are eliminated during stamping.
function stamp({ nodes, parts, source, voltage }) {
  const index = new Map(nodes.map((net, i) => [net, i]))
  const n = nodes.length + parts.filter((p) => p.kind === 'L').length
  if (n > 128) throw Error('线性仿真最多支持 128 个未知节点电压与电感电流之和')
  const A = matrix(n),
    E = matrix(n),
    b = vector(n),
    f = vector(n)
  const groups = new Map(
    [...nodes, source, 'GND'].map((id) => {
      const g = { size: 1 }
      g.parent = g
      return [id, g]
    }),
  )
  let k = nodes.length
  for (const p of parts) {
    const i = index.get(p.a),
      j = index.get(p.b)
    if (p.kind === 'L') {
      E[k][k] = p.value
      if (i !== undefined) {
        A[i][k]++
        A[k][i]--
      }
      if (j !== undefined) {
        A[j][k]--
        A[k][j]++
      }
      if (p.a === source) b[k] += voltage
      if (p.b === source) b[k] -= voltage
      k++
      continue
    }
    const isC = p.kind === 'C'
    if (isC) unite(groups.get(p.a), groups.get(p.b))
    const m = isC ? E : A,
      r = isC ? f : b
    const g = isC ? p.value : 1 / p.value
    if (i !== undefined) {
      m[i][i] += g
      if (j !== undefined) m[i][j] -= g
      if (p.b === source) r[i] += g * voltage
    }
    if (j !== undefined) {
      m[j][j] += g
      if (i !== undefined) m[j][i] -= g
      if (p.a === source) r[j] += g * voltage
    }
  }

  // At t=0+ preserve each node's total capacitor charge and zero inductor
  // current. For floating capacitor islands one dependent charge equation
  // is replaced by the island's summed KCL (also covers purely resistive nodes).
  const initial = E.map((row) => row.slice()),
    rhs = f.slice()
  const anchored = new Set([root(groups.get(source)), root(groups.get('GND'))])
  nodes.forEach((net, i) => {
    const group = root(groups.get(net))
    if (anchored.has(group)) return
    if (group.row === undefined) {
      group.row = i
      initial[i].fill(0)
      rhs[i] = 0
    }
    for (let j = 0; j < n; j++) initial[group.row][j] += A[i][j]
    rhs[group.row] += b[i]
  })
  const one = (m, v, error) =>
    solve(
      m,
      Array.from(v, (x) => [x]),
      error,
    ).map((row) => row[0])
  const dc = one(
    A.map((row) => row.slice()),
    b,
    '无法确定直流工作点，请检查浮空网络、电容隔直或理想电感短路与回路',
  )
  const first = one(initial, rhs, '无法确定初始电压，请检查孤立节点或仅由电感连接的节点')
  return { A, E, dc, first }
}

// L-stable, second-order SDIRK. For y=x-x_dc and M=(E+γhA)^(-1) E,
// y(t+h)=[M+(1−γ)/γ (M²−M)]y(t). Square the transition matrix repeatedly
// so every plotted interval spans 256 implicit substeps with one matvec.
function transition(A, E, dt) {
  const gamma = 1 - Math.SQRT1_2,
    levels = 8
  const step = (gamma * dt) / 2 ** levels
  const lhs = E.map((row, i) => row.map((v, j) => v + step * A[i][j]))
  const M = solve(lhs, E, '仿真矩阵病态，请调整时长或检查元件参数')
  let P = multiply(M, M).map((row, i) =>
    row.map((v, j) => M[i][j] + ((1 - gamma) / gamma) * (v - M[i][j])),
  )
  for (let i = 0; i < levels; ++i) P = multiply(P, P)
  return P
}

const intervals = 500
export function simulate(project) {
  const model = circuit(project)
  const { nodes, probe, source, voltage, durationMs, warnings } = model
  const { A, E, first, dc } = stamp(model)
  const P = transition(A, E, durationMs / 1000 / intervals)
  let y = first.map((v, i) => v - dc[i])
  const idx = nodes.indexOf(probe)
  const steady = probe === source ? voltage : probe === 'GND' ? 0 : dc[idx]
  const timeMs = [],
    volts = []
  for (let i = 0; i <= intervals; ++i) {
    const v = steady + (idx < 0 ? 0 : y[idx])
    if (!Number.isFinite(v) || Math.abs(v) > 1e12) throw Error('仿真未收敛，请检查元件参数和仿真时长')
    timeMs.push((durationMs * i) / intervals)
    volts.push(v)
    y = P.map((row) => row.reduce((s, a, j) => s + a * y[j], 0))
  }
  const peak = Math.max(...volts.map(Math.abs))
  const min = (kind) => Math.min(...model.parts.filter((p) => p.kind === kind).map((p) => p.value))
  const minL = min('L'),
    minC = min('C')
  if (Number.isFinite(minL * minC)) {
    if (!Number.isFinite(min('R'))) warnings.push('理想 LC 电路可能持续振荡，直流工作点不代表最终电压')
    if (2 * Math.PI * Math.sqrt(minL * minC) < (10 * durationMs) / (1000 * intervals)) {
      warnings.push('按最小电感和电容估算，当前采样间隔可能漏掉快速振荡，请缩短仿真时长')
    }
  }
  if (peak > 0 && volts.some((v, i) => i && Math.abs(v - volts[i - 1]) > peak * 0.25)) {
    warnings.push('相邻采样点电压变化较快，建议缩短仿真时长查看细节')
  }
  return { timeMs, volts, dc: steady, warnings }
}

// Portable SPICE subset. Never interpolate unchecked user text into a directive.
// SPICE names are case-insensitive; keep distinct schematic nets distinct.
export function netlist(project) {
  const { source, probe, voltage, durationMs, parts, nodes, warnings } = circuit(project)
  const aliases = new Map([['GND', '0']]),
    names = new Set(['0', 'GND'])
  const lines = ['* WonderFeb - linear RLC step response']
  const comment = (s) => lines.push('* ' + String(s).replace(/[\r\n\0]/g, ' '))
  warnings.forEach(comment)
  function unique(original, pattern, prefix) {
    let name = original,
      idx = 1
    if (!pattern.test(name) || names.has(name.toUpperCase())) {
      do name = prefix + idx++
      while (names.has(name.toUpperCase()))
      comment(name + ' = ' + original)
    }
    names.add(name.toUpperCase())
    return name
  }
  for (const node of [source, ...nodes]) aliases.set(node, unique(node, /^[A-Za-z_][A-Za-z0-9_]*$/, 'N_'))
  const seconds = durationMs / 1000,
    dt = seconds / intervals
  lines.push(
    'VSTEP ' +
      aliases.get(source) +
      ' 0 DC ' +
      voltage +
      ' PULSE(0 ' +
      voltage +
      ' 0 ' +
      dt * 1e-4 +
      ' ' +
      dt * 1e-4 +
      ' ' +
      2 * seconds +
      ' ' +
      4 * seconds +
      ')',
  )
  for (const part of parts) {
    const id = unique(part.ref, new RegExp('^' + part.kind + '[a-zA-Z0-9_]*$'), part.kind + '_')
    lines.push([id, aliases.get(part.a), aliases.get(part.b), part.value].join(' '))
  }
  lines.push(
    '.op',
    '.tran ' + dt + ' ' + seconds + ' 0 ' + dt + ' UIC',
    '.print tran V(' + aliases.get(probe) + ')',
    '.end',
    '',
  )
  return lines.join('\n')
}
