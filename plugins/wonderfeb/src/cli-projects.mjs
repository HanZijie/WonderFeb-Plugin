import { isNativeFile } from './native-schema.mjs'
import { importGeometry } from './cli-geometry.mjs'
import { z } from 'zod'
import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { toProduct, editProduct } from './product.mjs'
import { indexDesigns, importOperations } from '../web/documents.mjs'
import { importBoard } from './kicad.mjs'
import { checkSystem } from './system.mjs'

import { check, ratsnest } from './analysis.mjs'
import { verdict } from './verification.mjs'

const id = z.string().uuid(),
  revision = z.number().int().positive()
function readInput(file) {
  if (!statSync(file).isFile() || statSync(file).size > 16_000_000)
    throw Error('仅支持 16 MB 以内的普通文件')
  const source = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  if (/\.kicad_pcb$/i.test(file)) {
    const { project, warnings } = importBoard(
      source,
      basename(file).slice(0, -10).slice(0, 90) || '导入电路板',
    )
    return { incoming: toProduct(project), warnings }
  }
  return { incoming: toProduct(JSON.parse(source)), warnings: [] }
}
export function differences(before, after) {
  const original = indexDesigns(before),
    next = indexDesigns(after)
  const names = new Set([...original.keys(), ...next.keys()])
  const changes = []
  for (const key of names) {
    const from = original.get(key),
      to = next.get(key),
      a = from?.doc,
      b = to?.doc
    const fields = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter(
      (f) => f !== 'revision' && !isDeepStrictEqual(a?.[f], b?.[f]),
    )
    if (!fields.length) continue
    changes.push({
      id: key,
      name: (b || a).name,
      kind: (to || from).kind,
      action: !a ? 'added' : !b ? 'removed' : 'changed',
      from: a?.revision,
      to: b?.revision,
      fields,
    })
  }
  return { from: before.revision, to: after.revision, renamed: before.name !== after.name, changes }
}
function verify(snapshot, runs) {
  const boards = snapshot.boards.map((d) => {
    const view = { ...d, enclosure: { enabled: false } }
    const issues = check(view)
    const engines = ['kicad-erc', 'kicad-drc', 'kicad-tools'].map((engine) => evidence(engine, d.id))
    return {
      id: d.id,
      name: d.name,
      revision: d.revision,
      issues,
      unrouted: ratsnest(view).length,
      engines,
    }
  })
  function evidence(engine, boardId, task) {
    const matching = runs.filter(
      (r) =>
        r.engine === engine &&
        (r.options?.scope?.boardId ?? 'pcb') === boardId &&
        (task === undefined || (r.options?.scope ? r.options.scope.simulationId : 'sim') === task),
    )
    const record = matching.find((r) => r.revision === snapshot.revision) ?? matching[0]
    return {
      engine,
      status: record && record.revision !== snapshot.revision ? 'stale' : verdict(record),
      job: record?.job,
      revision: record?.revision,
      summary: record?.summary,
      counts: record?.counts,
      acceptance: record?.acceptance,
    }
  }
  return {
    id: snapshot.id,
    revision: snapshot.revision,
    boards,
    assemblies: snapshot.assemblies.map((a) => {
      const { items, issues, summary, limitations, metrics } = checkSystem(snapshot, a.id)
      return {
        id: a.id,
        name: a.name,
        instances: items.length,
        summary,
        issues,
        limitations,
        metrics,
        mode: 'screening',
      }
    }),
    simulations: snapshot.simulations.map((s) => ({
      id: s.id,
      name: s.name,
      boardId: s.boardId,
      ...evidence('ngspice', s.boardId, s.id),
    })),
    note: '单板内置规则、装配初筛及任务证据分别报告，运行记录限最近 80 条。历史结果不能证明新版本通过。',
  }
}
export const commands = {
  import_design: {
    summary: '导入 STEP、IGES、BREP、KiCad 板或 WonderFeb 快照，可新建项目或合并到指定产品。默认只预览',
    schema: z
      .object({
        file: z.string().min(1),
        id: id.optional(),
        revision: revision.optional(),
        name: z.string().trim().min(1).max(100).optional(),
        commit: z.boolean().default(false),
      })
      .strict(),
    run(a, { store }) {
      if (!!a.id !== !!a.revision) throw Error('合并导入须同时指定 id 和 revision')
      if (isNativeFile(a.file)) return importGeometry(a, { store })
      const { incoming, warnings } = readInput(a.file)
      if (a.name) incoming.name = a.name
      const current = a.id ? store().readProduct(a.id) : null
      if (current && current.revision !== a.revision) throw Error('项目版本已变化')
      const operations = current ? importOperations(current, incoming) : null
      const next = current ? editProduct(current, operations) : incoming
      const result = a.commit
        ? current
          ? store().editProduct(a.id, a.revision, operations, 'CLI', '合并导入设计')
          : store().create(next, 'CLI')
        : null
      return {
        saved: a.commit,
        id: result?.id ?? a.id,
        revision: result?.revision ?? a.revision,
        name: next.name,
        warnings,
        documents: operations
          ? operations
              .filter((o) => o.op === 'create')
              .map((o) => ({ kind: o.kind, id: o.id, name: o.name }))
          : [...indexDesigns(incoming).values()].map(({ kind, doc }) => ({
              kind,
              id: doc.id,
              name: doc.name,
            })),
      }
    },
  },
  compare_revisions: {
    summary: '逐文档比较两个整机版本的增删和字段变化',
    schema: z.object({ id, from: revision, to: revision.optional() }).strict(),
    run(a, { store }) {
      return {
        id: a.id,
        ...differences(store().readProduct(a.id, a.from), store().readProduct(a.id, a.to)),
      }
    },
  },
  verify_product: {
    summary: '只读汇总所有板卡、装配、连线、仿真和已保存引擎证据',
    schema: z.object({ id, revision: revision.optional() }).strict(),
    async run(a, { store, request }) {
      const snapshot = store().readProduct(a.id, a.revision)
      const runs = await request('projects/' + a.id + '/runs')
      return verify(
        snapshot,
        runs.filter((r) => r.revision <= snapshot.revision),
      )
    },
  },
  preview_product: {
    summary: '验证一批产品操作，比较受影响文档并重算相关装配初筛',
    schema: z
      .object({ id, revision, operations: z.array(z.record(z.string(), z.unknown())).min(1).max(500) })
      .strict(),
    run(a, { store }) {
      const before = store().readProduct(a.id)
      if (before.revision !== a.revision) throw Error('项目版本已变化')
      const next = editProduct(before, a.operations)
      const { changes, renamed } = differences(before, next)
      const assemblies = next.assemblies.map((doc) => {
        const { summary, issues, limitations } = checkSystem(next, doc.id)
        return { id: doc.id, summary, issues, limitations }
      })
      return {
        id: a.id,
        revision: a.revision,
        saved: false,
        changes: changes.map(({ to, ...change }) => change),
        renamed,
        assemblies,
      }
    },
  },
}
