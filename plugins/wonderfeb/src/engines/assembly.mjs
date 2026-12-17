import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { context } from './runtime.mjs'
import * as kernel from './solidcraft.mjs'
import * as mechanical from './mechanical.mjs'
import * as kicad from './kicad.mjs'
import { preview } from '../edit.mjs'
import { check, ratsnest } from '../analysis.mjs'
import { sampleMotion } from '../motion.mjs'
import { resolveParts } from '../parts.mjs'

export const probe = kernel.probe
export function designChanges(project, ops) {
  const p = preview(project, ops)
  const reports = check(p)
  return { project: p, issues: reports }
}
async function child(ctx, name) {
  const dir = join(ctx.dir, name)
  await mkdir(dir, { recursive: true })
  return context(dir, ctx.signal)
}
function assembleMetrics(result, project) {
  return {
    ...result.metrics,
    独立零件: resolveParts(project).length,
    未连接: ratsnest(project).length,
    关联开孔: project.mechanical?.openings?.length || 0,
  }
}
export async function run(engine, project, options = {}, ctx) {
  const { operations = [], clearance = 0, chord = 0.04 } = options
  if (!Array.isArray(operations) || operations.length > 500) throw Error('变更命令必须为数组')
  const changed = !!operations.length
  const p = changed ? preview(project, operations) : project
  const settings = { clearance, chord, includeHidden: true }
  const result = await kernel.run('solidcraft', p, settings, await child(ctx, 'new'))
  const issues = [...(result.issues || [])]
  const warnings = [...(result.warnings || [])]
  const metrics = assembleMetrics(result, p)
  const checks = []
  let previousMeshes
  if (changed) {
    try {
      const prev = await kernel.run('solidcraft', project, settings, await child(ctx, 'old'))
      previousMeshes = prev.meshes
    } catch (e) {
      ctx.signal.throwIfAborted()
      warnings.push('无法重建修改前模型 · ' + e.message)
    }
  }
  for (const report of check(p).filter((r) => r.domain !== 'Assembly')) {
    issues.push({ ...report, message: '快速检查 · ' + report.message })
  }
  if (options.verify !== false) {
    const steps = [
      ['freecad', mechanical],
      ['kicad-drc', kicad],
    ]
    if (!p.components.some((c) => c.pads.length && c.kind !== 'VIA')) steps.pop()
    for (const [key, adapter] of steps) {
      ctx.signal.throwIfAborted()
      try {
        const out = await adapter.run(key, p, { clearance }, await child(ctx, key))
        checks.push({ engine: key, summary: out.summary, metrics: out.metrics })
        for (const row of out.issues || []) issues.push({ ...row, message: key + ' · ' + row.message })
        for (const text of out.warnings || []) warnings.push(key + ' · ' + text)
      } catch (e) {
        ctx.signal.throwIfAborted()
        issues.push({
          severity: 'warning',
          code: 'NOT_CHECKED',
          message: key + ' 未完成 · ' + e.message.slice(0, 320),
          refs: [],
        })
      }
    }
  }
  let motion
  if (options.motion) {
    motion = await sampleMotion(
      p,
      options.motion,
      async (next, i) => kernel.run('solidcraft', next, settings, await child(ctx, 'step-' + i)),
      ctx.signal,
    )
    metrics['行程采样位置'] = motion.rows.length
    metrics['有干涉或间隙违规的位置'] = motion.unsafe
    if (motion.unsafe)
      issues.push({
        severity: 'error',
        code: 'MOTION_CONFLICT',
        message: '行程采样中 ' + motion.unsafe + ' 处存在干涉或间隙违规',
        refs: [motion.id],
      })
    warnings.push('仅检查离散位置，采样点间可能仍有干涉。')
  }
  const summary =
    'SolidCraft · ' +
    (changed ? operations.length + ' 项变更预览' : '当前版本重建') +
    ' · ' +
    issues.length +
    ' 项待核对'
  return {
    ...result,
    summary,
    metrics,
    checks,
    warnings,
    issues,
    motion,
    ...(changed ? { candidate: p, previousMeshes } : {}),
  }
}
