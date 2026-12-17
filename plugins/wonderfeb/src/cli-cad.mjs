import { z } from 'zod'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mechanicalLocation } from './engines/locations.mjs'
import { enginesDir, execute } from './engines/runtime.mjs'
import { editProduct, makeProduct } from './product.mjs'
import { sketchSegments } from './outline.mjs'

const dimension = z.number().min(0.05).max(1000)
const coordinate = z.number().min(-10000).max(10000)
const doc = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/)
const common = {
  id: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,47}$/),
  name: z.string().trim().min(1).max(80).optional(),
  material: z.string().trim().min(1).max(64).optional(),
  height: z
    .union([dimension, z.array(dimension).min(1).max(64)])
    .describe('毫米，数组展开为 id_1、id_2 等独立设计'),
}
const rect = { ...common, width: dimension, depth: dimension }
const holes = z
  .array(z.object({ x: coordinate, y: coordinate, diameter: dimension }).strict())
  .max(32)
  .optional()
const spec = z.discriminatedUnion('shape', [
  z.object({ ...rect, shape: z.literal('plate'), holes }).strict(),
  z.object({ ...rect, shape: z.literal('bracket'), wall: dimension, holes }).strict(),
  z.object({ ...rect, shape: z.literal('tray'), wall: dimension, floor: dimension.optional() }).strict(),
  z.object({ ...common, shape: z.literal('standoff'), diameter: dimension, bore: dimension }).strict(),
])
const placement = z
  .object({
    assemblyId: doc,
    id: doc,
    definitionId: doc,
    name: z.string().min(1).max(100).optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
    z: coordinate.optional(),
    rx: coordinate.optional(),
    ry: coordinate.optional(),
    rz: coordinate.optional(),
    relativeTo: doc.optional(),
  })
  .strict()
const project = { id: z.string().uuid(), revision: z.number().int().positive() }
const batch = z
  .object({
    id: project.id.optional(),
    revision: project.revision.optional(),
    parts: z.array(spec).min(1).max(64),
    instances: z.array(placement).max(128).optional(),
    verifyFreeCAD: z.boolean().optional(),
    commit: z.boolean().optional(),
  })
  .strict()
const inspect = z
  .object({ ...project, designIds: z.array(doc).min(1).max(64), verifyFreeCAD: z.boolean().optional() })
  .strict()

const props = {
  plate: ['custom', 'custom', 'Aluminum'],
  bracket: ['bracket', 'mount', 'Aluminum'],
  tray: ['tray', 'internal', 'ABS'],
  standoff: ['support', 'mount', 'PA'],
}
// Produce the persisted sketch, plus dimensions and an independent closed-form
// volume check. A missed diameter or an ineffective pocket must fail the batch.
function design(s, id, name, height) {
  const { shape, width: w, depth: d, wall: t, diameter, bore } = s
  const [preset, group, material] = props[shape]
  const fail = (message) => {
    throw Error(id + ' · ' + message)
  }
  let sketch = { kind: 'rect', width: w, depth: d },
    volume = w * d * height
  const features = [{ id: 'f1', kind: 'extrude', height }]
  const add = (f) => features.push({ id: 'f' + (features.length + 1), ...f })
  if (shape === 'standoff') {
    if (bore >= diameter) fail('内孔必须小于外径')
    sketch = { kind: 'circle', diameter }
    volume = (Math.PI * (diameter ** 2 - bore ** 2) * height) / 4
    add({ kind: 'hole', x: 0, y: 0, diameter: bore })
  } else if (shape === 'tray') {
    const floor = s.floor ?? t
    if (2 * t >= Math.min(w, d) || floor >= height) fail('托盘壁厚或底厚超出可用空间')
    add({
      kind: 'cut',
      x: 0,
      y: 0,
      sketch: { kind: 'rect', width: w - 2 * t, depth: d - 2 * t },
      height: height - floor,
    })
    volume -= (w - 2 * t) * (d - 2 * t) * (height - floor)
  } else {
    if (shape === 'bracket') {
      if (t >= Math.min(w, d)) fail('L 形臂宽必须小于宽度和深度')
      const x = w / 2,
        y = d / 2
      sketch = {
        kind: 'polygon',
        points: [
          [-x, -y],
          [x, -y],
          [x, t - y],
          [t - x, t - y],
          [t - x, y],
          [-x, y],
        ],
      }
      volume = t * (w + d - t) * height
    }
    const previous = []
    for (const hole of s.holes ?? []) {
      const { x, y, diameter: b } = hole
      const r = b / 2
      if (Math.abs(x) + r >= w / 2 || Math.abs(y) + r >= d / 2) fail('通孔触及外轮廓')
      if (shape === 'bracket' && Math.hypot(Math.max(0, t - w / 2 - x), Math.max(0, t - d / 2 - y)) <= r)
        fail('通孔触及 L 形缺口')
      if (previous.some((p) => Math.hypot(p.x - x, p.y - y) <= r + p.diameter / 2)) fail('孔位重叠或相切')
      previous.push(hole)
      add({ kind: 'hole', ...hole })
      volume -= Math.PI * r * r * height
    }
  }
  return {
    op: {
      op: 'create',
      kind: 'part',
      id,
      name,
      part: { id, name, preset, material: s.material ?? material, group, sketch, features },
    },
    expected: { sizeMm: [w ?? diameter, d ?? diameter, height], volumeMm3: volume },
  }
}

function plans(args) {
  const models = new Map()
  for (const s of args.parts) {
    const series = Array.isArray(s.height)
    for (const [i, h] of (series ? s.height : [s.height]).entries()) {
      const id = series ? s.id + '_' + (i + 1) : s.id
      if (models.has(id)) throw Error('批次中重复的设计编号 ' + id)
      if (models.size >= 64) throw Error('一次展开最多 64 份零件定义')
      const name = (s.name ?? s.id) + (series ? ' · ' + h + ' mm' : '')
      models.set(id, design(s, id, name, h))
    }
  }
  const operations = Array.from(models.values(), (v) => v.op)
  for (const { assemblyId, ...instance } of args.instances ?? []) {
    if (!models.has(instance.definitionId))
      throw Error('实例须引用本批次内的定义 ' + instance.definitionId)
    operations.push({ op: 'add_instance', assemblyId, instance })
  }
  return { models, operations }
}
function kernelPart(product, id) {
  const d = product.parts.find((part) => part.id === id)
  if (!d) throw Error('无此零件定义 ' + id)
  if (d.part.native) throw Error('请使用 inspect_geometry 检查原生几何')
  const { sketch, features } = d.resolved
  const bad = features.find((f) =>
    ['solidcraft', 'boolean', 'array', 'mirror', 'thread'].includes(f.kind),
  )
  if (bad) throw Error(id + ' · 单实体复核不支持 ' + bad.kind + '，请改用关联设计的实体引擎')
  return {
    id,
    x: 0,
    y: 0,
    z: 0,
    rotation: 0,
    sketch,
    edges: sketchSegments(sketch),
    features: features.map((f) => (f.sketch ? { ...f, edges: sketchSegments(f.sketch) } : f)),
  }
}
async function kernel(engine, cwd) {
  const { python, freeRoot } = mechanicalLocation(engine)
  const env = {
    HOME: cwd,
    FREECAD_USER_HOME: cwd,
    XDG_CACHE_HOME: cwd,
    XDG_CONFIG_HOME: cwd,
    MPLCONFIGDIR: cwd,
    TMPDIR: cwd,
    OMP_NUM_THREADS: '2',
    OPENBLAS_NUM_THREADS: '1',
  }
  try {
    await execute(python, ['-I', '-B', join(enginesDir, 'cad-batch.py'), engine, freeRoot, ''], {
      cwd,
      env,
      timeout: 180000,
    })
    return JSON.parse(await readFile(join(cwd, engine + '.json'), 'utf8'))
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code))
      throw Error(
        engine === 'cadquery'
          ? 'CadQuery · WONDERFEB_CADQUERY_PYTHON · wonderfeb doctor'
          : 'FreeCAD · WONDERFEB_FREECAD_ROOT / WONDERFEB_FREECAD_PYTHON · wonderfeb doctor',
      )
    const reason = error.stderr?.trim().split('\n').at(-1) || error.message
    throw Error(engine + ' 未能完成批次 · ' + reason.slice(0, 460))
  }
}
function verify(id, result, expected, source) {
  if (
    result?.id !== id ||
    !Array.isArray(result.sizeMm) ||
    result.sizeMm.length !== 3 ||
    [...result.sizeMm, result.volumeMm3].some((v) => !Number.isFinite(v) || v <= 0)
  )
    throw Error(id + ' · 实体结果缺失或无效')
  if (
    expected &&
    (expected.sizeMm.some((v, i) => Math.abs(v - result.sizeMm[i]) > 0.001) ||
      Math.abs(expected.volumeMm3 - result.volumeMm3) > Math.max(0.00001, expected.volumeMm3 * 1e-6))
  )
    throw Error(id + ' · ' + source + ' 与体积或外形尺寸基准不符')
}
async function measure(product, ids, models, verifyFreeCAD) {
  const parts = ids.map((id) => kernelPart(product, id))
  const dir = await mkdtemp(join(tmpdir(), 'wonderfeb-batch-'))
  try {
    // Reuse the workbench feature interpreter, with zero reference offsets.
    // No PCB or shell is built or added to the project by this worker.
    await writeFile(
      join(dir, 'input.json'),
      JSON.stringify({
        board: { width: 0, depth: 0, thickness: 0 },
        enclosure: { width: 0, depth: 0, height: 0, wall: 0, standoff: 0 },
        clearance: 0,
        parts,
      }),
    )
    const cq = await kernel('cadquery', dir)
    const fc = verifyFreeCAD ? await kernel('freecad', dir) : null
    const rows = ids.map((id, index) => {
      const a = cq.parts[index],
        b = fc?.parts[index]
      const nominal = models?.get(id)?.expected
      verify(id, a, nominal, 'CadQuery')
      if (fc) {
        verify(id, b, a, 'FreeCAD')
        if (nominal) verify(id, b, nominal, 'FreeCAD')
      }
      return {
        ...a,
        valid: true,
        ...(nominal ? { nominalVolumeMm3: nominal.volumeMm3 } : {}),
        ...(fc ? { freecad: b } : {}),
      }
    })
    return {
      engines: { cadquery: cq.version, ...(fc ? { freecad: fc.version } : {}) },
      parts: rows,
      scope: '独立零件的局部实体、尺寸和体积，不包含装配位置、干涉、材料强度与制造公差',
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
export const commands = {
  cad_batch: {
    summary:
      '用 CadQuery 批量生成平板、支撑柱、L 形支架和托盘，按需用 FreeCAD 复核。默认预览，commit=true 才在项目内保存。',
    schema: batch,
    async run(a, ctx) {
      if (!!a.id !== (a.revision !== undefined)) throw Error('项目 id 和 revision 需一起提供')
      if (!a.id && (a.commit || a.instances?.length)) throw Error('保存或放置实例需指定目标项目和版本')
      const store = a.id ? ctx.store() : null
      const p = store ? store.readProduct(a.id) : makeProduct('批量建模')
      if (store && p.revision !== a.revision) throw Error('项目版本已变化，请重新读取')
      const { models, operations } = plans(a)
      const candidate = editProduct(p, operations)
      const report = await measure(candidate, [...models.keys()], models, a.verifyFreeCAD)
      const saved = a.commit
        ? store.editProduct(
            a.id,
            a.revision,
            operations,
            'CLI',
            'CadQuery 批量建模 · ' + models.size + ' 份定义',
          )
        : null
      if (!saved && store && store.row(a.id).revision !== a.revision)
        throw Error('计算期间版本已变化，请重新预览')
      return { saved: !!saved, id: a.id, revision: saved?.revision ?? a.revision, ...report, operations }
    },
  },
  cad_inspect: {
    summary: '从项目快照逐件重建已保存的零件定义，检查拓扑、外形尺寸和体积，可用 FreeCAD 交叉核对。',
    schema: inspect,
    async run(a, ctx) {
      if (new Set(a.designIds).size !== a.designIds.length) throw Error('请勿重复指定同一零件')
      const p = ctx.store().readProduct(a.id, a.revision)
      return { id: a.id, revision: a.revision, ...(await measure(p, a.designIds, null, a.verifyFreeCAD)) }
    },
  },
}
