import { padLayers, boardLayers, makeRules, spanOf } from '../stackup.mjs'
// Freerouting's native CLI exchanges Specctra design/session files (DSN/SES).
// Every design identifier is remapped. No user strings are spliced into DSN or argv.
import { mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isShaped, profilePoints, capsulePoints, outlineIssues } from '../outline.mjs'
import { check, ratsnest } from '../analysis.mjs'
import { validate } from '../validate.mjs'
import { padAt } from '../geometry.mjs'
import { execute, probeFailure } from './runtime.mjs'
import { commandLocation } from './locations.mjs'

const binary = () => commandLocation('freerouting').file

const isolated = (dir) => [
  '-Dhttps.proxyHost=127.0.0.1',
  '-Dhttps.proxyPort=9',
  '--user_data_path=' + dir,
  '--usage_and_diagnostic_data.disable_analytics=true',
  '--profile.allow_telemetry=false',
]
export async function probe() {
  const dir = await mkdtemp(join(tmpdir(), 'wf-fr-version-'))
  try {
    const { stdout, stderr } = await execute(binary(), [...isolated(dir), '--help'], {
      cwd: dir,
      timeout: 8000,
    })
    const version = (stdout + '\n' + stderr).match(/Freerouting CLI v([\d.]+)/)?.[1]
    if (!version) throw Error('无法读取 Freerouting 原生 CLI 版本')
    return { available: true, version, detail: '多层自动布线 · 保留手工走线或全部重布' }
  } catch (error) {
    return probeFailure(error, '请安装 Freerouting 原生 CLI 2.6.0 或设置 WONDERFEB_FREEROUTING。')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const um = (n) => Math.round(n * 1e6) / 1000
// A route is described by its half width on the router's 0.1 µm grid.
// Always round upward here so precision loss cannot break minimum-width rules.
const routingWidth = (mm) => Math.ceil(mm * 5000 - 1e-10) / 5
const coord = ([x, y]) => um(x) + ' ' + um(-y)
function ensure(condition, msg) {
  if (!condition) throw Error(msg)
}
function widthCheck(n, board) {
  ensure(
    Number.isFinite(n) && n >= board.minWidth && n <= 100,
    '线宽必须在板级最小线宽 ' + board.minWidth + ' mm 与 100 mm 之间',
  )
}

export function design(project, options = {}) {
  validate(project)
  const { board } = project
  const limits = board.viaRules ?? {}
  const allRules = [...(board.netClasses ?? []), ...(board.netConstraints ?? [])]
  const minDrill = Math.max(
    0.01,
    limits.minDrill ?? 0,
    board.thickness / (limits.maxAspectRatio ?? Infinity),
    ...allRules.map((r) => r.viaDrill ?? 0),
  )
  const {
    passes = 10,
    viaDrill = Math.max(0.4, minDrill),
    viaDiameter = Math.max(
      0.8,
      viaDrill + 2 * (limits.minAnnular ?? 0.1),
      ...allRules.map((r) => r.viaDiameter ?? 0),
    ),
    width = Math.max(0.25, board.minWidth),
    reroute = false,
    netWidths = {},
  } = options
  ensure(typeof reroute === 'boolean', '重布选项应为布尔值')
  ensure(Number.isInteger(passes) && passes >= 1 && passes <= 100, '布线轮数应为 1 至 100 的整数')
  ensure(
    Number.isFinite(viaDiameter) &&
      Number.isFinite(viaDrill) &&
      viaDrill > 0 &&
      viaDrill < viaDiameter &&
      viaDiameter >= 0.01 &&
      viaDiameter <= 100,
    '过孔需满足 0 < 钻孔 < 外径，外径范围为 0.01 至 100 mm',
  )
  ensure(
    viaDrill >= minDrill && viaDiameter - viaDrill + 1e-7 >= 2 * (limits.minAnnular ?? 0),
    '自动布线过孔不符合钻径、焊环或深径比约束',
  )
  widthCheck(width, board)
  ensure(netWidths && typeof netWidths === 'object' && !Array.isArray(netWidths), '请按网络名指定线宽')
  const base = reroute
    ? {
        ...project,
        traces: [],
        components: project.components.filter((c) => c.kind !== 'VIA' || spanOf(c).type !== 'through'),
      }
    : project
  const { components, traces } = base
  const placement = [],
    pads = new Map(),
    keepouts = [],
    images = [],
    signals = new Map(),
    names = new Map()
  const layers = boardLayers(board).map((id) => id + '.Cu'),
    constraints = makeRules(board)
  for (const [i, c] of components.entries()) {
    // A nonplated hole is not a conductor. Cover both sides separately.
    if (c.kind === 'HOLE') {
      for (const layer of layers)
        keepouts.push(
          '(keepout K' +
            keepouts.length +
            ' (circle ' +
            layer +
            ' ' +
            um(c.w) +
            ' ' +
            coord([c.x, c.y]) +
            '))',
        )
      continue
    }
    if (!c.pads.length) continue
    const comp = 'A' + i,
      img = 'I' + i
    placement.push('(component ' + img + ' (place ' + comp + ' ' + coord([c.x, c.y]) + ' front 0))')
    const pins = []
    for (const [j, pad] of c.pads.entries()) {
      const [x, y] = padAt(c, pad)
      const dia = um(pad.diameter),
        lands = padLayers(board, c, pad).map((id) => id + '.Cu'),
        key = lands.join('/') + ':' + dia
      let stack = pads.get(key)
      if (!stack) {
        const id = 'P' + pads.size
        const shapes = lands.map((layer) => '(shape (circle ' + layer + ' ' + dia + '))').join(' ')
        stack = { id, body: '(padstack ' + id + ' ' + shapes + ' (attach off))' }
        pads.set(key, stack)
      }
      // Rotation was applied once by padAt. Circular pads are rotation invariant.
      pins.push('(pin ' + stack.id + ' ' + (j + 1) + ' ' + coord([x - c.x, y - c.y]) + ')')
      if (!pad.net) continue
      if (!signals.has(pad.net)) {
        const code = 'N' + (signals.size + 1)
        signals.set(pad.net, { code, pins: [] })
        names.set(code, pad.net)
      }
      signals.get(pad.net).pins.push(comp + '-' + (j + 1))
    }
    images.push('(image ' + img + ' ' + pins.join(' ') + ')')
  }
  ensure(
    [...signals.values()].some((net) => net.pins.length > 1),
    '至少需要一个连接两个引脚的网络',
  )
  for (const [name, w] of Object.entries(netWidths)) {
    ensure(signals.has(name), '找不到网络 ' + name)
    widthCheck(w, board)
  }
  const fixed = traces.map((t) => {
    ensure(signals.has(t.net), '走线 ' + t.id + ' 没有同名焊盘，请修改网络或选择全部重布')
    return (
      '(wire (path ' +
      t.layer +
      '.Cu ' +
      um(t.width) +
      ' ' +
      t.points.map(coord).join(' ') +
      ') (net ' +
      signals.get(t.net).code +
      ')(type fix))'
    )
  })
  const byWidth = new Map([[String(width), { w: width, codes: [], allowed: null }]])
  const nets = []
  for (const [name, { code, pins }] of signals) {
    nets.push('(net ' + code + ' (pins ' + pins.join(' ') + '))')
    const r = constraints.forNet(name)
    const w = Object.hasOwn(netWidths, name)
      ? netWidths[name]
      : (r.width ?? Math.min(r.maxWidth ?? 100, Math.max(width, r.minWidth)))
    ensure(w >= r.minWidth && w <= (r.maxWidth ?? 100), name + ' 的自动布线宽度超出网络规则')
    const allowed = r.allowedLayers?.map((l) => l + '.Cu')
    const key = allowed ? w + ':' + allowed.join('/') : String(w)
    if (!byWidth.has(key)) byWidth.set(key, { w, codes: [], allowed })
    byWidth.get(key).codes.push(code)
  }
  // Freerouting rounds diagonal corners. Give the clearance solver a small
  // guard band; all returned geometry is checked again at the original rule.
  const rule = (w) =>
    '(rule (width ' + routingWidth(w) + ') (clearance ' + um(constraints.max + 0.005) + '))'
  const classes = []
  for (const { w, codes, allowed } of byWidth.values()) {
    const name = !classes.length ? 'kicad_default' : 'W' + classes.length
    classes.push(
      '(class ' +
        name +
        ' ' +
        codes.join(' ') +
        ' (circuit (use_via VF)' +
        (allowed ? ' (use_layer ' + allowed.join(' ') + ')' : '') +
        ') ' +
        rule(w) +
        ')',
    )
  }
  const edge = board.edgeClearance
  ensure(Math.min(board.width, board.depth) > 2 * edge + width, '板边间距和线宽过大，没有可用的布线区域')
  let boundary =
    '(boundary (rect pcb ' +
    coord([edge, board.depth - edge]) +
    ' ' +
    coord([board.width - edge, edge]) +
    '))'
  if (isShaped(board)) {
    const o = board.outline
    ensure(
      board.width - (o.notchWidth || 0) > 2 * edge + width &&
        board.depth - (o.notchDepth || 0) > 2 * edge + width,
      '板边内缩后缺口处的布线区域不足',
    )
    const path = profilePoints(board, -edge)
    boundary = '(boundary (path pcb 0 ' + [...path, path[0]].map(coord).join(' ') + '))'
    for (const slot of o.slots || [])
      for (const layer of layers) {
        const pts = capsulePoints(slot, edge + 0.01)
        keepouts.push(
          '(keepout K' + keepouts.length + ' (polygon ' + layer + ' 0 ' + pts.map(coord).join(' ') + '))',
        )
      }
  }
  const dsn = [
    '(pcb wf',
    '(parser (string_quote ") (space_in_quoted_tokens on) (host_cad WonderFeb) (host_version 1))',
    '(resolution um 10) (unit um)',
    '(structure',
    ...layers.map((l, i) => '(layer ' + l + ' (type signal) (property (index ' + i + ')))'),
    boundary,
    ...keepouts,
    '(via VF)',
    rule(width),
    ')',
    '(placement',
    ...placement,
    ')',
    '(library',
    ...images,
    ...[...pads.values()].map((p) => p.body),
    '(padstack VF ' +
      layers.map((l) => '(shape (circle ' + l + ' ' + um(viaDiameter) + '))').join(' ') +
      ' (attach off))',
    ')',
    '(network',
    ...nets,
    ...classes,
    ')',
    '(wiring',
    ...fixed,
    '))',
  ].join('\n')
  return { dsn, names, base, passes, reroute, width, netWidths, viaDiameter, viaDrill }
}

// Bounded tokenizer for the subset written by Freerouting 2.6. The SES uses
// resolution ticks, unlike the DSN, whose coordinates are plain µm.
function parse(text) {
  ensure(text.length <= 8 * 1024 * 1024, '布线结果过大')
  const stack = [[]]
  let count = 0
  for (const m of text.matchAll(/\(|\)|"[^"]*"|[^\s()"]+|"/g)) {
    ensure(++count <= 350000 && stack.length <= 64, '布线结果过于复杂')
    const a = stack.at(-1),
      token = m[0]
    if (token === '(') {
      const child = []
      a.push(child)
      stack.push(child)
    } else if (token === ')') {
      ensure(stack.length > 1, '布线会话括号不匹配')
      stack.pop()
    } else {
      ensure(token !== '"', '布线会话引号不匹配')
      a.push(token.startsWith('"') ? token.slice(1, -1) : token)
    }
  }
  ensure(stack.length === 1 && stack[0].length === 1 && stack[0][0]?.[0] === 'session', '无效的布线会话')
  return stack[0][0]
}
function field(node, name) {
  const children = node.filter((v) => Array.isArray(v) && v[0] === name)
  ensure(children.length === 1, '布线结果缺少或重复 ' + name)
  return children[0]
}
const decimal = (v) => {
  ensure(
    typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && Number.isFinite(Number(v)),
    '无效的布线坐标',
  )
  return Number(v)
}
export function session(text, job) {
  const { base, names, viaDiameter, viaDrill } = job
  const root = parse(text)
  const routes = field(root, 'routes')
  const [, unit, scale] = field(routes, 'resolution')
  ensure(unit === 'um' && decimal(scale) > 0, '不支持的布线坐标单位')
  const mm = (n) => Math.round((decimal(n) * 1000) / scale) / 1e6
  const point = (x, y) => [mm(x), -mm(y)]
  const used = new Set([...base.components.map((c) => c.ref), ...base.traces.map((t) => t.id)])
  const ids = { VIA: 0, FR: 0 }
  const next = (prefix) => {
    let id
    do id = prefix + ++ids[prefix]
    while (used.has(id))
    used.add(id)
    return id
  }
  const components = [...base.components],
    traces = [...base.traces]
  for (const net of field(routes, 'network_out').slice(1)) {
    ensure(net[0] === 'net' && names.has(net[1]), '布线结果出现未知网络')
    const name = names.get(net[1])
    for (const element of net.slice(2)) {
      if (element[0] === 'wire') {
        const [, layer, width, ...xy] = field(element, 'path')
        ensure(
          boardLayers(base.board).some((l) => l + '.Cu' === layer) &&
            xy.length >= 4 &&
            xy.length % 2 === 0,
          '布线层或折线格式不支持',
        )
        const points = []
        for (let i = 0; i < xy.length; i += 2) {
          const [x, y] = point(xy[i], xy[i + 1])
          if (x !== points.at(-1)?.[0] || y !== points.at(-1)?.[1]) points.push([x, y])
        }
        if (points.length > 1)
          traces.push({ id: next('FR'), net: name, layer: layer.slice(0, -3), width: mm(width), points })
      } else if (element[0] === 'via') {
        ensure(element[1] === 'VF', '布线结果的过孔类型无法识别')
        const [x, y] = point(element[2], element[3])
        components.push({
          kind: 'VIA',
          ref: next('VIA'),
          value: 'Via',
          x,
          y,
          sx: 0,
          sy: 0,
          w: viaDiameter,
          d: viaDiameter,
          h: 0,
          rotation: 0,
          pads: [{ x: 0, y: 0, diameter: viaDiameter, drill: viaDrill, net: name }],
        })
      } else throw Error('布线会话中包含无法识别的几何对象')
    }
  }
  const candidate = { ...base, components, traces }
  validate(candidate)
  return candidate
}
export async function run(engine, project, options, ctx) {
  const job = design(project, options)
  await writeFile(join(ctx.dir, 'wf.dsn'), job.dsn, 'utf8')
  const { stdout, stderr } = await ctx.exec(
    binary(),
    [
      ...isolated(ctx.dir),
      '--router.max_threads=1',
      '--router.autorouter.max_passes=' + job.passes,
      '--router.autorouter.via_touching_pad=false',
      '--router.fanout.enabled=false',
      '-de',
      'wf.dsn',
      '-do',
      'wf.ses',
    ],
    { timeout: 180000 },
  )
  const log = stdout + '\n' + stderr
  ensure(log.includes('finished with state: COMPLETED'), '自动布线未完成，请检查布局和布线规则')
  const path = join(ctx.dir, 'wf.ses')
  const file = await stat(path).catch(() => null)
  ensure(
    file?.isFile() && file.size > 0 && file.size <= 8 * 1024 * 1024,
    '自动布线没有生成有效的会话文件',
  )
  const candidate = session(await readFile(path, 'utf8'), job)
  const added = candidate.traces.length - job.base.traces.length
  const vias = candidate.components.length - job.base.components.length
  const before = ratsnest(project).length,
    after = ratsnest(candidate).length
  const issues = check(candidate)
  const profileErrors = outlineIssues(candidate).filter((issue) => issue.severity === 'error')
  if (profileErrors.length) throw Error('候选走线未通过异形板框复核 · ' + profileErrors[0].message)
  const errors = issues.filter(
    (i) => i.domain === 'DRC' && i.severity === 'error' && i.code !== 'UNROUTED',
  )
  const warnings = []
  if (
    [job.width, ...Object.values(job.netWidths)].some((w) => Math.abs(routingWidth(w) / 1000 - w) > 1e-9)
  )
    warnings.push('新线宽已按布线网格向上取整至 0.0002 mm 的整数倍。')
  if (job.reroute && after > before)
    warnings.push('重布后未连通数量增加，请优先保留原方案或调整规则后重试。')
  if (job.reroute && (project.traces.length || project.components.some((c) => c.kind === 'VIA')))
    warnings.push('全部重布模式。应用方案将替换原走线和贯通过孔，保留盲埋孔、微孔、元件和安装孔位置。')
  if (after) warnings.push('仍有 ' + after + ' 处未连通，需继续调整布局或手工布线。')
  if (errors.length) warnings.push('布线结果存在 ' + errors.length + ' 项铜层冲突，请检查走线与焊盘。')
  if (!added && !vias)
    warnings.push(
      after ? '本轮没有得到可应用的新走线。' : '所有已分配网络均已连通。若要重新布线，请启用全部重布。',
    )
  const metrics = {
    原飞线: before,
    剩余飞线: after,
    新增走线: added,
    新增过孔: vias,
    '总线长 (mm)': +candidate.traces
      .reduce(
        (s, t) =>
          s +
          t.points
            .slice(1)
            .reduce((sum, [x, y], i) => sum + Math.hypot(x - t.points[i][0], y - t.points[i][1]), 0),
        0,
      )
      .toFixed(2),
  }
  return {
    summary:
      'Freerouting 已完成计算，新增 ' +
      added +
      ' 条走线、' +
      vias +
      ' 个过孔，剩余 ' +
      after +
      ' 处未连通。',
    metrics,
    warnings,
    issues,
    ...((added || vias) && !errors.length ? { candidate } : {}),
  }
}
