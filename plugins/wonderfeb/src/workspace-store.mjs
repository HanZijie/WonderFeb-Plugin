import { referenceList, readReferences } from './canvas-references.mjs'
import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { productSelection } from './product-context.mjs'
import { engineIds } from './engines/catalog.mjs'
import { reviewStatus, pending, verdict } from './verification.mjs'
import { sameScope } from './scope.mjs'
import { makeTab } from '../web/documents.mjs'

const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status })
}
const now = () => new Date().toISOString()
function canonicalRoot(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail('请指定 Codex 项目目录')
  try {
    const path = realpathSync.native(resolve(value))
    if (statSync(path).isDirectory()) return path
  } catch {}
  fail('Codex 项目目录不存在或无法读取')
}
function binding(row) {
  return row ? { ...row, enabled: !!row.enabled } : null
}
const token = (value) => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value)
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const forbidden = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'messages',
  'attachments',
  'transcript',
  'chat',
  'sessionId',
  'threadId',
  'nativeId',
  'accessToken',
  'token',
  'password',
  'apiKey',
  'product',
  'meshes',
  'previousMeshes',
  'candidate',
])
function snapshot(state, id) {
  if (!object(state) || state.schema !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 1)
    fail('工作区格式或版本无效')
  if ((state.id != null && state.id !== id) || (state.projectId != null && state.projectId !== id))
    fail('工作区不属于此项目')
  if (!Array.isArray(state.tabs) || !state.tabs.length || state.tabs.length > 128)
    fail('工作区应包含 1 到 128 个标签页')
  if (
    state.references !== undefined &&
    (!referenceList.safeParse(state.references).success ||
      state.references.some((r) => r.revision > state.revision))
  )
    fail('画布引用数据或所属版本无效')
  const keys = new Set()
  for (const tab of state.tabs) {
    if (
      !object(tab) ||
      typeof tab.key !== 'string' ||
      !tab.key.length ||
      tab.key.length > 300 ||
      keys.has(tab.key) ||
      typeof tab.id !== 'string' ||
      !/^[a-zA-Z0-9_$-]{1,96}$/.test(tab.id) ||
      typeof tab.view !== 'string' ||
      !tab.view.length ||
      tab.view.length > 48
    )
      fail('工作区标签页无效或标识重复')
    if (
      (tab.scope != null && !object(tab.scope)) ||
      (tab.hidden != null &&
        (!Array.isArray(tab.hidden) || tab.hidden.some((h) => typeof h !== 'string'))) ||
      (tab.views != null && !object(tab.views))
    )
      fail('工作区标签页范围或显示状态无效')
    if (
      tab.visibility != null &&
      (!Array.isArray(tab.visibility) ||
        tab.visibility.some(
          (v) =>
            !Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'boolean',
        ))
    )
      fail('显隐数据无效')
    if (
      tab.cadDraft != null &&
      (!object(tab.cadDraft) ||
        !Number.isSafeInteger(tab.cadDraft.revision) ||
        tab.cadDraft.revision < 1 ||
        !Array.isArray(tab.cadDraft.ops) ||
        tab.cadDraft.ops.length > 500 ||
        tab.cadDraft.ops.some((op) => !object(op) || typeof op.op !== 'string'))
    )
      fail('建模草稿格式无效')
    if (tab.localEdit != null && !object(tab.localEdit)) fail('装配草稿格式无效')
    keys.add(tab.key)
  }
  if (!keys.has(state.active)) fail('工作区当前标签不存在')
  if (
    state.pair != null &&
    (!Array.isArray(state.pair) ||
      state.pair.length !== 2 ||
      new Set(state.pair).size !== 2 ||
      !state.pair.includes(state.active) ||
      !state.pair.every((k) => keys.has(k)))
  )
    fail('分屏标签无效')
  // This is an editor checkpoint, never a chat, a full design, or a mesh cache.
  const validate = (v, depth) => {
    if (depth > 64) fail('工作区嵌套层数过多')
    if (!v || typeof v !== 'object') {
      if (typeof v === 'number' && !Number.isFinite(v)) fail('工作区数值无效')
      return
    }
    for (const [k, child] of Object.entries(v)) {
      if (forbidden.has(k)) fail('工作区不接受此字段 ' + k)
      validate(child, depth + 1)
    }
  }
  validate(state, 0)
  const data = JSON.stringify(state)
  if (Buffer.byteLength(data) > 2_000_000) fail('工作区超过 2 MB，请减少打开的标签或草稿', 413)
  return data
}

export class WorkspaceStore {
  constructor(store) {
    this.store = store
    this.db = store.db
    this.db.exec(`
    CREATE TABLE IF NOT EXISTS wf_workspace_bindings (
      key TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, root TEXT NOT NULL UNIQUE,
      projectId TEXT UNIQUE, enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wf_workspace_switches (
      id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS wf_reference_batches (
      id TEXT NOT NULL, batch TEXT NOT NULL, data TEXT NOT NULL, created TEXT NOT NULL,
      PRIMARY KEY(id,batch)
    );
    CREATE TABLE IF NOT EXISTS wf_workspaces (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, clientId TEXT NOT NULL,
      updatedAt TEXT NOT NULL, state TEXT NOT NULL
    );`)
  }
  lookup(key) {
    return binding(this.db.prepare('SELECT * FROM wf_workspace_bindings WHERE key=?').get(key))
  }
  bindingFor(id) {
    return binding(this.db.prepare('SELECT * FROM wf_workspace_bindings WHERE id=?').get(id))
  }
  projectEnabled(id) {
    const row = this.db
      .prepare(
        `SELECT COALESCE(s.enabled,b.enabled,1) enabled FROM versions v
      LEFT JOIN wf_workspace_switches s ON s.id=v.id
      LEFT JOIN wf_workspace_bindings b ON b.id=v.id WHERE v.id=? LIMIT 1`,
      )
      .get(id)
    if (!row) fail('找不到项目', 404)
    return !!row.enabled
  }
  #setSwitch(id, enabled) {
    if (typeof enabled !== 'boolean') fail('工作台开关需要布尔值')
    if (enabled && this.db.prepare('SELECT 1 FROM archive WHERE id=?').get(id))
      fail('请先将 WonderFeb 项目移出归档')
    this.db
      .prepare(
        `INSERT INTO wf_workspace_switches(id,enabled) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled`,
      )
      .run(id, Number(enabled))
    this.db
      .prepare('UPDATE wf_workspace_bindings SET enabled=?,updatedAt=? WHERE id=? AND enabled<>?')
      .run(Number(enabled), now(), id, Number(enabled))
    return enabled
  }
  setProjectEnabled(id, enabled) {
    return this.store.transaction(() => {
      this.store.row(id)
      return this.#setSwitch(id, enabled)
    })
  }
  resolve({ root, projectId } = {}) {
    if (projectId != null && !token(projectId)) fail('Codex 项目标识无效')
    const match =
      projectId != null
        ? binding(this.db.prepare('SELECT * FROM wf_workspace_bindings WHERE projectId=?').get(projectId))
        : null
    // An explicit project identity must never fall through to a different project.
    if (projectId != null && (root == null || !match)) return match
    const find = this.db.prepare('SELECT * FROM wf_workspace_bindings WHERE root=?')
    let path = canonicalRoot(root ?? process.cwd())
    while (true) {
      const nearest = binding(find.get(path))
      if (nearest) return !match || match.key === nearest.key ? nearest : null
      const parent = dirname(path)
      if (parent === path) return null
      path = parent
    }
  }
  bind({ id, root = process.cwd(), projectId, enabled, replace = false }) {
    const path = canonicalRoot(root)
    if (projectId != null && !token(projectId)) fail('Codex 项目标识无效')
    if ((enabled !== undefined && typeof enabled !== 'boolean') || typeof replace !== 'boolean')
      fail('关联设置无效')
    return this.store.transaction(() => {
      this.store.row(id)
      if (this.db.prepare('SELECT 1 FROM archive WHERE id=?').get(id))
        fail('请先将 WonderFeb 项目移出归档')
      const matches = this.db
        .prepare('SELECT * FROM wf_workspace_bindings WHERE root=? OR projectId=? OR id=?')
        .all(path, projectId ?? null, id)
      if (matches.length > 1) fail('新关联会占用多份现有关联，请先明确解除需要更改的关联', 409)
      const old = binding(matches[0])
      const compatible =
        old &&
        old.root === path &&
        old.id === id &&
        (!projectId || !old.projectId || old.projectId === projectId)
      if (old && !compatible && !replace)
        fail('该目录、Codex 项目或 WonderFeb 设计已有其他关联，请核对后指定 replace:true', 409)
      if (old && !compatible)
        this.db.prepare('DELETE FROM wf_workspace_bindings WHERE key=?').run(old.key)
      // Rotate the routing key when changing ownership. Stale links cannot
      // inadvertently control a newly associated project.
      const key = compatible ? old.key : randomUUID()
      const native = projectId ?? (old?.root === path ? old.projectId : null)
      const active = enabled ?? this.projectEnabled(id)
      if (compatible && native === old.projectId && active === old.enabled) return old
      this.db
        .prepare(
          `INSERT INTO wf_workspace_bindings(key,id,root,projectId,enabled,updatedAt)
     VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET projectId=excluded.projectId,
     enabled=excluded.enabled,updatedAt=excluded.updatedAt`,
        )
        .run(key, id, path, native, Number(active), now())
      this.#setSwitch(id, active)
      return this.lookup(key)
    })
  }
  setEnabled(key, enabled) {
    if (typeof enabled !== 'boolean') fail('工作台开关需要布尔值')
    return this.store.transaction(() => {
      const current = this.lookup(key)
      if (!current) fail('找不到项目关联', 404)
      this.#setSwitch(current.id, enabled)
      return this.lookup(key)
    })
  }
  unbind(key) {
    if (!this.db.prepare('DELETE FROM wf_workspace_bindings WHERE key=?').run(key).changes)
      fail('找不到项目关联', 404)
    return { bound: false }
  }
  read(id) {
    const row = this.db.prepare('SELECT * FROM wf_workspaces WHERE id=?').get(id)
    if (!row) {
      if (!this.db.prepare('SELECT 1 FROM versions WHERE id=? LIMIT 1').get(id)) fail('找不到项目', 404)
      return { id, version: 0, state: null, clientId: null, updatedAt: null }
    }
    return { ...row, state: JSON.parse(row.state) }
  }
  save(id, { version, clientId, state } = {}) {
    if (!Number.isSafeInteger(version) || version < 0 || !token(clientId))
      fail('工作区版本或客户端标识无效')
    const data = snapshot(state, id)
    return this.store.transaction(() => {
      if (!this.projectEnabled(id)) fail('该项目的工作台已关闭', 409)
      const previous = this.read(id)
      const latest = this.db
        .prepare('SELECT MAX(revision) AS revision FROM versions WHERE id=?')
        .get(id).revision
      if (state.revision > latest) fail('工作区关联的设计版本尚未保存', 409)
      if (previous.version !== version || previous.state?.revision > state.revision)
        fail('另一窗口已更新工作区，请先载入最新状态', 409)
      if (previous.state && data === JSON.stringify(previous.state)) return previous
      this.db
        .prepare(
          `INSERT INTO wf_workspaces(id,version,clientId,updatedAt,state)
       VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,
       clientId=excluded.clientId,updatedAt=excluded.updatedAt,state=excluded.state`,
        )
        .run(id, version + 1, clientId, now(), data)
      return this.read(id)
    })
  }
  // Freeze only a batch explicitly handed to the browser's native annotation
  // editor. The user can change the live set before sending that annotation.
  saveReferenceBatch(id, { batch, references } = {}) {
    const list = referenceList.safeParse(references)
    if (typeof batch !== 'string' || !/^[a-f0-9]{24}$/.test(batch) || !list.success || !list.data.length)
      fail('无效的引用批次')
    return this.store.transaction(() => {
      if (!this.projectEnabled(id)) fail('项目工作台已关闭', 409)
      const current = this.store.readProduct(id)
      if (list.data.some((r) => r.revision > current.revision)) fail('引用版本无效', 409)
      const data = JSON.stringify(list.data)
      const record = this.db
        .prepare('SELECT data FROM wf_reference_batches WHERE id=? AND batch=?')
        .get(id, batch)
      if (record && record.data !== data) fail('引用批次已存在', 409)
      if (!record) {
        this.db
          .prepare('INSERT INTO wf_reference_batches(id,batch,data,created) VALUES(?,?,?,?)')
          .run(id, batch, data, now())
        this.db
          .prepare(
            'DELETE FROM wf_reference_batches WHERE rowid IN (SELECT rowid FROM wf_reference_batches WHERE id=? ORDER BY rowid DESC LIMIT -1 OFFSET 32)',
          )
          .run(id)
      }
      return { batch, count: list.data.length }
    })
  }
  referenceBatch(id, batch) {
    const record = this.db
      .prepare('SELECT data,created FROM wf_reference_batches WHERE id=? AND batch=?')
      .get(id, batch)
    if (!record) fail('当前项目中找不到这一批引用，请核对批次或使用批注中的坐标', 404)
    return { id, batch, created: record.created, references: readReferences(JSON.parse(record.data)) }
  }
  context(id) {
    const { state, version, updatedAt } = this.read(id)
    const p = this.store.readProduct(id)
    const tab = state?.tabs.find((t) => t.key === state.active)
    const active = tab && makeTab(p, tab.id, tab)
    const scope = active?.scope ?? null
    const board = scope?.boardId ? p.boards.find((b) => b.id === scope.boardId) : null
    const hasTable = (name) =>
      this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
    const remembered =
      hasTable('wf_chat_projects') &&
      this.db.prepare('SELECT memory FROM wf_chat_projects WHERE project=?').get(id)
    const memory = remembered?.memory
      ? JSON.parse(remembered.memory)
      : { requirements: '', constraints: '', decisions: '' }
    const runs = hasTable('runs')
      ? this.db
          .prepare(
            `SELECT id,revision,job,engine,batch,created,state,
       summary,counts,acceptance,json_extract(config,'$.scope') scope FROM runs
       WHERE id=? ORDER BY created DESC,rowid DESC LIMIT 80`,
          )
          .all(id)
          .map(({ scope, counts, acceptance, ...run }) => ({
            ...run,
            options: { scope: scope ? JSON.parse(scope) : undefined },
            counts: counts ? JSON.parse(counts) : null,
            acceptance: acceptance ? JSON.parse(acceptance) : null,
          }))
      : []
    const activeTasks = runs.filter(pending).map((r) => ({
      job: r.job,
      engine: r.engine,
      revision: r.revision,
      state: r.state,
      scope: r.options.scope,
    }))
    const workspaceStale = !!state && state.revision !== p.revision
    const drafts =
      state?.tabs.flatMap((t) => {
        const draft = t.localEdit ?? t.cadDraft
        const count = t.localEdit ? 1 : t.cadDraft?.ops?.length
        return count
          ? [
              {
                key: t.key,
                documentId: t.id,
                revision: draft.revision,
                count,
                stale: draft.revision !== p.revision,
              },
            ]
          : []
      }) ?? []
    const draft = drafts.find((d) => d.key === state.active)
    const selection = active
      ? productSelection(
          p,
          {
            ...state.selection,
            activeDocumentId: active.id,
            documentId: active.id,
            assemblyId: active.assemblyId ?? state.selection?.assemblyId,
            instancePath: active.path,
            selected: active.ref,
            view: active.view,
            tool: tab.tools?.[tab.view] ?? tab.tool,
            openDocs: state.tabs.map((t) => t.id),
            draft: draft
              ? {
                  count: draft.count,
                  operations: tab.localEdit
                    ? [{ op: 'update', id: tab.localEdit.id, patch: tab.localEdit.fields }]
                    : tab.cadDraft.ops,
                  stale: draft.stale,
                }
              : workspaceStale && state.selection?.draft
                ? { ...state.selection.draft, stale: true }
                : state.selection?.draft,
          },
          board ? { scope } : undefined,
        )
      : null
    let verification = selection?.verification ?? null
    if (scope) {
      const latest = runs.find(
        (r) => r.revision === p.revision && sameScope(scope, r.options.scope) && r.engine === 'ngspice',
      )
      const review = reviewStatus(runs, { id, revision: p.revision, scope })
      if (active.kind === 'simulation' && latest) {
        verification = {
          state: verdict(latest),
          title: latest.summary,
          revision: p.revision,
          source: 'engine',
          job: latest.job,
        }
      } else if (review.batch) {
        verification = {
          state: review.state,
          title: review.title,
          revision: p.revision,
          source: 'review',
          batch: review.batch,
        }
      }
    }
    return {
      id,
      name: p.name,
      revision: p.revision,
      view: active?.view ?? null,
      scope,
      boardName: board?.name ?? null,
      selected: selection?.selected ?? null,
      engine:
        active?.view === 'engines' && [...engineIds, 'quick', 'review', 'manage'].includes(active.engine)
          ? active.engine
          : null,
      selection,
      split: !!state?.pair,
      lastSeen: updatedAt,
      references: readReferences(state?.references),
      workspaceVersion: version,
      workspaceRevision: state?.revision ?? null,
      workspaceStale,
      drafts,
      memory,
      activeTasks,
      verification,
    }
  }
}
