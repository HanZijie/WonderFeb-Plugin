import { makeRules } from '../stackup.mjs'
import { withOutline } from '../outline.mjs'
import { createHash } from 'node:crypto'
import { boardFile } from '../outputs.mjs'
import { pinTypes } from './catalog.mjs'

// One isolated temporary KiCad project per run. The ERC drawing is a
// deterministic netlist projection, independent of overlapping screen symbols.
// Each pin is placed on a 1.27 mm grid, with its own wire and local net label.
const q = JSON.stringify
const mm = (ticks) => +(ticks * 1.27).toFixed(2)
const font = '(font (size 1.27 1.27))'
const pins = new Set(pinTypes)
const table =
  '(sym_lib_table (lib (name "WonderFeb") (type "KiCad") (uri "${KIPRJMOD}/WonderFeb.kicad_sym") (options "") (descr "")))\n'

function property(name, value, x, y, hidden = false) {
  return (
    '(property ' +
    q(name) +
    ' ' +
    q(value) +
    ' (at ' +
    mm(x) +
    ' ' +
    mm(y) +
    ' 0) (effects ' +
    font +
    (hidden ? ' hide' : '') +
    '))'
  )
}

function symbolLibrary(id, types) {
  const h = 2 * Math.max(types.length, 1)
  const definitions = types.map((t, i) => {
    if (!pins.has(t)) throw Error('无法映射引脚电气类型')
    return (
      '(pin ' +
      t +
      ' line (at -15.24 ' +
      mm(h - 2 - i * 4) +
      ' 0) (length 2.54) ' +
      '(name "~" (effects ' +
      font +
      ')) (number "' +
      (i + 1) +
      '" (effects ' +
      font +
      ')))'
    )
  })
  // -12.7 is the left edge, -15.24 is the connection endpoint.
  return [
    '(symbol ' + q(id) + ' (pin_names (offset 0) hide) (in_bom yes) (on_board yes)',
    property('Reference', 'X', 0, h + 2),
    property('Value', id, 0, -h - 2),
    property('Footprint', '', 0, 0, true),
    property('Datasheet', '', 0, 0, true),
    '(symbol "' +
      id +
      '_0_1" (rectangle (start -12.7 ' +
      mm(h) +
      ') (end 12.7 ' +
      mm(-h) +
      ') (stroke (width 0.254) (type default)) (fill (type none))))',
    '(symbol "' + id + '_1_1" ' + definitions.join('\n') + '))',
  ].join('\n')
}

export function design(project, mode) {
  const refs = new Map(),
    tags = new Map(),
    labels = new Map()
  let serial = 0
  function mark(ref, label = ref) {
    const s = createHash('sha256')
      .update('wonderfeb/' + serial++)
      .digest('hex')
    const id = [
      s.slice(0, 8),
      s.slice(8, 12),
      '4' + s.slice(13, 16),
      '8' + s.slice(17, 20),
      s.slice(20, 32),
    ].join('-')
    if (ref) {
      refs.set(id, ref)
      tags.set(id, label)
    }
    return id
  }
  const { minWidth, clearance, edgeClearance } = project.board
  const b = project.board,
    lookup = makeRules(b)
  const classes = [{ name: 'Default', clearance, track_width: minWidth }],
    patterns = []
  const groups = new Map()
  const copperNets = new Set([
    ...project.components.flatMap((c) => c.pads.map((p) => p.net)),
    ...project.traces.map((t) => t.net),
  ])
  for (const net of copperNets) {
    if (!net) continue
    const r = lookup.forNet(net),
      pair = b.diffPairs?.find((d) => d.positive === net || d.negative === net)
    const spec = {
      clearance: r.clearance,
      track_width: r.width ?? r.minWidth,
      via_diameter: r.viaDiameter,
      via_drill: r.viaDrill,
      diff_pair_gap: pair?.gap,
      diff_pair_width: pair?.width,
    }
    if (!r.className && !pair && !b.netConstraints?.some((c) => c.net === net)) continue
    const key = JSON.stringify(spec)
    if (!groups.has(key)) {
      const name = 'WF_' + classes.length
      groups.set(key, name)
      classes.push({ name, ...spec })
    }
    // KiCad netclass patterns are globs; never expand a literal user net to other signals.
    if (!/[?*\[\]]/.test(net)) patterns.push({ netclass: groups.get(key), pattern: net })
  }
  const rules = {
    board: {
      design_settings: {
        rules: {
          min_clearance: clearance,
          min_through_hole_diameter: b.viaRules?.minDrill,
          min_microvia_drill: b.viaRules?.minDrill,
          min_via_annular_width: b.viaRules?.minAnnular,
          min_track_width: minWidth,
          min_copper_edge_clearance: edgeClearance,
        },
      },
    },
    net_settings: { classes, ...(patterns.length ? { netclass_patterns: patterns } : {}) },
    meta: { filename: 'wonderfeb.kicad_pro', version: 1 },
  }
  const files = { 'wonderfeb.kicad_pro': JSON.stringify(rules, null, 2) }
  if (mode !== 'kicad-erc') {
    const libraryFiles = mode === 'kicad-drc' ? files : null
    if (libraryFiles)
      files['fp-lib-table'] =
        '(fp_lib_table (lib (name "WonderFeb") (type "KiCad") (uri "${KIPRJMOD}/WonderFeb.pretty") (options "") (descr "")))\n'
    files['wonderfeb.kicad_pcb'] = withOutline(
      boardFile(project, { mark, nativeVias: true, libraryFiles }),
      project.board,
    )
    return { files, refs, tags, labels }
  }
  const root = mark()
  const symbols = new Map(),
    bodies = [],
    nets = new Map()
  const components = project.components.filter((c) => !['VIA', 'HOLE'].includes(c.kind))
  const rows = Math.max(
    120,
    Math.ceil(Math.sqrt(components.reduce((sum, c) => sum + 4 * c.pads.length + 14, 0) * 44)),
  )
  let x = 40,
    top = 16,
    bottom = 0,
    assigned = 0
  for (const c of components) {
    const types = c.pads.map((p) => p.pinType ?? 'passive')
    const content = types.join(' ')
    if (!symbols.has(content)) {
      const id = 'W' + (symbols.size + 1)
      symbols.set(content, { id, definition: symbolLibrary(id, types) })
    }
    const { id } = symbols.get(content)
    const h = Math.max(1, c.pads.length) * 2
    if (top > 16 && top + 2 * h > rows) {
      x += 60
      top = 16
    }
    const y = top + h
    bottom = Math.max(bottom, y + h + 16)
    top += 2 * h + 14
    const fields = [
      property('Reference', c.ref, x, y - h - 2),
      property('Value', c.value, x, y + h + 2),
      property('Footprint', '', x, y, true),
      property('Datasheet', '', x, y, true),
    ]
    for (const [i, pad] of c.pads.entries()) {
      const tag = c.ref + '.' + (i + 1)
      const uuid = () => '(uuid ' + mark(c.ref, tag) + ')'
      fields.push('(pin "' + (i + 1) + '" ' + uuid() + ')')
      if (!pad.net) continue
      if (!nets.has(pad.net)) {
        const alias = 'WF_' + (nets.size + 1)
        nets.set(pad.net, alias)
        labels.set(alias, pad.net)
      }
      const alias = nets.get(pad.net)
      const point = mm(x - 16) + ' ' + mm(y - h + 2 + i * 4)
      const end = mm(x - 12) + ' ' + mm(y - h + 2 + i * 4)
      bodies.push(
        '(wire (pts (xy ' +
          point +
          ') (xy ' +
          end +
          ')) (stroke (width 0) (type default)) ' +
          uuid() +
          ')',
      )
      bodies.push(
        '(label ' +
          q(alias) +
          ' (at ' +
          point +
          ' 180) (effects ' +
          font +
          ' (justify right bottom)) ' +
          uuid() +
          ')',
      )
      assigned++
    }
    bodies.push(
      [
        '(symbol (lib_id "WonderFeb:' + id + '") (at ' + mm(x) + ' ' + mm(y) + ' 0) (unit 1)',
        '(in_bom yes) (on_board yes) (dnp no) (uuid ' + mark(c.ref) + ')',
        ...fields,
        '(instances (project "wonderfeb" (path "/' + root + '" (reference ' + q(c.ref) + ') (unit 1)))))',
      ].join('\n'),
    )
  }
  const libs = [...symbols.values()]
  files['wonderfeb.kicad_sch'] =
    [
      '(kicad_sch (version 20230121) (generator wonderfeb) (uuid ' + root + ')',
      '(paper "User" ' + Math.max(297, mm(x + 40)) + ' ' + Math.max(210, mm(bottom)) + ')',
      '(lib_symbols',
      ...libs.map(({ id, definition }) =>
        definition.replace('(symbol "' + id + '"', '(symbol "WonderFeb:' + id + '"'),
      ),
      ')',
      ...bodies,
      '(sheet_instances (path "/" (page "1"))))',
    ].join('\n') + '\n'
  files['WonderFeb.kicad_sym'] =
    [
      '(kicad_symbol_lib (version 20220914) (generator wonderfeb)',
      ...libs.map((l) => l.definition),
      ')',
    ].join('\n') + '\n'
  files['sym-lib-table'] = table
  return { files, refs, tags, labels, assigned, components }
}
