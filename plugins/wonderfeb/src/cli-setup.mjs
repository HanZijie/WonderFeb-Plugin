import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { modelTypes, pinTypes } from './engines/catalog.mjs'
import { modelDefaults, modelOf, modelPins } from './engines/models.mjs'
import { parseValue } from './analysis.mjs'
import { scopeInput } from './product-tools.mjs'
import { editProduct, projectView } from './product.mjs'

const doc = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)
const ref = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,29}$/)
const net = z
  .string()
  .min(1)
  .max(48)
  .refine((s) => s === s.trim(), '网络名不能有首尾空白')
const rev = z.number().int().positive()
const target = { id: z.string().uuid(), scope: scopeInput, task: doc.optional() }
const rules = { minWidth: [0.01, 20], clearance: [0, 20], edgeClearance: [0, 50] }
const sim = { voltage: [-1000, 1000], durationMs: [1e-6, 1e8] }
const bounded = ([min, max]) => z.number().min(min).max(max)
const nonempty = (fields) =>
  z
    .object(fields)
    .strict()
    .refine((o) => Object.keys(o).length > 0, '不能提交空设置')
const role = z
  .object({
    ref,
    pin: z.number().int().min(1).max(150),
    net: net.nullable().optional(),
    pinType: z.enum(pinTypes).nullable().optional(),
  })
  .strict()
  .refine((o) => o.net !== undefined || o.pinType !== undefined, '请指定 net 或 pinType')
const component = z
  .object({
    ref,
    value: z.string().trim().min(1).max(80).optional(),
    spice: z
      .object({
        type: z.enum(modelTypes),
        params: z.record(z.string().regex(/^[A-Z]+$/), z.number().nullable()).optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
  .refine((o) => o.value !== undefined || o.spice !== undefined, '请指定 value 或 spice')
const checkInputs = z.object({ ...target, revision: rev.optional() }).strict()
const configure = z
  .object({
    ...target,
    revision: rev,
    rules: nonempty(
      Object.fromEntries(Object.entries(rules).map(([k, r]) => [k, bounded(r).optional()])),
    ).optional(),
    pins: z.array(role).min(1).max(4000).optional(),
    components: z.array(component).min(1).max(300).optional(),
    simulation: nonempty({
      source: net.optional(),
      probe: net.optional(),
      voltage: bounded(sim.voltage).optional(),
      durationMs: bounded(sim.durationMs).optional(),
      acceptance: z.object({ minV: z.number(), maxV: z.number() }).strict().nullable().optional(),
    }).optional(),
    createTask: z
      .object({ id: doc, name: z.string().trim().min(1).max(100) })
      .strict()
      .optional(),
    note: z.string().max(180).optional(),
    commit: z.boolean().default(false),
  })
  .strict()

function context(a, db, write) {
  const product = db.readProduct(a.id, write ? null : a.revision)
  if (write && product.revision !== a.revision) throw Error('整机版本已变化，请重新读取设置')
  const task = product.simulations.find((s) => s.id === a.task)
  if (a.task && !task) throw Error('找不到指定仿真任务')
  if (
    task &&
    a.scope &&
    (a.scope.boardId !== task.boardId ||
      (a.scope.simulationId !== undefined && a.scope.simulationId !== task.id))
  )
    throw Error('任务与 scope 不一致')
  if (a.createTask && (task || a.scope?.simulationId)) throw Error('新建和更新任务应分开指定')
  const scope = task
    ? { boardId: task.boardId, simulationId: task.id, enclosureId: a.scope?.enclosureId ?? null }
    : a.scope
  const view = db.board(a.id, product.revision, scope)
  const boardId = view.scope.boardId
  const tasks = product.simulations.filter((s) => s.boardId === boardId)
  if (a.simulation && !a.createTask && !task && a.scope?.simulationId === undefined && tasks.length > 1)
    throw Error('有多个仿真任务，请指定 task 或 scope.simulationId')
  return { product, view, tasks }
}
const rlc = ['R', 'L', 'C']
const pinsFor = (type) =>
  ['off', 'open', 'auto'].includes(type) ? null : ['NPN', 'PNP', 'NMOS', 'PMOS'].includes(type) ? 3 : 2
function limits(k) {
  if (k === 'V' || k === 'A') return [-1e6, 1e6]
  if (k === 'R') return [1e-9, 1e6]
  return [k === 'VTO' ? -1e5 : 0, 1e12]
}
const units = {
  V: 'V',
  A: 'A',
  R: 'Ω',
  IS: 'A',
  N: '1',
  RS: 'Ω',
  CJO: 'F',
  TT: 's',
  BV: 'V',
  BF: '1',
  VAF: 'V',
  CJE: 'F',
  CJC: 'F',
  TF: 's',
  VTO: 'V',
  KP: 'A/V²',
  LAMBDA: '1/V',
}
function inputOptions() {
  return {
    rulesMm: rules,
    pinTypes,
    implicitPinType: 'passive',
    pinIndexBase: 1,
    valueSI: { R: 'Ω', L: 'H', C: 'F', range: [1e-18, 1e15], examples: ['4.7k', '1mH', '100nF'] },
    spice: Object.fromEntries(
      modelTypes.map((type) => [
        type,
        {
          pinCount: pinsFor(type),
          pinOrder: modelPins[type],
          params: Object.fromEntries(
            Object.entries(modelDefaults[type] ?? {}).map(([k, value]) => [
              k,
              { unit: units[k], range: limits(k), default: value },
            ]),
          ),
        },
      ]),
    ),
    simulation: {
      ...sim,
      reference: 'GND',
      acceptance: '阶跃末端电压 V，minV ≤ maxV，仅在 27 °C 且激励与测点匹配时判定',
    },
    runtime: {
      quick_simulation: ['source', 'probe', 'voltage', 'durationMs'],
      ngspice: {
        mode: ['tran', 'op', 'ac', 'dc'],
        wave: ['step', 'sine', 'pulse'],
        temperature: { unit: '°C', range: [-100, 200] },
        frequency: { unit: 'Hz', range: [1e-6, 1e11] },
        periodsMax: 150,
        duty: { unit: '%', range: [1, 99] },
        startHz: [1e-6, 1e12],
        endHz: [1e-6, 1e12],
        startV: [-1000, 1000],
        endV: [-1000, 1000],
        probesMax: 6,
      },
    },
  }
}
const netNames = (rows) => [...new Set(rows.flatMap((c) => c.pads.map((p) => p.net)).filter(Boolean))]
function current(p) {
  const models = p.components.map((c) => ({
    ref: c.ref,
    kind: c.kind,
    value: c.value,
    spice: c.spice ?? null,
    effectiveType: modelOf(c),
    locked: !!p.mechanical?.nodes?.[c.ref]?.locked,
  }))
  return {
    rules: Object.fromEntries(Object.keys(rules).map((k) => [k, p.board[k]])),
    pins: p.components.flatMap((c) =>
      c.pads.map((t, i) => ({ ref: c.ref, pin: i + 1, net: t.net || null, pinType: t.pinType ?? null })),
    ),
    components: models,
    simulation: p.scope.simulationId
      ? { ...p.simulation, acceptance: p.simulation.acceptance ?? null }
      : null,
  }
}
function inspect(a, { store }) {
  const { product, view: p, tasks } = context(a, store(), false)
  const board = product.boards.find((d) => d.id === p.scope.boardId)
  const wired = (c) => c.pads.every((pin) => pin.net)
  const quick = p.components.filter(
    (c) => rlc.includes(c.kind) && c.pads.length === 2 && wired(c) && parseValue(c),
  )
  const spice = p.components.filter((c) => pinsFor(modelOf(c)) === c.pads.length && wired(c))
  return {
    id: p.id,
    revision: p.revision,
    scope: p.scope,
    boardName: board.name,
    boardLocked: !!board.locked,
    tasks: tasks.map(({ id, name, revision, locked }) => ({ id, name, revision, locked: !!locked })),
    nets: netNames(p.components),
    quickNets: netNames(quick),
    spiceNets: netNames(spice),
    inputs: current(p),
    options: inputOptions(),
  }
}
function setModel(c, model) {
  if (model === null) {
    delete c.spice
    return
  }
  const previous = modelOf(c),
    type = modelOf({ ...c, spice: model })
  const params = previous === type ? { ...c.spice?.params } : {}
  for (const [k, v] of Object.entries(model.params ?? {})) {
    if (!Object.hasOwn(modelDefaults[type] ?? {}, k))
      throw Error(c.ref + ' 的 ' + type + ' 不支持参数 ' + k)
    if (v === null) delete params[k]
    else {
      const [min, max] = limits(k)
      if (v < min || v > max) throw Error(c.ref + ' 参数 ' + k + ' 超出范围')
      params[k] = v
    }
  }
  if (pinsFor(type) && c.pads.length !== pinsFor(type))
    throw Error(c.ref + ' 的 ' + type + ' 需要 ' + pinsFor(type) + ' 个引脚')
  c.spice = { type: model.type, params }
}
function setup(a, { store }) {
  const db = store()
  const { product, view: p } = context(a, db, true)
  const ops = [],
    warnings = []
  const { boardId, simulationId } = p.scope
  const components = structuredClone(p.components)
  const refs = new Map(components.map((c) => [c.ref, c]))
  const seen = new Set()
  function lookup(ref, key) {
    if (!refs.has(ref)) throw Error('找不到元件 ' + ref)
    if (seen.has(key)) throw Error('同一批不能重复修改 ' + key)
    seen.add(key)
    return refs.get(ref)
  }
  for (const row of a.components ?? []) {
    const c = lookup(row.ref, row.ref)
    if (row.value !== undefined) c.value = row.value
    if (row.spice !== undefined) setModel(c, row.spice)
    for (const kind of new Set([c.kind, modelOf(c)]))
      if (rlc.includes(kind) && !parseValue({ kind, value: c.value }))
        throw Error(c.ref + ' 需要有效的正值，如 4.7k、100nF 或 1mH')
  }
  for (const row of a.pins ?? []) {
    const k = row.ref + '.' + row.pin
    const pin = lookup(row.ref, k).pads[row.pin - 1]
    if (!pin) throw Error('找不到引脚 ' + k)
    if (row.net !== undefined) {
      if (pin.net !== (row.net ?? '') && p.traces.some((t) => t.net === pin.net || t.net === row.net))
        warnings.push(k + ' 网络变化，已有铜迹未自动改名或重布，请复查连通性')
      pin.net = row.net ?? ''
    }
    if (row.pinType === null) delete pin.pinType
    else if (row.pinType !== undefined) pin.pinType = row.pinType
  }
  const patch = {}
  if (!isDeepStrictEqual(components, p.components)) patch.components = components
  if (a.rules && Object.keys(a.rules).some((k) => p.board[k] !== a.rules[k])) patch.board = a.rules
  if (Object.keys(patch).length) ops.push({ op: 'update', id: boardId, patch })
  const config = a.simulation ?? {}
  if (a.simulation || a.createTask) {
    const nets = netNames(components)
    for (const k of ['source', 'probe']) {
      if (config[k] !== undefined && !nets.includes(config[k])) throw Error('所选网络不存在 ' + config[k])
    }
    if (config.source === 'GND') throw Error('激励网络不能是 GND')
    const { acceptance, ...settings } = config
    if (a.createTask) {
      if (['source', 'probe', 'voltage', 'durationMs'].some((k) => settings[k] === undefined))
        throw Error('新建任务需要 source、probe、voltage 和 durationMs')
      ops.push({
        op: 'create',
        kind: 'simulation',
        ...a.createTask,
        boardId,
        simulation: { ...settings, ...(acceptance ? { acceptance } : {}) },
      })
    } else {
      if (!simulationId) throw Error('没有选中仿真任务，请选择 task 或显式指定 createTask')
      const changed = Object.keys(settings).some((k) => p.simulation[k] !== settings[k])
      if (changed) {
        ops.push({
          op: 'update',
          id: simulationId,
          patch: { simulation: { ...settings, acceptance: null } },
        })
        if (p.simulation.acceptance && acceptance === undefined)
          warnings.push('测量条件变化，已清除原验收范围，请依据设计目标重设')
      }
      // Product updates invalidate a probe/source-dependent range. Apply a
      // user-supplied replacement after that invalidation in the same revision.
      if (
        acceptance !== undefined &&
        (!isDeepStrictEqual(acceptance, p.simulation.acceptance ?? null) || (changed && acceptance))
      ) {
        ops.push({ op: 'update', id: simulationId, patch: { simulation: { acceptance } } })
      }
    }
  }
  if (!ops.length) throw Error('没有要修改的检查参数')
  const candidate = editProduct(product, ops)
  const scope = { ...p.scope, simulationId: a.createTask?.id ?? simulationId }
  const view = projectView(candidate, scope)
  const saved = a.commit
    ? db.editProduct(a.id, a.revision, ops, 'CLI', a.note ?? '配置电气检查和仿真输入')
    : null
  return {
    id: a.id,
    revision: saved?.revision ?? a.revision,
    saved: !!saved,
    scope,
    warnings,
    inputs: current(view),
    operations: ops,
  }
}

export const commands = {
  check_inputs: {
    summary: '读取板规、引脚网络、电气类型、元件模型、仿真条件及参数范围',
    schema: checkInputs,
    run: inspect,
  },
  configure_checks: {
    summary: '批量设置板规、引脚网络与类型、元件模型、仿真参数和验收范围，默认只预览',
    schema: configure,
    run: setup,
  },
}
