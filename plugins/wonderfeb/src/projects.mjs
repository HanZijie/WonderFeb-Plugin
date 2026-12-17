import { padAt } from './geometry.mjs'
const pin = (x, y, diameter = 1.4, drill = 0) => ({ x, y, diameter, drill, net: '' })
const row = (n, step = 2.54) =>
  Array.from({ length: n }, (_, i) => pin(0, (i - (n - 1) / 2) * step, 1.8, 1))
const pair = [pin(-1.6, 0), pin(1.6, 0)]
const soic = Array.from({ length: 8 }, (_, i) =>
  pin(i < 4 ? -2.9 : 2.9, ((i < 4 ? i : 7 - i) - 1.5) * 1.27, 0.85),
)
export const library = [
  ['R', 'R', '电阻', '10k', 3.2, 1.6, 0.6, pair],
  ['C', 'C', '电容', '100nF', 3.2, 1.6, 1.2, pair],
  ['L', 'L', '电感', '1mH', 4.5, 3.2, 2.8, [pin(-2.2, 0, 1.8), pin(2.2, 0, 1.8)]],
  ['LED', 'D', '指示灯', 'Green', 3.2, 1.6, 1.1, pair],
  ['D', 'D', '二极管', 'Diode', 3.2, 1.6, 1.1, pair],
  ['IC', 'U', '集成电路', 'SOIC-8', 5, 5, 1.75, soic],
  ['HEADER', 'J', '排针 · 2P', '1×02', 2.54, 5.08, 8.5, row(2)],
  ['HEADER', 'J', '排针 · 3P', '1×03', 2.54, 7.62, 8.5, row(3)],
  ['HEADER', 'J', '排针 · 6P', '1×06', 2.54, 15.24, 8.5, row(6)],
  ['HEADER', 'TP', '测试点', 'Test point', 1.8, 1.8, 0.1, [pin(0, 0, 1.8, 0.8)]],
  ['SW', 'SW', '按键', 'Tactile', 6, 6, 4.5, [pin(-3.6, 0), pin(3.6, 0)]],
  ['USB', 'J', 'USB 供电模块', 'USB 5V', 9, 8, 3.5, [pin(4, -1.5), pin(4, 1.5)]],
  [
    'DISPLAY',
    'DS',
    '显示模块',
    'OLED',
    27,
    19,
    5,
    [-3.81, -1.27, 1.27, 3.81].map((x) => pin(x, -8, 1.8, 1)),
  ],
  ['HOLE', 'H', '安装孔', 'M3', 3.2, 3.2, 0, []],
  ['CUSTOM', 'X', '自定义封装', 'Custom', 5, 4, 2, pair],
  ['VIA', 'VIA', '过孔', 'Via', 1, 1, 0, [pin(0, 0, 1, 0.4)]],
].map(([kind, prefix, label, value, w, d, h, pads], index) => ({
  kind,
  prefix,
  label,
  value,
  w,
  d,
  h,
  pads,
  index,
}))
export const defaultBoard = {
  width: 64,
  depth: 40,
  thickness: 1.6,
  clearance: 0.2,
  minWidth: 0.2,
  edgeClearance: 0.4,
}
export const defaults = {
  enabled: true,
  width: 68,
  depth: 44,
  height: 16,
  wall: 2,
  standoff: 3,
  margin: 1,
}
export function newComponent(project, index, x, y, nets = []) {
  const { kind, prefix, value, w, d, h, pads } = library[index]
  let n = 1
  while (project.components.some((c) => c.ref === prefix + n)) n++
  let cell = 0
  while (
    project.components.some(
      (c) => Math.abs(c.sx - 62 * (cell % 4)) < 50 && Math.abs(c.sy - 44 * Math.floor(cell / 4)) < 33,
    )
  )
    cell++
  return {
    kind,
    ref: prefix + n,
    value,
    w,
    d,
    h,
    x,
    y,
    rotation: 0,
    sx: 62 * (cell % 4),
    sy: 44 * Math.floor(cell / 4),
    pads: pads.map((pad, i) => ({ ...pad, net: nets[i] || '' })),
  }
}
export function makeProject(name = '双通道低通滤波板', template = 'filter') {
  const p = {
    name,
    board: { ...defaultBoard },
    enclosure: { ...defaults },
    components: [],
    traces: [],
    simulation: { source: 'IN_A', probe: 'OUT_A', voltage: 3.3, durationMs: 12 },
  }
  if (template === 'blank') return p
  function add(index, x, y, nets = [], rotation = 0, value, sx, sy) {
    const c = newComponent(p, index, x, y, nets)
    if (value) c.value = value
    c.rotation = rotation
    if (sx != null) Object.assign(c, { sx: (sx * 44) / 62, sy })
    p.components.push(c)
    return c
  }
  const contact = (c, i = 0) => padAt(c, c.pads[i])
  function route(net, points, layer = 'F', width = 0.5) {
    p.traces.push({ id: 'T' + (p.traces.length + 1), net, layer, width, points })
  }
  if (template === 'filter') {
    for (const [k, ch] of ['A', 'B'].entries()) {
      const y = 9 + k * 16,
        s = k * 124
      const input = 'IN_' + ch,
        mid = 'RC_' + ch,
        out = 'OUT_' + ch
      const a = add(6, 6, y + 1.27, [input, 'GND'], 0, 'IN ' + ch, 0, s)
      const r = add(0, 16, y, [input, mid], 0, k ? '4.7k' : '10k', 62, s)
      const cap = add(1, 25, y + 3, [mid, 'GND'], 90, '100nF', 124, s + 42)
      const r2 = add(0, 32, y, [mid, out], 0, '4.7k', 186, s)
      const cap2 = add(1, 40, y + 3, [out, 'GND'], 90, '100nF', 248, s + 42)
      const load = add(0, 48, y + 3, [out, 'GND'], 90, '47k', 310, s + 42)
      const b = add(6, 58, y + 1.27, [out, 'GND'], 0, 'OUT ' + ch, 372, s)
      const tp = add(9, 22, y - 3, [mid], 0, mid, 124, s - 42)
      const tp2 = add(9, 44, y - 3, [out], 0, out, 248, s - 42)
      route(input, [contact(a), [9, y], [10, y - 1], [12.5, y - 1], [13.5, y], contact(r)])
      route(mid, [contact(r, 1), [23.6, y], contact(cap)])
      route(mid, [contact(cap), [26.4, y], contact(r2)])
      route(mid, [contact(tp), [22, y - 1.6], [23.6, y]], 'F', 0.35)
      route(out, [contact(r2, 1), [38.6, y], contact(cap2)])
      route(out, [contact(cap2), [41.4, y], [46.6, y], contact(load)])
      route(out, [contact(load), [49.4, y], contact(b)])
      route(out, [contact(tp2), [44, y]], 'F', 0.35)
      route('GND', [contact(a, 1), [10, y + 6.54], [23.06, y + 6.54], contact(cap, 1)], 'F', 0.65)
      route('GND', [contact(cap, 1), [27, y + 6.6], [38, y + 6.6], contact(cap2, 1)], 'F', 0.65)
      route('GND', [contact(cap2, 1), [42, y + 6.6], [46, y + 6.6], contact(load, 1)], 'F', 0.65)
      route('GND', [contact(load, 1), [50, y + 6.6], [53.94, y + 6.6], contact(b, 1)], 'F', 0.65)
    }
    route(
      'GND',
      [
        [6, 11.54],
        [6, 15],
        [8, 17],
        [8, 25.54],
        [6, 27.54],
      ],
      'B',
      0.7,
    )
    route(
      'GND',
      [
        [58, 11.54],
        [58, 15],
        [56, 17],
        [56, 25.54],
        [58, 27.54],
      ],
      'B',
      0.7,
    )
  } else if (template === 'transistor') {
    const supply = add(6, 8, 9, ['VCC', 'GND'], 0, '5V', 0, -44)
    supply.spice = { type: 'VDC', params: { V: 5 } }
    supply.pads[0].pinType = 'power_out'
    supply.pads[1].pinType = 'power_out'
    add(6, 8, 28, ['VIN', 'GND'], 0, 'Input', 0, 44)
    add(0, 20, 28, ['VIN', 'BASE'], 0, '10k', 62, 44)
    const q = add(14, 34, 21, ['VOUT', 'BASE', 'GND'], 0, 'NPN', 124, 44)
    q.ref = 'Q1'
    q.spice = { type: 'NPN', params: { BF: 150 } }
    q.w = 5
    q.d = 5
    q.h = 4
    q.pads = [
      [-1.27, -1.27],
      [1.27, -1.27],
      [0, 1.27],
    ].map(([x, y], i) => ({ ...pin(x, y, 1.65, 0.8), net: ['VOUT', 'BASE', 'GND'][i] }))
    add(0, 34, 10, ['VCC', 'VOUT'], 90, '2.2k', 124, -44)
    add(6, 54, 21, ['VOUT', 'GND'], 0, 'Output', 186, 44)
    p.simulation = { source: 'VIN', probe: 'VOUT', voltage: 3.3, durationMs: 4 }
  } else if (template === 'display') {
    add(11, 5, 20, ['5V', 'GND'])
    add(5, 21, 20, ['GND', 'SDA', 'SCL', 'RESET', '5V', 'TX', 'RX', 'GND'])
    add(12, 45, 17, ['GND', '5V', 'SCL', 'SDA'])
    add(7, 28, 32, ['GND', 'TX', 'RX'], 90)
    add(0, 15, 10, ['5V', 'LED'], 0, '1k')
    add(3, 24, 10, ['LED', 'GND'])
    add(1, 15, 26, ['5V', 'GND'])
    add(10, 45, 32, ['RESET', 'GND'])
    add(0, 32, 6, ['5V', 'RESET'])
    add(1, 26, 15, ['RESET', 'GND'])
    p.simulation = { source: '5V', probe: 'RESET', voltage: 5, durationMs: 5 }
  } else throw Error('未知模板')
  for (const x of [4, 60]) for (const y of [4, 36]) add(13, x, y)
  return p
}
