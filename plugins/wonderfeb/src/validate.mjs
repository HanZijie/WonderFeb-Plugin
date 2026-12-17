import { validateStack } from './stackup.mjs'
import { validateOutline } from './outline.mjs'
import { validateMechanical, recompute } from './parts.mjs'
import { pinTypes, sides, modelTypes } from './engines/catalog.mjs'
import { modelDefaults, modelOf } from './engines/models.mjs'
import { library } from './projects.mjs'
const kinds = new Set(library.map((c) => c.kind))
function assert(ok, field) {
  if (!ok) throw Error('项目数据不合法 · ' + field)
}
const str = (x, max = 48, empty = false) =>
  typeof x === 'string' &&
  x.length <= max &&
  (empty || x.trim().length > 0) &&
  !/[\u0000-\u001f\u007f]/.test(x)
const num = (x, min = -10000, max = 10000) => Number.isFinite(x) && x >= min && x <= max
export function validAcceptance(range) {
  return Number.isFinite(range?.minV) && Number.isFinite(range?.maxV) && range.minV <= range.maxV
}

// Extra probes do not affect the configured primary voltage measurement.
export function matchesStepSettings(s, o = {}) {
  return (
    (o.mode ?? 'tran') === 'tran' &&
    (o.wave ?? 'step') === 'step' &&
    (o.source ?? s.source) === s.source &&
    (o.probe ?? s.probe) === s.probe &&
    (o.voltage ?? s.voltage) === s.voltage &&
    (o.durationMs ?? s.durationMs) === s.durationMs &&
    (o.temperature ?? 27) === 27
  )
}

export function validate(project) {
  assert(project && typeof project === 'object', 'project')
  if (project.mechanical) project = recompute(project)
  const { name, board: b, enclosure: e, simulation: s, components, traces } = project
  assert(str(name, 100), '名称')
  assert(b && num(b.width, 5, 1000) && num(b.depth, 5, 1000) && num(b.thickness, 0.1, 30), '板尺寸')
  assert(num(b.minWidth, 0.01, 20) && num(b.clearance, 0, 20) && num(b.edgeClearance, 0, 50), '布线规则')
  assert(
    e &&
      typeof e.enabled === 'boolean' &&
      num(e.width, 5, 2000) &&
      num(e.depth, 5, 2000) &&
      num(e.height, 1, 1000) &&
      num(e.wall, 0.1, 100) &&
      num(e.standoff, 0, 500) &&
      num(e.margin, 0, 500),
    '外壳',
  )
  assert(
    s &&
      str(s.source, 48, true) &&
      str(s.probe, 48, true) &&
      num(s.voltage, -1000, 1000) &&
      num(s.durationMs, 0.000001, 1e8),
    '仿真参数',
  )
  if (s.acceptance !== undefined) {
    assert(validAcceptance(s.acceptance), '末端电压验收范围必须填写上下限，下限不得大于上限')
  }
  assert(
    Array.isArray(components) &&
      components.length <= 5000 &&
      Array.isArray(traces) &&
      traces.length <= 30000,
    '最多 5000 个元件和 30000 条走线',
  )
  if (e.cutouts !== undefined) {
    assert(Array.isArray(e.cutouts) && e.cutouts.length <= 40, '最多支持 40 个外壳开孔')
    for (const hole of e.cutouts) {
      assert(
        hole &&
          sides.includes(hole.side) &&
          num(hole.offset, -2000, 2000) &&
          num(hole.z, -2000, 2000) &&
          num(hole.width, 0.05, 2000) &&
          num(hole.height, 0.05, 2000),
        '开孔位置与尺寸',
      )
    }
  }
  const ids = new Set()
  let complexity = 0
  for (const c of components) {
    assert(
      c &&
        kinds.has(c.kind) &&
        /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(c.ref) &&
        str(c.ref) &&
        !ids.has(c.ref) &&
        str(c.value, 80, true),
      '元件位号、类型或参数',
    )
    ids.add(c.ref)
    if (c.spice !== undefined) {
      assert(c.spice && modelTypes.includes(c.spice.type), c.ref + ' 仿真模型')
      const defaults = modelDefaults[modelOf(c)] || {}
      const values = c.spice.params ?? {}
      assert(
        typeof values === 'object' &&
          !Array.isArray(values) &&
          Object.entries(values).every(([key, v]) => Object.hasOwn(defaults, key) && Number.isFinite(v)),
        c.ref + ' 模型参数',
      )
    }
    assert(
      num(c.x) &&
        num(c.y) &&
        num(c.sx, -1e5, 1e5) &&
        num(c.sy, -1e5, 1e5) &&
        num(c.rotation) &&
        c.rotation % 90 === 0,
      c.ref + ' 坐标',
    )
    assert(num(c.w, 0.01, 1000) && num(c.d, 0.01, 1000) && num(c.h, 0, 1000), c.ref + ' 尺寸')
    assert(
      Array.isArray(c.pads) &&
        c.pads.length <= 150 &&
        (c.kind !== 'HOLE' || (c.pads.length === 0 && c.w === c.d && c.h === 0)),
      c.ref + ' 焊盘',
    )
    for (const p of c.pads)
      assert(
        p &&
          num(p.x) &&
          num(p.y) &&
          num(p.diameter, 0.01, 100) &&
          num(p.drill ?? 0, 0, p.diameter) &&
          (p.pinType == null || pinTypes.includes(p.pinType)) &&
          str(p.net, 48, true),
        c.ref + ' 焊盘',
      )
    if (c.kind === 'VIA')
      assert(
        c.pads.length === 1 && c.pads[0].x === 0 && c.pads[0].y === 0 && c.pads[0].drill > 0 && c.h === 0,
        '过孔应包含一个中心钻孔',
      )
    complexity += c.pads.length
  }
  for (const t of traces) {
    assert(
      t &&
        str(t.id, 80) &&
        !ids.has(t.id) &&
        str(t.net) &&
        typeof t.layer === 'string' &&
        num(t.width, 0.01, 100),
      '走线',
    )
    ids.add(t.id)
    assert(
      Array.isArray(t.points) &&
        t.points.length >= 2 &&
        t.points.every((a) => Array.isArray(a) && a.length === 2 && a.every((x) => num(x))),
      t.id + ' 路径',
    )
    complexity += t.points.length
  }
  assert(complexity <= 120000, '焊盘和走线节点总数超过 120000')
  validateStack(project)
  validateOutline(b)
  validateMechanical(project)
  return {
    name: name.trim(),
    board: b,
    enclosure: e,
    simulation: s,
    components,
    traces,
    ...(project.mechanical ? { mechanical: project.mechanical } : {}),
  }
}
