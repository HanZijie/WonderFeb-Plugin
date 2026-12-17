import { stackOf, spanOf, slabs, boardRuleFields } from './stackup.mjs'
import { padAt } from './geometry.mjs'
import { netlist, check } from './analysis.mjs'

const quote = (x) => JSON.stringify(String(x))
const n = (x) => +x.toFixed(6)
function csv(rows) {
  return (
    '\ufeff' +
    rows
      .map((row) =>
        row
          .map((v) => {
            const s = String(v)
            return (
              '"' +
              (typeof v === 'string' && /^\s*[=+@-]/.test(s) ? "'" : '') +
              s.replaceAll('"', '""') +
              '"'
            )
          })
          .join(','),
      )
      .join('\r\n') +
    '\r\n'
  )
}
// Engine runs assign UUIDs for cross-probing. Native vias preserve KiCad's
// via-specific rules. Only legacy two-layer files keep named VIA footprints.
function layerData(p) {
  const b = p.board,
    s = stackOf(b)
  const layers = s.copper
    .map(
      ({ id, name, type }, i) =>
        '(' +
        (id === 'B' ? 31 : i) +
        ' "' +
        id +
        '.Cu" ' +
        type +
        (name === id + '.Cu' ? '' : ' ' + quote(name)) +
        ')',
    )
    .join(' ')
  const stack = []
  for (const [i, l] of s.copper.entries()) {
    stack.push('(layer "' + l.id + '.Cu" (type "copper") (thickness ' + l.thickness + '))')
    const d = s.dielectrics[i]
    if (d) {
      const plies = slabs(d).map(
        (ply) =>
          '(thickness ' +
          ply.thickness +
          ') (material ' +
          quote(ply.material) +
          ') (epsilon_r ' +
          ply.epsilonR +
          ') (loss_tangent ' +
          ply.lossTangent +
          ')',
      )
      stack.push(
        '(layer "dielectric ' +
          (i + 1) +
          '" (type "' +
          d.type +
          '") ' +
          plies.join(' addsublayer ') +
          ')',
      )
    }
  }
  const rules = { minWidth: b.minWidth, clearance: b.clearance, edgeClearance: b.edgeClearance }
  for (const key in boardRuleFields) if (key !== 'zones' && b[key] !== undefined) rules[key] = b[key]
  const meta = []
  if (b.stackup || b.zones || Object.keys(rules).length > 3) {
    const viaRefs = p.components
      .filter((c) => c.kind === 'VIA')
      .map(({ x, y, ref, value, sx, sy, via }) => ({ x, y, ref, value, sx, sy, explicit: !!via }))
    const raw = JSON.stringify({
      rules,
      viaRefs,
      copperMaterials: s.copper.map((l) => l.material),
      zoneIds: b.zones?.map((z) => z.id),
    })
    for (let i = 0; i < raw.length; i += 4000)
      meta.push('  (property "WF.PCB.' + i / 4000 + '" ' + quote(raw.slice(i, i + 4000)) + ')')
  }
  return { layers, meta, profile: b.stackup ? ' (stackup ' + stack.join(' ') + ')' : '' }
}
export function boardFile(p, { mark, nativeVias = false, libraryFiles } = {}) {
  const stamp = (id) => (mark ? ' (tstamp ' + mark(id) + ')' : '')
  const { width, depth, thickness } = p.board
  const { layers, meta, profile } = layerData(p)
  const nets = [
    '',
    ...new Set(
      [
        ...p.components.flatMap((c) => c.pads.map((t) => t.net)),
        ...p.traces.map((t) => t.net),
        ...(p.board.zones ?? []).map((z) => z.net),
      ].filter(Boolean),
    ),
  ]
  const net = (x) => '(net ' + nets.indexOf(x) + ' ' + quote(x) + ')'
  const lines = [
    '(kicad_pcb (version 20221018) (generator wonderfeb)',
    '  (general (thickness ' + thickness + ')) (paper "A4")',
    '  (layers ' +
      layers +
      ' (35 "F.Paste" user "f.paste") (37 "F.SilkS" user "f.silkscreen") (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user))',
    '  (setup' + profile + ' (pad_to_mask_clearance 0))',
    ...meta,
    ...p.components.map(
      (c) =>
        '  (property "WonderFeb.' +
        c.ref +
        '" "' +
        [c.w, c.d, c.h, c.rotation, c.sx, c.sy].join(',') +
        '")',
    ),
    ...nets.map((x) => '  ' + net(x)),
    '  (gr_rect (start 0 0) (end ' +
      width +
      ' ' +
      depth +
      ') (layer "Edge.Cuts") (width 0.05) (fill none))',
  ]
  for (const [idx, c] of p.components.entries()) {
    if ((nativeVias || c.via || p.board.stackup || p.board.zones) && c.kind === 'VIA') {
      const { from, to, type } = spanOf(c)
      const via = c.pads[0]
      lines.push(
        '  (via ' +
          (type === 'through' ? '' : type === 'micro' ? 'micro ' : 'blind ') +
          '(at ' +
          c.x +
          ' ' +
          c.y +
          ') (size ' +
          via.diameter +
          ') (drill ' +
          via.drill +
          ') (layers "' +
          from +
          '.Cu" "' +
          to +
          '.Cu") (net ' +
          nets.indexOf(via.net) +
          ')' +
          stamp(c.ref) +
          ')',
      )
      continue
    }
    // Library files contain the same pad geometry without trace connectivity or
    // per-instance UUIDs. Use generated file names, never user-controlled refs.
    const libId = libraryFiles ? 'P' + (idx + 1) : c.kind
    const pads = []
    function padGeometry(shape, connection = '') {
      pads.push(shape + ')')
      lines.push(shape + connection + stamp(c.ref) + ')')
    }
    const start = lines.length
    lines.push(
      '  (footprint "WonderFeb:' +
        libId +
        '" (layer "F.Cu")' +
        stamp(c.ref) +
        ' (at ' +
        c.x +
        ' ' +
        c.y +
        ')',
      '    (fp_text reference ' +
        quote(c.ref) +
        ' (at 0 ' +
        n(-(c.rotation % 180 ? c.w : c.d) / 2 - 1.5) +
        ') (layer "F.SilkS") ' +
        (c.kind === 'VIA' ? 'hide ' : '') +
        '(effects (font (size 1 1) (thickness 0.15))))',
      '    (fp_text value ' +
        quote(c.value) +
        ' (at 0 0) (layer "F.SilkS") hide (effects (font (size 1 1) (thickness 0.15))))',
    )
    if (c.kind === 'HOLE')
      padGeometry(
        '    (pad "" np_thru_hole circle (at 0 0) (size ' +
          c.w +
          ' ' +
          c.w +
          ') (drill ' +
          c.w +
          ') (layers "*.Cu" "*.Mask")',
      )
    c.pads.forEach((pad, i) => {
      const [x, y] = padAt(c, pad),
        d = pad.diameter
      const geometry =
        '    (pad "' +
        (i + 1) +
        '" ' +
        (pad.drill ? 'thru_hole' : 'smd') +
        ' circle (at ' +
        n(x - c.x) +
        ' ' +
        n(y - c.y) +
        ') (size ' +
        d +
        ' ' +
        d +
        ') ' +
        (pad.drill
          ? '(drill ' + pad.drill + ') (layers "*.Cu" "*.Mask")'
          : '(layers "F.Cu" "F.Paste" "F.Mask")')
      padGeometry(geometry, ' ' + net(pad.net))
    })
    if (libraryFiles) {
      libraryFiles['WonderFeb.pretty/' + libId + '.kicad_mod'] = [
        '(footprint "' + libId + '" (version 20221018) (generator wonderfeb) (layer "F.Cu")',
        lines[start + 1],
        lines[start + 2],
        ...pads,
        ')',
      ].join('\n')
    }
    lines.push('  )')
  }
  for (const t of p.traces)
    t.points
      .slice(1)
      .forEach((end, i) =>
        lines.push(
          '  (segment (start ' +
            t.points[i].join(' ') +
            ') (end ' +
            end.join(' ') +
            ') (width ' +
            t.width +
            ') (layer "' +
            t.layer +
            '.Cu") (net ' +
            nets.indexOf(t.net) +
            ')' +
            stamp(t.id) +
            ')',
        ),
      )
  for (const z of p.board.zones ?? []) {
    const pts = z.points.map((pt) => '(xy ' + pt.join(' ') + ')').join(' ')
    lines.push(
      '  (zone (net ' +
        nets.indexOf(z.net) +
        ') (net_name ' +
        quote(z.net) +
        ') (layer "' +
        z.layer +
        '.Cu")' +
        stamp(z.id) +
        ' (hatch edge 0.5) (priority ' +
        (z.priority ?? 0) +
        ') (connect_pads yes (clearance ' +
        (z.clearance ?? p.board.clearance) +
        ')) (min_thickness ' +
        (z.minThickness ?? p.board.minWidth) +
        ') (fill yes (thermal_gap 0.3) (thermal_bridge_width 0.3)) (polygon (pts ' +
        pts +
        ')))',
    )
  }
  return lines.join('\n') + '\n)\n'
}
import { isShaped } from './outline.mjs'
export function output(p, type) {
  if (type === 'kicad' && isShaped(p.board))
    throw Error('此板含异形边界。旧版板文件不支持该轮廓，请使用工程备份。')
  const parts = p.components.filter((c) => c.kind !== 'HOLE' && c.kind !== 'VIA')
  if (type === 'kicad') return ['kicad_pcb', boardFile(p)]
  if (type === 'spice') return ['cir', netlist(p)]
  if (type === 'bom') {
    const rows = new Map()
    for (const c of parts) {
      const values = [c.kind, c.value, c.w, c.d, c.h, c.pads.length]
      const k = JSON.stringify([values, c.pads.map((p) => [p.x, p.y, p.diameter, p.drill])])
      if (!rows.has(k)) rows.set(k, { values, refs: [] })
      rows.get(k).refs.push(c.ref)
    }
    return [
      'bom.csv',
      csv([
        ['位号', '数量', '类型', '值', '宽 mm', '深 mm', '高 mm', '引脚数'],
        ...[...rows.values()].map(({ values, refs }) => [refs.join(' '), refs.length, ...values]),
      ]),
    ]
  }
  if (type === 'positions')
    return [
      'positions.csv',
      csv([
        ['Ref', 'Value', 'X_mm_from_left', 'Y_mm_from_top', 'Clockwise_deg', 'Layer'],
        ...parts.map((c) => [c.ref, c.value, c.x, c.y, c.rotation, 'F']),
      ]),
    ]
  if (type === 'issues')
    return ['checks.json', JSON.stringify({ id: p.id, revision: p.revision, issues: check(p) }, null, 2)]
  if (type === 'json') return ['wonderfeb.json', JSON.stringify(p, null, 2)]
  throw Error('未知导出格式')
}
