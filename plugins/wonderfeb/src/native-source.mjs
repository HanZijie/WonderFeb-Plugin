import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { nativeFeatures, filename } from './native-schema.mjs'

export const maxSource = 64_000_000
const digest = (data) => createHash('sha256').update(data).digest('hex')
const extensions = { step: 'step', stp: 'step', igs: 'iges', iges: 'iges', brep: 'brep' }
export function formatFor(file) {
  const name = filename.parse(file)
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (!Object.hasOwn(extensions, ext) || !name.includes('.'))
    throw Error('请选择 STEP、STP、IGES、IGS 或 BREP 文件')
  return extensions[ext]
}
export function unpack(source) {
  try {
    return gunzipSync(Buffer.from(source, 'base64'), { maxOutputLength: maxSource })
  } catch {
    throw Error('原始几何压缩数据损坏或展开超过 64 MB')
  }
}
export function prepareSource(filename, bytes) {
  const format = formatFor(filename)
  if (!bytes.length || bytes.length > maxSource) throw Error('原生几何必须是 64 MB 以内的非空文件')
  const source = gzipSync(bytes).toString('base64')
  if (source.length > 15_800_000) throw Error('原始几何压缩后超过项目快照容量')
  return { format, filename, bytes: bytes.length, source, sha256: digest(bytes) }
}
export function shapeKey(native, features) {
  return digest(JSON.stringify(['occt-v1', native.format, native.sha256, nativeFeatures.parse(features)]))
}
export function sourceBytes(native) {
  const bytes = unpack(native.source)
  if (
    formatFor(native.filename) !== native.format ||
    bytes.length !== native.bytes ||
    digest(bytes) !== native.sha256
  )
    throw Error('原始几何校验失败，请从源文件重新导入')
  return bytes
}
export function verifyNativeProduct(p, before) {
  for (const { part } of p.parts) {
    const n = part.native
    if (!n) continue
    const prev = before?.parts.find((d) => d.part.native?.sha256 === n.sha256)?.part.native
    if (
      !prev ||
      prev.source !== n.source ||
      prev.bytes !== n.bytes ||
      prev.format !== n.format ||
      prev.filename !== n.filename
    )
      sourceBytes(n)
    if (shapeKey(n, part.features) !== n.geometryId)
      throw Error('原生特征已更改，请用 hybrid_model 或建模页重新计算')
  }
}
