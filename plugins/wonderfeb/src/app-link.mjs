// Codex global apps own a separate conversation. A link must not claim to
// attach to whichever thread happens to be focused on the desktop.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function appLink(id, workspace) {
  if (!uuid.test(id) || (workspace != null && !uuid.test(workspace))) throw Error('工作台关联标识无效')
  const params = new URLSearchParams({ id })
  if (workspace) params.set('workspace', workspace)
  return (
    'codex://plugins/wonderfeb@wonderfeb-plugin/app/wonderfeb_workbench?path=' +
    encodeURIComponent('/?' + params)
  )
}
export function parseAppLink(path) {
  if (typeof path !== 'string' || !path.startsWith('/?') || path.length > 128 || path.includes('#'))
    return null
  const q = new URLSearchParams(path.slice(2))
  for (const key of q.keys()) {
    if (!['id', 'workspace'].includes(key) || q.getAll(key).length !== 1 || !uuid.test(q.get(key)))
      return null
  }
  return q.has('id') ? Object.fromEntries(q) : null
}
