import { toolInfo } from '../src/engines/tool-info.mjs'
import { tr } from './i18n.mjs'
import { PointToggle } from './PointMode.jsx'
import { hostFetch } from './host.mjs'
import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronRight,
  Clock3,
  Layers3,
  Play,
  RefreshCw,
  Square,
  TriangleAlert,
} from 'lucide-react'
import { catalog } from '../src/engines/catalog.mjs'
import { api } from './Workspace.jsx'
import { stamp, ToolCommands } from './primitives.jsx'
import EngineOptions, { toOptions, fromOptions } from './EngineOptions.jsx'
import EngineReview from './EngineReview.jsx'
import EnginePlot from './EnginePlot.jsx'
import SolidPreview from './SolidPreview.jsx'
import Board from './Board.jsx'
import { Checks } from './Analysis.jsx'
import Acceptance from './Acceptance.jsx'
import Verdict from './Verdict.jsx'
import { verdict, describe, labels, subjects } from '../src/verification.mjs'
import './engines.css'
import './verification.css'

const pending = (r) => r && ['queued', 'running'].includes(r.state)
const titles = {
  queued: '排队中',
  running: '计算中',
  failed: '运行失败',
  cancelled: '已取消',
  done: '已完成',
}
function engineDetail(engine) {
  if (engine.available === false) {
    if (engine.reason === 'invalid_path') return tr('请使用绝对路径。')
    if (engine.reason === 'timeout') return tr('检测超时，请检查工具后重试。')
    if (engine.reason === 'not_executable') return tr('没有执行权限。')
    if (engine.reason === 'unsupported_version') return tr('需要 KiCad 8 或更新版本的 JSON 检查报告支持')
    return (
      tr(engine.title) + ' · ' + (engine.reason === 'not_found' ? tr('未找到工具') : tr('工具检查失败'))
    )
  }
  return tr(engine.detail || engine.title)
}

function ToolHelp({ engine }) {
  const info = toolInfo[engine.id]
  if (!info) return null
  return (
    <div className="wfToolHelp" role="status">
      <b>{engineDetail(engine)}</b>
      {engine.id === 'tscircuit' && <p>{tr('tscircuit 未就绪，八项联合复核无法全部通过。可单独运行其他可用检查。')}</p>}
      <div>
        {tr('配置项')} · <code>{info.settings.join(' / ')}</code>
      </div>
      <ToolCommands id={engine.id} />
      <p>
        {engine.id === 'tscircuit'
          ? tr('在 WONDERFEB_ENGINES 下单独配置 tscircuit/node_modules，然后重启工作台服务并重新检测。')
          : tr('仅安装需要的工具。修改环境变量后，重启工作台服务并重新检测。')}
      </p>
    </div>
  )
}
function Layout({ p, selected, issues = [] }) {
  const { width: w, depth: d } = p.board
  const gap = Math.max(w, d) * 0.09
  const flags = Object.fromEntries(issues.flatMap((i) => (i.refs || []).map((x) => [x, true])))
  return (
    <div className="wfPickSurface">
      <svg
        className="engBoard"
        data-wf-plot="layout"
        viewBox={[-gap, -gap, w + gap * 2, d + gap * 2].join(' ')}
      >
        <Board
          project={p}
          scale={620 / w}
          layers={{ F: true, B: true, air: true, silk: true, bodies: true }}
          issues={flags}
          selected={selected}
          uid="job-preview"
        />
      </svg>
      <PointToggle />
    </div>
  )
}
function Result({ run, project: p, go, onSelect, apply, busy }) {
  const stale = run.revision !== p.revision
  const [before, setBefore] = useState(false),
    [selected, select] = useState(null)
  const r = run.result
  const open = (ref) => {
    if (!ref) return
    go(
      run.engine === 'solidcraft' || p.mechanical?.parts?.some((o) => o.id === ref)
        ? 'cad'
        : run.engine === 'kicad-erc'
          ? 'schematic'
          : r?.meshes
            ? 'assembly'
            : 'pcb',
    )
    onSelect(ref)
  }
  const state = verdict(run)
  const criterion = run.acceptance || r?.acceptance
  return (
    <div
      className="engReport"
      data-source-job={run.job}
      data-source-revision={run.revision}
      data-ref-job={r?.candidate && !before ? run.job : undefined}
    >
      <div className="engRow">
        <h3>{tr('运行结果')}</h3>
        <span className="engTag">v{run.revision}</span>
        <span>{stamp(run.created)}</span>
        <div className="spacer" />
        <small>
          {tr('引擎 ')}
          {run.version || '—'}{' '}
          {run.ended
            ? ' · ' + ((Date.parse(run.ended) - Date.parse(run.created)) / 1000).toFixed(2) + ' s'
            : ''}
        </small>
      </div>
      {stale && (
        <div className="notice">
          {tr('结果来自 v')}
          {run.revision}
          {tr('，当前为 v')}
          {p.revision}
          {tr('。请重新运行以核对最新设计。')}
        </div>
      )}
      <div className="engRow engSummary wf-single" role="status">
        <Verdict state={stale ? 'stale' : state} />
        <span>
          {stale ? tr('历史记录 · ') : ''}
          {run.summary}
        </span>
      </div>
      {run.engine === 'ngspice' && run.state === 'done' && (
        <div className="wf-measure">
          {stale && (
            <Verdict state={state} variant="plain">
              v{run.revision} · {tr(labels[state])}
            </Verdict>
          )}
          {tr(criterion?.message || describe(run))}
        </div>
      )}
      {r && (
        <>
          {Object.keys(run.options).length > 0 && (
            <details className="runSettings">
              <summary>{tr('本次运行使用的参数')}</summary>
              <pre>{JSON.stringify(run.options, null, 2)}</pre>
            </details>
          )}
          {r.metrics && (
            <div className="metrics">
              {Object.entries(r.metrics).map(([label, v]) => (
                <div key={label}>
                  <span>{label}</span>
                  <b>{v}</b>
                </div>
              ))}
            </div>
          )}
          {r.chart && <EnginePlot chart={r.chart} />}
          {r.meshes?.length > 0 && (
            <>
              <div className="solidSlot">
                <SolidPreview
                  meshes={before && r.previousMeshes ? r.previousMeshes : r.meshes}
                  issues={r.issues || []}
                  onSelect={(ref) => select(ref)}
                />
              </div>
              {selected && !stale && (
                <button className="btn" onClick={() => open(selected)}>
                  {tr('查看 ')}
                  {selected}
                  {tr(' 属性 ')}
                  <ArrowRight />
                </button>
              )}
            </>
          )}
          {r.svg && (
            <div className="wfPickSurface">
              <img
                className="engDiagram"
                data-wf-plot="diagram"
                alt={tr('tscircuit 编译的原理图')}
                src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.svg)}
              />
              <PointToggle />
            </div>
          )}
          {r.warnings?.map((w, k) => (
            <p key={k} className="engNote">
              {w}
            </p>
          ))}
          {r.candidate && (
            <>
              <div className="engRow previewTitle">
                <b>{tr('PCB 方案预览')}</b>
                <div className="spacer" />
                {!stale && (
                  <>
                    <button className={'btn ' + (before ? 'active' : '')} onClick={() => setBefore(true)}>
                      {tr('原设计')}
                    </button>
                    <button
                      className={'btn ' + (!before ? 'active' : '')}
                      onClick={() => setBefore(false)}
                    >
                      {tr('候选方案')}
                    </button>
                  </>
                )}
              </div>
              <Layout
                p={before && !stale ? p : r.candidate}
                issues={before && !stale ? [] : r.issues}
                selected={selected}
              />
              <div className="engRow applyRow">
                <span>{tr('采用后将保存为新版本，原设计可恢复。')}</span>
                <div className="spacer" />
                <button className="btn primary" disabled={stale || busy || before} onClick={apply}>
                  {tr('采用方案并保存')}
                </button>
              </div>
            </>
          )}
          {r.nets && (
            <div className="engTable">
              <table>
                <thead>
                  <tr>
                    <th>{tr('网络')}</th>
                    <th>{tr('焊盘')}</th>
                    <th>{tr('缺失连接')}</th>
                    <th>{tr('长度 mm')}</th>
                    <th>{tr('线段')}</th>
                    <th>{tr('铜层')}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.nets.map((n, i) => (
                    <tr key={i}>
                      <td>{n.name}</td>
                      <td>{n.pads}</td>
                      <td className={n.missing ? 'amber' : 'green'}>{n.missing}</td>
                      <td>{n.length}</td>
                      <td>{n.segments}</td>
                      <td>{n.layers?.join(' / ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {r.issues?.length > 0 && (
            <div className="issues">
              {r.issues.map((i, k) => {
                const ref = i.refs?.[0]
                const target =
                  !stale &&
                  ref &&
                  (r.candidate ||
                    p.components.some((c) => c.ref === ref) ||
                    p.traces.some((t) => t.id === ref))
                return (
                  <button
                    key={k}
                    onClick={() => {
                      if (target) r.candidate ? select(ref) : open(ref)
                    }}
                  >
                    {i.severity === 'error' ? (
                      <XCircle size={16} className="red" />
                    ) : (
                      <TriangleAlert size={16} className="amber" />
                    )}
                    <span>{i.message}</span>
                    {target && <ChevronRight size={16} />}
                  </button>
                )
              })}
            </div>
          )}
          {r.netlist && (
            <details>
              <summary>{tr('SPICE 网表与节点映射')}</summary>
              <pre>
                {JSON.stringify(r.aliases, null, 2) +
                  '\n' +
                  r.parts.map((x) => x.ref + ' → ' + x.element).join('\n') +
                  '\n\n' +
                  r.netlist}
              </pre>
            </details>
          )}
          {r.circuitJson && (
            <details>
              <summary>
                Circuit JSON · {r.circuitJson.length}
                {tr(' 项')}
              </summary>
              <pre>{JSON.stringify(r.circuitJson, null, 2)}</pre>
            </details>
          )}
        </>
      )}
    </div>
  )
}
export default function Engines(props) {
  const { project: p, engine, onEngine, onMessage, go, busy, onApplied } = props
  const [status, setStatus] = useState(catalog),
    [refreshing, refresh] = useState(false)
  const { runs, sync } = props.review
  const [selectedBatch, setBatch] = useState('')
  const [options, save] = useState({}),
    [pinned, pin] = useState(''),
    [detail, load] = useState(null),
    [writing, write] = useState(false)
  const pane = useRef()
  const current = status.find((e) => e.id === engine) || status[0]
  const drc = status.find((e) => e.id === 'kicad-drc')
  const zonesBlocked =
    !!p.board?.zones?.length &&
    ['kicad-drc', 'kicad-tools'].includes(current.id) &&
    (drc?.available === false ||
      drc?.refill === false ||
      (current.id === 'kicad-tools' && drc?.saveBoard === false))
  const chosen = current.id,
    path = '/' + p.id + '/runs',
    o = options[chosen] || {}
  const records = runs.filter((r) => r.engine === chosen)
  const job = ['review', 'quick', 'manage'].includes(engine)
    ? null
    : records.find((r) => r.job === pinned) ||
      records.find((r) => r.revision === p.revision) ||
      records[0]
  const last = job?.state === 'done' && job.job === detail?.job ? detail : job
  const active = records.find(pending)
  useEffect(() => {
    setBatch('')
  }, [p.revision])
  const fetchStatus = async (force = false) => {
    refresh(true)
    try {
      const r = await hostFetch('/api/engines' + (force ? '?refresh=1' : ''), {
        headers: { 'X-WonderFeb': '1' },
      })
      if (!r.ok) throw Error(tr('无法读取引擎状态，请检查本地服务'))
      setStatus(await r.json())
    } catch (e) {
      onMessage(e.message)
    } finally {
      refresh(false)
    }
  }
  useEffect(() => {
    fetchStatus()
  }, [p.id])
  useEffect(() => {
    pane.current.scrollTop = 0
  }, [engine])
  useEffect(() => {
    if (job?.state !== 'done' || job.job === detail?.job) return
    let active = true
    api(path + '/' + job.job)
      .then((r) => {
        if (active) load(r)
      })
      .catch((e) => onMessage(e.message))
    return () => {
      active = false
    }
  }, [job?.job, job?.state])
  const act = (fn) => async () => {
    write(true)
    try {
      await fn()
      await sync()
    } catch (e) {
      onMessage(e.message)
    } finally {
      write(false)
    }
  }
  const launch = act(async () => {
    await api(path, 'POST', {
      engine: chosen,
      revision: p.revision,
      scope: p.scope,
      options: toOptions(chosen, o),
    })
    pin('')
  })
  const cancel = act(async () => {
    await api(path + '/' + active.job + '/cancel', 'POST', {})
  })
  const apply = act(async () => {
    await onApplied(await api(path + '/' + job.job + '/apply', 'POST', { revision: p.revision }))
  })
  const change = (k) => {
    onEngine(k)
    pin('')
    pane.current.scrollTop = 0
  }
  return (
    <div className="engines">
      <aside className="engSide">
        <div className="engSideTitle engRow">
          <Layers3 size={16} />
          <b>{tr('设计与验证')}</b>
          <div className="spacer" />
          <button
            className="tiny"
            title={tr('重新检测')}
            disabled={refreshing}
            onClick={() => fetchStatus(true)}
          >
            <RefreshCw size={15} className={refreshing ? 'rotating' : ''} />
          </button>
        </div>
        <button
          className={'engineLink reviewLink ' + (engine === 'review' ? 'chosen' : '')}
          onClick={() => change('review')}
        >
          <Clock3 size={15} />
          <span>{tr('项目复核')}</span>
          <ChevronRight size={14} />
        </button>
        <button
          className={'engineLink ' + (engine === 'quick' ? 'chosen' : '')}
          onClick={() => change('quick')}
        >
          <Layers3 size={15} />
          <span>{tr('快速检查')}</span>
          <ChevronRight size={14} />
        </button>
        {[...new Set(catalog.map((e) => e.group))].map((group) => (
          <div className="engGroup" key={group}>
            <div className="engCaption">{tr(group)}</div>
            {status
              .filter((e) => e.group === group)
              .map((e) => (
                <button
                  className={'engineLink ' + (engine === e.id ? 'chosen' : '')}
                  key={e.id}
                  onClick={() => change(e.id)}
                >
                  <span>{e.id === 'ngspice' ? tr('电路仿真') : tr(subjects[e.id])}</span>
                  <small>{e.name}</small>
                </button>
              ))}
          </div>
        ))}
        <button
          className={'engineLink wf-manage ' + (engine === 'manage' ? 'chosen' : '')}
          onClick={() => change('manage')}
        >
          <span>{tr('引擎管理')}</span>
          <small>
            {refreshing
              ? tr('检测中')
              : status.filter((e) => e.available).length + ' / ' + status.length + tr(' 就绪')}
          </small>
        </button>
      </aside>
      <section className="engContent" ref={pane}>
        <div className="engPage">
          {engine === 'manage' ? (
            <div className="wf-settings">
              <div className="engRow">
                <h1>{tr('引擎管理')}</h1>
                <div className="spacer" />
                <button className="btn" disabled={refreshing} onClick={() => fetchStatus(true)}>
                  <RefreshCw size={15} />
                  {tr('重新检测')}
                </button>
              </div>
              <p className="engIntro">
                {tr('此处显示本机工具的可用性。要查看设计是否通过检查，请打开项目复核。')}
              </p>
              <details className="wfToolHelp">
                <summary>{tr('缺少工具时如何配置？')}</summary>
                <p>{tr('仅安装需要的工具。修改环境变量后，重启工作台服务并重新检测。')}</p>
                <div>
                  <ToolCommands />
                  <code>README.md / README.en.md</code>
                </div>
                <div>
                  STEP / IGES / BREP · <code>WONDERFEB_CADQUERY_PYTHON</code> · OCP
                </div>
              </details>
              <div className="issues">
                {status.map((e) => (
                  <button key={e.id} onClick={() => change(e.id)}>
                    <b>{e.name}</b>
                    <span>
                      {engineDetail(e)}
                      {e.available === false && toolInfo[e.id] && (
                        <code className="wfProbeSetting">{toolInfo[e.id].settings.join(' / ')}</code>
                      )}
                    </span>
                    <small>
                      {e.available
                        ? tr('就绪 · ') + e.version
                        : e.available === false
                          ? tr('未就绪')
                          : tr('检测中')}
                    </small>
                    <ChevronRight size={14} />
                  </button>
                ))}
              </div>
            </div>
          ) : engine === 'quick' ? (
            <Checks {...props} />
          ) : engine === 'review' ? (
            <EngineReview
              review={props.review}
              issues={props.issues}
              selectedBatch={selectedBatch}
              setBatch={setBatch}
              runs={runs}
              project={p}
              status={status}
              writing={busy || writing}
              launch={act(() =>
                api(path, 'POST', { review: true, revision: p.revision, scope: p.scope }),
              )}
              onOpen={(k, job) => {
                change(k)
                pin(job || '')
              }}
            />
          ) : (
            <>
              <button className="wf-back" onClick={() => change('review')}>
                {tr('← 返回项目复核')}
              </button>
              <div className="engRow engHeading">
                <div>
                  <div className="engCaption">
                    {current.name}
                    {tr('　/　项目 v')}
                    {p.revision}
                  </div>
                  <h1>{tr(current.title)}</h1>
                  {job && (
                    <button
                      className="wf-result-jump"
                      onClick={() =>
                        pane.current.querySelector('.engReport')?.scrollIntoView({ block: 'nearest' })
                      }
                    >
                      <Verdict state={job.revision === p.revision ? verdict(job) : 'stale'} />
                      <span>
                        v{job.revision}
                        {tr(' · 查看结果')}
                      </span>
                      <ChevronRight size={14} />
                    </button>
                  )}
                </div>
                <div className="spacer" />
                {active ? (
                  <button className="btn" disabled={writing} onClick={cancel}>
                    <Square />
                    {tr('取消运行')}
                  </button>
                ) : (
                  <button
                    className="btn primary"
                    disabled={!current.available || zonesBlocked || writing || busy}
                    onClick={launch}
                  >
                    <Play />
                    {tr('运行 ')}
                    {current.name}
                  </button>
                )}
              </div>
              <p className="engIntro">{tr(current.description)}</p>
              {current.available === false && <ToolHelp engine={current} />}
              {zonesBlocked && (
                <div className="wfToolHelp" role="status">
                  {tr('此铜区需要 KiCad 回填。')}{' '}
                  <code>
                    WONDERFEB_KICAD_CLI · --refill-zones
                    {current.id === 'kicad-tools' ? ' --save-board' : ''}
                  </code>
                </div>
              )}
              <div className="engConfig" key={chosen}>
                <EngineOptions
                  {...props}
                  engine={chosen}
                  options={o}
                  set={(v) => save({ ...options, [chosen]: v })}
                />
              </div>
              {chosen === 'ngspice' && <Acceptance project={p} onChange={props.onChange} options={o} />}
              <div className="engRow engHistory">
                <Clock3 size={15} />
                <span>{tr('运行记录')}</span>
                {records.length > 0 ? (
                  <>
                    <select
                      aria-label={tr('运行记录')}
                      value={job.job}
                      onChange={(e) => pin(e.target.value)}
                    >
                      {records.map((r) => (
                        <option value={r.job} key={r.job}>
                          {'v' +
                            r.revision +
                            '　' +
                            stamp(r.created) +
                            '　' +
                            tr(labels[verdict(r)] || titles[r.state])}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn bare"
                      onClick={() => save({ ...options, [chosen]: fromOptions(chosen, job.options) })}
                    >
                      {tr('载入参数')}
                    </button>
                  </>
                ) : (
                  <span className="emptyRun">{tr('暂无记录')}</span>
                )}
              </div>
              {last ? (
                <Result {...props} key={last.job} run={last} apply={apply} busy={busy || writing} />
              ) : (
                <div className="engStart">
                  <Layout p={p} />
                  <span>
                    {tr('当前板框 ')}
                    {p.board.width} × {p.board.depth} mm　·　{p.components.length}
                    {tr(' 个对象　·')}
                    {p.traces.length}
                    {tr(' 条走线')}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
