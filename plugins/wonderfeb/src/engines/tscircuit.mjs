import { join } from 'node:path'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { engineHome, enginesDir, execute, probeFailure } from './runtime.mjs'
import { newComponent } from '../projects.mjs'
import { parseValue, check } from '../analysis.mjs'
import { validate } from '../validate.mjs'
const runner = () => [
  '--max-old-space-size=600',
  join(enginesDir, 'tscircuit-worker.mjs'),
  join(engineHome, 'tscircuit'),
]
export async function probe() {
  try {
    const { stdout } = await execute(process.execPath, [...runner(), 'probe'], { timeout: 12000 })
    const version = stdout.match(/CORE=([\d.]+)/)?.[1]
    if (!version) throw Error('无法加载编译器')
    return { available: true, version }
  } catch (error) {
    return probeFailure(
      error,
      'tscircuit 未就绪，八项联合复核无法全部通过。请在 WONDERFEB_ENGINES 下配置 tscircuit/node_modules，或单独运行其他检查。',
    )
  }
}
function append(project, definitions) {
  if (!Array.isArray(definitions) || definitions.length > 80) throw Error('一次最多添加 80 个元件')
  const p = structuredClone(project)
  for (const d of definitions) {
    if (!Number.isInteger(d.index) || !Array.isArray(d.nets))
      throw Error('每个元件需要库索引 index 和引脚网络数组 nets')
    const c = newComponent(p, d.index, d.x, d.y, d.nets)
    if (['VIA', 'HOLE'].includes(c.kind) || c.pads.length !== d.nets.length)
      throw Error('请使用电气元件，逐引脚指定网络')
    for (const key of ['ref', 'value', 'rotation', 'sx', 'sy']) if (d[key] != null) c[key] = d[key]
    p.components.push(c)
  }
  validate(p)
  return p
}
export async function run(engine, project, { add = [] }, ctx) {
  const p = append(project, add)
  const cleanRef = (x) => /^[A-Za-z][A-Za-z0-9_]*$/.test(x)
  const names = new Set([
    ...p.components.map((c) => c.ref),
    ...p.components.flatMap((c) => c.pads.map((o) => o.net)),
  ])
  const mapping = new Map()
  const key = (x) => {
    if (!x || cleanRef(x)) return x
    if (!mapping.has(x)) {
      let n = mapping.size + 1
      while (names.has('WF_' + n)) n++
      mapping.set(x, 'WF_' + n)
      names.add('WF_' + n)
    }
    return mapping.get(x)
  }
  const tags = {
    R: ['resistor', 'resistance'],
    C: ['capacitor', 'capacitance'],
    L: ['inductor', 'inductance'],
  }
  const parts = p.components
    .filter((c) => !['HOLE', 'VIA'].includes(c.kind) && c.pads.length)
    .map((c) => {
      const [tag, property] = tags[c.kind] || ['chip']
      const value = property && parseValue(c)
      if (property && !value) throw Error(c.ref + ' 缺少有效参数')
      return {
        name: key(c.ref),
        ref: c.ref,
        sx: c.sx,
        sy: c.sy,
        tag,
        props: property ? { [property]: value } : {},
        nets: c.pads.map((o) => key(o.net)),
      }
    })
  if (!parts.length) throw Error('请先放置元件或填写增量设计')
  if (parts.length > 120 || parts.reduce((n, c) => n + c.nets.length, 0) > 700)
    throw Error('单次编译限 120 个元件与 700 个引脚，请拆分模块')
  await writeFile(
    join(ctx.dir, 'input.json'),
    JSON.stringify({ parts, width: p.board.width, depth: p.board.depth }),
  )
  await ctx.exec(process.execPath, runner(), { timeout: 70000 })
  const path = join(ctx.dir, 'result.json')
  if ((await stat(path)).size > 20000000) throw Error('生成的电路过大')
  const { circuitJson, svg } = JSON.parse(await readFile(path, 'utf8'))
  const rows = (t) => circuitJson.filter((r) => r.type === t)
  const comps = rows('source_component'),
    nets = rows('source_net'),
    pins = rows('source_port'),
    links = rows('source_trace')
  const issues = [],
    warnings = []
  const pinMap = new Map()
  for (const link of links)
    for (const pin of link.connected_source_port_ids || [])
      pinMap.set(pin, link.connected_source_net_ids?.[0])
  let ok = 0
  for (const c of parts) {
    const id = comps.find((r) => r.name === c.name)?.source_component_id
    for (const [i, n] of c.nets.entries()) {
      const pin = pins.find((r) => r.source_component_id === id && r.pin_number === i + 1)
      const attached = nets.find((r) => r.source_net_id === pinMap.get(pin?.source_port_id))?.name || ''
      if (!pin || attached !== n)
        issues.push({
          code: 'PIN_MAP',
          severity: 'error',
          message: c.ref + '.' + (i + 1) + ' 引脚网络与编译结果不符',
          refs: [c.ref],
        })
      else ok++
    }
  }
  for (const err of circuitJson.filter((r) => r.type.endsWith('_error'))) {
    issues.push({
      code: err.type,
      severity: 'error',
      message: String(err.message || err.type).slice(0, 500),
      refs: [],
    })
  }
  if (mapping.size)
    warnings.push('特殊字符已使用本地别名 · ' + [...mapping].map(([a, b]) => a + ' → ' + b).join('，'))
  const generic = parts.filter((c) => c.tag === 'chip').length
  if (generic)
    warnings.push(
      generic + ' 个非 RLC 器件按通用引脚符号编译。此处核对连接，元件位置和铜层仍以 PCB 为准。',
    )
  const diagnostics = rows('source_component_pins_underspecified_warning').length
  if (diagnostics) warnings.push(diagnostics + ' 个器件在 tscircuit 中缺少完整引脚规格。')
  if (comps.length !== parts.length)
    issues.push({
      code: 'COMP_COUNT',
      severity: 'error',
      refs: [],
      message: '编译前后元件数量不一致 · ' + parts.length + ' → ' + comps.length,
    })
  const verified = !issues.length
  if (add.length && verified) issues.push(...check(p))
  return {
    summary: verified ? '网络映射一致 · 已核对 ' + ok + ' 个引脚' : '发现编译或网络映射问题',
    metrics: { 元件: comps.length, 网络: nets.length, 引脚匹配: ok, 新增元件: add.length },
    warnings,
    issues,
    circuitJson,
    svg,
    ...(add.length && verified ? { candidate: p } : {}),
  }
}
