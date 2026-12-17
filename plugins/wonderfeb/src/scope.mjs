// Editor context travels with each request. Two tabs can work on different
// boards without changing a server-wide "active" document.
export const scopeKeys = ['boardId', 'enclosureId', 'simulationId']
export function scopeQuery(scope) {
  const params = new URLSearchParams()
  for (const k of scopeKeys) if (scope?.[k] !== undefined) params.set(k, scope[k] ?? '')
  return params.toString()
}
export function queryScope(params) {
  return Object.fromEntries(scopeKeys.filter((k) => params.has(k)).map((k) => [k, params.get(k) || null]))
}
export function sameScope(a, b) {
  // Jobs saved by 0.4 only had one possible target.
  const legacy = { boardId: 'pcb', enclosureId: 'shell', simulationId: 'sim' }
  return scopeKeys.every((k) => ((a ?? legacy)[k] ?? null) === ((b ?? legacy)[k] ?? null))
}
export function requireBoard(p) {
  if (!p.board) throw Error('此项目没有 PCB，请在产品结构中新建电路板或使用产品命令')
  return p
}
// Creating is different from reparameterizing the shell currently on screen.
// The new document ID is allocated atomically by mergeView on save.
export function targetScope(scope, operations = []) {
  return operations?.some?.((op) => op.op === 'create_enclosure')
    ? { ...scope, enclosureId: null }
    : scope
}

// A 0.4 preview already shows the original shell being edited in place.
// Preserve that meaning, including multiple edits in a single old draft.
export function legacyCommands(ops) {
  if (!Array.isArray(ops)) return ops
  return ops.map((op) => (op?.op === 'create_enclosure' ? { ...op, op: 'update_enclosure' } : op))
}
