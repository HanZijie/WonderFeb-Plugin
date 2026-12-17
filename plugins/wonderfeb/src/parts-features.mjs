import { numeric, plain, requireValue as need, resolveSketch, validName } from './parts-sketch.mjs'

const rect = (width, depth) => ({ kind: 'rect', width, depth })
const circle = (diameter) => ({ kind: 'circle', diameter })
const cut = (width, depth, height, x = 0, y = 0) => ({
  kind: 'cut',
  sketch: rect(width, depth),
  height,
  x,
  y,
})
const hole = (diameter, x = 0, y = 0) => ({ kind: 'hole', diameter, x, y })
const poly = (points) => ({ kind: 'polygon', points })
function preset(id, name, group, material, sketch, height, ...extra) {
  return {
    id,
    name,
    group,
    material,
    sketch,
    features: [{ kind: 'extrude', height }, ...extra].map((f, i) => ({ ...f, id: 'f' + (i + 1) })),
  }
}
export const partPresets = [
  preset('custom', '自定义零件', 'custom', 'ABS', rect(10, 8), 3),
  preset('frame', '显示屏边框', 'enclosure', 'ABS', rect(31, 23), 2, cut(25, 17, 2)),
  preset('seal', '密封圈', 'enclosure', 'Silicone', rect(29, 21), 1, cut(25, 17, 1)),
  preset('support', '支撑柱', 'mount', 'PA', circle(6), 5, hole(3.2)),
  preset('rib', '加强筋', 'internal', 'ABS', rect(18, 1.6), 5),
  preset('tray', '电池托盘', 'internal', 'ABS', rect(30, 18), 7, cut(27, 15, 5.5)),
  preset('channel', '走线槽', 'internal', 'ABS', rect(20, 7), 4, cut(20, 4, 3)),
  preset(
    'heatsink',
    '散热片',
    'internal',
    'Aluminum',
    rect(16, 12),
    7,
    ...[-6, -3, 0, 3, 6].map((x) => cut(1.6, 12, 5, x)),
  ),
  preset(
    'bracket',
    '安装支架',
    'mount',
    'Aluminum',
    poly([
      [-7, -6],
      [7, -6],
      [7, -3],
      [-4, -3],
      [-4, 6],
      [-7, 6],
    ]),
    4,
    hole(1.5, 4, -4.5),
  ),
  preset('hinge', '铰链座', 'mount', 'Brass', rect(12, 7), 8, hole(3.2, -2.5), hole(2, 3)),
  preset(
    'clip',
    '卡扣',
    'mount',
    'PA',
    poly([
      [-5, -3],
      [5, -3],
      [5, 0],
      [3, 0],
      [3, -1],
      [-3, -1],
      [-3, 3],
      [-5, 3],
    ]),
    4,
  ),
]
export const featureKinds = [
  'extrude',
  'cut',
  'hole',
  'revolve',
  'loft',
  'sweep',
  'fillet',
  'chamfer',
  'shell',
  'boolean',
  'array',
  'mirror',
  'draft',
  'thread',
  'solidcraft',
]
export function validateData(value, depth = 0) {
  need(depth < 18, '数据嵌套过深')
  if (Array.isArray(value)) {
    need(value.length <= 2048, '数组过长')
    for (const item of value) validateData(item, depth + 1)
  } else if (plain(value)) {
    for (const [k, v] of Object.entries(value)) {
      need(!['constructor', '__proto__', 'prototype'].includes(k), '字段名无效')
      validateData(v, depth + 1)
    }
  } else
    need(
      value === null ||
        typeof value === 'boolean' ||
        Number.isFinite(value) ||
        (typeof value === 'string' && value.length <= 2048 && !/[\x00-\x08\x0b-\x1f]/.test(value)),
      '无效的参数值',
    )
}
export function resolveFeatures(list, lookup, dependency) {
  need(Array.isArray(list) && list.length > 0 && list.length <= 80, '每个零件需要 1 至 80 项特征')
  const ids = new Set()
  let instances = 1
  const features = []
  for (const [index, raw] of list.entries()) {
    need(plain(raw) && featureKinds.includes(raw.kind), '未知特征 ' + raw?.kind)
    const id = raw.id ?? 'f' + (index + 1),
      kind = raw.kind
    need(validName(id) && !ids.has(id), '无效或重复的特征编号 ' + id)
    ids.add(id)
    need(raw.suppressed === undefined || typeof raw.suppressed === 'boolean', '特征抑制状态必须为布尔值')
    if (raw.suppressed) continue
    const base = ['extrude', 'revolve', 'loft', 'sweep', 'solidcraft'].includes(kind)
    need(features.length ? !base || kind === 'solidcraft' : base, '先创建一个实体特征，再添加加工步骤')
    const f = { id, kind }
    const num = (k, min = 0.001, max = 2000, def) =>
      (f[k] = numeric(raw[k] ?? def, lookup, id + '.' + k, min, max))
    const xy = () => {
      num('x', -2000, 2000, 0)
      num('y', -2000, 2000, 0)
    }
    const axis = (fallback = 'z') => {
      f.axis = raw.axis ?? fallback
      need(['x', 'y', 'z'].includes(f.axis), '特征轴必须是 x、y 或 z')
    }
    switch (kind) {
      case 'extrude':
        num('height')
        break
      case 'revolve':
        if (raw.axis != null) {
          need(raw.axis === 'z', '旋转轴仅支持局部 Z')
          f.axis = 'z'
        }
        num('angle', 0.01, 360, 360)
        if (raw.height != null) num('height')
        if (raw.diameter != null) num('diameter')
        break
      case 'loft':
        if (raw.x != null || raw.y != null) xy()
        num('height')
        f.sketch = resolveSketch(raw.sketch, lookup)
        break
      case 'sweep':
        need(
          Array.isArray(raw.path) && raw.path.length >= 2 && raw.path.length <= 128,
          '扫掠路径需要 2 至 128 个点',
        )
        f.path = raw.path.map((p) => {
          need(Array.isArray(p) && p.length === 3, '扫掠路径需要三维坐标')
          return p.map((v) => numeric(v, lookup, '路径坐标', -2000, 2000))
        })
        break
      case 'fillet':
        num('radius')
        break
      case 'chamfer':
        num('distance')
        break
      case 'shell':
        num('thickness')
        break
      case 'cut':
      case 'hole':
        xy()
        if (kind === 'cut') f.sketch = resolveSketch(raw.sketch, lookup)
        else num('diameter')
        if (raw.height != null) num('height')
        else if (kind === 'cut' && features[0].height != null) f.height = features[0].height
        break
      case 'array':
        num('count', 2, 64)
        need(Number.isInteger(f.count), '阵列数量必须为整数')
        for (const k of ['dx', 'dy', 'dz']) num(k, -2000, 2000, 0)
        need(f.dx || f.dy || f.dz, '阵列偏移量不能全为 0')
        instances *= f.count
        break
      case 'mirror':
        axis('x')
        instances *= 2
        break
      case 'draft':
        num('angle', -89, 89)
        break
      case 'thread':
        num('diameter')
        num('pitch')
        num('height')
        need(f.height / f.pitch <= 200, '螺纹圈数超过 200')
        break
      case 'boolean':
        need(
          ['union', 'subtract', 'intersect'].includes(raw.mode) && validName(raw.target),
          '布尔特征需要有效运算方式及目标零件',
        )
        dependency(raw.target)
        f.mode = raw.mode
        f.target = raw.target
        break
      case 'solidcraft':
        need(
          Array.isArray(raw.commands) &&
            raw.commands.length >= 1 &&
            raw.commands.length <= 80 &&
            raw.commands.every(plain),
          'SolidCraft 需要 1 至 80 项结构化命令',
        )
        f.commands = structuredClone(raw.commands)
        break
    }
    need(instances <= 256, '单个零件的实例数上限为 256')
    for (const key of Object.keys(raw))
      need(Object.hasOwn(f, key) || key === 'suppressed', '特征 ' + kind + ' 不支持参数 ' + key)
    features.push(f)
  }
  need(features.length, '需要至少一个未抑制的特征')
  return features
}
