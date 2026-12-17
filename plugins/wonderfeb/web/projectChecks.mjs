import { check } from '../src/analysis.mjs'
import { checkSystem } from '../src/system.mjs'
import { verdict } from '../src/verification.mjs'

const reports = new WeakMap()
export function quickCheck(product, kind, doc) {
  if (!reports.has(product)) reports.set(product, new Map())
  const cache = reports.get(product)
  if (!cache.has(doc.id)) {
    const report =
      kind === 'assembly'
        ? checkSystem(product, doc.id)
        : { issues: check({ ...doc, enclosure: { enabled: false } }) }
    cache.set(doc.id, report)
  }
  return cache.get(doc.id)
}

export function localStatus(issues) {
  return issues.some((i) => i.severity === 'error')
    ? 'failed'
    : issues.some((i) => i.severity === 'warning')
      ? 'warning'
      : 'passed'
}

// An engine result belongs to the project snapshot and the particular design
// being checked. Never borrow acceptance results from another task on the PCB.
export function evidence(product, doc, engine, runs = []) {
  const boardId = doc.boardId ?? doc.id
  const matches = runs.filter((r) => {
    const scope = r.options?.scope ?? { boardId: 'pcb', simulationId: 'sim' }
    return (
      r.id === product.id &&
      r.engine === engine &&
      scope.boardId === boardId &&
      (!doc.simulation || scope.simulationId === doc.id)
    )
  })
  const run = matches.find((r) => r.revision === product.revision) ?? matches[0]
  return { run, status: run && run.revision !== product.revision ? 'stale' : verdict(run) }
}

export function designStatus(product, kind, doc, runs = []) {
  if (kind === 'simulation') return evidence(product, doc, 'ngspice', runs).status
  if (!['board', 'assembly'].includes(kind)) return 'missing'
  if (kind === 'board' && !doc.components.length && !doc.traces.length) return 'missing'
  const report = quickCheck(product, kind, doc)
  if (report.metrics?.errors) return 'failed'
  const local = localStatus(report.issues)
  if (kind === 'assembly' || local === 'failed') return local
  const other = ['kicad-erc', 'kicad-drc'].map((engine) => evidence(product, doc, engine, runs).status)
  return (
    [
      'failed',
      'error',
      'running',
      'queued',
      'warning',
      'stale',
      'incomplete',
      'missing',
      'cancelled',
    ].find((key) => [local, ...other].includes(key)) ?? local
  )
}
