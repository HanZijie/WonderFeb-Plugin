import { filledZones } from '../pours.mjs'
import { viaDepth, spanOf, stackProfile, layerName } from '../stackup.mjs'
// Fixed Python workers receive project data as JSON, never as executable code.
// No external KiCad paths, custom macros, or arbitrary 3D models are loaded.
import { access, readFile, writeFile, stat, mkdtemp, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { enginesDir, execute, probeFailure } from './runtime.mjs'
import { mechanicalLocation as locations } from './locations.mjs'
import { mountingPostLayout } from '../posts.mjs'
import { padAt } from '../geometry.mjs'
import { boardFile } from '../outputs.mjs'
import { model } from '../parts-model.mjs'
import {
  sketchSegments,
  isShaped,
  outlineSegments,
  capsuleSegments,
  validateOutline,
  withOutline,
} from '../outline.mjs'
import { sides } from './catalog.mjs'

const names = { cadquery: 'CadQuery', freecad: 'FreeCAD', stepup: 'KiCad StepUp' }
const probeMessages = {
  cadquery: ['参数化实体、开窗和装配干涉', '请检查 CadQuery 的 Python 环境。'],
  freecad: ['FreeCAD Part 实体布尔运算与间隙测量', '请检查 FreeCAD 和 Part 的 Python 环境。'],
  stepup: ['由 KiCad 文件重建板体和铜层', '请检查 FreeCAD 和 StepUp 解析器。'],
  ocp: ['原生几何', '请检查 OCP 几何内核。'],
}
export async function probe(engine) {
  const dir = await mkdtemp(join(tmpdir(), 'wf-cad-probe-'))
  try {
    const { python, freeRoot, ksuRoot } = locations(engine)
    await access(python, constants.X_OK)
    if (engine === 'stepup') {
      await access(join(ksuRoot, 'kicad_parser.py'))
      await access(join(ksuRoot, 'fcad_parser', 'sexp_parser', 'sexp_parser.py'))
    }
    const { stdout } = await execute(
      python,
      ['-I', '-B', join(enginesDir, 'probe.py'), engine, freeRoot, ksuRoot],
      {
        timeout: 20000,
        cwd: dir,
        env: {
          HOME: dir,
          FREECAD_USER_HOME: dir,
          XDG_CACHE_HOME: dir,
          XDG_CONFIG_HOME: dir,
          MPLCONFIGDIR: dir,
          TMPDIR: dir,
          OMP_NUM_THREADS: '2',
          OPENBLAS_NUM_THREADS: '1',
        },
      },
    )
    const version = stdout.match(/^WF_PROBE="([\d.]+|OCP)"\s*$/m)?.[1]
    if (!version) throw Error('version')
    if (engine === 'stepup') {
      const xml = await readFile(join(ksuRoot, 'package.xml'), 'utf8').catch(() => '')
      const release = xml.match(/<version>([\d.]+)<\/version>/)?.[1]
      return {
        available: true,
        version: release || version,
        parserVersion: version,
        detail: probeMessages[engine][0],
      }
    }
    return { available: true, version, detail: probeMessages[engine][0] }
  } catch (error) {
    return probeFailure(error, probeMessages[engine][1])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function run(engine, project, options = {}, ctx) {
  const { python, freeRoot, ksuRoot } = locations(engine)
  const clearance = options.clearance ?? 0
  if (!Number.isFinite(clearance) || clearance < 0 || clearance > 100)
    throw Error('最小间隙应为 0 至 100 mm')
  const { board: b, components, enclosure: e } = project
  const cutouts = e.cutouts ?? []
  if (!Array.isArray(cutouts) || cutouts.length > 40) throw Error('外壳最多支持 40 个开窗')
  for (const [i, c] of cutouts.entries()) {
    if (
      !c ||
      !sides.includes(c.side) ||
      ![c.offset, c.z, c.width, c.height].every((x) => Number.isFinite(x) && Math.abs(x) <= 2000) ||
      c.width < 0.05 ||
      c.height < 0.05
    )
      throw Error('开窗 ' + (i + 1) + ' 参数不合法')
  }
  const holes = [],
    partialDrills = []
  for (const c of components) {
    if (c.kind === 'HOLE') holes.push([c.x, c.y, c.w])
    for (const pad of c.pads)
      if (pad.drill > 0) {
        const drill = [...padAt(c, pad), pad.drill]
        if (c.kind === 'VIA' && spanOf(c).type !== 'through') {
          const { top, bottom } = viaDepth(b, c)
          partialDrills.push([...drill, top, bottom])
        } else holes.push(drill)
      }
  }
  validateOutline(b)
  const parts = project.mechanical?.parts?.length
    ? model(project).parts.map((p) => ({
        ...p,
        edges: sketchSegments(p.sketch),
        features: p.features.map((feature) =>
          feature.sketch ? { ...feature, edges: sketchSegments(feature.sketch) } : feature,
        ),
      }))
    : []
  const profiles = {}
  if (isShaped(b)) {
    profiles.pcb = outlineSegments(b)
    profiles.slots = (b.outline.slots || []).map((slot) => capsuleSegments(slot))
  }
  if (e.enabled && e.followBoard) {
    if (e.width < b.width || e.depth < b.depth) throw Error('随形外壳内腔需容纳完整板框')
    const gap = e.wall + 0.25
    for (const [key, outset] of Object.entries({
      inner: 0,
      base: e.wall,
      capInner: gap,
      lid: gap + e.wall,
    })) {
      profiles[key] = outlineSegments(
        b,
        (e.width - b.width) / 2 + outset,
        (e.depth - b.depth) / 2 + outset,
      )
    }
  }
  if (engine === 'stepup')
    await writeFile(join(ctx.dir, 'board.kicad_pcb'), withOutline(boardFile(project), b))
  await writeFile(
    join(ctx.dir, 'input.json'),
    JSON.stringify({
      board: b,
      enclosure: e,
      components,
      holes,
      partialDrills,
      filledCopper:
        engine === 'stepup'
          ? filledZones(project).map(({ layer, rings }) => ({ layer: layer + '.Cu', rings }))
          : [],
      copperPlanes: stackProfile(b)
        .filter((l) => l.kind === 'copper')
        .map((l) => [
          l.id + '.Cu',
          layerName(l.id),
          l.id === 'F' ? 0.012 : l.id === 'B' ? -b.thickness - 0.012 : -l.center,
        ]),
      profiles,
      parts,
      nodes: project.mechanical?.nodes ?? {},
      layout: mountingPostLayout(project),
      clearance,
    }),
  )
  const args = ['-I', '-B', join(enginesDir, 'mechanical.py'), engine, freeRoot, ksuRoot]
  const env = {
    HOME: ctx.dir,
    FREECAD_USER_HOME: ctx.dir,
    XDG_CACHE_HOME: ctx.dir,
    XDG_CONFIG_HOME: ctx.dir,
    OMP_NUM_THREADS: '2',
    OPENBLAS_NUM_THREADS: '1',
    MPLCONFIGDIR: ctx.dir,
    TMPDIR: ctx.dir,
  }
  try {
    await ctx.exec(python, args, { env, timeout: 180000 })
  } catch (error) {
    if (ctx.signal?.aborted || !error.stderr) throw error
    // The FreeCAD launcher may emit unrelated optional-driver diagnostics.
    // Keep the final Python exception without exposing temporary file paths.
    const exception = error.stderr
      .trim()
      .split('\n')
      .findLast((s) => /^[.\w]+(?:Error|Exception):/.test(s))
    if (!exception) throw error
    throw Error(
      names[engine] + ' 实体计算失败 · ' + exception.replace(/^ValueError:\s*/, '').slice(0, 400),
    )
  }
  const file = join(ctx.dir, 'solid.json')
  if ((await stat(file)).size > 23 * 1024 * 1024) throw Error('几何预览过大，请简化设计')
  return JSON.parse(await readFile(file, 'utf8'))
}
