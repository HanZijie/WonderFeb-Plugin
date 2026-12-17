import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import { pending, verdict, reviewStatus } from './verification.mjs'
import { scopeInput } from './product-tools.mjs'

import { engineIds, reviewIds } from './engines/catalog.mjs'
import { resolvedBoard as input, readiness, targets } from './check-readiness.mjs'
import { check, simulate } from './analysis.mjs'

const id = z.string().uuid(),
  revision = z.number().int().positive()
const net = z.string().min(1).max(48),
  timeout = z.number().int().min(0).max(300000)
const options = z
  .object({
    mode: z.enum(['tran', 'op', 'ac', 'dc']).optional(),
    source: net.optional(),
    probe: net.optional(),
    probes: z.array(net).max(6).optional(),
    voltage: z.number().optional(),
    wave: z.enum(['step', 'sine', 'pulse']).optional(),
    temperature: z.number().optional(),
    frequency: z.number().optional(),
    duty: z.number().optional(),
    durationMs: z.number().optional(),
    startHz: z.number().optional(),
    endHz: z.number().optional(),
    startV: z.number().optional(),
    endV: z.number().optional(),
  })
  .strict()
const base = { id, revision, task: z.string().min(1).optional(), scope: scopeInput }
function brief(run) {
  const {
    job,
    id,
    revision,
    engine,
    options,
    state,
    summary,
    counts,
    result,
    acceptance,
    batch,
    version,
  } = run
  return {
    job,
    id,
    revision,
    engine,
    version,
    scope: options?.scope,
    options,
    batch,
    state,
    verdict: verdict(run),
    summary,
    counts,
    metrics: result?.metrics,
    acceptance: acceptance ?? result?.acceptance,
    warnings: result?.warnings,
    issues: result?.issues?.slice(0, 60),
    issueCount: result?.issues?.length,
  }
}
async function waitFor(id, job, waitMs, ctx) {
  const path = 'projects/' + id + '/runs/' + job
  const end = Date.now() + waitMs
  let run
  do {
    run = await ctx.request(path + '?detail=0')
    if (!pending(run)) return ctx.request(path)
    if (Date.now() >= end) break
    await delay(Math.min(300, end - Date.now()))
  } while (true)
  return run
}
async function start(p, engine, opts, waitMs, ctx) {
  const run = await ctx.request('projects/' + p.id + '/runs', {
    revision: p.revision,
    scope: p.scope,
    engine,
    options: opts,
  })
  return waitMs === 0 ? run : waitFor(p.id, run.job, waitMs, ctx)
}
function station(run, full = false) {
  const result = brief(run)
  if (run.result?.chart) {
    const { axis, unit, mode, x, series } = run.result.chart
    result.waveform = full
      ? run.result.chart
      : {
          axis,
          unit,
          mode,
          samples: x.length,
          first: x[0],
          last: x.at(-1),
          channels: series.map((s) => ({
            name: s.name,
            unit: s.unit,
            first: s.values[0],
            last: s.values.at(-1),
          })),
        }
  }
  return result
}
const csvCell = (x) =>
  typeof x === 'number'
    ? String(x)
    : '"' + (/^[=+@-]/.test(x) ? "'" : '') + String(x).replaceAll('"', '""') + '"'
const checkBase = {
  ...base,
  strictPins: z.boolean().default(false),
  options: z.record(z.string(), z.unknown()).default({}),
}
const noStart = (report) => ({
  id: report.id,
  revision: report.revision,
  scope: report.scope,
  started: false,
  state: 'blocked',
  preflight: report,
})
function selected(target, opts) {
  if ((target === 'all' || target === 'review') && Object.keys(opts).length)
    throw Error('请为单个检查目标设置临时参数')
  return target === 'all' ? targets : target === 'review' ? reviewIds : [target]
}
async function runCheck(a, ctx) {
  const p = input(a, ctx.store())
  if (a.target === 'ngspice') options.parse(a.options)
  const report = await readiness(p, selected(a.target, a.options), a.options, ctx, a)
  if (!report.canRun) return noStart(report)
  const meta = { id: p.id, revision: p.revision, scope: p.scope, preflight: report, started: true }
  if (a.target === 'quick') {
    const issues = check(p)
    return {
      ...meta,
      state: 'done',
      verdict: issues.some((i) => i.severity === 'error')
        ? 'failed'
        : issues.length
          ? 'warning'
          : 'passed',
      issues,
    }
  }
  if (a.target === 'quick_simulation') {
    try {
      const data = simulate({ ...p, simulation: { ...p.simulation, ...a.options } })
      const { timeMs, volts, dc, warnings } = data
      return {
        ...meta,
        state: 'done',
        verdict: 'calculated',
        samples: volts.length,
        dc,
        finalV: volts.at(-1),
        atMs: timeMs.at(-1),
        warnings,
        ...(a.full ? { timeMs, volts } : {}),
      }
    } catch (e) {
      return { ...meta, state: 'failed', verdict: 'error', reason: e.message }
    }
  }
  if (a.target === 'review') return { ...meta, ...(await review(p, a, ctx)) }
  const run = await start(p, a.target, a.options, a.waitMs, ctx)
  return { ...meta, ...station(run, a.full), candidate: !!run.result?.candidate }
}
export const commands = {
  preflight: {
    summary: '先查检查条件、缺失引脚、模型、有效网络、规则和引擎，列出可执行的下一步',
    schema: z
      .object({
        ...checkBase,
        revision: revision.optional(),
        target: z.enum([...targets, 'all', 'review']).default('all'),
        probeEngines: z.boolean().default(true),
      })
      .strict(),
    run(a, ctx) {
      const p = input(a, ctx.store())
      if (a.target === 'ngspice') options.parse(a.options)
      return readiness(p, selected(a.target, a.options), a.options, ctx, a)
    },
  },
  run_check: {
    summary: '先预检，再启动内置检查、快速仿真、指定引擎或八项复核，条件不足不排队',
    schema: z
      .object({
        ...checkBase,
        target: z.enum([...targets, 'review']),
        waitMs: timeout.default(90000),
        full: z.boolean().default(false),
      })
      .strict(),
    run: runCheck,
  },
  analysis_data: {
    summary: '读取单次引擎完整报告、候选、实体网格和全部问题，推荐 --out 保存',
    schema: z.object({ id, job: id }).strict(),
    run(a, ctx) {
      return ctx.request('projects/' + a.id + '/runs/' + a.job)
    },
  },
  run_simulation: {
    summary: '按任务或板卡启动真实 ngspice，自动等待、读取波形并区分计算与验收',
    schema: z
      .object({
        ...base,
        options: options.default({}),
        waitMs: timeout.default(60000),
        full: z.boolean().default(false),
      })
      .strict(),
    async run(a, ctx) {
      return runCheck({ ...a, target: 'ngspice' }, ctx)
    },
  },
  sweep_simulation: {
    summary: '同一版本分点扫描电压、温度、频率或时长，每点保留独立任务',
    schema: z
      .object({
        ...base,
        options: options.default({}),
        parameter: z.enum(['voltage', 'temperature', 'frequency', 'durationMs']),
        values: z.array(z.number()).min(1).max(24),
        waitMs: timeout.default(60000),
      })
      .strict(),
    async run(a, ctx) {
      const p = input(a, ctx.store())
      const mode = a.options.mode ?? 'tran'
      if (a.parameter === 'frequency' && (mode !== 'tran' || !['sine', 'pulse'].includes(a.options.wave)))
        throw Error('频率分点需要瞬态正弦或脉冲，交流扫频使用 ac')
      if (a.parameter === 'durationMs' && mode !== 'tran') throw Error('仿真时长仅适用于瞬态')
      if (a.parameter === 'voltage' && (mode === 'ac' || mode === 'dc'))
        throw Error('输入电压分点仅适用于 op 或 tran')
      const points = a.values.map((v) => ({ ...a.options, [a.parameter]: v }))
      const status = await ctx.call('engine_status')
      for (const opts of points) {
        const before = await readiness(p, ['ngspice'], opts, { call: async () => status })
        if (!before.canRun) return { ...noStart(before), at: opts[a.parameter] }
      }
      const rows = []
      for (const o of points) {
        const run = await start(p, 'ngspice', o, a.waitMs, ctx)
        rows.push({ value: o[a.parameter], ...station(run) })
        if (run.state !== 'done') break
      }
      return {
        id: p.id,
        revision: p.revision,
        scope: p.scope,
        parameter: a.parameter,
        rows,
        remaining: points.length - rows.length,
        complete: rows.length === points.length && rows.every((r) => r.state === 'done'),
      }
    },
  },
  run_analysis: {
    summary: '运行任一本机引擎并等待报告，自动布线和建模候选均不自动写入',
    schema: z
      .object({
        id,
        revision,
        scope: scopeInput,
        engine: z.enum(engineIds),
        options: z.record(z.string(), z.unknown()).default({}),
        waitMs: timeout.default(90000),
      })
      .strict(),
    async run(a, ctx) {
      return runCheck({ ...a, target: a.engine }, ctx)
    },
  },
  wait_job: {
    summary: '等待已启动的引擎任务并读取判定，超时仍保留可继续查询的 job',
    schema: z.object({ id, job: id, waitMs: timeout.default(60000) }).strict(),
    async run(a, ctx) {
      return station(await waitFor(a.id, a.job, a.waitMs, ctx))
    },
  },
  simulation_data: {
    summary: '获取指定仿真的完整采样值、网表或 CSV',
    schema: z
      .object({ id, job: id, format: z.enum(['json', 'csv', 'netlist']).default('json') })
      .strict(),
    async run(a, ctx) {
      const run = await ctx.request('projects/' + a.id + '/runs/' + a.job)
      if (run.engine !== 'ngspice' || !run.result?.chart) throw Error('请选择已成功计算的 ngspice 任务')
      if (a.format === 'json') return station(run, true)
      if (a.format === 'netlist') return run.result.netlist
      const { x, unit, axis, series } = run.result.chart
      return (
        [
          [axis + ' ' + unit, ...series.map((s) => s.name + ' ' + s.unit)],
          ...x.map((v, i) => [v, ...series.map((s) => s.values[i])]),
        ]
          .map((row) => row.map(csvCell).join(','))
          .join('\n') + '\n'
      )
    },
  },
  compare_simulations: {
    summary: '比较同一板卡同一仿真任务的多次运行，保留各次实际条件和判定',
    schema: z.object({ id, jobs: z.array(id).min(2).max(12) }).strict(),
    async run(a, ctx) {
      const rows = []
      for (const job of a.jobs) {
        const r = await ctx.request('projects/' + a.id + '/runs/' + job)
        if (r.engine !== 'ngspice' || !r.result?.chart) throw Error('请选择已成功计算的 ngspice 记录')
        const scope = r.options.scope ?? { boardId: 'pcb', simulationId: 'sim' }
        if (rows.length && ['boardId', 'simulationId'].some((k) => scope[k] !== rows[0].scope[k]))
          throw Error('选择同一板卡和仿真任务的记录')
        const snapshot = ctx.store().board(a.id, r.revision, scope)
        const actual = { ...snapshot.simulation, ...r.options }
        delete actual.scope
        rows.push({ ...station(r), scope, settings: actual })
      }
      return { id: a.id, rows }
    },
  },
  review_board: {
    summary: '启动八项联合复核并自动等待，严格按版本和批次统计各项证据',
    schema: z.object({ id, revision, scope: scopeInput, waitMs: timeout.default(150000) }).strict(),
    async run(a, ctx) {
      return runCheck({ ...a, target: 'review', options: {} }, ctx)
    },
  },
}
async function review(p, a, ctx) {
  const path = 'projects/' + p.id + '/runs'
  const { jobs, batch } = await ctx.request(path, { revision: p.revision, scope: p.scope, review: true })
  const end = Date.now() + a.waitMs
  let runs = jobs
  while (runs.some(pending) && Date.now() < end) {
    await delay(Math.min(600, end - Date.now()))
    runs = (await ctx.request(path)).filter((r) => r.batch === batch)
  }
  const result = reviewStatus(runs, p, batch)
  return {
    id: p.id,
    revision: p.revision,
    scope: p.scope,
    batch,
    state: result.state,
    passed: result.passed,
    total: reviewIds.length,
    title: result.title,
    jobs: runs.map(brief),
  }
}
