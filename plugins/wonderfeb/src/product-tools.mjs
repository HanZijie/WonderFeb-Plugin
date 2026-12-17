import { productOps } from './occurrences.mjs'
import { z } from 'zod'
import { checkSystem } from './system.mjs'
import { editProduct, collections } from './product.mjs'
import { check } from './analysis.mjs'
const doc = z.string().min(1).max(120)
export const scopeInput = z
  .object({
    boardId: doc,
    enclosureId: doc.nullable().optional(),
    simulationId: doc.nullable().optional(),
  })
  .strict()
  .optional()
  .describe(
    'Select one PCB and optionally a linked enclosure and simulation. null detaches optional documents. Get IDs via read_product.',
  )
export function registerProduct(tool, db) {
  const id = z.string().uuid(),
    revision = z.number().int().positive()
  tool(
    'read_product',
    'Read all design definitions and assembly instances for a product version. Use summary for a compact index of IDs and individual revisions.',
    { id, revision: revision.optional(), summary: z.boolean().optional(), designId: doc.optional() },
    (a) => {
      const p = db().readProduct(a.id, a.revision)
      if (a.designId) {
        for (const kind of collections) {
          const design = p[kind].find((d) => d.id === a.designId)
          if (design) return { id: p.id, revision: p.revision, kind, design }
        }
        throw Error('未找到此项设计')
      }
      if (a.summary)
        for (const kind of collections)
          p[kind] = p[kind].map(
            ({ id, name, revision, boardIds, boardId, parentId, assemblyId, instances, locked }) => ({
              id,
              name,
              revision,
              boardIds,
              boardId,
              parentId,
              assemblyId,
              instances: instances?.length,
              locked,
            }),
          )
      return p
    },
  )
  const action = z
    .object({
      op: z.enum(productOps),
      kind: z
        .enum(['board', 'part', 'enclosure', 'assembly', 'simulation', 'schematic', 'variant', 'asset'])
        .optional(),
      id: doc.optional(),
      newId: doc.optional(),
      path: z.string().min(1).max(1164).optional(),
      name: z.string().optional(),
      assemblyId: doc.optional(),
      patch: z.record(z.string(), z.unknown()).optional(),
      instance: z.record(z.string(), z.unknown()).optional(),
    })
    .passthrough()
  tool(
    'edit_product',
    'Atomically edit product documents and instances. create requires kind,id,name plus fields: board template; part preset,width,depth,height; enclosure boardIds; schematic boardId,parentId,refs; simulation boardId,simulation; variant assemblyId; asset text. update(id,patch), delete(id), rename(name). add_instance(assemblyId,instance:{id,name,definitionId,x,y,z,rx,ry,rz,relativeTo?}) in mm and degrees. update_instance(assemblyId,id,patch) or remove_instance(assemblyId,id). copy_design(id,newId,name?) duplicates a definition including PCB sheets, simulations and linked parts. For one nested occurrence only use edit_occurrence(assemblyId,path,patch), copy_occurrence(assemblyId,path,newId,name?,patch?), detach_occurrence(assemblyId,path,newId,name?) or remove_occurrence(assemblyId,path). Slash path example upper/left. Copy adds another instance of the same design. Detach preserves path, pose and wiring, rebinds to a new design. Removal discards attached wires. Use patch {locked:true} or {locked:false} with update or edit_occurrence for independent locks. Set assembly connections via update patch, each {id,from:{path,ref,pin},to:{path,ref,pin}} using /-separated instance IDs, 1-based pins. Use dryRun for preview.',
    {
      id,
      revision,
      operations: z.array(action).min(1).max(500),
      note: z.string().optional(),
      dryRun: z.boolean().optional(),
    },
    (a) => {
      const store = db()
      if (a.dryRun) {
        const p = store.readProduct(a.id)
        if (p.revision !== a.revision) throw Error('项目版本已变化')
        return { saved: false, preview: editProduct(p, a.operations) }
      }
      const p = store.editProduct(a.id, a.revision, a.operations, 'Codex', a.note)
      return { id: p.id, revision: p.revision, saved: true }
    },
    false,
  )
  tool(
    'design_history',
    'List versions of one design document and corresponding whole-product versions.',
    { id, designId: doc },
    (a) => db().designHistory(a.id, a.designId),
  )
  tool(
    'restore_design',
    'Restore a design version while preserving unrelated definitions. Validates dependencies and creates a new product revision.',
    { id, revision, designId: doc, restore: revision },
    (a) => {
      const p = db().restore(a.id, a.revision, a.restore, 'Codex', a.designId)
      return { id: p.id, revision: p.revision, designId: a.designId }
    },
    false,
  )
  tool(
    'check_system',
    'Check an assembly across all nested occurrences, cross-board connections and approximate mechanical clashes. Includes built-in per-board checks once per definition. Not a solid-kernel certification.',
    { id, revision: revision.optional(), assemblyId: doc },
    (a) => {
      const store = db(),
        p = store.readProduct(a.id, a.revision)
      const report = checkSystem(p, a.assemblyId)
      const used = new Set(report.items.map((i) => i.definitionId))
      const boards = p.boards
        .filter((b) => used.has(b.id))
        .map((b) => ({
          id: b.id,
          revision: b.revision,
          issues: check(store.read(p.id, p.revision, { boardId: b.id, enclosureId: null })),
        }))
      return { id: p.id, revision: p.revision, assemblyId: a.assemblyId, ...report, boards }
    },
  )
}
