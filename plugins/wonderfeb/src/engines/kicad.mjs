import { readFile, writeFile, stat, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { design } from './kicad-design.mjs'
import { execute, probeFailure } from './runtime.mjs'
import { commandLocation } from './locations.mjs'

const projectPath = 'wonderfeb.kicad_pcb'
const schematic = 'wonderfeb.kicad_sch'

const binary = (engine) => commandLocation(engine).file

function environment(dir) {
  return {
    KICAD_CONFIG_HOME: join(dir, 'config'),
    KICAD_DOCUMENTS_HOME: join(dir, 'documents'),
    KICAD_CACHE_HOME: join(dir, 'cache'),
    LC_ALL: 'C',
    LANG: 'C',
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
  }
}

export async function probe(engine) {
  const tools = engine === 'kicad-tools'
  const dir = await mkdtemp(join(tmpdir(), 'wf-kicad-probe-'))
  try {
    const file = binary(engine)
    const run = async (args) => {
      const result = await execute(file, args, { timeout: 10000, cwd: dir, env: environment(dir) })
      return result.stdout + '\n' + result.stderr
    }
    const version = (await run([tools ? '--version' : 'version'])).match(/\b\d+\.\d+(?:\.\d+)?\b/)?.[0]
    if (!version) throw Error('version')
    if (tools) {
      await run(['net-status', '--help'])
      await run(['analyze', 'trace-lengths', '--help'])
      return { available: true, version }
    }
    if (Number(version.split('.')[0]) < 8)
      return {
        available: false,
        version,
        reason: 'unsupported_version',
        detail: '需要 KiCad 8 或更新版本的 JSON 检查报告支持',
      }
    const erc = engine === 'kicad-erc'
    const help = await run(erc ? ['sch', 'erc', '--help'] : ['pcb', 'drc', '--help'])
    if (!help.includes('--format') || !/json/i.test(help)) throw Error('JSON')
    if (erc) {
      const exportHelp = await run(['sch', 'export', 'netlist', '--help'])
      if (!/kicadxml/i.test(exportHelp)) throw Error('netlist')
      return { available: true, version }
    }
    return {
      available: true,
      version,
      refill: help.includes('--refill-zones'),
      saveBoard: help.includes('--save-board'),
    }
  } catch (error) {
    return probeFailure(
      error,
      tools
        ? '找不到可用的 kicad-tools，请检查 WONDERFEB_KICAD_TOOLS 或本地引擎目录。'
        : '找不到可用的 kicad-cli，请检查 WONDERFEB_KICAD_CLI 或 KiCad 安装路径。',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function json(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error(label + ' 返回了非 JSON 数据')
  }
}

async function readReport(dir, name) {
  const path = join(dir, name)
  if ((await stat(path)).size > 16 * 1024 * 1024) throw Error('KiCad 报告过大，请先处理主要错误')
  return readFile(path, 'utf8')
}

const messages = {
  clearance: '不同网络铜箔间距不足',
  creepage: '爬电间距不足',
  shorting_items: '不同网络发生短接',
  tracks_crossing: '不同网络走线交叉',
  track_width: '线宽不满足规则',
  copper_edge_clearance: '铜箔距板边过近',
  hole_clearance: '钻孔与铜箔间距不足',
  hole_to_hole: '钻孔间距不足',
  via_diameter: '过孔直径不满足规则',
  via_dangling: '过孔悬空',
  via_annular_width: '过孔焊环宽度不足',
  drill_out_of_range: '钻孔尺寸超出规则范围',
  track_dangling: '走线悬空',
  unconnected_items: '网络未接通',
  silk_over_copper: '丝印覆盖外露铜箔',
  silk_overlap: '丝印相互覆盖',
  silk_edge_clearance: '丝印距板边过近',
  solder_mask_bridge: '阻焊开窗跨越不同网络',
  solder_mask_clearance: '阻焊间距不足',
  pin_not_connected: '引脚未连接',
  pin_not_driven: '输入引脚没有驱动源',
  power_pin_not_driven: '电源输入引脚没有供电源',
  pin_to_pin: '引脚电气类型冲突',
  pin_to_pin_warning: '引脚类型可能冲突',
  isolated_pin_label: '网络只有一个带标签的引脚',
  label_dangling: '网络标签只有一处连接',
  label_not_connected: '网络标签未连接',
  wire_dangling: '原理图导线悬空',
  dangling_wire: '原理图导线悬空',
  duplicate_reference: '位号重复',
  unannotated: '位号未标注',
  different_unit_net: '同一引脚在不同单元上连接了不同网络',
  endpoint_off_grid: '引脚或导线端点偏离网格',
  off_grid: '端点偏离网格',
  lib_symbol_issues: '符号库匹配检查异常',
  lib_symbol_mismatch: '符号与库定义不符',
  lib_footprint_issues: '封装库匹配检查异常',
  lib_footprint_mismatch: '封装与库定义不符',
}
const unique = (values) => [...new Set(values.filter(Boolean))]
function normalize(item, source, project) {
  const code = String(item.type || 'kicad')
  const entries = item.items || []
  const references = entries.map((i) => source.refs.get(i.uuid))
  const tags = entries.map((i) => source.tags.get(i.uuid))
  const known = new Set(project.components.map((c) => c.ref))
  for (const [index, entry] of entries.entries()) {
    if (references[index]) continue
    const words = String(entry.description || '').match(/[A-Za-z][\w-]*/g) || []
    const ref = words.find((w) => known.has(w))
    if (ref) {
      references[index] = ref
      tags[index] = ref
    }
  }
  const text = String(item.description || '').replace(/\bWF_\d+\b/g, (m) => source.labels.get(m) || m)
  const severity = item.severity === 'error' ? 'error' : item.severity === 'warning' ? 'warning' : 'info'
  const position = entries.find((i) => i.pos)?.pos
  const objects = unique(tags)
  const place = objects.join('、') || (position ? '(' + position.x + ', ' + position.y + ') mm' : '')
  const numbers = text.match(/[0-9]+(?:\.[0-9]+)?\s*mm/g)
  const hint = numbers?.length === 2 ? '（要求 ' + numbers[0] + '，实际 ' + numbers[1] + '）' : ''
  return {
    severity,
    code,
    refs: unique(references),
    message: [place, messages[code] || 'KiCad 检查项 ' + code].filter(Boolean).join(' · ') + hint,
    detail: text,
    position,
  }
}

// A clean ERC cannot by itself prove that translated pins still share the
// intended nets. Independently compare KiCad's generated connectivity to the
// source. The temporary XML is produced by KiCad and never parsed as markup.
function verifyNets(xml, source) {
  const expected = new Map()
  const actual = new Map()
  for (const c of source.components)
    c.pads.forEach((p, i) => {
      if (p.net) expected.set(c.ref + '.' + (i + 1), p.net)
    })
  if (!xml.includes('<nets') && expected.size) throw Error('KiCad 未返回可核对的网络')
  for (const match of xml.matchAll(/<net\s[^>]*\bname="\/?(WF_\d+)"[^>]*>([\s\S]*?)<\/net>/g)) {
    const net = source.labels.get(match[1])
    for (const node of match[2].matchAll(/<node\s+[^>]*>/g)) {
      const ref = node[0].match(/\bref="([^"]+)"/)?.[1]
      const pin = node[0].match(/\bpin="(\d+)"/)?.[1]
      if (!ref || !pin) throw Error('无法读取 KiCad 网表中的节点')
      actual.set(ref + '.' + pin, net)
    }
  }
  for (const key of new Set([...expected.keys(), ...actual.keys()])) {
    if (!expected.has(key) || expected.get(key) !== actual.get(key))
      throw Error(key + ' 的 KiCad 网络与原理图不一致，检查结果无效')
  }
  return expected.size
}

async function verify(engine, project, ctx, source, env) {
  const erc = engine === 'kicad-erc'
  const file = binary(engine)
  const run = (args) => ctx.exec(file, args, { env, timeout: 45000 })
  const cmd = erc ? ['sch', 'erc'] : ['pcb', 'drc']
  await run([
    ...cmd,
    ...(!erc && project.board.zones?.length ? ['--refill-zones'] : []),
    '--format',
    'json',
    '--units',
    'mm',
    '-o',
    'report.json',
    erc ? schematic : projectPath,
  ])
  const doc = json(await readReport(ctx.dir, 'report.json'), 'KiCad')
  const raw = erc
    ? doc.sheets?.flatMap((s) => s.violations || [])
    : doc.violations && [
        ...doc.violations,
        ...(doc.unconnected_items || []),
        ...(doc.schematic_parity || []),
      ]
  if (!Array.isArray(raw)) throw Error('无法识别 KiCad 检查报告结构')
  const issues = raw.map((i) => normalize(i, source, project))
  const errors = issues.filter((i) => i.severity === 'error').length
  const notices = issues.filter((i) => i.severity === 'warning').length
  const warnings = []
  const metrics = { 错误: errors, 警告: notices }
  if (erc) {
    await run(['sch', 'export', 'netlist', '--format', 'kicadxml', '-o', 'connectivity.xml', schematic])
    metrics['核对引脚'] = verifyNets(await readReport(ctx.dir, 'connectivity.xml'), source)
    metrics['逻辑网络'] = source.labels.size
    const implicit = source.components.flatMap((c) => c.pads).filter((p) => !p.pinType).length
    if (implicit)
      warnings.push(
        implicit + ' 个引脚未声明电气类型，按无源处理。请先指定供电端和信号方向，以检测驱动冲突。',
      )
    warnings.push('基于当前引脚网络重新排布检查图。原理图的图形重叠和符号与实物的匹配需另行核对。')
  } else {
    warnings.push('封装库与 PCB 均按本项目几何生成，器件原厂尺寸需独立复核。')
    metrics['未接通项'] = doc.unconnected_items?.length ?? 0
    metrics['最小线宽'] = project.board.minWidth + ' mm'
    metrics['铜间距'] = project.board.clearance + ' mm'
    metrics['板边间距'] = project.board.edgeClearance + ' mm'
  }
  return {
    summary: 'KiCad ' + (erc ? 'ERC' : 'DRC') + ' · ' + errors + ' 项错误，' + notices + ' 项警告',
    metrics,
    issues,
    warnings,
  }
}

async function inspectCopper(project, ctx, env) {
  const cli = binary('kicad-tools')
  const read = async (args, allow = [0]) => {
    const { stdout } = await ctx.exec(cli, [...args, '--format', 'json'], {
      timeout: 35000,
      maxBuffer: 12000000,
      env,
      allow,
    })
    return json(stdout, 'kicad-tools')
  }
  if (project.board.zones?.length) {
    // net-status relies on the filled polygons, not just the zone outline.
    // Refill the isolated job file; never rewrite the user's source board.
    try {
      await ctx.exec(
        binary('kicad-drc'),
        [
          'pcb',
          'drc',
          '--refill-zones',
          '--save-board',
          '--format',
          'json',
          '-o',
          'zone-refill.json',
          projectPath,
        ],
        { env, timeout: 45000 },
      )
    } catch (e) {
      throw Error(
        'kicad-tools 需要 KiCad 回填铜区，请检查 kicad-cli 是否支持 --refill-zones 和 --save-board · ' +
          e.message,
      )
    }
  }
  const status = await read(['net-status', projectPath, '--strict'], [0, 2])
  const lengths = await read(['analyze', 'trace-lengths', projectPath, '--all'])
  if (
    !status.summary ||
    !Array.isArray(status.nets) ||
    status.summary.total_nets !== status.nets.length ||
    status.connectivity_model !== 'strict' ||
    !Array.isArray(lengths.nets) ||
    !Number.isFinite(lengths.summary?.total_length_mm)
  )
    throw Error('kicad-tools 未返回完整的严格连通性和线长报告')
  // net-status calls any one-pad net "complete". Check its parsed pad count
  // against the source, and give these nets their own visible caveat.
  const padsByNet = new Map()
  let unnamed = 0
  for (const c of project.components) {
    if (c.kind === 'VIA') continue
    for (const pad of c.pads) {
      if (pad.net) padsByNet.set(pad.net, (padsByNet.get(pad.net) ?? 0) + 1)
      else unnamed++
    }
  }
  const parsed = new Map(status.nets.map((n) => [n.net_name, n.total_pads]))
  for (const [name, count] of padsByNet) {
    if (count !== parsed.get(name)) throw Error(name + ' 的引脚数与原设计不一致，请核对网络名称和封装')
  }
  const warnings = ['按铜箔几何接触判定连通。线长为同网各段的中心线长度之和，不代表端到端电气延时。']
  if (project.board.stackup?.copper.some((c) => c.type !== 'signal'))
    warnings.push(
      'kicad-tools 的几何检查副本将混合层和专用铜层标为信号层，保留原层序、坐标、网络与铜迹。',
    )
  if (project.board.zones?.length) warnings.push('已用本机 KiCad 回填检查副本的铜区。')
  if (unnamed) warnings.push(unnamed + ' 个引脚没有网络，未纳入网络连通性统计。')
  const singleton = status.nets.filter((n) => n.total_pads === 1).length
  if (singleton)
    warnings.push(singleton + ' 个网络只有一个焊盘，工具将其计为已连接。请确认是否缺少另一端。')
  const byNet = new Map(lengths.nets.map((n) => [n.net_name, n]))
  const nets = status.nets.map((n) => {
    const routes = byNet.get(n.net_name)
    return {
      name: n.net_name,
      pads: n.total_pads,
      missing: n.open_connections,
      length: routes?.total_length_mm ?? 0,
      segments: routes?.segment_count ?? 0,
      layers: routes?.layers_used ?? [],
    }
  })
  const issues = []
  for (const n of status.nets) {
    if (n.status === 'complete' && !n.padless_components) continue
    const names = (n.unconnected_pads || []).map((p) => p.name)
    const refs = unique(names.map((s) => s.split('.')[0]))
    if (!refs.length)
      refs.push(
        ...project.components.filter((c) => c.pads.some((p) => p.net === n.net_name)).map((c) => c.ref),
      )
    const extra = n.padless_components ? '，另有 ' + n.padless_components + ' 处孤立铜箔' : ''
    issues.push({
      severity: 'error',
      code: 'NET_INCOMPLETE',
      message: n.net_name + ' · ' + n.open_connections + ' 处未连接' + extra,
      refs,
    })
  }
  if (!status.nets.length) throw Error('当前项目没有可核对的网络，请先为元件分配网络')
  const s = status.summary
  const longest = [...lengths.nets].sort((a, b) => b.total_length_mm - a.total_length_mm)[0]
  const metrics = {
    连通网络: s.complete + ' / ' + s.total_nets,
    未接通焊盘: s.total_unconnected_pads,
    铜迹总长: lengths.summary.total_length_mm + ' mm',
  }
  if (longest) metrics['最长网络'] = longest.net_name + ' · ' + longest.total_length_mm + ' mm'
  return {
    summary: 'kicad-tools · ' + s.complete + ' / ' + s.total_nets + ' 个网络已接通',
    metrics,
    issues,
    nets,
    warnings,
  }
}

export async function run(engine, project, options, ctx) {
  if (!['kicad-drc', 'kicad-erc', 'kicad-tools'].includes(engine)) throw Error('未知的 KiCad 检查')
  if (!project.components.some((c) => c.pads.length && c.kind !== 'VIA'))
    throw Error('项目尚无可检查的元件')
  const stack = project.board.stackup
  // kicad-tools builds its through-pad connectivity graph from signal layers.
  const input =
    engine === 'kicad-tools' && stack
      ? {
          ...project,
          board: {
            ...project.board,
            stackup: { ...stack, copper: stack.copper.map((c) => ({ ...c, type: 'signal' })) },
          },
        }
      : project
  const source = design(input, engine)
  if (source.files['fp-lib-table']) await mkdir(join(ctx.dir, 'WonderFeb.pretty'), { recursive: true })
  await Promise.all(
    Object.entries(source.files).map(([name, text]) => writeFile(join(ctx.dir, name), text, 'utf8')),
  )
  const env = environment(ctx.dir)
  return engine === 'kicad-tools'
    ? inspectCopper(project, ctx, env)
    : verify(engine, project, ctx, source, env)
}
