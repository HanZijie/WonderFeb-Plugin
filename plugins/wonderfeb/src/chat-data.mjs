import { productEntries } from './product-context.mjs'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status })
}
export const clean = (value, max, label, optional = false) => {
  if (optional && value == null) return ''
  if (
    typeof value !== 'string' ||
    value.includes('\0') ||
    value.length > max ||
    (!optional && !value.trim())
  ) {
    fail(label + '无效，最多 ' + max + ' 字符')
  }
  return value.trim()
}
export const key = (value) => clean(value, 256, '标识')
export const now = () => new Date().toISOString()
export const limit = (value, n = 1200) => {
  const text = String(value ?? '')
  return text.length > n ? text.slice(0, n) + '…（已截断）' : text
}
export const existingRefs = (project, refs = []) => {
  if (!Array.isArray(refs) || refs.length > 100 || refs.some((ref) => typeof ref !== 'string'))
    fail('元件引用格式无效')
  const ids = new Set(
    project.schemaVersion === 2
      ? productEntries(project).map(([id]) => id)
      : [
          ...project.components.map((c) => c.ref),
          ...project.traces.map((t) => t.id),
          ...(project.mechanical?.parts || []).map((t) => t.id),
          'board',
          'base',
          'lid',
        ],
  )
  if (refs.some((ref) => !ids.has(ref))) fail('引用的对象不在当前设计中', 409)
  return [...new Set(refs)]
}
export function assistantRefs(p, text, operations = []) {
  const known = new Set(
    p.schemaVersion === 2
      ? productEntries(p).map(([id]) => id)
      : [
          ...(p.components ?? []).map((c) => c.ref),
          ...(p.traces ?? []).map((t) => t.id),
          ...(p.mechanical?.parts || []).map((t) => t.id),
        ],
  )
  const tokens = [...text.matchAll(/[A-Za-z][A-Za-z0-9_-]*/g)].map((m) => m[0])
  const names = [...operations.flatMap((o) => [o?.ref, o?.id]), ...tokens]
  return [...new Set(names.filter((s) => known.has(s)))].slice(0, 100)
}

const images = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const maxFiles = 8,
  maxBytes = 1_310_720
function imageType(data) {
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp'
  return null
}
export function uploads(files = []) {
  if (!Array.isArray(files) || files.length > maxFiles) fail('每次最多附加 8 个文件')
  let size = 0
  return files.map((f) => {
    const name = clean(f?.name, 160, '文件名')
    if (/[\\/\u0000-\u001F]/.test(name) || ['.', '..'].includes(name)) fail('附件文件名不能包含路径')
    const b64 = f.data
    if (typeof b64 !== 'string' || !b64 || b64.length > 1_750_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64))
      fail('附件内容不是有效的 Base64')
    const bytes = Buffer.from(b64, 'base64')
    if (bytes.toString('base64') !== b64) fail('附件内容不是有效的 Base64')
    size += bytes.length
    if (size > maxBytes) fail('附件总大小上限为 1.25 MiB', 413)
    const ext = name.split('.').pop().toLowerCase()
    const image = imageType(bytes)
    const type = clean(f.type, 100, '文件类型', true).toLowerCase().split(';')[0]
    if (image) {
      if (
        type &&
        type !== 'application/octet-stream' &&
        type !== image &&
        !(image === 'image/jpeg' && type === 'image/jpg')
      )
        fail('图像内容与类型不匹配')
      return { id: randomUUID(), name, type: image, bytes }
    }
    const textType = /^text\//.test(type) || type === 'application/json'
    const textExt = [
      'txt',
      'md',
      'json',
      'csv',
      'tsv',
      'sp',
      'cir',
      'net',
      'kicad_pcb',
      'kicad_sch',
      'log',
      'yaml',
      'yml',
    ].includes(ext)
    if (
      (!textType && !textExt) ||
      type.startsWith('image/') ||
      ['jpg', 'jpeg', 'webp', 'png', 'svg'].includes(ext)
    )
      fail('仅支持文本、JSON、KiCad 和 PNG/JPEG/WebP 图片')
    try {
      if (new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\0')) throw Error()
    } catch {
      fail('附件须为 UTF-8 纯文本或支持的图片')
    }
    return {
      id: randomUUID(),
      name,
      type: ext === 'json' || type === 'application/json' ? 'application/json' : 'text/plain',
      bytes,
    }
  })
}

// Only data chosen by the user are materialized, using generated basenames.
export async function withAttachments(files, fn) {
  const imagesToSend = files.filter((f) => Object.hasOwn(images, f.type))
  const text = files.filter((f) => !Object.hasOwn(images, f.type))
  const share = Math.floor(24000 / Math.max(1, text.length))
  const context = text.map((f) => ({ name: f.name, text: limit(f.bytes.toString('utf8'), share) }))
  const dir = imagesToSend.length ? await mkdtemp(join(tmpdir(), 'wonderfeb-images-')) : null
  try {
    const paths = []
    for (const f of imagesToSend) {
      const path = join(dir, f.id + '.' + images[f.type])
      await writeFile(path, f.bytes, { flag: 'wx', mode: 0o600 })
      paths.push(path)
    }
    return await fn(paths, context)
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}

export function displayText(text) {
  // Suppress unfinished edits as soon as a reserved fence opens.
  const visible = text.replace(/^`{3}wonderfeb\b[\s\S]*?(?:^`{3}[ \t]*(?:\r?\n|$)|(?![\s\S]))/gim, '')
  return visible.trim()
}
export function extractProposal(text) {
  if (!/^`{3}wonderfeb\b/im.test(text)) return null
  const matches = [...text.matchAll(/^`{3}wonderfeb[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gim)]
  if (matches.length !== 1 || text.match(/^`{3}wonderfeb\b/gim).length !== 1)
    fail('变更预览格式不完整，请重新生成一个操作数组。')
  if (Buffer.byteLength(matches[0][1]) > 120000) fail('变更过大，请分批生成。')
  let operations
  try {
    operations = JSON.parse(matches[0][1])
  } catch {
    fail('变更操作 JSON 无效，请重新生成。')
  }
  if (
    !Array.isArray(operations) ||
    !operations.length ||
    operations.length > 500 ||
    operations.some((op) => typeof op?.op !== 'string')
  )
    fail('变更操作应包含 1 至 500 项。')
  return operations
}
