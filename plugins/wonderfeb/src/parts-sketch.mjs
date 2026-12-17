// Dimension values are data. Parse only a bounded arithmetic grammar, never
// evaluate project text as JavaScript or walk arbitrary object properties.
export function requireValue(value, message) {
  if (!value) throw Error('机械设计 · ' + message)
}
export const plain = (value) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype
export const validName = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value) &&
  !['constructor', '__proto__', 'prototype'].includes(value)
export function numeric(value, lookup, field = '尺寸', min = -10000, max = 10000) {
  let answer = value
  const valid = (x) => typeof x === 'number' && Number.isFinite(x)
  if (typeof value === 'string') {
    const source = value.trim().replace(/^=/, '')
    requireValue(source.length > 0 && source.length <= 240, field + ' 表达式长度不合适')
    const re =
      /\s*(?:(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?(mm|cm|in|deg|°)?|([A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_][A-Za-z_0-9]*)*)|([+*/()\-]))/y
    let pos = 0,
      token
    function advance() {
      if (pos === source.length) {
        token = null
        return
      }
      re.lastIndex = pos
      token = re.exec(source)
      requireValue(token, field + ' 有不支持的字符')
      pos = re.lastIndex
    }
    function atom() {
      const t = token
      requireValue(t, field + ' 缺少参数')
      advance()
      if (t[1]) return Number(t[1] + (t[2] ? 'e' + t[2] : '')) * ({ cm: 10, in: 25.4 }[t[3]] ?? 1)
      if (t[4]) {
        const n = lookup(t[4])
        requireValue(valid(n), '无效引用 ' + t[4])
        return n
      }
      if (t[5] === '-' || t[5] === '+') return (t[5] === '-' ? -1 : 1) * atom()
      requireValue(t[5] === '(', field + ' 语法有误')
      const result = sum()
      requireValue(token?.[5] === ')', field + ' 缺少右括号')
      advance()
      return result
    }
    function product() {
      let v = atom()
      while (token?.[5] === '*' || token?.[5] === '/') {
        const op = token[5]
        advance()
        const n = atom()
        requireValue(op !== '/' || n !== 0, field + ' 不允许除以零')
        v = op === '*' ? v * n : v / n
      }
      return v
    }
    function sum() {
      let v = product()
      while (token?.[5] === '+' || token?.[5] === '-') {
        const op = token[5]
        advance()
        const n = product()
        v += op === '+' ? n : -n
      }
      return v
    }
    advance()
    answer = sum()
    requireValue(!token, field + ' 存在多余字符')
  }
  requireValue(
    valid(answer) && answer >= min && answer <= max,
    field + ' 应在 ' + min + ' 至 ' + max + ' 之间',
  )
  return answer
}
const EPS = 1e-7
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])
function segmentOverlap(a, b, c, d) {
  for (const i of [0, 1])
    if (
      Math.max(a[i], b[i]) + EPS < Math.min(c[i], d[i]) ||
      Math.max(c[i], d[i]) + EPS < Math.min(a[i], b[i])
    )
      return false
  return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0
}
function checkPolygon(points) {
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length]
    area += a[0] * b[1] - a[1] * b[0]
    requireValue(distance(a, b) > 0.001, '轮廓包含零长线段')
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue
      requireValue(!segmentOverlap(a, b, points[j], points[(j + 1) % points.length]), '多边形轮廓自相交')
    }
  }
  requireValue(Math.abs(area) > 0.0001, '草图没有有效面积')
}
// Directed constraints: a and (c,d) drive point b. Iterate to a fixed point
// then check residuals so conflicting constraints cannot silently overwrite.
function constrained(points, constraints, lookup) {
  const point = (i) => {
    requireValue(Number.isInteger(i) && points[i], '草图点索引无效')
    return points[i]
  }
  const equations = constraints.map((c) => {
    requireValue(plain(c), '草图约束无效')
    const a = point(c.a ?? c.index)
    if (c.kind === 'fixed') {
      const x = numeric(c.x ?? a[0], lookup),
        y = numeric(c.y ?? a[1], lookup)
      return [a, () => [x, y]]
    }
    const b = point(c.b)
    const n = () => numeric(c.value, lookup, '约束值')
    if (c.kind === 'horizontal') return [b, () => [b[0], a[1]]]
    if (c.kind === 'vertical') return [b, () => [a[0], b[1]]]
    if (c.kind === 'coincident') return [b, () => [...a]]
    if (c.kind === 'dx' || c.kind === 'dy') {
      const delta = n()
      return [b, () => (c.kind === 'dx' ? [a[0] + delta, b[1]] : [b[0], a[1] + delta])]
    }
    requireValue(
      ['distance', 'angle', 'parallel', 'perpendicular', 'equal'].includes(c.kind),
      '未知草图约束 ' + c.kind,
    )
    const val = ['distance', 'angle'].includes(c.kind) ? n() : null
    const [u, v] = val == null ? [point(c.c), point(c.d)] : [a, b]
    return [
      b,
      () => {
        const length = c.kind === 'distance' ? val : c.kind === 'equal' ? distance(u, v) : distance(a, b)
        const [p, q] = c.kind === 'equal' ? [a, b] : [u, v]
        const theta =
          c.kind === 'angle'
            ? (val * Math.PI) / 180
            : Math.atan2(q[1] - p[1], q[0] - p[0]) + (c.kind === 'perpendicular' ? Math.PI / 2 : 0)
        requireValue(length > EPS, '约束线段长度必须大于零')
        return [a[0] + length * Math.cos(theta), a[1] + length * Math.sin(theta)]
      },
    ]
  })
  for (let step = 0; step < 64; step++) {
    for (const [target, calc] of equations) {
      const [x, y] = calc()
      target[0] = x
      target[1] = y
    }
    if (equations.every(([target, calc]) => distance(target, calc()) < EPS)) return
  }
  requireValue(false, '草图约束冲突或未收敛')
}
export function resolveSketch(sketch, lookup) {
  requireValue(plain(sketch), '需要草图')
  const constraints = sketch.constraints ?? []
  requireValue(Array.isArray(constraints) && constraints.length <= 100, '草图约束最多 100 条')
  const length = (n, label) => numeric(n, lookup, label, 0.01, 2000)
  if (sketch.kind === 'polygon') {
    requireValue(
      Array.isArray(sketch.points) && sketch.points.length >= 3 && sketch.points.length <= 200,
      '多边形需要 3 至 200 个点',
    )
    const points = sketch.points.map((p) => {
      requireValue(Array.isArray(p) && p.length === 2, '草图点需要 x、y')
      return p.map((n) => numeric(n, lookup, '草图坐标', -2000, 2000))
    })
    constrained(points, constraints, lookup)
    for (const p of points) for (const n of p) numeric(n, lookup, '求解后坐标', -2000, 2000)
    checkPolygon(points)
    return { kind: sketch.kind, points }
  }
  requireValue(['rect', 'circle'].includes(sketch.kind), '不支持的草图类型 ' + sketch.kind)
  const params = { ...sketch }
  const seen = new Set()
  for (const c of constraints) {
    requireValue(
      plain(c) &&
        (sketch.kind === 'rect' ? ['width', 'depth', 'radius'] : ['diameter', 'radius']).includes(c.kind),
      '尺寸约束不支持该草图',
    )
    const radius = sketch.kind === 'circle' && c.kind === 'radius'
    const k = radius ? 'diameter' : c.kind
    const value = length(c.value, '约束值') * (radius ? 2 : 1)
    requireValue(!seen.has(k) || params[k] === value, '存在冲突的尺寸约束')
    seen.add(k)
    params[k] = value
  }
  if (sketch.kind === 'circle') return { kind: 'circle', diameter: length(params.diameter, '直径') }
  const width = length(params.width, '草图宽度'),
    depth = length(params.depth, '草图深度')
  const radius = numeric(params.radius ?? 0, lookup, '圆角半径', 0, Math.min(width, depth) / 2)
  return { kind: 'rect', width, depth, radius }
}
export function sizeOf(sketch) {
  if (sketch.kind === 'rect') return { width: sketch.width, depth: sketch.depth }
  if (sketch.kind === 'circle') return { width: sketch.diameter, depth: sketch.diameter }
  const span = (i) =>
    Math.max(...sketch.points.map((p) => p[i])) - Math.min(...sketch.points.map((p) => p[i]))
  return { width: span(0), depth: span(1) }
}
