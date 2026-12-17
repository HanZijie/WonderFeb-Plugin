// Each entry has a fixed SPICE keyword and a numeric default. The UI and
// netlist writer share the same allowlist so project data cannot run commands.
export const modelDefaults = {
  D: { IS: 2.52e-9, N: 1.752, RS: 0.568, CJO: 4e-12, TT: 4e-9, BV: 100 },
  LED: { IS: 1e-20, N: 2, RS: 10, CJO: 20e-12, BV: 5 },
  NPN: { IS: 1e-14, BF: 150, VAF: 100, CJE: 12e-12, CJC: 4e-12, TF: 4e-10 },
  PNP: { IS: 1e-14, BF: 100, VAF: 80, CJE: 12e-12, CJC: 4e-12, TF: 6e-10 },
  NMOS: { VTO: 1.5, KP: 0.05, LAMBDA: 0.01 },
  PMOS: { VTO: -1.5, KP: 0.025, LAMBDA: 0.01 },
  VDC: { V: 5 },
  IDC: { A: 0.001 },
  closed: { R: 0.01 },
}
export const modelPins = {
  D: '1 阳极 · 2 阴极',
  LED: '1 阳极 · 2 阴极',
  NPN: '1 集电极 · 2 基极 · 3 发射极',
  PNP: '1 集电极 · 2 基极 · 3 发射极',
  NMOS: '1 漏极 · 2 栅极 · 3 源极',
  PMOS: '1 漏极 · 2 栅极 · 3 源极',
  VDC: '1 正极 · 2 负极',
  IDC: '从引脚 1 流向引脚 2',
}
export function modelOf(c) {
  if (c.spice?.type && c.spice.type !== 'auto') return c.spice.type
  return ['R', 'L', 'C', 'D', 'LED'].includes(c.kind) ? c.kind : c.kind === 'SW' ? 'open' : 'off'
}
