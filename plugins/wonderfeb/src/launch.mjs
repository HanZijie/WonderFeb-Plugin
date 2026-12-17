import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { makeProduct } from './product.mjs'
import { WorkspaceStore } from './workspace-store.mjs'

// Match every supplied workspace root. A single known match plus an unrelated
// folder still leaves the active workspace ambiguous.
export function rootBinding(spaces, roots) {
  if (!roots.length) return null
  let chosen = null
  for (const root of roots) {
    if (!root) return null
    let link
    try {
      link = spaces.resolve({ root })
    } catch {
      return null
    }
    if (!link || (chosen && link.key !== chosen.key)) return null
    chosen = link
  }
  return spaces.db.prepare('SELECT 1 FROM archive WHERE id=?').get(chosen.id) ? null : chosen
}

function startupKey(roots) {
  if (!roots.length) return 'default'
  const paths = roots.map((root) => {
    try {
      return realpathSync.native(root)
    } catch {
      return root
    }
  })
  return createHash('sha256')
    .update(JSON.stringify([...new Set(paths)].sort()))
    .digest('hex')
}

// This fallback is confined to opening the UI. A headless context request
// must never infer a project's selection or notes from a global binding.
export function launchTarget(spaces, roots) {
  let link = rootBinding(spaces, roots)
  if (!roots.length) {
    const rows = spaces.db
      .prepare(
        `
      SELECT b.id, b.key FROM wf_workspace_bindings b
      LEFT JOIN archive a ON a.id=b.id
      LEFT JOIN wf_workspace_switches s ON s.id=b.id
      WHERE a.id IS NULL AND b.enabled=1 AND COALESCE(s.enabled,1)=1
      AND EXISTS (SELECT 1 FROM versions WHERE id=b.id) LIMIT 2
    `,
      )
      .all()
    if (rows.length === 1) link = rows[0]
  }
  return link ? { id: link.id, workspace: link.key } : { choose: '1', startup: startupKey(roots) }
}

export function startupProject(store, key = 'default') {
  if (
    typeof key !== 'string' ||
    !/^(?:default|[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(key)
  )
    throw Object.assign(Error('启动工作区标识无效'), { status: 400 })
  const spaces = new WorkspaceStore(store)
  return store.transaction(() => {
    const db = store.db
    db.exec('CREATE TABLE IF NOT EXISTS wf_startups (key TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE)')
    const existing = db
      .prepare(
        `
      SELECT s.id FROM wf_startups s
      LEFT JOIN archive a ON a.id=s.id
      WHERE s.key=? AND a.id IS NULL AND EXISTS (SELECT 1 FROM versions WHERE id=s.id)
    `,
      )
      .get(key)
    if (existing && !spaces.bindingFor(existing.id)) return { id: existing.id }

    // Concurrent launches may create at most one editable starter per key.
    const id = randomUUID()
    store.write(id, 1, makeProduct('未命名项目', 'empty'), 'WonderFeb', '新建空白项目')
    db.prepare(
      'INSERT INTO wf_startups(key,id) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET id=excluded.id',
    ).run(key, id)
    return { id }
  })
}
