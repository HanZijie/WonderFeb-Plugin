import { join } from 'node:path'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { parseValue } from '../analysis.mjs'
import { matchesStepSettings, validAcceptance } from '../validate.mjs'
import { modelOf, modelDefaults } from './models.mjs'
import { execute, probeFailure } from './runtime.mjs'
import { commandLocation } from './locations.mjs'

const binary = () => commandLocation('ngspice').file

export async function probe() {
  try {
    const { stdout, stderr } = await execute(binary(), ['-n', '-v'], { timeout: 4000 })
    const version = (stdout + stderr).match(/ngspice[- ]([\d.]+)/i)?.[1]
    if (!version) throw Error('没有返回 ngspice 版本')
    return { available: true, version, detail: '原生 SPICE 求解器' }
  } catch (error) {
    return probeFailure(error, '找不到可用的 ngspice，请配置 WONDERFEB_NGSPICE。')
  }
}
const assert = (x, t) => {
  if (!x) throw Error(t)
}
const number = (value, min, max, name) => {
  assert(
    Number.isFinite(value) && value >= min && value <= max,
    name + ' 应在 ' + min + ' 到 ' + max + ' 之间',
  )
  return value
}
const sigfig = (x) => Number(x.toPrecision(7))
export function makeDeck(p, o = {}) {
  const s = p.simulation
  const { mode = 'tran', source = s.source, probe = s.probe, wave = 'step' } = o
  assert(['tran', 'ac', 'dc', 'op'].includes(mode), '不支持的分析类型')
  assert(['step', 'pulse', 'sine'].includes(wave), '未知波形')
  const voltage = number(o.voltage ?? s.voltage, -1000, 1000, '激励电压')
  const temperature = number(o.temperature ?? 27, -100, 200, '温度')
  const probes = [...new Set([probe, ...(o.probes ?? [])])]
  assert(probes.length <= 6, '最多同时观察 6 个节点')
  const lines = ['WonderFeb analogue study', '.options numdgt=12', '.temp ' + temperature]
  const aliases = new Map([['GND', '0']]),
    warnings = [],
    ignored = [],
    defaults = [],
    nodes = new Set()
  const node = (name) => {
    if (!aliases.has(name)) aliases.set(name, 'n' + aliases.size)
    return aliases.get(name)
  }
  const parts = []
  for (const c of p.components) {
    const type = modelOf(c)
    if (type === 'off' || type === 'open') {
      if (!['HOLE', 'HEADER', 'VIA', 'USB'].includes(c.kind)) ignored.push(c.ref)
      continue
    }
    const n = ['NPN', 'PNP', 'NMOS', 'PMOS'].includes(type) ? 3 : 2
    assert(
      c.pads.length === n && c.pads.every((x) => x.net),
      c.ref + ' 的 ' + type + ' 模型需要 ' + n + ' 个已连接的引脚',
    )
    const index = parts.length + 1
    const pins = c.pads.map((x) => {
      nodes.add(x.net)
      return node(x.net)
    })
    const connected = pins.join(' ')
    const params = { ...modelDefaults[type], ...c.spice?.params }
    const model = 'mdl' + index
    let line
    if (['R', 'L', 'C'].includes(type)) {
      const value = parseValue({ kind: type, value: c.value })
      assert(value, c.ref + ' 参数无法识别，请填写如 10k、100nF 或 1mH')
      line = type + index + ' ' + connected + ' ' + value
    } else if (['VDC', 'IDC', 'closed'].includes(type)) {
      const k = type === 'VDC' ? 'V' : type === 'IDC' ? 'A' : 'R'
      const value = number(params[k], k === 'R' ? 1e-9 : -1e6, 1e6, c.ref + ' ' + k)
      line = (k === 'A' ? 'I' : k) + index + ' ' + connected + ' ' + value
    } else {
      assert(['D', 'LED', 'NPN', 'PNP', 'NMOS', 'PMOS'].includes(type), '未知模型')
      const mos = type.endsWith('MOS')
      const device = mos ? 'M' : n === 3 ? 'Q' : 'D'
      const fields = Object.keys(modelDefaults[type]).map(
        (key) => key + '=' + number(params[key], key === 'VTO' ? -1e5 : 0, 1e12, c.ref + ' ' + key),
      )
      lines.push('.model ' + model + ' ' + (type === 'LED' ? 'D' : type) + ' (' + fields.join(' ') + ')')
      line =
        device +
        index +
        ' ' +
        connected +
        (mos ? ' ' + pins[2] : '') +
        ' ' +
        model +
        (mos ? ' L=1u W=1u' : '')
      if (
        !c.spice?.params ||
        Object.keys(c.spice.params).length < Object.keys(modelDefaults[type]).length
      )
        defaults.push(c.ref)
    }
    lines.push(line)
    parts.push({ ref: c.ref, element: line.split(' ')[0], model: type })
  }
  assert(nodes.has('GND'), '仿真电路需包含 GND')
  assert(nodes.has(source) && source !== 'GND', '请选择已连接模型的激励网络')
  for (const key of probes) assert(nodes.has(key) && key !== 'GND', '观测节点未连接到有效模型 · ' + key)
  if (ignored.length) warnings.push('未建模或开路的元件不加载电路 · ' + ignored.join('、'))
  if (defaults.length)
    warnings.push('这些元件使用通用模型参数，实际行为需按器件手册校准 · ' + defaults.join('、'))
  const drive = 'Vinput ' + node(source) + ' 0 DC ' + voltage + ' AC 1'
  let analysis,
    axis,
    unit,
    driveLine = drive
  if (mode === 'tran') {
    const stop = number(o.durationMs ?? s.durationMs, 1e-6, 1e8, '时长') / 1000
    const period = wave === 'step' ? 2 * stop : 1 / number(o.frequency ?? 1000, 1e-6, 1e11, '频率')
    assert(stop / period <= 150, '请缩短时长，一次最多仿真 150 个周期')
    const step = Math.min(stop / 800, period / 60)
    const rise = step / 10
    // An old pulse setting must not turn a subsequent step into a falling pulse.
    const duty = wave === 'pulse' ? number(o.duty ?? 50, 1, 99, '占空比') / 100 : 0.5
    driveLine +=
      wave === 'sine'
        ? ' SIN(0 ' + voltage + ' ' + 1 / period + ')'
        : ' PULSE(0 ' + voltage + ' 0 ' + rise + ' ' + rise + ' ' + period * duty + ' ' + period + ')'
    analysis = 'tran ' + step + ' ' + stop + ' 0 ' + step + ' uic'
    axis = '时间'
    unit = 'ms'
  } else if (mode === 'ac') {
    const start = number(o.startHz ?? 1, 1e-6, 1e12, '起始频率'),
      end = number(o.endHz ?? 1e6, 1e-6, 1e12, '截止频率')
    assert(end > start, '截止频率应高于起始频率')
    analysis = 'ac dec 80 ' + start + ' ' + end
    axis = '频率'
    unit = 'Hz'
  } else if (mode === 'dc') {
    const start = number(o.startV ?? 0, -1000, 1000, '起始电压'),
      end = number(o.endV ?? voltage, -1000, 1000, '终止电压')
    assert(end !== start, '扫描区间不可为零')
    analysis = 'dc Vinput ' + start + ' ' + end + ' ' + (end - start) / 400
    axis = '输入'
    unit = 'V'
  } else {
    analysis = 'op'
    axis = '工作点'
    unit = ''
  }
  lines.push(driveLine, '.control', 'set wr_singlescale', 'set numdgt=12', analysis)
  const columns = []
  for (const key of probes) {
    const v = 'v(' + node(key) + ')'
    if (mode === 'ac') {
      columns.push({ name: key, unit: 'dB', formula: 'db(' + v + ')' })
      columns.push({ name: key, unit: '°', formula: '180/pi*ph(' + v + ')' })
    } else columns.push({ name: key, unit: 'V', formula: v })
  }
  if (mode !== 'ac') columns.push({ name: '输入电流', unit: 'mA', formula: '-1000*i(vinput)' })
  columns.forEach((col, i) => lines.push('let wf' + i + ' = ' + col.formula))
  lines.push(
    'wrdata results.dat ' + columns.map((_, i) => 'wf' + i).join(' '),
    'quit',
    '.endc',
    '.end',
    '',
  )
  return {
    text: lines.join('\n'),
    columns,
    parts,
    aliases: Object.fromEntries(aliases),
    axis,
    unit,
    warnings,
    mode,
  }
}
export function assessAcceptance(simulation, options, chart) {
  const range = simulation.acceptance
  if (!validAcceptance(range)) {
    return { status: 'unrated', message: '未设置有效的末端电压范围，仅显示仿真结果。' }
  }
  const { minV, maxV } = range
  const unrated = (message) => ({ status: 'unrated', message, minV, maxV })
  if (!matchesStepSettings(simulation, options) || chart?.mode !== 'tran') {
    return unrated('本次条件与项目的 27 °C 阶跃仿真不一致，未判定末端电压。')
  }
  const primary = chart.series?.[0]
  const actualV = primary?.values?.at(-1)
  const end = chart.x?.at(-1)
  // wrdata emits rounded time coordinates. Only allow serialization error,
  // never substitute a prior sample from a truncated transient.
  if (
    chart.unit !== 'ms' ||
    primary?.unit !== 'V' ||
    primary.name !== simulation.probe ||
    primary.values?.length !== chart.x?.length ||
    !Number.isFinite(actualV) ||
    !Number.isFinite(end) ||
    Math.abs(end - simulation.durationMs) > simulation.durationMs * 1e-10
  )
    return unrated('缺少指定时刻的测点电压，无法判定。')
  const passed = actualV >= minV && actualV <= maxV
  const rounded = sigfig(actualV)
  const displayV = (rounded >= minV && rounded <= maxV) === passed ? rounded : actualV
  return {
    status: passed ? 'passed' : 'failed',
    message: `${simulation.probe} 在 ${simulation.durationMs} ms 时为 ${displayV} V，${passed ? '符合' : '超出'} ${minV} 至 ${maxV} V 的验收范围。`,
    actualV,
    minV,
    maxV,
  }
}

export async function run(engine, p, options, ctx) {
  const deck = makeDeck(p, options)
  await writeFile(join(ctx.dir, 'study.cir'), deck.text)
  const { stdout, stderr } = await ctx.exec(binary(), ['-n', '-b', 'study.cir'], {
    timeout: 45000,
    env: { HOME: ctx.dir, LC_ALL: 'C', SPICE_ASCIIRAWFILE: '1' },
  })
  const log = stdout + '\n' + stderr
  const warnings = deck.warnings
  const problems = log
    .split(/\r?\n/)
    .filter((x) => /error|failed|singular|aborted|timestep too small|warning/i.test(x))
  if (problems.some((x) => /error|aborted|singular|timestep too small/i.test(x)))
    throw Error('ngspice 无法可靠求解，检查电源冲突或悬空节点。' + problems.slice(0, 3).join(' '))
  warnings.push(...problems.slice(0, 5))
  const path = join(ctx.dir, 'results.dat')
  const info = await stat(path).catch(() => null)
  assert(info?.size && info.size < 12000000, 'ngspice 没有生成可用的结果。' + log.slice(-360))
  const rows = (await readFile(path, 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).map(Number))
  assert(
    rows.length &&
      rows.every((row) => row.length === deck.columns.length + 1 && row.every(Number.isFinite)),
    '求解结果包含非有限值，检查输入网络和频段',
  )
  const { mode, axis, unit, parts, aliases } = deck
  const name = { op: '直流工作点', tran: '瞬态分析', ac: '交流分析', dc: '直流扫描' }[mode]
  const series = deck.columns.map(({ name, unit }, i) => ({
    name,
    unit,
    values: rows.map((r) => r[i + 1]),
  }))
  const x = rows.map((r) => (mode === 'tran' ? r[0] * 1000 : r[0]))
  const metrics = { 模型数: parts.length, 采样点: rows.length }
  if (mode === 'op')
    for (const col of series) metrics[col.name + ' · ' + col.unit] = sigfig(col.values[0])
  else {
    const v = series[0]
    metrics[v.name + ' 最小值'] = sigfig(v.values.reduce((a, b) => Math.min(a, b))) + ' ' + v.unit
    metrics[v.name + ' 最大值'] = sigfig(v.values.reduce((a, b) => Math.max(a, b))) + ' ' + v.unit
    if (mode === 'ac') {
      const cross = v.values.findIndex((y) => y < v.values[0] - 3.01029996)
      if (cross > 0) {
        const a = v.values[cross - 1],
          b = v.values[cross]
        const f = x[cross - 1] * (x[cross] / x[cross - 1]) ** ((a - v.values[0] + 3.01029996) / (a - b))
        metrics['相对起点 −3 dB'] = sigfig(f) + ' Hz'
      }
    } else metrics['末端电压'] = sigfig(v.values.at(-1)) + ' V'
  }
  const chart = { mode, x, axis, unit, series }
  return {
    summary: name + '完成 · ' + series[0].name,
    metrics,
    warnings,
    chart,
    acceptance: assessAcceptance(p.simulation, options, chart),
    netlist: deck.text,
    parts,
    aliases,
  }
}
