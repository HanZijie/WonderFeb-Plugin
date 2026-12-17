import { scopeInput } from './product-tools.mjs'
import { z } from 'zod'
import { mechanicalOps, partPresets, featureKinds, resolveParts } from './parts.mjs'
import { editBatch, preview } from './edit.mjs'
import { check } from './analysis.mjs'

const descriptions = {
  create_part:
    'Create one part with preset, sketch and feature history. Use symbolic mm expressions for dimensions.',
  edit_sketch:
    'Replace a part sketch. Rectangle width/depth/radius, circle diameter or polygon points and constraints.',
  modify_feature:
    'Redefine, append, suppress or remove a feature by featureId. Rebuild the dependent solids.',
  set_parameter: 'Set a named design parameter using a number or dimension expression.',
  update_enclosure: 'Update the selected enclosure in place.',
  create_enclosure:
    'Create an additional independent case linked to the PCB using gap, wall, standoff, topGap and followBoard.',
  create_mounting_structure: 'Update mounting posts linked to PCB mounting holes.',
  align_part_to_pcb:
    'Add a part anchor to board or component ref, with dx,dy,dz and a fixed, hinged or sliding constraint.',
  create_connector_cutout:
    'Link a case opening to the current connector or screen position. Input ref, side and clearance.',
  set_outline:
    'Edit board.outline with corner radius, upper right notchWidth/notchDepth and oblong slots.',
}
export function registerModeling(tool, db, request) {
  const id = z.string().uuid(),
    revision = z.number().int().positive()
  const changes = async ({ id, revision, operations, scope, clearance = 0 }) => {
    const current = db().board(id, null, scope)
    if (current.revision !== revision) throw Error('版本已变化，请重新读取项目')
    const candidate = preview(current, operations)
    const run = await request('projects/' + id + '/runs', {
      scope: current.scope,
      engine: 'solidcraft',
      revision,
      options: { operations, clearance },
    })
    return {
      job: run.job,
      id,
      revision,
      previewOnly: true,
      issues: check(candidate).slice(0, 25),
      parts: resolveParts(candidate).slice(0, 25),
      outline: candidate.board.outline,
      enclosure: candidate.enclosure,
    }
  }
  tool(
    'part_tree',
    'List resolved mechanical parts, original parametric features, standard presets and supported commands.',
    { id, scope: scopeInput, revision: revision.optional() },
    (a) => {
      const p = db().board(a.id, a.revision, a.scope)
      return {
        id: a.id,
        revision: p.revision,
        board: p.board,
        enclosure: p.enclosure,
        mechanical: p.mechanical || {},
        resolved: resolveParts(p),
        templates: partPresets.map(({ id, name, group }) => ({ id, name, group })),
        commands: [...mechanicalOps],
        features: featureKinds,
      }
    },
  )
  for (const [name, description] of Object.entries(descriptions)) {
    tool(
      name,
      description +
        ' Pass command fields in args. Returns preview job only; inspect via engine_result and ask before apply_changes.',
      { id, revision, scope: scopeInput, args: z.record(z.string(), z.unknown()) },
      (a) => changes({ ...a, operations: [{ ...a.args, op: name }] }),
      false,
    )
  }
  tool(
    'preview_changes',
    'Preview a design edit array on one revision. Rebuild using SolidCraft, check with FreeCAD and KiCad, compare with prior geometry. No save.',
    {
      id,
      revision,
      scope: scopeInput,
      operations: editBatch,
      clearance: z.number().nonnegative().optional(),
    },
    changes,
    false,
  )
  tool(
    'check_assembly',
    'Reconstruct and check assembly in SolidCraft with independent FreeCAD and PCB checks. Read report using engine_result.',
    { id, revision, scope: scopeInput, clearance: z.number().nonnegative().optional() },
    (a) =>
      request('projects/' + a.id + '/runs', {
        revision: a.revision,
        scope: a.scope,
        engine: 'solidcraft',
        options: { clearance: a.clearance || 0 },
      }),
    false,
  )
  tool(
    'motion_study',
    'Rebuild intermediate hinge or slider positions with SolidCraft. Discrete collision samples, not a continuous swept-volume proof.',
    {
      id,
      revision,
      scope: scopeInput,
      partId: z.string(),
      samples: z.number().int().min(2).max(21).optional(),
      clearance: z.number().nonnegative().optional(),
    },
    (a) =>
      request('projects/' + a.id + '/runs', {
        revision: a.revision,
        scope: a.scope,
        engine: 'solidcraft',
        options: { motion: { id: a.partId, samples: a.samples ?? 7 }, clearance: a.clearance ?? 0 },
      }),
    false,
  )
  tool(
    'apply_changes',
    'Commit an explicitly confirmed WonderFeb preview only if the source revision is still current.',
    { id, revision, job: z.string().uuid() },
    async ({ id, job, revision }) => {
      const run = await request('projects/' + id + '/runs/' + job + '?detail=0')
      if (run.engine !== 'solidcraft') throw Error('请选择 SolidCraft 预览任务')
      const next = await request('projects/' + id + '/runs/' + job + '/apply', { revision })
      return { id, revision: next.revision, issues: check(next).slice(0, 40) }
    },
    false,
  )
}
