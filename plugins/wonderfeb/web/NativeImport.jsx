import { tr } from './i18n.mjs'
import React, { useEffect, useMemo, useState } from 'react'
import { gzipSync } from 'fflate'
import { Modal, LocalForm, fmt } from './primitives.jsx'
import { api } from './Workspace.jsx'
import SolidPreview from './SolidPreview.jsx'
import { rememberNativeMesh } from './nativeMesh.mjs'
import './native-import.css'

export const supportedFiles = '.json,.kicad_pcb,.step,.stp,.iges,.igs,.brep'
async function encoded(file) {
  if (!file.size || file.size > 64_000_000) throw Error(tr('请选择 64 MB 以内的非空几何文件'))
  const data =
    typeof CompressionStream === 'function'
      ? new Uint8Array(
          await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
        )
      : gzipSync(new Uint8Array(await file.arrayBuffer()))
  if (data.length > 11_850_000) throw Error(tr('压缩后超过项目快照容量，请拆分文件'))
  let binary = ''
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(binary)
}
export default function NativeImport({ file, close, target, submit }) {
  const [name, rename] = useState(
    file.name
      .replace(/\.[^.]+$/, '')
      .trim()
      .slice(0, 95) || tr('导入零件'),
  )
  const [tolerance, setTolerance] = useState('0.05')
  const [job, start] = useState({ tolerance: 0.05 })
  const [pending, wait] = useState(true)
  const [error, fail] = useState('')
  const [data, show] = useState(null)
  const [saving, save] = useState(false)
  useEffect(() => {
    let alive = true
    wait(true)
    show(null)
    fail('')
    async function run() {
      const body = {
        action: 'import',
        filename: file.name,
        source: await encoded(file),
        revision: target?.revision,
        tolerance: job.tolerance,
      }
      if (!alive) return
      const payload = await api((target ? '/' + target.id : '') + '/geometry', 'POST', body)
      if (alive) show({ payload, body })
    }
    run()
      .catch((e) => {
        if (alive) fail(e.message)
      })
      .finally(() => {
        if (alive) wait(false)
      })
    return () => {
      alive = false
    }
  }, [file, job, target?.id, target?.revision])
  const meshes = useMemo(
    () =>
      data
        ? [{ ...data.payload.mesh, role: 'native', color: '#819db4', name: file.name, candidate: true }]
        : [],
    [data, file.name],
  )
  const preview = data?.payload
  const stats = preview?.stats
  const commit = async (e) => {
    e.preventDefault()
    if (!preview || !name.trim() || saving || pending) return
    save(true)
    fail('')
    try {
      const body = {
        ...data.body,
        name: name.trim(),
        doc: preview.doc,
        geometryId: preview.geometryId,
        commit: true,
      }
      const product = await submit(body)
      rememberNativeMesh(product.id, preview)
      close()
    } catch (err) {
      fail(err.message)
      save(false)
    }
  }
  return (
    <Modal
      title={target ? tr('导入原生几何') : tr('从原生几何新建项目')}
      close={saving ? () => {} : close}
      wide
    >
      <LocalForm className="wfNativeImport" onSubmit={commit}>
        <div className="wfImportFile">
          <span>{file.name}</span>
          <span>{fmt(file.size / 1024)} KB</span>
        </div>
        <div className="wfImportStage">
          {pending ? (
            <span role="status">{tr('正在读取原生几何…')}</span>
          ) : stats ? (
            <SolidPreview meshes={meshes} />
          ) : (
            <span>{tr('无法生成预览')}</span>
          )}
        </div>
        {stats && (
          <div className="wfImportFacts">
            <b>{preview.format.toUpperCase()}</b>
            <span>
              {stats.solids}
              {tr(' 个实体')}
            </span>
            <span>
              {stats.faces}
              {tr(' 个面')}
            </span>
            <span>{stats.bounds.max.map((v, i) => fmt(v - stats.bounds.min[i])).join(' × ')} mm</span>
            <span>
              {tr('面积 ')}
              {fmt(stats.area)} mm²
            </span>
          </div>
        )}
        {preview?.warnings?.map((w, i) => (
          <p key={i} className="notice">
            {w}
          </p>
        ))}
        <div className="wfImportRow">
          <label>
            {tr('零件名称')}
            <input
              className="field"
              required
              maxLength={100}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <label>
            {tr('网格公差 (mm)')}
            <input
              type="number"
              className="field"
              min=".001"
              max="5"
              step="any"
              value={tolerance}
              onChange={(e) => setTolerance(e.target.value)}
              required
            />
          </label>
          <button
            className="btn"
            type="button"
            disabled={pending || saving || Number(tolerance) < 0.001 || Number(tolerance) > 5}
            onClick={() => start({ tolerance: Number(tolerance) })}
          >
            {tr('更新预览')}
          </button>
        </div>
        {!!error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
        <div className="dialogFoot">
          <button className="btn" type="button" disabled={saving} onClick={close}>
            {tr('取消')}
          </button>
          <button
            className="btn primary"
            disabled={!stats || !name.trim() || Number(tolerance) !== job.tolerance || saving || pending}
          >
            {saving ? tr('正在导入…') : tr('确认导入')}
          </button>
        </div>
      </LocalForm>
    </Modal>
  )
}
