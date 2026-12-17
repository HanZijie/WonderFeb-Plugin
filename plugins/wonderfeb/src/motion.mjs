import { resolveParts } from './parts.mjs'
import { preview } from './edit.mjs'

// Discrete kinematics, not a continuous collision solver: every position is
// recomputed from the original referenced geometry, never from a prior sample.
export function positions(project, { id, samples = 7 }) {
  if (!Number.isInteger(samples) || samples < 2 || samples > 21) throw Error('采样数限 2 至 21')
  const part = resolveParts(project).find((t) => t.id === id)
  if (!part || !['slider', 'hinge'].includes(part.anchor?.kind))
    throw Error('请选择带滑动或铰链约束的零件')
  if (part.locked) throw Error('该零件已锁定，请先解除锁定')
  const { min, max } = part.anchor
  if (max <= min) throw Error('运动范围为空')
  return Array.from({ length: samples }, (_, i) =>
    i === samples - 1 ? max : min + ((max - min) * i) / (samples - 1),
  )
}
export async function sampleMotion(p, options, build, signal) {
  const rows = [],
    issueCodes = new Set(['SC_CLASH', 'SC_GAP', 'SC_PARTIAL'])
  const { id } = options
  for (const value of positions(p, options)) {
    signal.throwIfAborted()
    const next = preview(p, [{ op: 'set_motion', id, value }])
    const out = await build(next, rows.length)
    const issues = out.issues.filter((issue) => issueCodes.has(issue.code))
    if (issues.some((i) => i.code === 'SC_PARTIAL')) throw Error('行程检查不完整，不能判定全部位置')
    const part = resolveParts(next).find((t) => t.id === id)
    rows.push({
      value,
      pose: [part.x, part.y, part.z, part.rotation],
      violations: issues.length,
      contacts: issues.slice(0, 10).map((i) => i.message),
    })
  }
  return { id, rows, unsafe: rows.filter((o) => o.violations > 0).length }
}
