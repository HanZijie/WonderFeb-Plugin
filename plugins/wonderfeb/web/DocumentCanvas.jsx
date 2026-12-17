import { tr, tabTitle, reviewText } from './i18n.mjs'
import { CanvasToolbar, ToolAction, ToolGroup, Divider } from './CanvasBars.jsx'
import DimensionPanel, { previewDimensions } from './InPlace.jsx'
import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import {
  Activity,
  Box,
  Boxes,
  Cable,
  CircuitBoard,
  Clock3,
  FileText,
  Layers,
  Link,
  MousePointer2,
  Move,
  Play,
  Plus,
  RotateCw,
  Settings2,
  ShieldCheck,
  Square,
  Workflow,
} from 'lucide-react'
import { useCad } from './useCad.jsx'
import NativePart from './NativePart.jsx'
import { CadCanvas } from './CadStudio.jsx'
import { indexDesigns, projection } from './documents.mjs'
import { scopeQuery, sameScope } from '../src/scope.mjs'
import { pending, reviewStatus, labels, verdict } from '../src/verification.mjs'
import { check } from '../src/analysis.mjs'
import { checkSystem } from '../src/system.mjs'
import { linkedPreview } from './linkedPreview.mjs'
import Verdict from './Verdict.jsx'
import Editor from './Editor.jsx'
import Model from './Model.jsx'
import { Simulation } from './Analysis.jsx'
import Engines from './Engines.jsx'
import EnginePlot from './EnginePlot.jsx'
import Acceptance from './Acceptance.jsx'
import { api } from './Workspace.jsx'
import { stamp, Modal, LocalForm } from './primitives.jsx'
import { EmptyProject } from './ProductWorkspace.jsx'
import ProductScene, { MotionStudy } from './ProductScene.jsx'
import ProjectChecks from './ProjectChecks.jsx'
import { Wiring, pathsOf } from './ProductAssembly.jsx'

const cache = new WeakMap()
export function viewProps(product, tab) {
  if (!tab.scope) return { project: null, issues: [] }
  let views = cache.get(product)
  if (!views) {
    views = new Map()
    cache.set(product, views)
  }
  const key = scopeQuery(tab.scope)
  if (!views.has(key)) {
    const project = projection(product, tab.scope)
    views.set(key, { project, issues: check(project) })
  }
  return views.get(key)
}
export function reviewFor(review, p) {
  if (!p) return { ...review, runs: review.allRuns, result: null }
  const runs = review.allRuns.filter((r) => sameScope(r.options?.scope, p.scope))
  return { ...review, runs, result: reviewStatus(runs, p) }
}
const boardViews = [
  ['schematic', '原理图', Workflow],
  ['pcb', 'PCB 布局', CircuitBoard],
  ['model', '3D 外形', Box],
  ['cad', '3D 建模', Boxes],
  ['assembly', '装配预览', Layers],
  ['simulation', '仿真', Activity],
  ['checks', '验证', ShieldCheck],
]
const mechanical = [
  ['cad', '3D 建模', Box],
  ['assembly', '装配预览', Layers],
  ['checks', '验证', ShieldCheck],
]
const simViews = [
  ['simulation', '配置', Settings2],
  ['wave', '波形', Activity],
  ['data', '数据', FileText],
  ['acceptance', '验收结果', ShieldCheck],
  ['engines', 'ngspice', Layers],
]
const assemblyViews = [
  ['scene', '装配', Boxes],
  ['links', '跨板连接', Cable],
  ['motion', '运动分析', Activity],
  ['system', '系统验证', ShieldCheck],
]
function Modes({ ctx, cad }) {
  const { tab, go, doc, setDialog, openChecks, split, boardView: p } = ctx
  const linked = ['part', 'enclosure'].includes(tab.kind)
  const engine = tab.engine
  const chosen =
    tab.view === 'engines' && tab.kind !== 'simulation'
      ? engine === 'ngspice'
        ? 'simulation'
        : engine === 'freerouting'
          ? 'pcb'
          : engine === 'tscircuit'
            ? 'schematic'
            : 'checks'
      : tab.view
  const items = doc?.part?.native
    ? [
        ['cad', tr('3D 建模'), Box],
        ['features', tr('特征历史'), Layers],
      ]
    : tab.kind === 'simulation'
      ? simViews
      : linked
        ? p
          ? mechanical
          : [
              ['cad', tr('3D 外形'), Box],
              ['features', tr('设计参数'), Settings2],
            ]
        : p
          ? boardViews
          : ['assembly', 'variant'].includes(tab.kind)
            ? assemblyViews
            : []
  if (!items.length) return null
  const select = (view) =>
    go(view, view === 'engines' ? 'ngspice' : view === 'checks' ? 'review' : undefined)
  return (
    <nav className="wfModes" aria-label={tabTitle(tab, ctx.product) + tr(' 视图')}>
      {split && <strong title={tabTitle(tab, ctx.product)}>{tabTitle(tab, ctx.product)}</strong>}
      {items.map(([key, label, Icon]) => (
        <button
          key={key}
          className={chosen === key ? 'chosen' : ''}
          aria-pressed={chosen === key}
          aria-label={tr(label)}
          onClick={() => select(key)}
        >
          <Icon />
          {tr(label)}
          {key === 'checks' && ctx.review?.result?.batch && (
            <Verdict variant="nav-indicator" state={ctx.review.result.state}>
              {reviewText(ctx.review.result, true)}
            </Verdict>
          )}
          {key === 'cad' && !!cad.ops.length && (
            <small>
              {tr('草稿 ')}
              {cad.ops.length}
            </small>
          )}
        </button>
      ))}
      {linked && p && tab.kind === 'part' && cad.objects.some((d) => d.id === tab.ref) && (
        <>
          <button onClick={() => cad.modal('sketch')}>{tr('草图')}</button>
          <button onClick={() => cad.modal('feature')}>{tr('新增特征')}</button>
        </>
      )}
      {linked && p && (
        <button onClick={() => cad.modal('params')}>
          <Settings2 />
          {tr('参数')}
        </button>
      )}
      {linked && (
        <button onClick={() => setDialog({ type: 'history', doc })}>
          <Clock3 />
          {tr('历史')}
        </button>
      )}
    </nav>
  )
}
function AssemblyBar({ ctx }) {
  const { tab, patchTab, setDialog, addInstance, assembly } = ctx
  const edit = () => setDialog({ type: 'instance', path: tab.path, assemblyId: assembly.id })
  return (
    <CanvasToolbar className="wfCommands" label={tr('装配工具')}>
      <ToolGroup label={tr('操作实例')}>
        {[
          [MousePointer2, 'select', tr('选择')],
          [Move, 'move', tr('移动')],
          [RotateCw, 'rotate', tr('旋转')],
        ].map(([icon, key, label]) => (
          <ToolAction
            key={key}
            icon={icon}
            label={label}
            pressed={tab.tool === key}
            onClick={() => patchTab({ tool: key })}
            disabled={tab.exploded && key !== 'select'}
          />
        ))}
      </ToolGroup>
      <Divider />
      <ToolGroup label={tr('装配关系')}>
        <ToolAction
          label={tr('添加实例')}
          icon={Plus}
          onClick={() => addInstance(undefined, assembly.id)}
        />
        <ToolAction label={tr('约束')} icon={Link} disabled={!tab.path} onClick={edit} />
      </ToolGroup>
      <ToolGroup label={tr('装配显示')} end>
        <ToolAction
          label={tr('爆炸图')}
          icon={Layers}
          pressed={tab.exploded}
          onClick={() =>
            patchTab({ exploded: !tab.exploded, ...(!tab.exploded ? { tool: 'select' } : {}) })
          }
        />
      </ToolGroup>
    </CanvasToolbar>
  )
}
function AssemblyCanvas({ ctx }) {
  const {
    tab,
    assembly,
    product,
    visible,
    openDoc,
    selectPath,
    setDialog,
    hidden,
    toggleHidden,
    patchTab,
    onEdit,
    message,
    busy,
  } = ctx
  const editing = useMemo(
    () => previewDimensions(product, assembly?.id, tab.localEdit),
    [product, assembly, tab.localEdit],
  )
  const report = useMemo(
    () => editing?.report ?? (assembly && checkSystem(product, assembly.id)),
    [product, assembly, editing],
  )
  const paths = useMemo(() => pathsOf(assembly, indexDesigns(product)), [assembly, product])
  if (!assembly) return null
  const selected = paths.get(tab.path)
  const wire = (connection, remove = false) =>
    setDialog({ type: remove ? 'removeWire' : 'wire', connection, assemblyId: assembly.id })
  const move = async (path, patch) => {
    try {
      await onEdit(
        [{ op: 'edit_occurrence', assemblyId: assembly.id, path, patch }],
        tab.tool === 'rotate' ? tr('旋转实例') : tr('移动实例'),
      )
    } catch (e) {
      message(e.message)
      throw e
    }
  }
  const active = tab.view === 'scene'
  return (
    <>
      <div hidden={!active} className="wfScenePanel">
        <AssemblyBar ctx={ctx} />
        {editing && <DimensionPanel ctx={ctx} preview={editing} />}
        <ProductScene
          viewState={ctx.viewState}
          product={editing?.product || product}
          preset={tab.preset}
          assemblyId={assembly.id}
          report={report}
          selected={tab.path}
          onSelect={selectPath}
          onOpen={(id) => openDoc(id)}
          onMove={move}
          hidden={hidden}
          toggleHidden={toggleHidden}
          exploded={tab.exploded}
          active={visible && active}
          tool={tab.tool}
          locked={busy || assembly.locked || !!editing}
          onError={message}
        />
        <button
          type="button"
          className="wfSummary wfResultRow"
          onClick={() => ctx.go('system')}
          title={[report.summary, selected?.title].filter(Boolean).join(' · ')}
        >
          <span className={'wfReportLabel ' + (report.issues.length ? 'amber' : 'green')}>
            <ShieldCheck aria-hidden="true" size={15} />
            {report.issues.length
              ? report.metrics.errors + report.metrics.warnings + tr(' 项待复核')
              : tr('初筛未见异常')}
          </span>
          <span className="wfReportDetails">
            {report.items.length}
            {tr(' 个实例 · ')}
            {report.connections.length}
            {tr(' 条跨板连接')}
          </span>
          {selected && <span className="wfResultMeta">{selected.title}</span>}
        </button>
      </div>
      {tab.view === 'links' && (
        <Wiring
          assembly={assembly}
          paths={paths}
          boards={[...paths.values()].filter((r) => r.kind === 'board')}
          select={(path) => openDoc(tab.id, { view: 'scene', path })}
          edit={(r) => wire(r)}
          remove={(r) => wire(r, true)}
          open={openDoc}
        />
      )}
      {tab.view === 'motion' && <MotionStudy {...ctx} />}
      {tab.view === 'system' && <ProjectChecks {...ctx} />}
    </>
  )
}
function SinglePart({ ctx }) {
  const { doc, product, tab, setDialog, onEdit, message } = ctx
  const [raw, setRaw] = useState(''),
    [err, fail] = useState('')
  const report = useMemo(
    () => ({ items: [{ path: doc.id, definitionId: doc.id, name: doc.name, kind: tab.kind }] }),
    [doc, tab.kind],
  )
  const data = doc.part ? { sketch: doc.part.sketch, features: doc.part.features } : doc.enclosure
  const commit = async (e) => {
    e.preventDefault()
    try {
      const value = JSON.parse(raw)
      const patch = doc.part
        ? { part: { ...doc.part, sketch: value.sketch, features: value.features } }
        : { enclosure: value }
      await onEdit([{ op: 'update', id: doc.id, patch }], tr('修改 ') + doc.name + tr(' 的建模参数'))
      setRaw('')
      fail('')
    } catch (e) {
      fail(e.message)
    }
  }
  return (
    <>
      <div className="wfScenePanel" hidden={tab.view !== 'cad'}>
        <div className="wfCommands">
          <button onClick={() => setDialog({ type: 'design', kind: tab.kind, doc })}>
            <Settings2 />
            {tr('编辑尺寸')}
          </button>
          <button onClick={() => setRaw(JSON.stringify(data, null, 2))}>
            <Layers />
            {doc.part ? tr('草图与特征') : tr('外壳参数')}
          </button>
          <button onClick={() => ctx.addInstance(doc.id)}>
            <Plus />
            {tr('装入总成')}
          </button>
        </div>
        <ProductScene
          viewState={ctx.viewState}
          product={product}
          report={report}
          active={ctx.visible && tab.view === 'cad'}
          onSelect={() => {}}
          locked
          hidden={ctx.hidden}
          onError={message}
        />
      </div>
      {tab.view === 'features' && (
        <div className="wfContent">
          <button className="btn" onClick={() => setRaw(JSON.stringify(data, null, 2))}>
            {tr('编辑参数')}
          </button>
          <pre>{JSON.stringify(data, null, 2)}</pre>
        </div>
      )}
      {raw !== '' && (
        <Modal wide title={doc.name + tr(' · 设计参数')} close={() => setRaw('')}>
          <LocalForm onSubmit={commit}>
            <textarea className="cadJson" value={raw} onChange={(e) => setRaw(e.target.value || ' ')} />
            {err && <p className="notice">{err}</p>}
            <div className="dialogFoot">
              <button className="btn primary">{tr('保存设计')}</button>
            </div>
          </LocalForm>
        </Modal>
      )}
    </>
  )
}
function TaskResults({ ctx, props }) {
  const { tab, review, project: p, onChange, busy, onMessage } = props
  const jobs = review.allRuns.filter(
    (r) =>
      r.engine === 'ngspice' &&
      (r.options?.scope?.boardId ?? 'pcb') === p.scope.boardId &&
      (r.options?.scope ? r.options.scope.simulationId : 'sim') === p.scope.simulationId,
  )
  const [selected, choose] = useState(''),
    [record, load] = useState(null),
    [working, setWorking] = useState(false)
  const job = jobs.find((j) => j.job === selected) || jobs[0]
  const [against, baseline] = useState(''),
    [other, compared] = useState(null)
  useEffect(() => {
    let valid = true
    compared(null)
    if (against && against !== job?.job)
      api('/' + p.id + '/runs/' + against)
        .then((value) => {
          if (valid) compared(value)
        })
        .catch((e) => onMessage(e.message))
    return () => {
      valid = false
    }
  }, [against, job?.job])
  const path = '/' + p.id + '/runs'
  const live = jobs.find(pending)
  useEffect(() => {
    let valid = true
    if (job?.state === 'done')
      api(path + '/' + job.job)
        .then((r) => {
          if (valid) load(r)
        })
        .catch((e) => onMessage(e.message))
    return () => {
      valid = false
    }
  }, [job?.job, job?.state])
  const run = async () => {
    setWorking(true)
    try {
      const r = await api(
        live ? path + '/' + live.job + '/cancel' : path,
        'POST',
        live ? {} : { engine: 'ngspice', scope: p.scope, revision: p.revision },
      )
      choose(r.job)
      await review.sync()
    } catch (e) {
      onMessage(e.message)
    } finally {
      setWorking(false)
    }
  }
  const chart = record?.job === job?.job && record?.result?.chart
  return (
    <div className="wfContent">
      <div className="wfCommands">
        <button className="btn primary" onClick={run} disabled={busy || working}>
          {live ? <Square /> : <Play />}
          {live ? tr('停止') : tr('运行仿真')}
        </button>
        <select
          className="field"
          value={job?.job || ''}
          onChange={(e) => choose(e.target.value)}
          aria-label={tr('仿真历史')}
        >
          {!jobs.length && <option>{tr('尚无计算记录')}</option>}
          {jobs.map((j) => (
            <option key={j.job} value={j.job}>
              v{j.revision} · {stamp(j.created)} · {tr(labels[verdict(j)])}
            </option>
          ))}
        </select>
        <button onClick={() => ctx.go('engines', 'ngspice')}>{tr('探针与参数扫描')}</button>
      </div>
      {jobs.filter((j) => j.state === 'done').length > 1 && (
        <label className="wfCompare">
          {tr('对比历史')}
          <select className="field" value={against} onChange={(e) => baseline(e.target.value)}>
            <option value="">{tr('不对比')}</option>
            {jobs
              .filter((j) => j.state === 'done' && j.job !== job?.job)
              .map((j) => (
                <option key={j.job} value={j.job}>
                  v{j.revision} · {stamp(j.created)} · {j.job.slice(0, 6)}
                </option>
              ))}
          </select>
        </label>
      )}
      {other && record?.job === job?.job && (
        <table className="wfData">
          <thead>
            <tr>
              <th>{tr('仿真指标')}</th>
              <th>
                {tr('所选 v')}
                {record.revision}
              </th>
              <th>
                {tr('对比 v')}
                {other.revision}
              </th>
            </tr>
          </thead>
          <tbody>
            {[
              ...new Set([
                ...Object.keys(record.result.metrics || {}),
                ...Object.keys(other.result.metrics || {}),
              ]),
            ].map((key) => (
              <tr key={key}>
                <td>{key}</td>
                <td>{String(record.result.metrics?.[key] ?? '—')}</td>
                <td>{String(other.result.metrics?.[key] ?? '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {job && (
        <p className="muted">
          {job.revision !== p.revision ? tr('历史结果 · ') : ''}
          {job.summary}
        </p>
      )}
      {tab.view === 'acceptance' ? (
        <>
          <Acceptance project={p} onChange={onChange} />
          <p>{job?.acceptance?.message || tr('尚无可判定的验收数据')}</p>
        </>
      ) : chart ? (
        tab.view === 'wave' ? (
          <EnginePlot key={record.job} chart={chart} run={record} />
        ) : (
          <table className="wfData">
            <thead>
              <tr>
                <th>
                  {chart.axis} ({chart.unit})
                </th>
                {chart.series.map((s) => (
                  <th key={s.name}>
                    {s.name} ({s.unit})
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {chart.x.map((x, i) => (
                <tr key={i}>
                  <td>{x}</td>
                  {chart.series.map((s, j) => (
                    <td key={j}>{s.values[i]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (
        <p className="muted">
          {job ? tr('等待可用波形…') : tr('运行一次 ngspice 仿真以查看此任务的结果。')}
        </p>
      )}
    </div>
  )
}
export default function DocumentCanvas(ctx) {
  const {
    product,
    tab,
    doc,
    boardView: p,
    review,
    issues,
    go,
    visible,
    current,
    cadByTab,
    publish,
    modal,
    message,
    afterApply,
  } = ctx
  const { view, ref, key } = tab
  const cad = useCad({
    project: p,
    mode: visible ? view : 'idle',
    previewJob: tab.previewJob,
    initialHidden: tab.preset?.hidden,
    initialVisibility: tab.visibility,
    initialDraft: tab.cadDraft,
    selected: ref,
    onSelect: ctx.selectRef,
    go,
    onMessage: message,
    busy: ctx.busy,
    afterApply,
    review,
  })
  useLayoutEffect(() => {
    const old = cadByTab.current.get(key)
    cadByTab.current.set(key, cad)
    if (
      !old ||
      [
        'model',
        'render',
        'waiting',
        'active',
        'stale',
        'selected',
        'error',
        'dialog',
        'before',
        'canRedo',
        'visibility',
      ].some((k) => old[k] !== cad[k]) ||
      old.ops.length !== cad.ops.length
    )
      publish()
  })
  useLayoutEffect(
    () => () => {
      cadByTab.current.delete(key)
    },
    [key],
  )
  const props = {
    ...ctx,
    tab,
    project: p,
    mode: view,
    selected: ref,
    cad,
    review,
    sheet: p?.sheets.find((s) => s.id === tab.sheet),
    jump: tab.jump,
  }
  const preview = useMemo(() => {
    if (!ctx.drag || !p) return null
    try {
      return linkedPreview(cad.model, ctx.drag)
    } catch {
      return null
    }
  }, [ctx.drag, cad.model])
  const settings = tab.kind === 'settings'
  const engines = view === 'checks' || view === 'engines'
  const standalone = !p && ['enclosure', 'part'].includes(tab.kind)
  const modeSeen = (k) => tab.visited.includes(k)
  return (
    <>
      <Modes ctx={ctx} cad={cad} />
      <div className="wfSurface">
        {['assembly', 'variant'].includes(tab.kind) && <AssemblyCanvas ctx={ctx} />}
        {standalone && (doc?.part?.native ? <NativePart ctx={ctx} /> : <SinglePart ctx={ctx} />)}
        {tab.kind === 'checks' && <ProjectChecks {...ctx} />}
        {tab.kind === 'empty' && <EmptyProject {...ctx} />}
        {tab.kind === 'asset' && (
          <article className="wfContent">
            <h2>{doc.name}</h2>
            <pre>{doc.text}</pre>
            <button className="btn" onClick={() => ctx.setDialog({ type: 'design', kind: 'asset', doc })}>
              {tr('编辑文档')}
            </button>
          </article>
        )}
        {p &&
          ['pcb', 'schematic'].filter(modeSeen).map((k) => (
            <div className="wfLayer" key={k} hidden={view !== k}>
              <Editor
                {...props}
                onSelect={(ref) => ctx.patchTab({ ref, jump: null })}
                mode={k}
                jump={view === k ? tab.jump : null}
                onTool={(t) => {
                  if (view === k) ctx.onTool(t)
                }}
              />
            </div>
          ))}
        {p && (modeSeen('model') || modeSeen('assembly')) && (
          <div className="wfLayer" hidden={!['model', 'assembly'].includes(view)}>
            <Model
              {...props}
              project={preview?.project || p}
              mode={preview || view === 'assembly' ? 'assembly' : 'model'}
              showModelShortcut={false}
            />
            {preview && <span className="wfLive">{tr('联动预览 · 拖动中')}</span>}
          </div>
        )}
        {p && modeSeen('cad') && (
          <div className="wfLayer" hidden={view !== 'cad'}>
            <CadCanvas {...props} livePreview={preview} />
          </div>
        )}
        {p && view === 'simulation' && <Simulation {...props} />}
        {p && ['data', 'wave', 'acceptance'].some(modeSeen) && (
          <div className="wfLayer" hidden={!['data', 'wave', 'acceptance'].includes(view)}>
            <TaskResults ctx={ctx} props={props} />
          </div>
        )}
        {(p || settings) && engines && (
          <Engines
            {...props}
            project={p || product}
            engine={view === 'checks' ? 'review' : tab.engine}
            onEngine={(k) => go('engines', k)}
            onApplied={async (next) => {
              await afterApply(next)
              go('pcb')
            }}
          />
        )}
      </div>
    </>
  )
}
