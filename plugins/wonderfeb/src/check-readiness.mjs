import { netlist, parseValue } from './analysis.mjs'
import { modelOf } from './engines/models.mjs'
import { makeDeck } from './engines/spice.mjs'
import { design as routeDesign } from './engines/routing.mjs'
import { validate, validAcceptance, matchesStepSettings } from './validate.mjs'
import { engineIds } from './engines/catalog.mjs'
import { newComponent, library } from './projects.mjs'
import { preview } from './edit.mjs'

export const targets = ['quick', 'quick_simulation', ...engineIds]
export function resolvedBoard(a, store) {
  const product = store.readProduct(a.id, a.revision)
  const sim = product.simulations.find((s) => s.id === a.task)
  if (a.task && !sim) throw Error('没有这个仿真任务 ' + a.task)
  if (
    sim &&
    a.scope &&
    (sim.boardId !== a.scope.boardId ||
      (a.scope.simulationId !== undefined && sim.id !== a.scope.simulationId))
  )
    throw Error('task 与 scope 指向不同的板卡或仿真任务')
  const scope = sim
    ? { boardId: sim.boardId, simulationId: sim.id, enclosureId: a.scope?.enclosureId ?? null }
    : a.scope
  return store.board(a.id, product.revision, scope)
}
const rlc = (c) => ['R', 'L', 'C'].includes(c.kind)
const physical = (c) => !['VIA', 'HOLE'].includes(c.kind) && c.pads.length
const fields = {
  quick: [],
  quick_simulation: ['source', 'probe', 'voltage', 'durationMs'],
  ngspice: [
    'source',
    'probe',
    'voltage',
    'durationMs',
    'probes',
    'mode',
    'wave',
    'frequency',
    'temperature',
    'duty',
    'startHz',
    'endHz',
    'startV',
    'endV',
  ],
  'kicad-erc': [],
  'kicad-drc': [],
  'kicad-tools': [],
  freerouting: ['passes', 'width', 'viaDiameter', 'viaDrill', 'netWidths', 'reroute'],
  tscircuit: ['add'],
  cadquery: ['clearance'],
  freecad: ['clearance'],
  stepup: ['clearance'],
  solidcraft: ['operations', 'clearance', 'chord', 'verify', 'motion'],
}
function simulationInputs(p, o, spice, block, warn) {
  const included = p.components.filter((c) => (spice ? !['off', 'open'].includes(modelOf(c)) : rlc(c)))
  const ignored = p.components.filter(
    (c) => !included.includes(c) && !['VIA', 'HEADER', 'USB', 'HOLE'].includes(c.kind),
  )
  if (!included.length)
    block('NO_MODEL', spice ? '没有参与网表计算的模型' : '没有可求解的 R、L、C 元件', 'components')
  if (ignored.length)
    warn(
      'OPEN_MODEL',
      '以下元件不参与本次求解，按开路处理',
      'components',
      ignored.map((c) => c.ref),
    )
  const nodes = new Set()
  for (const c of included) {
    const type = spice ? modelOf(c) : c.kind
    const count = ['NPN', 'PNP', 'NMOS', 'PMOS'].includes(type) ? 3 : 2
    if (c.pads.length !== count)
      block('PIN_COUNT', type + ' 模型要求 ' + count + ' 个引脚', 'components', [c.ref])
    const open = []
    c.pads.forEach((p, i) => (p.net ? nodes.add(p.net) : open.push(c.ref + '.' + (i + 1))))
    if (open.length) block('UNASSIGNED', '模型的引脚尚未分配网络', 'pins', open)
    if (['R', 'L', 'C'].includes(type)) {
      if (!parseValue({ kind: type, value: c.value }))
        block('VALUE', '需要有效的正数元件值', 'components', [c.ref])
      if (c.pads[0]?.net && c.pads[0].net === c.pads[1]?.net)
        block('BYPASS', '无源器件两端连接到同一网络', 'pins', [c.ref])
    }
  }
  const settings = { ...p.simulation, ...o }
  if (!p.scope.simulationId) {
    const fields = [
      'source',
      'probe',
      'voltage',
      ...(!spice || !o.mode || o.mode === 'tran' ? ['durationMs'] : []),
    ]
    const missing = fields.filter((k) => o[k] === undefined)
    if (missing.length)
      block('NO_TASK', '未指定已保存的任务。新建任务或补齐本轮参数 ' + missing.join('、'), 'createTask')
  }
  if (!nodes.has('GND')) block('GND', '有效模型中没有名为 GND 的参考地，请核实接线', 'pins')
  if (!nodes.has(settings.source) || settings.source === 'GND')
    block('SOURCE', '需要连接有效模型的非地激励网络', 'simulation.source')
  for (const name of new Set([settings.probe, ...(spice && Array.isArray(o.probes) ? o.probes : [])]))
    if (!nodes.has(name) || (spice && name === 'GND'))
      block('PROBE', '观测点没有接入有效模型 · ' + name, 'simulation.probe')
  if (settings.probe === settings.source)
    warn('SAME_NODE', '测点与激励相同，结果只反映源电压', 'simulation.probe')
  if (!Number.isFinite(settings.voltage) || settings.voltage < -1000 || settings.voltage > 1000)
    block('VOLTAGE', '电压须为 -1000 至 1000 V', 'simulation.voltage')
  if (!Number.isFinite(settings.durationMs) || settings.durationMs < 1e-6 || settings.durationMs > 1e8)
    block('DURATION', '仿真时长须为 0.000001 至 100000000 ms', 'simulation.durationMs')
  const unknowns =
    [...nodes].filter((n) => n !== 'GND' && n !== settings.source).length +
    included.filter((c) => c.kind === 'L').length
  if (!spice && unknowns > 128)
    block('LINEAR_SIZE', '节点电压与电感电流之和超过 128，请拆分网络或改用 ngspice', 'design')
  if (spice) {
    if (!validAcceptance(p.simulation.acceptance))
      warn('NO_ACCEPTANCE', '可计算，未提供末端电压验收上下限', 'simulation.acceptance')
    else if (!matchesStepSettings(p.simulation, o))
      warn('OUTSIDE_ACCEPTANCE', '本次工况不适用已保存的 27 °C 阶跃验收范围', 'options')
  }
  return {
    settings,
    modelled: included.map((c) => c.ref),
    excluded: ignored.map((c) => c.ref),
    eligibleNets: [...nodes],
    sourceChoices: [...nodes].filter((n) => n !== 'GND'),
  }
}
export function assess(p, target, options = {}, config = {}) {
  const blockers = [],
    warnings = []
  const add =
    (items) =>
    (code, message, field, refs = []) =>
      items.push({
        code,
        message,
        field,
        refs,
        method:
          field === 'engine'
            ? 'engine_status'
            : field?.startsWith('options')
              ? 'run_check'
              : field === 'design'
                ? 'edit_electronics'
                : field === 'enclosure'
                  ? 'edit_product'
                  : 'configure_checks',
      })
  const block = add(blockers),
    warn = add(warnings)
  const unsupported = Object.keys(options).filter((k) => !fields[target]?.includes(k))
  if (unsupported.length) block('UNKNOWN_OPTION', '不支持的参数 ' + unsupported.join('、'), 'options')
  const devices = p.components.filter(physical)
  const inputs = { boardId: p.scope.boardId, components: devices.length }
  if (['quick', 'kicad-erc', 'kicad-drc', 'kicad-tools'].includes(target)) {
    if (!devices.length) block('EMPTY', '请先放置带焊盘的电气元件', 'design')
    const pads = devices.flatMap((c) => c.pads.map((t, i) => ({ id: c.ref + '.' + (i + 1), ...t })))
    const missing = pads.filter((t) => !t.net).map((t) => t.id)
    const unspecified = pads.filter((t) => !t.pinType || t.pinType === 'unspecified').map((t) => t.id)
    inputs.pads = pads.length
    inputs.rules = {
      minWidth: p.board.minWidth,
      clearance: p.board.clearance,
      edgeClearance: p.board.edgeClearance,
    }
    if (target !== 'kicad-drc' && missing.length)
      warn('UNASSIGNED', '存在未分配网络的引脚。请核对是否有意悬空', 'pins', missing)
    if (target === 'kicad-erc') {
      inputs.typedPins = pads.length - unspecified.length
      if (unspecified.length)
        (config.strictPins ? block : warn)(
          'PIN_TYPE',
          '引脚类型缺失或未指定。KiCad 对缺失值采用无源类型，无法完整判断驱动冲突',
          'pins',
          unspecified,
        )
    }
    if (target === 'kicad-tools' && !pads.some((t) => t.net)) block('NO_NET', '没有可核对的网络', 'pins')
  }
  if (['quick_simulation', 'ngspice'].includes(target)) {
    const spice = target === 'ngspice'
    Object.assign(inputs, simulationInputs(p, options, spice, block, warn))
    if (!blockers.length)
      try {
        if (spice) {
          const deck = makeDeck(p, options)
          for (const note of deck.warnings)
            if (!note.startsWith('未建模')) warn('MODEL_ASSUMPTION', note, 'components')
        } else {
          const candidate = { ...p, simulation: inputs.settings }
          validate(candidate)
          netlist(candidate)
        }
      } catch (e) {
        block('INVALID_CIRCUIT', e.message, 'options')
      }
  }
  if (target === 'freerouting')
    try {
      routeDesign(p, options)
    } catch (e) {
      block('ROUTING_INPUT', e.message, 'options')
    }
  if (target === 'tscircuit')
    try {
      const extra = options.add ?? []
      if (!Array.isArray(extra) || extra.length > 80) throw Error('最多增量添加 80 个元件')
      const copy = structuredClone(p)
      for (const d of extra) {
        if (!Number.isInteger(d.index) || !library[d.index] || !Array.isArray(d.nets))
          throw Error('需提供库索引和逐引脚网络')
        const c = newComponent(copy, d.index, d.x, d.y, d.nets)
        if (!physical(c) || c.pads.length !== d.nets.length) throw Error('元件类型或引脚网络数量不正确')
        for (const k of ['ref', 'value', 'rotation', 'sx', 'sy']) if (d[k] != null) c[k] = d[k]
        copy.components.push(c)
      }
      validate(copy)
      const parts = copy.components.filter(physical)
      if (!parts.length) block('EMPTY', '需要元件或增量设计', 'design')
      if (parts.length > 120 || parts.reduce((n, c) => n + c.pads.length, 0) > 700)
        block('LIMIT', '超过单次 120 个元件或 700 个引脚', 'design')
      for (const c of parts)
        if (rlc(c) && !parseValue(c)) block('VALUE', '需要有效的正数元件值', 'components', [c.ref])
    } catch (e) {
      block('TSCIRCUIT_INPUT', e.message, 'options.add')
    }
  if (['solidcraft', 'freecad', 'cadquery', 'stepup'].includes(target)) {
    let view = p
    if (options.operations !== undefined)
      try {
        view = preview(p, options.operations)
      } catch (e) {
        block('INVALID_FEATURE', e.message, 'options.operations')
      }
    if (
      options.clearance !== undefined &&
      (!Number.isFinite(options.clearance) || options.clearance < 0 || options.clearance > 100)
    )
      block('CLEARANCE', '检查间隙须为 0 到 100 mm', 'options.clearance')
    if (!view.enclosure.enabled) warn('NO_SHELL', '未启用外壳，本次无法核对与外壳的间隙', 'enclosure')
    if (target !== 'solidcraft' && view.mechanical?.parts?.length)
      warn('PART_COVERAGE', '板壳计算不覆盖所有自定义机械特征，请另行复核', 'enclosure')
  }
  if (p.board.zones?.length && config.status && ['kicad-drc', 'kicad-tools'].includes(target)) {
    const drc = config.status.find((s) => s.id === 'kicad-drc')
    if (!drc?.available || drc.refill === false || (target === 'kicad-tools' && drc.saveBoard === false))
      block(
        'ZONE_REFILL',
        '铜区检查需要支持 --refill-zones 的 KiCad CLI，连通分析还需要 --save-board',
        'engine',
      )
  }
  const engine = engineIds.includes(target)
  const identity = config.status?.find((s) => s.id === target)
  if (engine && config.status && !identity?.available)
    block('ENGINE_UNAVAILABLE', identity?.detail || '本机引擎未就绪', 'engine')
  return {
    target,
    state: blockers.length ? 'blocked' : warnings.length ? 'limited' : 'ready',
    canRun: !blockers.length,
    engine: !engine
      ? 'builtin'
      : identity?.available
        ? identity.version
        : identity
          ? 'unavailable'
          : 'not_probed',
    inputs,
    blockers,
    warnings,
  }
}

export async function readiness(
  p,
  selected,
  options,
  ctx,
  { probeEngines = true, strictPins = false } = {},
) {
  let status
  if (probeEngines && selected.some((k) => engineIds.includes(k)))
    status = await ctx.call('engine_status')
  const checks = selected.map((target) => assess(p, target, options, { strictPins, status }))
  const canRun = checks.every((c) => c.canRun)
  return {
    id: p.id,
    revision: p.revision,
    scope: p.scope,
    checkedAt: new Date().toISOString(),
    checks,
    canRun,
    state: !canRun ? 'blocked' : checks.some((c) => c.warnings.length) ? 'limited' : 'ready',
    settings: { command: 'check_inputs', args: { id: p.id, revision: p.revision, scope: p.scope } },
    configure: {
      command: 'configure_checks',
      args: { id: p.id, revision: p.revision, scope: p.scope, commit: false },
    },
  }
}
