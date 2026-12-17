import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveParts } from '../parts.mjs'
import { execute, probeFailure } from './runtime.mjs'
import { commandLocation } from './locations.mjs'
import { compileSolids } from './solidcraft-geometry.mjs'

export const solidcraftBinary = () => commandLocation('solidcraft').file

export async function probe() {
  try {
    const { stdout, stderr } = await execute(solidcraftBinary(), ['--version'], { timeout: 10000 })
    const version = (stdout + stderr).match(/solidcraft(?:-cli)?\s+v?([\d.]+)/i)?.[1]
    if (!version) throw Error('无法识别 SolidCraft 版本')
    return { available: true, version, detail: '本机参数化时间线、实体和干涉检查' }
  } catch (error) {
    return probeFailure(error, '请安装 SolidCraft 0.65.0 或配置 WONDERFEB_SOLIDCRAFT。')
  }
}
const round = (v) => Math.round(v * 1e6) / 1e6
const ensure = (ok, msg) => {
  if (!ok) throw Error('SolidCraft · ' + msg)
}
const identity = (plan, raw) => {
  const info = plan.bodies.get(raw)
  if (info) return info
  const m = /^(WF\d+)(?:_copy_(\d+)| \((\d+)\))$/.exec(raw)
  const src = m && plan.bodies.get(m[1])
  ensure(src, '引擎返回了未识别的实体 ' + String(raw).slice(0, 80))
  return { ...src, name: src.name + '#' + (m[2] ? 1 + Number(m[2]) : Number(m[3])), sourceId: src.name }
}

// Parse only SolidCraft's own triangle tessellation, not user-supplied OBJ.
// Each body has a separate vertex span, but Wavefront face indices are global.
export function readSolidMesh(text, plan) {
  let mesh,
    base = 0,
    triangles = 0
  const surfaces = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('o ')) {
      base += (mesh?.vertices.length || 0) / 3
      const raw = line.slice(2).trim()
      ensure(!surfaces.has(raw), '重复网格 ' + raw)
      mesh = { ...identity(plan, raw), vertices: [], indices: [] }
      surfaces.set(raw, mesh)
    } else if (line.startsWith('v ')) {
      const xyz = line.trim().split(/\s+/).slice(1).map(Number)
      ensure(mesh && xyz.length === 3 && xyz.every(Number.isFinite), '预览坐标无效')
      mesh.vertices.push(...xyz.map(round))
    } else if (line.startsWith('f ')) {
      const face = line
        .trim()
        .split(/\s+/)
        .slice(1)
        .map((v) => Number(v.split('/')[0]) - 1 - base)
      ensure(
        mesh &&
          face.length === 3 &&
          face.every((i) => Number.isInteger(i) && i >= 0 && i < mesh.vertices.length / 3),
        '预览三角形索引无效',
      )
      mesh.indices.push(...face)
      ensure(++triangles <= 380000, '预览网格过大，请提高弦高或简化模型')
    }
  }
  return { surfaces, triangles }
}
async function limited(dir, file, max) {
  const path = join(dir, file)
  const size = (await stat(path)).size
  ensure(size > 0 && size <= max, '实体结果大小超限或为空')
  return readFile(path, 'utf8')
}
const pairId = (o) => o.sourceId || o.name
export async function run(engine, p, options = {}, ctx) {
  ensure(engine === 'solidcraft', '引擎名称错误')
  const chord = options.chord ?? 0.04
  ensure(Number.isFinite(chord) && chord >= 0.001 && chord <= 1, '弦高需为 0.001 至 1 mm')
  ensure(
    options.includeHidden === undefined || typeof options.includeHidden === 'boolean',
    '隐藏状态无效',
  )
  const parts = resolveParts(p)
  const plan = compileSolids(p, parts, options)
  const { issues, warnings } = plan
  await writeFile(join(ctx.dir, 'geometry.json'), JSON.stringify(plan.commands), {
    flag: 'wx',
    mode: 0o600,
  })
  try {
    await ctx.exec(
      solidcraftBinary(),
      [
        'run',
        'geometry.json',
        '--quiet',
        '--results',
        '--json-out',
        'review.json',
        '--chord',
        String(chord),
        '--out',
        'preview.obj',
      ],
      {
        timeout: 180000,
        env: {
          HOME: ctx.dir,
          TMPDIR: ctx.dir,
          USERPROFILE: ctx.dir,
          XDG_CONFIG_HOME: ctx.dir,
          XDG_CACHE_HOME: ctx.dir,
        },
      },
    )
  } catch (error) {
    const detail = error.stderr?.match(/(?:error|failed):\s*(.*)/i)?.[1]
    const index = Number(detail?.match(/step (\d+)/)?.[1]) - 1
    if (detail)
      throw Error('SolidCraft · ' + (plan.steps[index] || '计算') + ' · ' + detail.slice(0, 450))
    throw error
  }
  const events = JSON.parse(await limited(ctx.dir, 'review.json', 16_000_000))
  ensure(Array.isArray(events) && events.length === plan.commands.length, '特征执行记录不完整')
  const measurement = events.at(-2),
    check = events.at(-1)
  ensure(
    measurement?.bodies?.length > 0 &&
      !measurement.unmeasured_bodies?.length &&
      !measurement.total.open_bodies_skipped,
    '存在未能量测的实体',
  )
  ensure(
    check?.bodies === measurement.bodies.length &&
      Array.isArray(check.overlaps) &&
      Array.isArray(check.near),
    '干涉检查范围不完整',
  )
  const { surfaces, triangles } = readSolidMesh(await limited(ctx.dir, 'preview.obj', 54_000_000), plan)
  const bodies = measurement.bodies.map((item) => {
    const info = identity(plan, item.name)
    ensure(
      item.closed && Number.isFinite(item.volume_mm3) && item.volume_mm3 > 0,
      '未能构建封闭实体 ' + info.name,
    )
    ensure(surfaces.get(item.name)?.indices.length, '无法取得实体网格 ' + info.name)
    return { ...info, volume: round(item.volume_mm3), bounds: item.bbox }
  })
  ensure(bodies.length === surfaces.size, '预览实体与测量对象数量不符')
  for (const [key, info] of plan.bodies) {
    if (!plan.consumed.has(info.name)) ensure(surfaces.has(key), '以下实体被意外移除 · ' + info.name)
  }
  if (check.unchecked_count || check.unchecked?.length || check.truncated || check.budget_exceeded)
    issues.push({
      code: 'SC_PARTIAL',
      severity: 'error',
      message: '部分实体未完成干涉运算，请简化几何或拆分组件。',
      refs: [],
    })
  const pairs = (items, type) => {
    for (const pair of items) {
      const a = identity(plan, pair.a),
        b = identity(plan, pair.b)
      const label = a.name + ' 和 ' + b.name
      const refs = [...new Set([pairId(a), pairId(b)])]
      if (type === 'overlap') {
        ensure(Number.isFinite(pair.volume_mm3), '相交体积无效')
        issues.push({
          severity: 'error',
          code: 'SC_CLASH',
          refs,
          message: label + ' 干涉 ' + round(pair.volume_mm3) + ' mm³',
        })
      } else {
        const gap = pair.distance_mm
        ensure(Number.isFinite(gap), '间隙无效')
        // The PCB is supported by the base, and packages are mounted on the PCB.
        if (
          a.role === 'pcb' ||
          b.role === 'pcb' ||
          [a.role, b.role].every((v) => ['lid', 'base'].includes(v))
        )
          continue
        const top = refs.includes('lid') && p.enclosure.enabled
        const min = Math.max(options.clearance ?? 0, top ? p.enclosure.margin : 0)
        if (gap + 1e-6 < min)
          issues.push({
            severity: 'error',
            code: 'SC_GAP',
            refs,
            message: label + ' 的间隙 ' + round(gap) + ' mm 低于 ' + min + ' mm',
          })
      }
    }
  }
  pairs(check.overlaps, 'overlap')
  pairs(check.near, 'near')
  const hidden = bodies.filter((b) => b.hidden).length
  if (hidden) warnings.push(hidden + ' 个隐藏实体仍参与干涉运算。')
  if (plan.consumed.size) warnings.push('布尔运算已消耗工具实体 · ' + [...plan.consumed].join('、'))
  const metrics = {
    实体数: bodies.length,
    几何指令: plan.commands.length - 2,
    'PCB 体积 (mm³)': bodies.find((x) => x.name === 'board')?.volume,
    钻孔数: plan.holes,
    支柱数: plan.posts,
    开窗数: p.enclosure.enabled ? p.enclosure.cutouts?.length || 0 : 0,
    相交对数: check.overlaps.length,
    三角面数: triangles,
  }
  const meshes = [...surfaces.values()].filter((x) => options.includeHidden || !x.hidden)
  if (!meshes.length) warnings.push('所有实体均已隐藏。')
  const errors = issues.filter((i) => i.severity === 'error').length
  return {
    summary:
      'SolidCraft 构建 ' +
      bodies.length +
      ' 个实体 · ' +
      (errors ? errors + ' 项几何问题' : '未检出相交或间隙违规'),
    metrics,
    issues,
    warnings,
    meshes,
    bodies,
  }
}
