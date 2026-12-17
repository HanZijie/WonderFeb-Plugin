import { tr, reviewText, demoLabel } from './i18n.mjs'
import React, { useState } from 'react'
import {
  ArrowRight,
  Play,
  RotateCw,
  LoaderCircle,
  ChevronRight,
  History,
  Check,
  ShieldCheck,
  ShieldAlert,
  Clock3,
  Target,
  AlertCircle,
} from 'lucide-react'
import { catalog } from '../src/engines/catalog.mjs'
import { reviewStatus, batchesFor, verdict, pending, subjects } from '../src/verification.mjs'
import { stamp, ToolCommands } from './primitives.jsx'
import Verdict from './Verdict.jsx'

const catalogMap = Object.fromEntries(catalog.map((c) => [c.id, c]))
function explanation(s, p) {
  if (s.stale)
    return tr('当前为 v{current}。下方仅展示 v{previous} 的历史结果。', {
      current: p.revision,
      previous: s.revision,
    })
  if (s.state === 'stale')
    return tr('上一次复核来自 v{previous}。请对 v{current} 重新运行检查。', {
      previous: s.previousRevision,
      current: p.revision,
    })
  if (s.state === 'missing') return tr('运行八项检查，核对电路、布线、仿真指标和装配间隙。')
  if (s.state === 'running')
    return s.passed + tr(' 项通过，') + s.running + tr(' 项运行或排队中。可切换到其它视图继续设计。')
  if (s.state === 'unrated')
    return tr('已完成阶跃仿真。设置末端电压范围并重新复核后，才能判定该项是否通过。')
  if (s.state === 'passed') return tr('本版本已通过所有已列规则和仿真指标。点选下方检查项查看依据。')
  return [
    s.passed + tr(' 项通过'),
    s.failed && s.failed + tr(' 项未通过'),
    s.warnings && s.warnings + tr(' 项需确认'),
    s.unrated && s.unrated + tr(' 项未判定'),
    s.remaining && s.remaining + tr(' 项未完成'),
  ]
    .filter(Boolean)
    .join(' · ')
}
function chipCount(s) {
  if (s.stale) return tr('历史结果')
  if (!s.batch) return tr('等待复核')
  if (s.running) return tr('已结束 ') + (s.total - s.running) + ' / ' + s.total
  return tr('通过 ') + s.passed + ' / ' + s.total
}
const groupNames = [
  ['电路与布线', ['kicad-erc', 'kicad-drc', 'kicad-tools', 'tscircuit']],
  ['仿真', ['ngspice']],
  ['机械与装配', ['cadquery', 'freecad', 'stepup']],
]
function Summary({ result: s, project: p }) {
  const positive = s.state === 'passed' || s.state === 'unrated'
  const Icon = positive
    ? ShieldCheck
    : s.state === 'running'
      ? LoaderCircle
      : ['missing', 'stale'].includes(s.state)
        ? Clock3
        : ShieldAlert
  return (
    <section
      className={'wf-summary'}
      data-outcome={s.state}
      role="status"
      aria-label={tr('项目复核结论')}
    >
      <div className="wf-summary-main">
        <div className="wf-summary-icon">
          <Icon size={25} className={s.state === 'running' ? 'rotating' : ''} />
        </div>
        <div>
          <h2>{reviewText(s)}</h2>
          <p>{explanation(s, p)}</p>
        </div>
        <b className="wf-count">{chipCount(s)}</b>
      </div>
      <div className="wf-steps" aria-hidden="true">
        {groupNames
          .flatMap(([, ids]) => ids)
          .map((id) => s.items.find((i) => i.engine === id))
          .map((i) => (
            <i key={i.engine} data-outcome={s.stale ? 'stale' : i.status} />
          ))}
      </div>
    </section>
  )
}
export default function EngineReview({
  runs,
  project: p,
  status,
  launch,
  writing,
  onOpen,
  issues,
  review,
  selectedBatch,
  setBatch,
}) {
  const groups = batchesFor(runs, p.id)
  const [filter, setFilter] = useState('all')
  const s =
    selectedBatch && groups.some((g) => g[0].batch === selectedBatch)
      ? reviewStatus(runs, p, selectedBatch)
      : review.result
  const running = runs.some((r) => r.batch && r.revision === p.revision && pending(r))
  const look = (engine) => status.find((e) => e.id === engine)
  const show = (i) =>
    filter === 'all' || (filter === 'attention' && i.status !== 'passed') || filter === i.status
  const visible = s.items.filter(show)
  const individual = runs.filter(
    (r) =>
      !r.batch &&
      r.revision === p.revision &&
      !r.options?.add?.length &&
      !['freerouting', 'solidcraft'].includes(r.engine),
  )
  const singles = individual.filter(
    (r, i) =>
      individual.findIndex((q) => q.engine === r.engine) === i && (!s.created || r.created > s.created),
  )
  const start = () => {
    setBatch('')
    setFilter('all')
    launch()
  }
  return (
    <div className="wf-review">
      <div className="engRow engHeading">
        <div>
          <div className="engCaption">
            {[p.name, p.boardName, p.enclosureName, p.simulationName]
              .filter(Boolean)
              .map((text) => demoLabel(p, text))
              .join(' / ')}
            　/　v
            {p.revision}
          </div>
          <h1>{tr('设计验证')}</h1>
        </div>
        <div className="spacer" />
        <button
          className="btn primary"
          onClick={start}
          disabled={writing || running || review.loading || !!review.error}
        >
          {running ? (
            <LoaderCircle className="rotating" />
          ) : review.result.batch ? (
            <RotateCw />
          ) : (
            <Play />
          )}
          {running ? tr('正在验证') : review.result.batch ? tr('重新验证') : tr('验证当前版本')}
        </button>
      </div>
      {look('tscircuit')?.available === false && (
        <div className="wfToolHelp" role="status">
          {tr('tscircuit 未就绪，八项联合复核无法全部通过。可单独运行其他可用检查。')}
          <ToolCommands id="tscircuit" />
        </div>
      )}
      <button className="wf-quick" onClick={() => onOpen('quick')}>
        <Verdict state={issues.length ? 'warning' : 'passed'} variant="plain">
          {issues.length ? tr('快速检查 · ') + issues.length + tr(' 项待核对') : tr('快速检查通过')}
        </Verdict>
        <span>{tr('随编辑实时更新')}</span>
        <ChevronRight size={14} />
      </button>
      {review.error ? (
        <div className="notice">
          <AlertCircle size={16} />
          {tr('无法读取验证记录。')}
          <button className="btn" onClick={review.sync}>
            {tr('重试')}
          </button>
        </div>
      ) : review.loading ? (
        <Verdict state="loading" />
      ) : (
        <>
          <Summary result={s} project={p} />
          <div className="wf-records">
            <div className="wf-filters">
              {[
                ['all', tr('全部'), s.total],
                ['passed', tr('通过'), s.passed],
                ['attention', tr('待处理'), s.total - s.passed],
              ].map(([k, t, n]) => (
                <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                  {t} <small>{n}</small>
                </button>
              ))}
            </div>
            {groups.length > 0 && (
              <label className="wf-history">
                <History size={14} />
                <select
                  aria-label={tr('复核记录')}
                  value={s.batch || ''}
                  onChange={(e) => {
                    setBatch(e.target.value)
                    setFilter('all')
                  }}
                >
                  {!review.result.batch && (
                    <option value="">
                      {tr('当前 v')}
                      {p.revision}
                      {tr(' · 未复核')}
                    </option>
                  )}
                  {groups.map(([job]) => (
                    <option key={job.batch} value={job.batch}>
                      {(job.batch === review.result.batch ? tr('当前 ') : '') +
                        'v' +
                        job.revision +
                        '　' +
                        stamp(job.created)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="wf-rows reviewRows" aria-label={tr('检查项')}>
            {groupNames.map(([title, ids]) => {
              const group = ids.map((id) => visible.find((i) => i.engine === id)).filter(Boolean)
              return (
                group.length > 0 && (
                  <React.Fragment key={title}>
                    <h3>{tr(title)}</h3>
                    {group.map((i) => {
                      const status = i.status,
                        engine = look(i.engine) || catalogMap[i.engine]
                      const disabled = engine.available === false && !i.job
                      const info = i.job
                        ? tr(i.message)
                        : disabled
                          ? tr('本机引擎未就绪')
                          : tr(engine.description)
                      const scope =
                        ['cadquery', 'freecad', 'stepup'].includes(i.engine) &&
                        !s.stale &&
                        !p.enclosure.enabled
                          ? tr('仅板体与元件 · ')
                          : ''
                      return (
                        <button
                          key={i.engine}
                          data-test={i.engine}
                          data-result={status}
                          onClick={() => onOpen(i.engine, i.job?.job)}
                          title={info}
                        >
                          <b>{tr(i.subject)}</b>
                          <span className="wf-source">{engine.name}</span>
                          <span className="wf-evidence">{scope + info}</span>
                          <Verdict state={status} />
                          <ChevronRight className="wf-chevron" size={15} />
                        </button>
                      )
                    })}
                  </React.Fragment>
                )
              )
            })}
            {!visible.length && (
              <div className="empty">
                <Check size={16} />
                {tr('此筛选下没有检查项')}
              </div>
            )}
          </div>
          {s.unrated > 0 && !s.stale && (
            <button
              className="wf-set-limit"
              onClick={() => onOpen('ngspice', s.items.find((i) => i.engine === 'ngspice').job?.job)}
            >
              <Target size={15} />
              {tr('设置仿真验收范围 ')}
              <ArrowRight size={14} />
            </button>
          )}
          {!s.stale && singles.length > 0 && (
            <div className="wf-singles">
              <h3>{tr('本版单项运行')}</h3>
              {singles.map((job) => (
                <button key={job.job} onClick={() => onOpen(job.engine, job.job)}>
                  <span>{tr(subjects[job.engine])}</span>
                  <small>{stamp(job.created)}</small>
                  <Verdict state={verdict(job)} />
                  <ChevronRight size={14} />
                </button>
              ))}
            </div>
          )}
          <p className="muted">
            {tr(
              '结论只统计本次复核。各项按项目中已定义的引脚类型、器件模型和几何尺寸判定。单独运行的结果可在对应检查项中查看。',
            )}
          </p>
        </>
      )}
    </div>
  )
}
