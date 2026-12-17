// Preliminary plots for WonderFeb's rectangular two-layer, circular-pad model.
// All files share the same origin, including the bottom and drill files.
// Format references: https://www.ucamco.com/en/gerber/downloads/
import { padAt, bounds } from './geometry.mjs'
import { check } from './analysis.mjs'

const scale = 1e6
const maskExpansion = 0.05
const ink = 0.15
const digits = (x) => {
  const q = Math.round(x * scale)
  if (!Number.isFinite(q) || Math.abs(q) >= 1e10) throw Error('坐标超出 Gerber 4.6 格式范围')
  return String(q)
}
function size(diameter) {
  if (!Number.isFinite(diameter) || diameter < 1 / scale) throw Error('印制或钻孔直径无法以 6 位小数表示')
  return diameter.toFixed(6)
}

function layer(board, fn, negative = false) {
  const tools = new Map(),
    commands = []
  const xy = ([x, y]) => 'X' + digits(x) + 'Y' + digits(board.depth - y)
  let active
  function use(diameter) {
    const key = size(diameter)
    if (!tools.has(key)) tools.set(key, tools.size + 10)
    if (active !== key) commands.push('D' + tools.get(key) + '*')
    active = key
  }
  return {
    flash(point, diameter) {
      use(diameter)
      commands.push(xy(point) + 'D03*')
    },
    path(points, width) {
      use(width)
      let last
      for (const p of points) {
        const here = xy(p)
        if (here !== last) commands.push(here + (last ? 'D01*' : 'D02*'))
        last = here
      }
    },
    text() {
      if (!commands.length) return ''
      return [
        'G04 WonderFeb - PRELIMINARY - review required*',
        'G04 #@! TF.FileFunction,' + fn + '*',
        'G04 #@! TF.FilePolarity,' + (negative ? 'Negative' : 'Positive') + '*',
        '%FSLAX46Y46*%',
        '%MOMM*%',
        '%LPD*%',
        ...Array.from(tools, ([d, id]) => '%ADD' + id + 'C,' + d + '*%'),
        'G01*',
        ...commands,
        'M02*',
        '',
      ].join('\n')
    },
  }
}

function excellon(board, holes, plated) {
  if (!holes.length) return ''
  const tools = new Map()
  for (const {
    center: [x, y],
    diameter,
  } of holes) {
    const key = size(diameter)
    if (!tools.has(key)) tools.set(key, [])
    const coordinate = (v) => (Number(digits(v)) / scale).toFixed(6)
    tools.get(key).push('X' + coordinate(x) + 'Y' + coordinate(board.depth - y))
  }
  const cuts = [],
    definitions = []
  for (const [d, points] of tools) {
    const id = 'T' + String(definitions.length + 1).padStart(2, '0')
    definitions.push(id + 'C' + d)
    cuts.push(id, ...points)
  }
  return [
    'M48',
    '; WonderFeb - PRELIMINARY - review required',
    '; #@! TF.FileFunction,' + (plated ? 'Plated,1,2,PTH' : 'NonPlated,1,2,NPTH') + ',Drill',
    'METRIC',
    'G90',
    ...definitions,
    '%',
    'G05',
    ...cuts,
    'M30',
    '',
  ].join('\n')
}

// Original single-stroke glyphs on a 4 x 6 grid. Every two digits are a point.
// Using vector paths avoids relying on the viewer's text rendering or fonts.
const glyph = {
  A: '062046 1444',
  B: '06003041423303 3344453606',
  C: '4130100105163645',
  D: '06002041452606',
  E: '40000646 0333',
  F: '060040 0333',
  G: '41301001051636454323',
  H: '0006 4046 0343',
  I: '0040 2026 0646',
  J: '004045361605',
  K: '0006 400346',
  L: '000646',
  M: '0600234046',
  N: '06004640',
  O: '103041453616050110',
  P: '06003041423303',
  Q: '103041453616050110 2446',
  R: '06003041423303 2346',
  S: '413010010213334445361605',
  T: '0040 2026',
  U: '000516364540',
  V: '002640',
  W: '0006234640',
  X: '0046 4006',
  Y: '002340 2326',
  Z: '00400646',
  0: '103041453616050110 0541',
  1: '022026 0646',
  2: '01103041420646',
  3: '004023334445361605',
  4: '40300444 4046',
  5: '400003134344453606',
  6: '4030010516364544331304',
  7: '004016',
  8: '103041423313020110 1304051636454433',
  9: '4233130201103041453606',
  '-': '0343',
  _: '0646',
}

function legend(project, layer, openings) {
  const { width, depth } = project.board
  const components = project.components.filter((c) => c.kind !== 'HOLE' && c.kind !== 'VIA')
  const blocked = components.map(bounds)
  const omitted = []
  const margin = 0.35,
    gap = 0.2 + ink / 2
  for (const {
    center: [x, y],
    diameter,
  } of openings) {
    const r = diameter / 2
    blocked.push({ left: x - r, right: x + r, top: y - r, bottom: y + r })
  }
  // Clip each axis-aligned outline to the board and around all mask openings.
  function outline(from, to, fixed, horizontal) {
    const [along, across] = horizontal ? [width, depth] : [depth, width]
    if (fixed < margin || fixed > across - margin) return
    let intervals = [[Math.max(margin, from), Math.min(along - margin, to)]]
    for (const {
      center: [x, y],
      diameter,
    } of openings) {
      const r = diameter / 2 + gap,
        delta = (horizontal ? y : x) - fixed
      if (Math.abs(delta) >= r) continue
      const center = horizontal ? x : y,
        offset = Math.sqrt(r * r - delta * delta)
      const lo = center - offset,
        hi = center + offset
      intervals = intervals.flatMap(([a, b]) => {
        if (a >= hi || b <= lo) return [[a, b]]
        return [
          [a, lo],
          [hi, b],
        ].filter(([l, u]) => u - l >= 0.3)
      })
    }
    for (const [a, b] of intervals) {
      if (b - a >= 0.3)
        layer.path(
          horizontal
            ? [
                [a, fixed],
                [b, fixed],
              ]
            : [
                [fixed, a],
                [fixed, b],
              ],
          ink,
        )
    }
  }
  for (const c of components) {
    const { left: l, right: r, top: t, bottom: b } = bounds(c)
    for (const y of [t, b]) outline(l, r, y, true)
    for (const x of [l, r]) outline(t, b, x, false)
    const text = c.ref.toUpperCase()
    const unit = 0.18,
      h = 6 * unit,
      w = (6 * text.length - 2) * unit
    const locations = [
      [c.x - w / 2, t - h - 0.5],
      [c.x - w / 2, b + 0.5],
      [l - w - 0.5, c.y - h / 2],
      [r + 0.5, c.y - h / 2],
    ]
    const location = locations.find(
      ([x, y]) =>
        x >= margin &&
        x + w <= width - margin &&
        y >= margin &&
        y + h <= depth - margin &&
        !blocked.some(
          (box) =>
            box.right > x - 0.4 &&
            box.left < x + w + 0.4 &&
            box.bottom > y - 0.4 &&
            box.top < y + h + 0.4,
        ),
    )
    if (!location || [...text].some((ch) => !glyph[ch])) {
      omitted.push(c.ref)
      continue
    }
    const [x, y] = location
    blocked.push({ left: x, top: y, right: x + w, bottom: y + h })
    for (const [i, ch] of [...text].entries()) {
      for (const stroke of glyph[ch].split(' ')) {
        layer.path(
          stroke.match(/../g).map(([u, v]) => [x + (i * 6 + Number(u)) * unit, y + Number(v) * unit]),
          ink,
        )
      }
    }
  }
  return omitted
}

import { isShaped } from './outline.mjs'
export function fabrication(project) {
  if (project.board.stackup?.copper.length > 2 || project.board.zones?.length)
    throw Error('旧版制板预览无法保留内层和铺铜，请使用 KiCad 或工程备份')
  if (isShaped(project.board)) throw Error('旧版制板预览不支持异形板，请使用工程备份。')
  const { board, components, traces } = project
  const front = layer(board, 'Copper,L1,Top'),
    back = layer(board, 'Copper,L2,Bot')
  const topMask = layer(board, 'Soldermask,Top', true),
    bottomMask = layer(board, 'Soldermask,Bot', true)
  const paste = layer(board, 'Paste,Top'),
    silk = layer(board, 'Legend,Top')
  const profile = layer(board, 'Profile,NP')
  const pth = [],
    npth = [],
    openings = []
  function mask(center, diameter, both) {
    const opening = diameter + 2 * maskExpansion
    topMask.flash(center, opening)
    if (both) bottomMask.flash(center, opening)
    openings.push({ center, diameter: opening })
  }
  for (const c of components) {
    if (c.kind === 'HOLE') {
      const center = [c.x, c.y]
      npth.push({ center, diameter: c.w })
      mask(center, c.w, true)
      continue
    }
    for (const p of c.pads) {
      const center = padAt(c, p)
      front.flash(center, p.diameter)
      mask(center, p.diameter, p.drill > 0)
      if (p.drill > 0) {
        back.flash(center, p.diameter)
        pth.push({ center, diameter: p.drill })
      } else paste.flash(center, p.diameter)
    }
  }
  for (const t of traces) (t.layer === 'B' ? back : front).path(t.points, t.width)
  const { width, depth, thickness } = board
  profile.path(
    [
      [0, depth],
      [width, depth],
      [width, 0],
      [0, 0],
      [0, depth],
    ],
    0.05,
  )
  const omitted = legend(project, silk, openings)
  const files = {}
  for (const [ext, plot] of Object.entries({
    gtl: front,
    gbl: back,
    gts: topMask,
    gbs: bottomMask,
    gtp: paste,
    gto: silk,
    gko: profile,
  })) {
    const text = plot.text()
    if (text) files['WonderFeb.' + ext] = text
  }
  if (pth.length) files['WonderFeb-PTH.drl'] = excellon(board, pth, true)
  if (npth.length) files['WonderFeb-NPTH.drl'] = excellon(board, npth, false)
  const errors = check(project)
  const failures = errors.filter((i) => i.severity === 'error').length
  files['README.txt'] =
    [
      'WonderFeb 制板预览 · 仅供工程复核，未经生产验证',
      'PCB ' + width + ' × ' + depth + ' mm，板厚 ' + thickness + ' mm。',
      '本次检查发现 ' +
        failures +
        ' 项错误和 ' +
        (errors.length - failures) +
        ' 项提示。请在工作台复核，导出不会修正布线或封装。',
      '所有图层均从顶面俯视，原点在板框左下角，X 向右，Y 向上。底层未镜像。',
      'Gerber RS-274X 采用毫米绝对坐标，4 位整数和 6 位小数，省略前导零。空层省略。',
      'GTL / GBL 为顶层和底层铜箔。GKO 为矩形非镀边板框，按 0.05 mm 线的中心取轮廓。',
      'GTS / GBS 为双面阻焊开窗，圆焊盘和安装孔各向外扩 ' + maskExpansion + ' mm。',
      'GTP 为顶层贴片焊盘的等大焊膏开口。没有底面贴片和底面丝印。',
      'GTO 为顶层本体轮廓与大写位号，标注避开开窗。请单独核对极性与第一引脚。',
      omitted.length ? '因空间或字形限制省略的位号有 ' + omitted.join('、') + '。' : '',
      'Excellon 钻孔采用毫米十进制绝对坐标，PTH 含 ' +
        pth.length +
        ' 个镀通孔，NPTH 含 ' +
        npth.length +
        ' 个非镀安装孔。',
      '这些文件使用简化圆形焊盘。请在独立 CAM 查看器中叠图核对，并向板厂确认孔径、焊环、阻焊桥、焊膏缩减和工艺要求。',
    ]
      .filter(Boolean)
      .join('\n') + '\n'
  return files
}
