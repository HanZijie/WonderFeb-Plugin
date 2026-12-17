import { layerId } from './stackup.mjs'
import { z } from 'zod'
import { check, ratsnest } from './analysis.mjs'
import { preview } from './edit.mjs'
import { mergeView } from './product.mjs'
import { scopeInput } from './product-tools.mjs'
import { anneal } from './pcb-anneal.mjs'
import { pathfinder, segments } from './pcb-pathfinder.mjs'

const ref = z.string().min(1).max(30)
const net = z.string().min(1).max(48)
const base = { id: z.string().uuid(), revision: z.number().int().positive(), scope: scopeInput }
const grid = z.number().min(0.1).max(5).describe('网格步长，单位 mm')
const weight = z.number().positive().max(1000)
const place = z
  .object({
    ...base,
    refs: z.array(ref).min(1).max(300).optional().describe('允许移动的位号子集'),
    fixed: z.array(ref).max(300).default([]).describe('额外固定器件'),
    seed: z.number().int().min(0).max(4294967295).default(42),
    iterations: z.number().int().min(1).max(50000).default(2500),
    grid: grid.default(0.5),
    weights: z.record(net, weight).default({}).describe('网络 HPWL 权重，未指定时为 1'),
    pairs: z
      .array(z.object({ a: ref, b: ref, weight }).strict())
      .max(80)
      .default([])
      .describe('器件中心间曼哈顿距离的附加权重'),
  })
  .strict()
const route = z
  .object({
    ...base,
    nets: z.array(net).min(1).max(48).describe('只布这些网络；已有走线固定'),
    layer: layerId.default('F').describe('每次一个铜层，不自动增加过孔'),
    width: z.number().min(0.01).max(100).optional().describe('线宽 mm，默认采用板级最小值'),
    grid: grid.default(0.25),
    iterations: z.number().int().min(1).max(50).default(12).describe('协商轮次上限'),
  })
  .strict()
const countLinks = (links) => {
  const counts = new Map()
  for (const { net } of links) counts.set(net, (counts.get(net) || 0) + 1)
  return counts
}
function newProblems(before, after) {
  // Compare as a multiset rather than subtracting counts. Resolving a previous
  // unrouted net cannot compensate for a newly introduced physical short.
  const counts = new Map()
  const key = (i) => JSON.stringify([i.domain, i.code, i.severity, i.message, [...i.refs].sort()])
  for (const issue of before) counts.set(key(issue), (counts.get(key(issue)) || 0) + 1)
  return after.filter((i) => {
    if (i.code === 'UNROUTED') return false // verified using physical island count below
    const k = key(i),
      n = counts.get(k) || 0
    counts.set(k, n - 1)
    return !n
  })
}
function propose(a, ctx, method) {
  const store = ctx.store(),
    p = store.board(a.id, null, a.scope)
  if (p.revision !== a.revision) throw Error('版本不匹配，请重新读取最新项目')
  const product = store.readProduct(p.id, p.revision)
  if (product.boards.find((b) => b.id === p.scope.boardId).locked) throw Error('目标 PCB 已锁定')
  const original = check(p)
  const assertComplete = (issues) => {
    if (
      issues.length >= 1000 ||
      issues.some((i) => i.code === 'LIMIT') ||
      issues.filter((i) => i.code.startsWith('PROFILE_')).length >= 300
    )
      throw Error('检查报告可能已截断，请先减少板上错误')
  }
  assertComplete(original)
  const result = method === 'anneal' ? anneal(p, a, segments(p.traces), product) : pathfinder(p, a)
  const { operations, blocked, ...details } = result
  const output = { id: p.id, revision: p.revision, scope: p.scope, method, saved: false, ...details }
  if (!operations.length) return { ...output, status: blocked ? 'blocked' : 'unchanged', operations: [] }
  const candidate = preview(p, operations)
  mergeView(product, candidate, p.scope) // also check locks on other linked designs
  if (JSON.stringify(candidate.traces.slice(0, p.traces.length)) !== JSON.stringify(p.traces))
    throw Error('候选改动了已有铜迹，已拒绝输出')
  const revised = check(candidate)
  assertComplete(revised)
  const newIssues = newProblems(original, revised)
  const initial = ratsnest(p),
    final = ratsnest(candidate)
  const previous = countLinks(initial),
    remaining = countLinks(final)
  const unresolved = (a.nets || []).filter((n) => remaining.has(n))
  const degraded = [...remaining.keys()].filter((n) => remaining.get(n) > (previous.get(n) || 0))
  const checks = {
    beforeLinks: initial.length,
    afterLinks: final.length,
    unresolved,
    degraded,
    newIssues: newIssues.slice(0, 12),
    existingIssues: original.length,
    remainingIssues: revised.length,
  }
  if (unresolved.length || degraded.length || newIssues.length)
    return {
      ...output,
      status: 'blocked',
      operations: [],
      reason: '候选未满足连通或内置检查要求',
      checks,
    }
  return { ...output, status: 'candidate', operations, checks }
}
export const commands = {
  place_anneal: {
    summary: '模拟退火布局预览，固定已布线器件与机械基准，返回 edit_project 操作',
    schema: place,
    run: (a, ctx) => propose(a, ctx, 'anneal'),
  },
  route_pathfinder: {
    summary: '指定网络的单层 PathFinder 协商布线预览，失败时不输出冲突铜迹',
    schema: route,
    run: (a, ctx) => propose(a, ctx, 'pathfinder'),
  },
}
