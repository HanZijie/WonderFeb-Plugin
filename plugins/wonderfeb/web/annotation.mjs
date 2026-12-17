import { tr } from './i18n.mjs'
// A web page can request an editable browser annotation, but only its owner
// may save it. Keep every call synchronous with an explicit click.
export function canAnnotate() {
  return (
    typeof document !== 'undefined' &&
    window.top === window &&
    typeof document.oai?.annotation?.request === 'function'
  )
}
export function annotationOptions(project, items, batch, describe) {
  const lines = items.map((r, i) => i + 1 + '. ' + describe(r, false))
  const heading = 'WonderFeb · ' + items.length + tr(' 项引用 · ') + batch
  let initialComment = heading
  for (const text of lines) {
    if (initialComment.length + text.length + 1 > 238) {
      initialComment += '…'
      break
    }
    initialComment += '\n' + text
  }
  // Desktop permits at most six flat fields, 256 UTF-16 units per string.
  const metadata = { projectId: project.id, revision: project.revision, batch, count: items.length }
  for (const [index, r] of items.slice(0, 2).entries()) {
    const data = [r.documentId, r.ref, r.space, r.point.join(','), r.normal?.join(',')]
      .filter(Boolean)
      .join(' ')
    if (data.length <= 256) metadata['point' + (index + 1)] = data
  }
  if (new TextEncoder().encode(JSON.stringify(metadata)).length > 2048) delete metadata.point2
  return { initialComment, metadata, omitScreenshot: true }
}
export function openAnnotation(target, options) {
  if (!canAnnotate() || !target?.isConnected) return false
  try {
    return document.oai.annotation.request(target, options)?.accepted === true
  } catch {
    return false
  }
}
