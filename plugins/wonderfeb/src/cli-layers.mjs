import { z } from 'zod'
import {
  boardLayers,
  stackOf,
  stackProfile,
  stackSettings,
  layerId,
  viaType,
  zoneSchema,
  spanOf,
  padLayers,
  makeRules,
} from './stackup.mjs'
import { check, ratsnest } from './analysis.mjs'
import { filledZones } from './pours.mjs'
import { padAt } from './geometry.mjs'
import { signalMetrics, impedanceEstimate, trackLength } from './line-rules.mjs'
import { newTraceId } from '../web/editorTools.mjs'
const text = z.string().min(1).max(80),
  width = z.number().min(0.01).max(100)
const coord = z.number().min(-10000).max(10000),
  point = z.tuple([coord, coord]),
  points = z.array(point).min(2).max(4000)
const round = (n) => +n.toFixed(7)
function summary(p) {
  const { board: b } = p
  return {
    layers: boardLayers(b),
    thickness: b.thickness,
    stackup: stackOf(b),
    profile: stackProfile(b),
    board: b,
    vias: p.components
      .filter((c) => c.kind === 'VIA')
      .map((c) => ({ ref: c.ref, ...c.pads[0], x: c.x, y: c.y, ...spanOf(c) })),
    signals: signalMetrics(p),
    zones: filledZones(p).map(({ id, layer, net, area }) => ({ id, layer, net, area })),
  }
}
function inspect(p, { layer }) {
  if (!boardLayers(p.board).includes(layer)) throw Error('目标层不在叠层中')
  return {
    layer,
    copper: stackOf(p.board).copper.find((c) => c.id === layer),
    pads: p.components.flatMap((c) =>
      c.pads.flatMap((pad, i) =>
        padLayers(p.board, c, pad).includes(layer)
          ? [
              {
                ref: c.ref,
                pin: i + 1,
                ...pad,
                at: padAt(c, pad),
                ...(c.kind === 'VIA' ? { via: spanOf(c) } : {}),
              },
            ]
          : [],
      ),
    ),
    traces: p.traces.filter((t) => t.layer === layer),
    zones: filledZones(p)
      .filter((z) => z.layer === layer)
      .map(({ path, holes, ...z }) => z),
  }
}
// Place the pair on opposite sides of the supplied centerline; reject
// hairpins or legs so short that the miter would reverse a segment.
function offset(points, d) {
  const normals = points.slice(1).map(([x, y], i) => {
    const a = x - points[i][0],
      b = y - points[i][1],
      s = Math.hypot(a, b)
    if (!s) throw Error('中心线存在零长度段')
    return [-b / s, a / s]
  })
  const path = points.map(([x, y], i) => {
    const a = normals[i - 1] ?? normals[0],
      b = normals[i] ?? normals.at(-1)
    const div = 1 + a[0] * b[0] + a[1] * b[1]
    if (div < 0.5) throw Error('差分中心线转角过急')
    return [round(x + (d * (a[0] + b[0])) / div), round(y + (d * (a[1] + b[1])) / div)]
  })
  for (const [i, [x, y]] of normals.entries())
    if ((path[i + 1][0] - path[i][0]) * y - (path[i + 1][1] - path[i][1]) * x <= 0)
      throw Error('请延长差分转角两侧线段')
  return path
}
function differential(p, a) {
  const { positive, negative, layer } = a
  const pair = p.board.diffPairs?.find((c) => c.positive === positive && c.negative === negative)
  if (!pair) throw Error('先使用 set_stackup 定义 diffPairs 的正负网络、间距与允许长度差')
  const rules = makeRules(p.board),
    w = a.width ?? pair.width ?? rules.forNet(positive).width ?? p.board.minWidth
  if (pair.gap < rules.clearance(positive, negative)) throw Error('差分间距低于网络间距下限')
  const id = newTraceId(p)
  return [positive, negative].map((net, i) => ({
    op: 'route',
    id: id + (i ? 'N' : 'P'),
    net,
    layer,
    width: w,
    points: offset(a.points, ((i ? -1 : 1) * (w + pair.gap)) / 2),
  }))
}
function tune(p, a) {
  const t = p.traces.find((t) => t.id === a.traceId),
    i = a.segment
  if (!t?.points[i + 1]) throw Error('请指定存在的走线和线段序号')
  const [x, y] = t.points[i],
    [u, v] = t.points[i + 1],
    len = Math.hypot(u - x, v - y)
  const n = a.teeth,
    h = (a.targetLength - trackLength(t)) / (2 * n),
    step = len / (2 * n + 1)
  const gap = t.width + makeRules(p.board).forNet(t.net).clearance
  if (h < gap || step < gap) throw Error('空间或目标增量不足，请选更长的线段、减少折返次数或增大目标长度')
  const at = (s, d) => [
    round(x + ((u - x) * s - (v - y) * d * a.side) / len),
    round(y + ((v - y) * s + (u - x) * d * a.side) / len),
  ]
  const points = t.points.slice()
  const bends = []
  for (let j = 0; j < n; j++) {
    const s = (2 * j + 1) * step
    bends.push(at(s, 0), at(s, h), at(s + step, h), at(s + step, 0))
  }
  points.splice(i + 1, 0, ...bends)
  return [{ op: 'trace', id: t.id, values: { points } }]
}
export function layerCommands(selection, revision, change) {
  const read = (summary, fields, fn) => ({
    summary,
    schema: z.object({ ...selection, ...fields }).strict(),
    run(a, { store }) {
      const p = store().board(a.id, a.revision, a.scope)
      return { id: a.id, revision: p.revision, scope: p.scope, ...fn(p, a) }
    },
  })
  const write = (label, fields, fn, guard = false) => ({
    summary: label,
    schema: z
      .object({
        ...selection,
        revision,
        ...fields,
        commit: z.boolean().default(false),
        full: z.boolean().optional(),
        requireClean: z.boolean().optional(),
      })
      .strict(),
    run(a, ctx) {
      const { id, revision, scope, commit, full, requireClean, ...args } = a
      const p = ctx.store().board(id, revision, scope),
        operations = fn(p, args)
      const run = (save) =>
        change(
          { id, revision, scope, operations, full: true, commit: save, requireClean, note: label },
          ctx,
        )
      let result = run(false)
      if (commit) {
        if (guard) {
          const refs = operations.map((o) => o.id)
          if (
            result.issues.some(
              (e) =>
                e.severity === 'error' &&
                e.refs.some((r) => refs.includes(r)) &&
                !['ORPHAN_TRACK', 'DANGLING', 'UNROUTED', 'UNCONNECTED', 'LENGTH_SKEW'].includes(e.code),
            )
          )
            throw Error('候选走线违反规则，请先预览并调整')
        }
        result = run(true)
      }
      const { candidate, ...rest } = result
      return { ...rest, operations, ...summary(candidate), ...(full ? { candidate } : {}) }
    },
  })
  const diagnostics = (p, connectivity = false) => {
    const issues = check(p).filter((i) => i.domain === 'DRC'),
      unrouted = ratsnest(p)
    const signals = signalMetrics(p)
    const blocked = connectivity && !signals.some((n) => n.pins >= 2)
    const state = blocked
      ? 'blocked'
      : issues.some((i) => i.severity === 'error') || unrouted.length
        ? 'failed'
        : issues.length
          ? 'warning'
          : 'passed'
    return {
      issues,
      unrouted,
      state,
      passed: state === 'passed',
      ...(blocked ? { reason: '连通检查需要至少两个同名网络引脚' } : {}),
      signals,
    }
  }
  return {
    inspect_stackup: read('读取铜层、介质、过孔跨度、网络约束和线长', {}, summary),
    inspect_layer: read('列出指定铜层上的走线、焊盘、过孔和实际铺铜区域', { layer: layerId }, inspect),
    check_stackup: read('检查整板叠层、过孔和网络规则', {}, (p) => ({
      ...summary(p),
      ...diagnostics(p),
    })),
    check_connectivity: read('检查逐层连通性、跨层短路和未布线网络', {}, (p) => diagnostics(p, true)),
    estimate_impedance: read(
      '按相邻介质和参考平面近似估算阻抗',
      { layer: layerId, width, gap: width.optional(), referenceLayer: layerId.optional() },
      (p, a) => impedanceEstimate(p.board, a.layer, a.width, a.gap, a.referenceLayer),
    ),
    set_stackup: write('设置 PCB 叠层、过孔、铺铜和网络约束', stackSettings, (_, a) => [
      { op: 'stackup', ...a },
    ]),
    route_on_layer: write(
      '在指定铜层添加走线',
      { traceId: text.optional(), net: text, layer: layerId, width: width.optional(), points },
      (p, a) => {
        const { traceId, ...rest } = a,
          r = makeRules(p.board).forNet(a.net)
        return [
          { op: 'route', ...rest, id: traceId ?? newTraceId(p), width: a.width ?? r.width ?? r.minWidth },
        ]
      },
    ),
    create_via: write(
      '添加贯通、盲埋或微孔',
      {
        ref: text.optional(),
        net: text,
        point,
        from: layerId.optional(),
        to: layerId.optional(),
        type: viaType.optional(),
        diameter: width.optional(),
        drill: width.optional(),
      },
      (_, a) => [{ op: 'via', ...a }],
    ),
    create_copper_zone: write('添加实心铜区', { zone: zoneSchema }, (p, a) => {
      if (p.board.zones?.some((z) => z.id === a.zone.id))
        throw Error('同名铜区已存在，请使用 edit_electronics 的 zone 操作更新')
      return [{ op: 'zone', ...a }]
    }),
    route_diff_pair: write(
      '从中心线生成差分走线',
      { positive: text, negative: text, layer: layerId, width: width.optional(), points },
      differential,
      true,
    ),
    match_length: write(
      '通过矩形折返调整单条走线长度',
      {
        traceId: text,
        segment: z.number().int().nonnegative().default(0),
        targetLength: z.number().positive(),
        teeth: z.number().int().min(1).max(100).default(1),
        side: z.union([z.literal(-1), z.literal(1)]).default(1),
      },
      tune,
      true,
    ),
  }
}
