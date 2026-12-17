// Locking protects future edits. It doesn't affect the current geometry.
// Only this narrow command shape may reuse another operation list's result.
export function lockOnly(op) {
  return (
    op?.op === 'update_part' &&
    typeof op.values?.locked === 'boolean' &&
    Object.keys(op.values).length === 1
  )
}
export function geometryKey(ops = []) {
  return JSON.stringify(ops.filter((op) => !lockOnly(op)))
}
