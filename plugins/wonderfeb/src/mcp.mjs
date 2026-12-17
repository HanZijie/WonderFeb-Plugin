import { runtimeDist } from './runtime-path.mjs'
import { gunzipSync } from 'node:zlib'
import { launchTarget, rootBinding } from './launch.mjs'
import { WorkspaceStore } from './workspace-store.mjs'
import { fileURLToPath } from 'node:url'
import { registerProduct, scopeInput } from './product-tools.mjs'
import { makeProduct } from './product.mjs'
import { scopeQuery } from './scope.mjs'
import { mechanicalOps } from './parts.mjs'
import { registerModeling } from './modeling-tools.mjs'
import { join } from 'node:path'
import { registerWorkbench, documentInput } from './mcp-app.mjs'
import { editBatch, preview } from './edit.mjs'
import { reviewStatus, verdict } from './verification.mjs'
import { engineIds } from './engines/catalog.mjs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from './store.mjs'
import { library } from './projects.mjs'
import { padAt } from './geometry.mjs'
import { check, simulate } from './analysis.mjs'
import { output } from './outputs.mjs'
import { validate } from './validate.mjs'

const server = new McpServer({ name: 'wonderfeb', version: '1.0.0' })
let database
const db = () => (database ??= new Store())
let workspace
function spaces() {
  return (workspace ??= new WorkspaceStore(db()))
}
// The stdio process can run from the plugin cache. Only use roots explicitly
// exposed by the client, or the invoking CLI's real working directory.
function hasBindings() {
  return !!spaces().db.prepare('SELECT 1 FROM wf_workspace_bindings LIMIT 1').get()
}
async function clientRoots() {
  const root = process.env.WONDERFEB_CLIENT_ROOT
  if (root) return [root]
  if (!server.server.getClientCapabilities()?.roots) return []
  try {
    const { roots } = await server.server.listRoots({}, { timeout: 2500 })
    return roots.map((r) => {
      try {
        return fileURLToPath(r.uri)
      } catch {
        return null
      }
    })
  } catch {
    // Failure to read advertised roots must not select another project.
    return [null]
  }
}
async function resolveLaunch() {
  return launchTarget(spaces(), await clientRoots())
}
function tool(name, description, inputSchema, callback, readOnlyHint = true) {
  server.registerTool(
    name,
    {
      description,
      inputSchema,
      annotations: { readOnlyHint, openWorldHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        const value = await callback(args)
        return {
          content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        }
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e.message }] }
      }
    },
  )
}
const id = z.string().uuid().describe('Project id from list_projects')
const revision = z.number().int().positive()
const template = z.enum([
  'empty',
  'mechanical',
  'electronic',
  'product-demo',
  'blank',
  'filter',
  'display',
  'transistor',
])
const base = 'http://127.0.0.1:' + (process.env.WONDERFEB_PORT || 41774)
async function running() {
  try {
    const r = await fetch(base + '/health', { signal: AbortSignal.timeout(700), redirect: 'error' })
    const info = await r.json()
    return info.service === 'wonderfeb' && (info.protocols?.includes(11) || info.version === 11)
  } catch {
    return false
  }
}
tool(
  'open_workbench',
  'Start the local visual workbench on demand. Return a link to open in the in-app browser. Does not start a remote session.',
  {
    id: id.optional(),
    scope: scopeInput,
    sessionId: z.string().uuid().optional(),
    previewJob: z.string().uuid().optional(),
    engine: z.enum([...engineIds, 'review', 'manage', 'quick']).optional(),
    ...documentInput,
  },
  async ({ id, doc, path, view, engine, sessionId, previewJob, scope }) => {
    const target = id ? { id } : await resolveLaunch()
    id = target.id
    if (id) db().read(id, null, scope)
    await ensureService()
    const url = new URL(base)
    for (const [k, v] of Object.entries(target)) url.searchParams.set(k, v)
    for (const [k, v] of new URLSearchParams(scopeQuery(scope))) url.searchParams.set(k, v)
    if (doc) url.searchParams.set('doc', doc)
    if (path) url.searchParams.set('path', path)
    if (view) url.searchParams.set('view', view)
    if (sessionId) url.searchParams.set('sessionId', sessionId)
    if (previewJob) {
      url.searchParams.set('view', 'cad')
      url.searchParams.set('previewJob', previewJob)
    }
    if (engine) {
      url.searchParams.set('view', 'engines')
      url.searchParams.set('engine', engine)
    }
    return { url: url.href }
  },
  false,
)
tool(
  'workbench_context',
  'Last project, view and selected object reported by the local workbench. May be stale or null. Check lastSeen and always read the latest revision before editing.',
  {},
  async () => {
    const binding = rootBinding(spaces(), await clientRoots())
    if (binding) return binding.enabled ? spaces().context(binding.id) : null
    if (hasBindings() || !(await running())) return null
    const r = await fetch(base + '/api/context', {
      headers: { 'X-WonderFeb': '1' },
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    })
    const state = await r.json()
    if (state?.id && spaces().bindingFor(state.id)) return null
    return state
  },
)
tool('list_projects', 'List local project IDs, revisions and archive state.', {}, () => db().list())
tool(
  'archive_project',
  'Archive or unarchive a local project without deleting its versions.',
  { id, archived: z.boolean() },
  (a) => db().archive(a.id, a.archived),
  false,
)
tool(
  'library',
  'List component templates by index. Pad order is 1-based, offsets in mm.',
  {},
  () => library,
)
tool(
  'read_project',
  'Read one PCB in a product revision. Use read_product to list all documents. Optional absolute pad coordinates help route traces.',
  { id, scope: scopeInput, revision: revision.optional(), contacts: z.boolean().optional() },
  (a) => {
    const p = db().read(a.id, a.revision, a.scope)
    if (a.contacts && p.board)
      p.contacts = Object.fromEntries(
        p.components.map((c) => [c.ref, c.pads.map((pad) => padAt(c, pad))]),
      )
    return p
  },
)
tool(
  'create_project',
  'Create an empty product (empty), four-instance sample (product-demo), mechanical-only, electronic-only or legacy board template. copyFrom duplicates every design. Filter is a routed passive RC example. Display is an unrouted layout study. Transistor is a 5V NPN inverter for ngspice DC sweep.',
  { name: z.string(), template: template.optional(), copyFrom: id.optional() },
  (a) => {
    const p = db().create(
      a.copyFrom
        ? { ...db().readProduct(a.copyFrom), name: a.name }
        : makeProduct(a.name, a.template || 'blank'),
      'Codex',
    )
    return { id: p.id, revision: p.revision, name: p.name }
  },
  false,
)
tool(
  'edit_project',
  'Atomically edit a revision. Values in mm. Fields for component are x y rotation (90° steps) w d h value sx sy. Use 1-based pin indices. Source/probe are net names. Use dryRun to validate before writing. Changing nets or pads requires manually reviewing existing traces.',
  {
    id,
    revision,
    scope: scopeInput,
    operations: editBatch,
    note: z.string(),
    dryRun: z.boolean().optional(),
  },
  (a) => {
    let p = db().board(a.id, null, a.scope)
    if (p.revision !== a.revision) throw Error('版本不匹配，请重新读取最新项目')
    if (!a.dryRun && a.operations.some((o) => mechanicalOps.includes(o.op)))
      throw Error('机械操作请先调用 preview_changes，确认后使用 apply_changes')
    p = preview(p, a.operations)
    const issues = check(p)
    const next = a.dryRun ? p : db().save(p.id, p.revision, p, 'Codex', a.note)
    return {
      saved: !a.dryRun,
      id: p.id,
      revision: next.revision,
      refs: next.components.map((c) => c.ref),
      issueCount: issues.length,
      issues: issues.slice(0, 50),
    }
  },
  false,
)
tool(
  'check_project',
  'Run ERC, copper and connectivity DRC, and bounding-box assembly checks. These are preliminary checks.',
  { id, scope: scopeInput },
  (a) => {
    const p = db().board(a.id, null, a.scope)
    return { revision: p.revision, issues: check(p) }
  },
)
tool(
  'simulate_project',
  'DC and step response for the ideal linear RLC network only. Source, probe, V and duration in ms optionally override stored settings for this run.',
  {
    id,
    scope: scopeInput,
    source: z.string().optional(),
    probe: z.string().optional(),
    voltage: z.number().optional(),
    durationMs: z.number().positive().optional(),
  },
  ({ id, scope, ...opts }) => {
    const p = db().board(id, null, scope)
    Object.assign(p.simulation, opts)
    validate(p)
    return { revision: p.revision, settings: p.simulation, ...simulate(p) }
  },
)
tool('project_history', 'List revisions and edit notes.', { id }, (a) => db().history(a.id))
tool(
  'restore_project',
  'Restore a past revision as a new revision, retaining full history.',
  { id, revision, restore: revision },
  (a) => {
    const p = db().restore(a.id, a.revision, a.restore, 'Codex')
    return { id: p.id, revision: p.revision }
  },
  false,
)
tool(
  'export_project',
  'Return text for a file to save to the workspace. Generic footprints require engineering review.',
  { id, scope: scopeInput, format: z.enum(['json', 'kicad', 'spice', 'bom', 'positions', 'issues']) },
  (a) =>
    a.format === 'json'
      ? JSON.stringify(db().readProduct(a.id))
      : output(db().board(a.id, null, a.scope), a.format)[1],
)
let starting
async function ensureService() {
  if (await running()) return
  starting ??= startService().finally(() => {
    starting = null
  })
  return starting
}
async function startService() {
  // A deleted cwd prevents spawning even with an absolute executable path.
  let started = false
  for (let i = 0; i < 45; i++) {
    if (!started) {
      const dist = runtimeDist(__dirname)
      if (dist) {
        started = true
        const child = spawn(process.execPath, [join(dist, 'server.cjs'), '--idle-exit'], {
          cwd: join(dist, '..'),
          detached: true,
          stdio: 'ignore',
        })
        child.once('error', () => {
          started = false
        })
        child.once('exit', (code) => {
          if (code !== 0) started = false
        })
        child.unref()
      }
    }
    await delay(120)
    if (await running()) return
  }
  throw Error(
    started
      ? '本机工作台未能响应，请检查服务版本和端口 ' + base
      : '插件正在升级或安装不完整，请在升级后重试',
  )
}
async function engineRequest(path, body) {
  await ensureService()
  const r = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-WonderFeb': '1', 'Content-Type': 'application/json' },
    redirect: 'error',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45000),
  })
  const value = await r.json()
  if (!r.ok) throw Error(value.error)
  return value
}
const job = z.string().uuid()
const summaryRun = ({ result: r, ...run }) => {
  run.verdict = verdict(run)
  if (!r) return run
  const {
    meshes,
    previousMeshes,
    chart,
    candidate,
    netlist,
    svg,
    circuitJson,
    issues,
    nets,
    parts,
    aliases,
    ...brief
  } = r
  const result = {
    ...brief,
    issues: issues?.slice(0, 60),
    issueCount: issues?.length,
    nets: nets?.slice(0, 80),
    canApply: !!candidate,
    meshes: meshes?.length,
  }
  if (chart) {
    const stride = Math.max(1, Math.ceil(chart.x.length / 64))
    const sample = (a) => a.filter((_, i) => !(i % stride) || i === a.length - 1)
    result.chart = {
      ...chart,
      x: sample(chart.x),
      series: chart.series.map((s) => ({ ...s, values: sample(s.values) })),
      stride,
    }
  }
  const url =
    base +
    '/?id=' +
    run.id +
    (run.engine === 'solidcraft' && candidate
      ? '&view=cad&previewJob=' + run.job
      : '&view=engines&engine=' + run.engine)
  return { ...run, result, url: url + (run.options?.scope ? '&' + scopeQuery(run.options.scope) : '') }
}
tool('engine_status', 'Probe available local WonderFeb engines, version and availability.', {}, () =>
  engineRequest('engines?refresh=1'),
)
tool(
  'verification_status',
  'Return the latest review verdict for the current design revision. A simulation without applicable acceptance limits is unrated. Single runs and historical reviews do not count toward this batch.',
  { id, scope: scopeInput },
  async ({ id, scope }) => {
    const runs = await engineRequest('projects/' + id + '/runs')
    const p = db().board(id, null, scope)
    const { items, ...summary } = reviewStatus(runs, p)
    return {
      id,
      ...summary,
      items: items.map(({ job, ...item }) => ({
        ...item,
        job: job?.job,
        notes: job?.counts?.notes,
        limits: job?.acceptance,
      })),
      quickChecks: { issues: check(p).length },
    }
  },
)
tool(
  'review_project',
  'Queue a non-mutating eight-engine review of one saved project revision. Use engine_runs to track the batch and engine_result for the findings. No autorouting or application.',
  { id, revision, scope: scopeInput },
  ({ id, revision, scope }) =>
    engineRequest('projects/' + id + '/runs', { revision, scope, review: true }),
  false,
)
tool(
  'run_engine',
  'Run on an immutable revision, never apply automatically. Poll engine_result by job. ngspice options mode tran/ac/dc/op, wave step/pulse/sine, voltage, durationMs, source, probe, probes, temperature, frequency, duty, startHz, endHz, startV, endV. Freerouting options width, viaDiameter, viaDrill, passes, reroute, netWidths. tscircuit add is an array of {index,x,y,nets,value?,ref?} component definitions. Solids clearance in mm. Other engines use {}.',
  {
    id,
    revision,
    scope: scopeInput,
    engine: z.enum(engineIds),
    options: z.record(z.string(), z.unknown()).optional(),
  },
  ({ id, ...body }) => engineRequest('projects/' + id + '/runs', body),
  false,
)
tool('engine_runs', 'List last 80 analysis runs and their source revisions.', { id }, async ({ id }) =>
  (await engineRequest('projects/' + id + '/runs')).map((r) => ({ ...r, verdict: verdict(r) })),
)
tool(
  'engine_result',
  'Read one engine job. Returns metrics, geometry counts, first 60 issues and a sampled waveform. Full preview is in workbench. Optional waitMs waits for completion.',
  { id, job, waitMs: z.number().int().min(0).max(30000).optional() },
  async ({ id, job, waitMs = 0 }) => {
    const path = 'projects/' + id + '/runs/' + job
    const end = Date.now() + waitMs
    while (Date.now() < end) {
      const run = await engineRequest(path + '?detail=0')
      if (!['queued', 'running'].includes(run.state)) break
      await delay(500)
    }
    return summaryRun(await engineRequest(path))
  },
)
tool(
  'cancel_engine',
  'Stop a queued or running engine job.',
  { id, job },
  ({ id, job }) => engineRequest('projects/' + id + '/runs/' + job + '/cancel', {}),
  false,
)
tool(
  'apply_engine',
  'Apply a reviewed candidate to its exact original revision as one new revision. Requires user intent to change the project.',
  { id, job, revision },
  async ({ id, job, revision }) => {
    const p = await engineRequest('projects/' + id + '/runs/' + job + '/apply', { revision })
    return { id, revision: p.revision, issues: check(p).slice(0, 50) }
  },
  false,
)

registerProduct(tool, db)
registerModeling(tool, db, engineRequest)
registerWorkbench(server, {
  ensureService,
  base,
  dist: __dirname,
  resolveLaunch,
  packedDocument:
    typeof __WONDERFEB_APP_GZIP__ === 'string'
      ? () => gunzipSync(Buffer.from(__WONDERFEB_APP_GZIP__, 'base64')).toString('utf8')
      : null,
})
server.connect(new StdioServerTransport()).catch((e) => {
  console.error(e)
  process.exit(1)
})
