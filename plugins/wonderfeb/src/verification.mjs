import { sameScope } from './scope.mjs'
// Pure shared verdicts for the workbench and MCP. A completed process only
// means we received an output. Its rule report or acceptance test decides.
import { reviewIds } from './engines/catalog.mjs'

export const subjects = {
  solidcraft: '参数化装配',
  'kicad-erc': '电气连接与驱动',
  'kicad-drc': 'PCB 设计规则',
  'kicad-tools': '铜层连通性',
  tscircuit: '引脚与网络映射',
  ngspice: '仿真电压指标',
  cadquery: '实体与装配间隙',
  freecad: '装配干涉复核',
  stepup: '板形与装配复核',
  freerouting: '自动布线',
}
export const labels = {
  passed: '通过',
  failed: '未通过',
  warning: '需确认',
  unrated: '未判定',
  missing: '未检查',
  stale: '需重测',
  queued: '排队中',
  running: '检查中',
  cancelled: '已取消',
  error: '执行失败',
  incomplete: '结果不全',
  candidate: '候选方案',
  calculated: '已计算',
  loading: '读取中',
  offline: '状态不可用',
  unsaved: '未保存',
}
export const pending = (job) => job?.state === 'queued' || job?.state === 'running'
export function verdict(job) {
  if (!job) return 'missing'
  if (pending(job) || job.state === 'cancelled') return job.state
  if (job.state === 'failed') return 'error'
  const counts = job.counts
  if (
    job.state !== 'done' ||
    !['errors', 'warnings'].every((k) => Number.isInteger(counts?.[k]) && counts[k] >= 0)
  )
    return 'incomplete'
  const acceptance = job.acceptance || job.result?.acceptance
  if (counts.errors || acceptance?.status === 'failed') return 'failed'
  if (counts.warnings) return 'warning'
  if (job.engine === 'ngspice' && acceptance?.status !== 'passed') return 'unrated'
  if (job.engine === 'freerouting' || job.options?.operations?.length || job.options?.add?.length)
    return 'candidate'
  if (!reviewIds.includes(job.engine)) return 'calculated'
  return 'passed'
}
export function describe(job, kind = verdict(job)) {
  const test = job?.acceptance || job?.result?.acceptance
  if (job?.engine === 'ngspice' && job.state === 'done') {
    if (test?.message) return test.message
    if (kind === 'unrated') return '已计算波形，未设置验收范围'
  }
  return job?.summary || '等待运行'
}
export function batchesFor(runs, id) {
  const batches = new Map()
  for (const run of runs) {
    if (run.id !== id || !run.batch || !reviewIds.includes(run.engine)) continue
    if (!batches.has(run.batch)) batches.set(run.batch, [])
    batches.get(run.batch).push(run)
  }
  return [...batches.values()].sort((a, b) => b[0].created.localeCompare(a[0].created))
}
// A historical batch must never contribute results to another revision.
// Standalone jobs only describe their own run, not an entire review.
export function reviewStatus(runs, project, batch) {
  const groups = batchesFor(
    project.scope ? runs.filter((r) => sameScope(r.options?.scope, project.scope)) : runs,
    project.id,
  )
  const group = batch
    ? groups.find((g) => g[0].batch === batch)
    : groups.find((g) => g[0].revision === project.revision)
  const anchor = group?.[0]
  const previous = groups[0]
  const stale = !!anchor && anchor.revision !== project.revision
  const items = reviewIds.map((engine) => {
    const matching = group?.filter((r) => r.engine === engine) || []
    const job = matching[0]
    const invalid =
      matching.length > 1 ||
      (job &&
        (job.revision !== anchor.revision ||
          (job.digest && anchor.digest && job.digest !== anchor.digest)))
    const status = invalid ? 'incomplete' : verdict(job)
    return {
      engine,
      subject: subjects[engine],
      job: invalid ? null : job,
      status,
      message: invalid ? '运行记录不一致' : describe(job, status),
    }
  })
  const count = (...states) => items.filter((i) => states.includes(i.status)).length
  const passed = count('passed'),
    failed = count('failed'),
    warnings = count('warning'),
    unrated = count('unrated')
  const remaining = count('missing', 'incomplete', 'error', 'cancelled')
  const running = count('queued', 'running')
  const total = items.length
  const completed = total - running - remaining
  const finished = !!anchor && !running
  const state = stale
    ? 'stale'
    : !anchor
      ? previous
        ? 'stale'
        : 'missing'
      : running
        ? 'running'
        : failed
          ? 'failed'
          : remaining
            ? 'incomplete'
            : warnings
              ? 'warning'
              : unrated
                ? 'unrated'
                : passed === total
                  ? 'passed'
                  : 'incomplete'
  const title = {
    passed: '全部 ' + total + ' 项检查通过',
    failed: failed + ' 项未通过',
    warning: passed + ' 项通过，' + warnings + ' 项需确认',
    unrated: passed + ' 项检查通过，仿真未判定',
    stale: stale ? '历史结果 · v' + anchor.revision : '设计已更新，需重新验证',
    incomplete: '验证尚未完成',
    missing: '当前版本尚未验证',
    running: '正在验证 · ' + (total - running) + ' / ' + total + ' 项已结束',
  }[state]
  const compact = {
    passed: total + ' 项通过',
    failed: failed + ' 项未通过',
    warning: warnings + ' 项需确认',
    unrated: passed + '/' + total + ' 通过',
    stale: '需重测',
    incomplete: '未完成',
    missing: '未复核',
    running: '验证中 ' + (total - running) + '/' + total,
  }[state]
  return {
    state,
    title,
    compact,
    batch: anchor?.batch,
    revision: anchor?.revision ?? project.revision,
    previousRevision: previous?.[0]?.revision,
    stale,
    passed,
    failed,
    warnings,
    unrated,
    remaining,
    running,
    total,
    completed,
    finished,
    items,
    created: anchor?.created,
    ended: finished
      ? group
          .map((r) => r.ended)
          .filter(Boolean)
          .sort()
          .at(-1)
      : null,
  }
}
