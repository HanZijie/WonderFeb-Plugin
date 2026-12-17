import { tr } from './i18n.mjs'
import React from 'react'
import { X } from 'lucide-react'
import { editProduct } from '../src/product.mjs'
import { checkSystem } from '../src/system.mjs'
import { LocalForm } from './primitives.jsx'

const titles = {
  width: '宽度',
  depth: '深度',
  thickness: '厚度',
  height: '高度',
  wall: '壁厚',
  gap: '板边间距',
  standoff: '支柱高度',
  topGap: '顶隙',
  diameter: '直径',
}
function sizes(doc) {
  if (doc.board) return { width: doc.board.width, depth: doc.board.depth, thickness: doc.board.thickness }
  if (doc.enclosure) return doc.mechanical?.enclosure ?? doc.enclosure
  if (doc.part?.native) return {}
  if (doc.part) {
    const { sketch, features } = doc.part
    return {
      width: sketch.width,
      depth: sketch.depth,
      diameter: sketch.diameter,
      height: features[0]?.height,
    }
  }
  return {}
}
export function dimensions(doc) {
  return Object.fromEntries(
    Object.entries(sizes(doc)).filter(([k, v]) => titles[k] && Number.isFinite(v)),
  )
}
export function beginDimensionEdit(ctx, row) {
  const name = row.doc.name.slice(0, 85) + tr(' · 独立')
  const newId =
    'local_' + Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('_')
  ctx.patchTab({
    view: 'scene',
    path: row.path,
    localEdit: {
      id: row.doc.id,
      path: row.path,
      revision: ctx.product.revision,
      name,
      newId,
      shared: false,
      fields: dimensions(row.doc),
    },
  })
}
export function previewDimensions(product, assemblyId, edit) {
  if (!edit) return null
  if (product.revision !== edit.revision) return { error: tr('项目已更新，请取消本次预览后重试。') }
  try {
    const d = [...product.boards, ...product.parts, ...product.enclosures].find((d) => d.id === edit.id)
    const values = {}
    for (const [k, v] of Object.entries(edit.fields)) {
      if (v === '' || !Number.isFinite(+v) || +v < 0) throw Error(tr('请填写有效尺寸'))
      if (+v !== sizes(d)[k]) values[k] = +v
    }
    if (!Object.keys(values).length) return { unchanged: true }
    const operations = []
    if (!edit.shared)
      operations.push({
        op: 'detach_occurrence',
        assemblyId,
        path: edit.path,
        newId: edit.newId,
        name: edit.name,
      })
    const patch = d.board
      ? { board: values }
      : d.part
        ? values
        : d.mechanical?.enclosure
          ? { mechanical: { ...d.mechanical, enclosure: { ...d.mechanical.enclosure, ...values } } }
          : { enclosure: values }
    operations.push({ op: 'update', id: edit.shared ? d.id : edit.newId, patch })
    const next = editProduct(product, operations)
    return { operations, product: next, report: checkSystem(next, assemblyId) }
  } catch (e) {
    return { error: e.message }
  }
}
export default function DimensionPanel({ ctx, preview }) {
  const { tab, patchTab, busy, onEdit, message } = ctx
  const local = tab.localEdit
  const patch = (delta) => patchTab({ localEdit: { ...local, ...delta } })
  const close = () => patchTab({ localEdit: null })
  const save = async (event) => {
    event.preventDefault()
    if (!preview.operations || busy) return
    try {
      await onEdit(
        preview.operations,
        local.shared ? tr('在装配中修改共享设计') : tr('独立化实例并修改尺寸'),
      )
      close()
    } catch (e) {
      message(e.message)
    }
  }
  return (
    <LocalForm className="wfInPlace" onSubmit={save}>
      <div className="row">
        <b>
          {tr('就地编辑 · ')}
          {local.path}
        </b>
        <div className="spacer" />
        <button type="button" aria-label={tr('取消就地编辑')} onClick={close}>
          <X size={15} />
        </button>
      </div>
      <label>
        {tr('影响范围')}
        <select
          className="field"
          aria-label={tr('影响范围')}
          value={local.shared ? 'shared' : 'local'}
          onChange={(e) => patch({ shared: e.target.value === 'shared' })}
        >
          <option value="local">{tr('仅此实例 · 创建独立设计')}</option>
          <option value="shared">{tr('原始设计 · 所有引用')}</option>
        </select>
      </label>
      <div className="grid2">
        {Object.entries(local.fields).map(([key, value]) => (
          <label key={key}>
            {tr(titles[key])} (mm)
            <input
              type="number"
              step="any"
              className="field"
              aria-label={tr(titles[key]) + ' (mm)'}
              value={value}
              onChange={(e) => patch({ fields: { ...local.fields, [key]: e.target.value } })}
            />
          </label>
        ))}
      </div>
      <small className={preview.error ? 'red' : 'muted'}>
        {preview.error || preview.report?.summary || tr('调整尺寸后预览装配')}
      </small>
      <div className="row">
        <button type="button" className="btn" onClick={close}>
          {tr('取消')}
        </button>
        <button disabled={!preview.operations || busy} className="btn primary">
          {tr('保存尺寸')}
        </button>
      </div>
    </LocalForm>
  )
}
