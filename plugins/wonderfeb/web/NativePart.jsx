import { tr } from './i18n.mjs'
import React, { useEffect, useId, useMemo, useState } from 'react'
import {
  Boxes,
  CircleDot,
  Combine,
  Cylinder,
  Layers,
  LoaderCircle,
  Pencil,
  Plus,
  SquareDashed,
  Trash2,
} from 'lucide-react'
import { CanvasToolbar, ToolAction, ToolGroup, Divider } from './CanvasBars.jsx'
import SolidPreview from './SolidPreview.jsx'
import { api } from './Workspace.jsx'
import { fmt, LocalForm } from './primitives.jsx'
import { fetchNativeMesh, rememberNativeMesh } from './nativeMesh.mjs'
import './native-part.css'

const fields = {
  thicken: { name: '加厚', icon: Layers, defaults: { thickness: 2, offset: 0 } },
  hole: { name: '钻孔', icon: CircleDot, defaults: { diameter: 3.2, through: true, depth: 1 } },
  boss: { name: '凸台', icon: Cylinder, defaults: { diameter: 6, height: 4 } },
  cut: { name: '切除', icon: SquareDashed, defaults: { width: 8, depth: 4, height: 3 } },
  sew: { name: '缝合', icon: Combine, defaults: { tolerance: 0.001 } },
}
const labels = {
  thickness: '厚度',
  offset: '间隙',
  diameter: '直径',
  depth: '深度',
  width: '宽度',
  height: '高度',
  tolerance: '缝合公差',
}
const usesPoint = (kind) => ['hole', 'cut', 'boss'].includes(kind)
const pointText = (r) =>
  tr('面 ') + (r.faceIndex + 1) + ' · (' + r.point.map((n) => +n.toFixed(3)).join(', ') + ') mm'
const featureText = (f) =>
  [
    f.kind === 'hole' && (f.through === false ? tr('盲孔') : tr('通孔')),
    ...Object.keys(labels)
      .filter((key) => f[key] !== undefined)
      .map((key) => fieldLabel(f.kind, key) + ' ' + fmt(f[key]) + ' mm'),
  ]
    .filter(Boolean)
    .join(' · ')
function fieldLabel(kind, key) {
  if (kind === 'cut' && key === 'height') return tr('切深')
  if (kind === 'cut' && key === 'depth') return tr('长度')
  return tr(labels[key])
}

// The request contains a complete, ordered recipe. Editing an existing feature
// retains its original anchor even when a different point is selected later.
function nextFeatures(features, edit, anchors) {
  const list = [...features]
  const { index, remove, kind, values, firstThicken } = edit
  if (remove) {
    list.splice(index, 1)
    return list
  }
  const newId = () => {
    let i = list.length + 1
    while (list.some((f) => f.id === 'f' + i)) i++
    return 'f' + i
  }
  if (firstThicken)
    list.push({
      id: newId(),
      kind: 'thicken',
      thickness: Number(values.thickness),
      offset: Number(values.offset),
    })
  const f = index != null ? { ...features[index] } : { kind, id: newId() }
  for (const key of Object.keys(fields[kind].defaults)) {
    f[key] = key === 'through' ? values[key] : Number(values[key])
  }
  if (kind === 'hole' && f.through) delete f.depth
  if (index != null) list[index] = f
  else if (usesPoint(kind)) {
    for (const { point, normal, faceIndex, uv, geometryId } of anchors) {
      list.push({ ...f, id: newId(), anchor: { point, normal, faceIndex, uv, geometryId } })
    }
  } else list.push(f)
  return list
}

function FeatureParameters({ edit, options, anchors, update }) {
  const prefix = useId()
  const { kind, values, index, firstThicken, remove } = edit
  if (remove) return <p>{tr('删除后将从原始几何重新构建其余特征。请在预览中检查后续结构。')}</p>
  const updateField = (key, value) => update({ ...edit, values: { ...values, [key]: value } })
  function dimension(key) {
    const signed = key === 'thickness' || key === 'offset'
    const min = signed ? -100000 : key === 'tolerance' ? 0.0000001 : 0.001
    return (
      <label className="wfNativeNumber" key={key} htmlFor={prefix + key}>
        {fieldLabel(kind, key)}
        <span>
          <input
            id={prefix + key}
            type="number"
            inputMode="decimal"
            min={min}
            max={key === 'tolerance' ? 1 : 100000}
            step="any"
            required
            aria-label={fieldLabel(kind, key)}
            value={values[key]}
            onChange={(e) => updateField(key, e.target.value)}
          />
          <small>mm</small>
        </span>
      </label>
    )
  }
  return (
    <>
      {usesPoint(kind) &&
        index == null &&
        (options.length ? (
          <label className="wfNativeAnchor" htmlFor={prefix + 'anchor'}>
            {tr('表面选点')}
            <select
              className="field"
              id={prefix + 'anchor'}
              value={anchors.length > 1 ? 'all' : (anchors[0]?.id ?? '')}
              aria-label={tr('表面选点')}
              required
              onChange={(e) => update({ ...edit, pointId: e.target.value })}
            >
              <option value="" disabled>
                {tr('选择当前零件的表面点')}
              </option>
              {options.length > 1 && (
                <option value="all">
                  {tr('全部 ')}
                  {options.length}
                  {tr(' 个有效点')}
                </option>
              )}
              {options.map(({ r, n }) => (
                <option key={r.id} value={r.id}>
                  #{n} · {r.instancePath ? r.instancePath + ' · ' : ''}
                  {pointText(r)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p role="status">{tr('请开启右下角「选点」，在当前零件表面单击选择位置。')}</p>
        ))}
      {!values.anchor && anchors.some((r) => r.instancePath) && usesPoint(kind) && (
        <p>{tr('已将装配选点换算到零件坐标。修改定义后，所有引用这个零件的实例都会更新。')}</p>
      )}
      {values.anchor && (
        <p>
          {tr('原定位点 · ')}
          {pointText(values.anchor)}
        </p>
      )}
      {firstThicken && (
        <p>
          {tr('当前几何未封闭。预览会先沿法向加厚，再执行')}
          {tr(fields[kind].name)}。
        </p>
      )}
      <div className="wfNativeFields">
        {firstThicken && ['thickness', 'offset'].map(dimension)}
        {kind === 'hole' && (
          <label htmlFor={prefix + 'hole'}>
            {tr('类型')}
            <select
              className="field"
              aria-label={tr('类型')}
              id={prefix + 'hole'}
              value={values.through ? 'through' : 'blind'}
              onChange={(e) => updateField('through', e.target.value === 'through')}
            >
              <option value="through">{tr('通孔')}</option>
              <option value="blind">{tr('盲孔')}</option>
            </select>
          </label>
        )}
        {Object.keys(fields[kind].defaults)
          .filter((k) => k !== 'through' && !(k === 'depth' && values.through))
          .map(dimension)}
      </div>
      {(kind === 'thicken' || firstThicken) && (
        <p>{tr('间隙决定起始面偏移。厚度为正时沿法向加厚，为负时反向加厚。')}</p>
      )}
    </>
  )
}

function History({ ctx, begin, disabled, work }) {
  const { doc } = ctx
  const { features, native } = doc.part
  return (
    <section className="wfContent wfNativeHistory" aria-label={tr('混合建模历史')}>
      <h3>{doc.name}</h3>
      <p>
        {native.format.toUpperCase()} · {native.filename}
      </p>
      <ol>
        <li>
          <Boxes aria-hidden="true" size={17} />
          <div>
            <b>{tr('原始几何')}</b>
            <small>{tr('重建始终使用导入文件中的几何。')}</small>
          </div>
        </li>
        {features.map((f, index) => {
          const { icon: Icon, name } = fields[f.kind]
          return (
            <li key={f.id}>
              <Icon aria-hidden="true" size={17} />
              <div>
                <b>
                  {tr(name)} · {f.id}
                </b>
                <small>{featureText(f)}</small>
                {f.anchor && <small>{pointText(f.anchor)}</small>}
              </div>
              <button
                type="button"
                className="btn"
                disabled={disabled || !!work}
                aria-label={tr('编辑 ') + f.id}
                onClick={() => begin(f.kind, index)}
              >
                <Pencil aria-hidden="true" />
                {tr('编辑')}
              </button>
              <button
                type="button"
                className="btn icon"
                title={tr('删除 ') + f.id}
                disabled={disabled || !!work}
                aria-label={tr('删除 ') + f.id}
                onClick={() => begin(f.kind, index, true)}
              >
                <Trash2 aria-hidden="true" />
              </button>
            </li>
          )
        })}
      </ol>
      <button type="button" className="btn" onClick={() => ctx.go('cad')}>
        {work ? tr('继续未采用的编辑') : tr('返回 3D 建模')}
      </button>
    </section>
  )
}

export default function NativePart({ ctx }) {
  const { product, doc, tab, viewState } = ctx
  const part = doc.part,
    native = part.native
  const [loaded, setLoaded] = useState(null)
  const [failure, fail] = useState('')
  const [retry, reload] = useState(0)
  const [edit, setEdit] = useState(null)
  const [candidate, setCandidate] = useState(null)
  const [before, compare] = useState(false)
  const [error, report] = useState('')
  const [pending, wait] = useState('')
  const saved =
    loaded?.geometryId === native.geometryId && loaded?.stats?.tolerance === native.stats.tolerance
      ? loaded
      : null
  const visible = ctx.visible && tab.view === 'cad'
  // An assembly may have populated the browser mesh cache without loading
  // any OCCT faces. Warm the focused part only, without fetching it again.
  useEffect(() => {
    if (visible && saved && ctx.picking)
      api('/' + product.id + '/geometry', 'POST', {
        action: 'warm',
        doc: doc.id,
        revision: product.revision,
        geometryId: native.geometryId,
      }).catch(() => {})
  }, [visible, !!saved, ctx.picking, product.id, doc.id, product.revision, native.geometryId])
  const locked = doc.locked || part.locked
  const disabled = !!(pending || locked || ctx.busy || ctx.references?.projecting)
  const options = (ctx.references?.items ?? []).flatMap((r, i) => {
    if (
      r.revision !== product.revision ||
      r.geometryId !== native.geometryId ||
      r.kind !== 'surface' ||
      !Number.isInteger(r.faceIndex)
    )
      return []
    if (r.documentId === doc.id && r.space === 'native-mm') return [{ r, n: i + 1 }]
    if (r.space === 'assembly-mm' && r.ref === doc.id && r.localPoint && r.localNormal)
      return [{ r: { ...r, point: r.localPoint, normal: r.localNormal }, n: i + 1 }]
    return []
  })
  const anchors = (
    edit?.pointId === 'all'
      ? options
      : edit?.pointId
        ? options.filter(({ r }) => r.id === edit.pointId)
        : options.slice(-1)
  ).map(({ r }) => r)
  const pointKey = anchors.map((r) => r.id).join(',')
  const needsAnchor = edit && !edit.remove && edit.index == null && usesPoint(edit.kind)
  const stale = edit && edit.revision !== product.revision
  const ready = !!candidate && !stale && (!needsAnchor || candidate.pointKey === pointKey)
  const showing = ready && !before
  const geometry = showing ? candidate.payload : saved
  const meshes = useMemo(
    () =>
      geometry
        ? [
            {
              ...geometry.mesh,
              role: 'native',
              color: showing ? '#86aaa8' : '#829bb2',
              name: doc.id,
              geometryId: geometry.geometryId,
              candidate: showing,
            },
          ]
        : [],
    [geometry, doc.id, showing],
  )

  useEffect(() => {
    if (!visible || saved) return
    let live = true
    fail('')
    fetchNativeMesh(product, doc, api)
      .then((data) => {
        if (live) setLoaded(data)
      })
      .catch((err) => {
        if (live) fail(err.message)
      })
    return () => {
      live = false
    }
  }, [visible, saved, native.geometryId, native.stats.tolerance, retry, product.id])

  function update(next) {
    setCandidate(null)
    setEdit(next)
    compare(false)
    report('')
  }
  function begin(kind, index, remove = false, button) {
    const original = part.features[index]
    const firstThicken = !original && usesPoint(kind) && native.stats.solids === 0
    update({
      kind,
      index,
      remove,
      firstThicken,
      revision: product.revision,
      values: { ...(firstThicken ? fields.thicken.defaults : {}), ...fields[kind].defaults, ...original },
    })
    if (tab.view !== 'cad') ctx.go('cad')
    if (usesPoint(kind) && !original && !options.length && !ctx.picking) ctx.togglePicking(button)
  }
  async function submit(e) {
    e.preventDefault()
    if (disabled || !edit || stale || (!anchors.length && needsAnchor)) return
    if (
      !edit.remove &&
      (edit.kind === 'thicken' || edit.firstThicken) &&
      Math.abs(Number(edit.values.thickness)) < 0.001
    ) {
      report(tr('厚度的绝对值至少为 0.001 mm。'))
      return
    }
    wait(tr('正在重建几何…'))
    report('')
    try {
      const features = nextFeatures(part.features, edit, anchors)
      const body = { action: 'edit', doc: doc.id, revision: edit.revision, features }
      const payload = await api('/' + product.id + '/geometry', 'POST', body)
      if (!payload.stats?.valid || !payload.geometryId || !payload.mesh?.indices?.length)
        throw Error(tr('重建没有生成有效几何。请调整参数。'))
      if (payload.geometryId === native.geometryId) throw Error(tr('特征参数没有变化。'))
      setCandidate({ body, payload, pointKey })
      compare(false)
    } catch (err) {
      report(err.message)
    } finally {
      wait('')
    }
  }
  async function apply() {
    if (!ready || disabled) return
    wait(tr('正在保存版本…'))
    report('')
    try {
      const { payload, body } = candidate
      const updated = await ctx.applyGeometry({ ...body, geometryId: payload.geometryId })
      setLoaded(rememberNativeMesh(product.id, payload))
      update(null)
      ctx.message(tr('混合建模已保存 · v') + updated.revision)
    } catch (err) {
      report(err.message)
    } finally {
      wait('')
    }
  }

  if (tab.view === 'features') return <History {...{ ctx, begin, disabled, work: edit }} />
  const stats = geometry?.stats ?? native.stats
  const faceType = geometry?.faces[anchors[0]?.faceIndex ?? 0]?.type
  const surface = faceType === 'BSPLINE' ? tr('B 样条面') : faceType === 'BEZIER' ? tr('贝塞尔面') : null
  const operation =
    edit && (edit.remove ? tr('删除') : edit.index != null ? tr('编辑') : '') + tr(fields[edit.kind].name)
  return (
    <div className="cadCanvas wfNativeCad">
      <CanvasToolbar label={tr('混合建模工具')}>
        <span className="cadBrand" title={native.filename}>
          {native.format.toUpperCase()}
        </span>
        <ToolGroup label={tr('曲面与实体')}>
          {Object.entries(fields).map(([kind, tool]) => (
            <ToolAction
              key={kind}
              label={tr(tool.name)}
              icon={tool.icon}
              disabled={
                disabled ||
                !!edit ||
                !saved ||
                native.stats.mixed ||
                (native.stats.solids > 0 && !usesPoint(kind)) ||
                (kind === 'sew' && native.stats.faces < 2)
              }
              onClick={(e) => begin(kind, undefined, false, e.currentTarget)}
            />
          ))}
        </ToolGroup>
        <Divider />
        <ToolGroup label={tr('装配')} end>
          <ToolAction
            icon={Plus}
            label={tr('装入总成')}
            disabled={!!edit || disabled}
            onClick={() => ctx.addInstance(doc.id)}
          />
        </ToolGroup>
      </CanvasToolbar>
      <div className="cadViewport" data-native-preview={showing ? 'candidate' : 'saved'}>
        {geometry ? (
          <SolidPreview meshes={meshes} viewState={viewState} preset={tab.preset} />
        ) : (
          <div className="cadBlank" role="status">
            {failure || tr('正在读取原生几何…')}
            {failure && (
              <button className="btn" onClick={() => reload((n) => n + 1)}>
                {tr('重试')}
              </button>
            )}
          </div>
        )}
        {showing && <span className="wfNativeBadge">{tr('修改预览 · 尚未保存')}</span>}
      </div>
      {edit && (
        <LocalForm className="wfNativeEdit" aria-label={operation + tr('参数')} onSubmit={submit}>
          <fieldset disabled={!!pending || stale || locked}>
            <legend>
              {operation}
              {edit.index != null ? ' · ' + part.features[edit.index]?.id : ''}
            </legend>
            <FeatureParameters edit={edit} options={options} anchors={anchors} update={update} />
          </fieldset>
          {(stale || error) && (
            <p role="alert">{stale ? tr('项目已更新，请取消本次编辑并在最新版本重试。') : error}</p>
          )}
          {ready && candidate.payload.warnings?.map((w, i) => <p key={i}>{w}</p>)}
          <div className="wfNativeActions">
            {ready && (
              <button type="button" className="btn" onClick={() => compare(!before)}>
                {before ? tr('查看修改后') : tr('查看修改前')}
              </button>
            )}
            <button type="button" className="btn" onClick={() => update(null)} disabled={!!pending}>
              {tr('取消')}
            </button>
            <button
              className="btn primary"
              type="submit"
              disabled={disabled || stale || (needsAnchor && !anchors.length) || ready}
            >
              {tr('预览')}
            </button>
            {ready && (
              <button className="btn primary" type="button" onClick={apply} disabled={disabled}>
                {tr('应用修改')}
              </button>
            )}
          </div>
        </LocalForm>
      )}
      <div className="wfResultRow" role="status">
        <span className="wfReportLabel">
          {pending ? (
            <>
              <LoaderCircle className="rotating" />
              {pending}
            </>
          ) : locked ? (
            tr('已锁定')
          ) : showing ? (
            tr('修改后')
          ) : ready ? (
            tr('修改前')
          ) : stats.mixed ? (
            tr('混合几何 · 请分开导入实体和独立面')
          ) : stats.solids ? (
            stats.solids + tr(' 个实体')
          ) : stats.faces === 1 && surface ? (
            surface
          ) : (
            tr('开放曲面')
          )}
        </span>
        <span className="wfReportDetails">
          {stats.faces}
          {tr(' 个面 · ')}
          {stats.solids ? fmt(stats.volume) + ' mm³' : fmt(stats.area) + ' mm²'}
        </span>
        <span className="wfResultMeta">
          {showing
            ? candidate.body.features.length + tr(' 项特征 · 待采用')
            : anchors.length > 1
              ? tr('已选 ') + anchors.length + tr(' 个点')
              : anchors.length
                ? pointText(anchors[0])
                : 'v' + doc.revision + ' · ' + part.features.length + tr(' 项特征')}
        </span>
      </div>
    </div>
  )
}
