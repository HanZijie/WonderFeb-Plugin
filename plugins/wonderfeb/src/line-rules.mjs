import { stackOf, stackProfile, slabs, gapThickness, spanOf, boardLayers, makeRules } from './stackup.mjs'
export const trackLength = (t) =>
  t.points.slice(1).reduce((s, [x, y], i) => s + Math.hypot(x - t.points[i][0], y - t.points[i][1]), 0)
export function signalMetrics(p) {
  const layers = stackProfile(p.board).filter((x) => x.kind === 'copper')
  const rows = new Map()
  const row = (net) => {
    if (!rows.has(net))
      rows.set(net, { net, planar: 0, vertical: 0, vias: 0, layers: new Set(), refs: [], pins: 0 })
    return rows.get(net)
  }
  for (const c of p.components) {
    if (c.kind === 'VIA') {
      const via = spanOf(c),
        r = row(c.pads[0].net)
      r.vias++
      r.refs.push(c.ref)
      r.vertical += Math.abs(
        layers.find((l) => l.id === via.to).center - layers.find((l) => l.id === via.from).center,
      )
    } else for (const pad of c.pads) if (pad.net) row(pad.net).pins++
  }
  for (const t of p.traces) {
    const r = row(t.net)
    r.planar += trackLength(t)
    r.layers.add(t.layer)
    r.refs.push(t.id)
  }
  return [...rows.values()]
    .filter((r) => r.net)
    .map((r) => ({ ...r, layers: [...r.layers], total: r.planar + r.vertical }))
}
// IPC-style estimates for a single adjacent dielectric and a continuous
// reference. This is a geometry estimate, not a field or SI simulation.
export function impedanceEstimate(b, layer, width, gap, reference) {
  const stack = stackOf(b),
    ids = boardLayers(b),
    i = ids.indexOf(layer)
  if (i < 0 || !(width > 0)) return { reason: '请选择铜层和正线宽' }
  const outer = i === 0 || i === ids.length - 1
  const sides = [i - 1, i].filter((n) => n >= 0 && n < ids.length - 1)
  const refs = sides.map((k) => ids[k === i ? i + 1 : i - 1])
  if (reference && !refs.includes(reference)) return { reason: '参考层必须相邻' }
  const ds = sides.map((k) => stack.dielectrics[k])
  if (ds.some((d) => slabs(d).length !== 1)) return { reason: '复合介质需要专用求解器' }
  const t = stack.copper[i].thickness,
    h = gapThickness(ds[0]),
    er = ds[0].epsilonR
  if (!outer && (Math.abs(gapThickness(ds[1]) - h) > 0.00001 || Math.abs(ds[1].epsilonR - er) > 0.00001))
    return { reason: '非对称带状线需要专用求解器' }
  const z = outer
    ? (87 / Math.sqrt(er + 1.41)) * Math.log((5.98 * h) / (0.8 * width + t))
    : (60 / Math.sqrt(er)) * Math.log((1.9 * (2 * h + t)) / (0.8 * width + t))
  if (!Number.isFinite(z) || z <= 0 || width / h > 3 || width / h < 0.1 || t / h > 0.5)
    return { reason: '几何比例超出近似计算范围' }
  const differential =
    gap == null
      ? undefined
      : 2 *
        z *
        (1 - (outer ? 0.48 * Math.exp((-0.96 * gap) / h) : 0.347 * Math.exp((-2.9 * gap) / (2 * h + t))))
  return {
    method: outer ? 'microstrip' : 'symmetric-stripline',
    layer,
    referenceLayers: refs,
    width,
    gap,
    epsilonR: er,
    h,
    thickness: t,
    singleOhm: z,
    differentialOhm: differential,
    assumedReference: !b.stackup || refs.some((id) => !b.zones?.some((z) => z.layer === id)),
    estimateOnly: true,
  }
}
export function checkLineRules(p, report) {
  const b = p.board
  if (
    !b.netConstraints?.length &&
    !b.netClasses?.length &&
    !b.lengthGroups?.length &&
    !b.diffPairs?.length &&
    !b.viaRules
  )
    return
  const metrics = new Map(signalMetrics(p).map((r) => [r.net, r]))
  const rules = makeRules(b)
  const err = (code, message, refs, severity) => report('DRC', code, message, refs, severity)
  for (const name of new Set([
    ...(b.netClasses ?? []).flatMap((c) => c.nets),
    ...(b.netConstraints ?? []).map((r) => r.net),
  ])) {
    if (!metrics.has(name)) err('RULE_NET', name + ' 约束还没有匹配的网络', [], 'warning')
  }
  for (const m of metrics.values()) {
    const r = rules.forNet(m.net)
    if (m.planar + 1e-7 < r.minLength || m.planar > r.maxLength + 1e-7)
      err('NET_LENGTH', m.net + ' 平面总线长 ' + m.planar.toFixed(3) + ' mm 超出约束', m.refs)
    if (m.vias > r.maxVias) err('VIA_COUNT', m.net + ' 过孔数 ' + m.vias + ' 超限', m.refs)
  }
  for (const g of [
    ...(b.lengthGroups ?? []),
    ...(b.diffPairs ?? []).map((p) => ({
      nets: [p.positive, p.negative],
      name: p.positive + ' / ' + p.negative,
      maxSkew: p.maxSkew,
    })),
  ]) {
    const items = g.nets.map((n) => metrics.get(n))
    if (items.some((m) => !m?.planar)) {
      err('GROUP_UNROUTED', g.name + ' 仍有成员未布线，无法验收等长', [])
      continue
    }
    const lengths = items.map((m) => m.planar)
    const skew = Math.max(...lengths) - Math.min(...lengths)
    if (skew > g.maxSkew + 1e-6)
      err(
        'LENGTH_SKEW',
        g.name + ' 平面线长差 ' + skew.toFixed(3) + ' mm，允许 ' + g.maxSkew + ' mm',
        items.flatMap((m) => m.refs),
      )
  }
  const layerProfile = stackProfile(b).filter((l) => l.kind === 'copper')
  for (const c of p.components)
    if (c.kind === 'VIA') {
      const v = spanOf(c),
        pad = c.pads[0],
        r = rules.forNet(pad.net),
        settings = b.viaRules || {}
      if (!r.viaTypes.includes(v.type) || (settings.types && !settings.types.includes(v.type)))
        err('VIA_TYPE', c.ref + ' 不允许使用该类过孔', [c.ref])
      if (
        pad.drill < settings.minDrill ||
        (pad.diameter - pad.drill) / 2 + 1e-7 < settings.minAnnular ||
        pad.diameter < r.viaDiameter - 1e-7 ||
        pad.drill < r.viaDrill - 1e-7
      )
        err('VIA_SIZE', c.ref + ' 钻孔、外径或焊环低于规则下限', [c.ref])
      const dz =
        layerProfile.find((l) => l.id === v.to).bottom - layerProfile.find((l) => l.id === v.from).top
      if (dz / pad.drill > settings.maxAspectRatio + 1e-6)
        err('VIA_ASPECT', c.ref + ' 孔深径比 ' + (dz / pad.drill).toFixed(2) + ' 超限', [c.ref])
    }
  for (const t of p.traces) {
    const r = rules.forNet(t.net)
    if (r.allowedLayers && !r.allowedLayers.includes(t.layer))
      err('NET_LAYER', t.id + ' 所在层 ' + t.layer + ' 不在 ' + t.net + ' 的允许范围内', [t.id])
    if (t.width > r.maxWidth + 1e-7) err('MAX_WIDTH', t.id + ' 超过网络最大线宽', [t.id])
    const pair = b.diffPairs?.find((d) => [d.positive, d.negative].includes(t.net))
    if (pair?.width && Math.abs(t.width - pair.width) > 1e-6)
      err('PAIR_WIDTH', t.id + ' 线宽与差分规则不符', [t.id])
    for (const target of [r, pair])
      if (target?.impedance) {
        const e = impedanceEstimate(
          b,
          t.layer,
          t.width,
          target === pair ? pair.gap : undefined,
          r.referenceLayer,
        )
        const value = target === pair ? e.differentialOhm : e.singleOhm
        if (!value || e.assumedReference)
          err(
            'IMPEDANCE_UNVERIFIED',
            t.id + ' 阻抗尚未验证 · ' + (e.reason || '未配置相邻参考面'),
            [t.id],
            'warning',
          )
        else if (
          Math.abs(value - target.impedance) >
          (target.impedance * (target.tolerancePct ?? 10)) / 100
        )
          err(
            'IMPEDANCE_ESTIMATE',
            t.id + ' 阻抗估算 ' + value.toFixed(1) + ' Ω 超出目标容差',
            [t.id],
            'warning',
          )
      }
  }
}
