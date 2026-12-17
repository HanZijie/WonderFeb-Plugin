import { tr, getLocale, demoLabel } from './i18n.mjs'
import React, { useMemo, useState } from 'react'
import {
  CheckCircle2,
  AlertTriangle,
  Circle,
  CircleX,
  ChevronRight,
  ChevronDown,
  Layers3,
  ArrowUpRight,
} from 'lucide-react'
import { quickCheck, localStatus, evidence } from './projectChecks.mjs'
import { labels, describe } from '../src/verification.mjs'
import './project-checks.css'
import { api } from './Workspace.jsx'

const kinds = {
  passed: [CheckCircle2, 'ok'],
  warning: [AlertTriangle, 'warn'],
  failed: [CircleX, 'bad'],
  error: [CircleX, 'bad'],
}
const physical = new Set([
  'POSSIBLE_INTERFERENCE',
  'EMPTY_ASSEMBLY',
  'SINGLE_OCCURRENCE',
  'GEOMETRY_INCOMPLETE',
  'SCREENING_LIMIT',
])
function evidenceRow(product, doc, engine, runs, title) {
  const { run, status } = evidence(product, doc, engine, runs)
  const sim = engine === 'ngspice'
  return {
    title,
    doc,
    status,
    view: sim ? 'simulation' : 'engines',
    scope: run?.options?.scope,
    engine,
    run,
    detail: run
      ? tr('项目 v') + run.revision + ' · ' + tr(describe(run))
      : sim
        ? tr('尚未获得该仿真任务的结果')
        : tr('尚无该板的独立引擎结果'),
  }
}

export function projectRows(product, runs) {
  const rows = []
  for (const doc of product.boards) {
    const report = quickCheck(product, 'board', doc)
    for (const [title, domain, view] of [
      [tr('电气连接'), 'ERC', 'schematic'],
      [tr('PCB 布局与布线'), 'DRC', 'pcb'],
    ]) {
      const issues = report.issues.filter((i) =>
        domain === 'ERC' ? i.domain === domain : i.domain !== 'ERC',
      )
      const empty = !doc.components.length && !doc.traces.length
      rows.push({
        doc,
        title,
        view,
        issues,
        status: empty ? 'missing' : localStatus(issues),
        detail: empty ? tr('空白设计，待放置元件') : tr('内置初筛 · ') + issues.length + tr(' 项待处理'),
      })
    }
    for (const [engine, name] of [
      ['kicad-erc', 'KiCad ERC'],
      ['kicad-drc', 'KiCad DRC'],
    ])
      rows.push(evidenceRow(product, doc, engine, runs, name))
  }
  for (const doc of product.assemblies) {
    const report = quickCheck(product, 'assembly', doc)
    for (const isGeometry of [false, true]) {
      const issues = report.issues.filter((i) => physical.has(i.code) === isGeometry)
      const n = isGeometry ? report.items.length : report.items.filter((i) => i.kind === 'board').length
      const status =
        n < 2 ? 'missing' : !isGeometry && !report.metrics.links ? 'missing' : localStatus(issues)
      const detail = isGeometry
        ? n + tr(' 个实例 · 旋转包围盒初筛')
        : n + tr(' 块板 · ') + report.connections.length + tr(' 条有效连接 · 按已声明引脚初筛')
      if (!isGeometry && !n) continue
      rows.push({
        title: isGeometry ? tr('装配干涉') : tr('跨板连接'),
        doc,
        view: 'scene',
        report: {
          items: report.items,
          limitations: report.limitsByDomain[isGeometry ? 'mechanical' : 'electrical'],
        },
        issues,
        status:
          report.metrics.errors + report.metrics.warnings > report.issues.length && status === 'passed'
            ? 'incomplete'
            : status,
        detail,
      })
    }
  }
  for (const doc of product.simulations)
    rows.push(evidenceRow(product, doc, 'ngspice', runs, tr('ngspice 验收')))
  return rows
}

function Row({ row, openDoc }) {
  const [expanded, toggle] = useState(false)
  const { doc, title, view, report, status, detail, run, scope } = row
  const [evidence, setEvidence] = useState()
  const details = run && evidence?.job === run.job ? evidence : null
  const fetchable =
    run?.state === 'done' && run.engine.startsWith('kicad-') && ['failed', 'warning'].includes(status)
  const issues = row.issues ?? details?.issues ?? []
  React.useEffect(() => {
    if (!expanded || !fetchable || details) return
    let live = true
    api('/' + run.id + '/runs/' + run.job)
      .then((r) => {
        if (live && r.id === run.id && r.revision === run.revision && r.job === run.job)
          setEvidence({ job: r.job, issues: r.result?.issues ?? [] })
      })
      .catch((e) => {
        if (live) setEvidence({ job: run.job, error: e.message })
      })
    return () => {
      live = false
    }
  }, [expanded, run?.job, fetchable, details])
  const [Icon, tone] = kinds[status] || [Circle, 'idle']
  function jump(ref) {
    const options = { view, engine: row.engine }
    if (report) options.path = ref || ''
    else if (ref) {
      options.ref = ref
      if (row.engine) options.view = row.engine === 'kicad-erc' ? 'schematic' : 'pcb'
      if (options.view === 'schematic') options.sheet = ''
    }
    if (scope && status !== 'stale') options.scope = scope
    openDoc(doc.id, options)
  }
  const canExpand = !!(fetchable || issues.length || report?.limitations.length)
  return (
    <div className="wfEvidence">
      <div className="wfEvidenceHead">
        <button
          onClick={() => (canExpand ? toggle(!expanded) : jump())}
          aria-expanded={canExpand ? expanded : undefined}
        >
          <span className={'wfEvidenceTone ' + tone}>
            <Icon size={16} />
            {tr(labels[status])}
          </span>
          <span>
            <b>{title}</b>
            <small title={detail}>{detail}</small>
          </span>
          {canExpand && (expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />)}
        </button>
        <button
          className="tiny"
          title={tr('定位到 ') + doc.name}
          onClick={() => jump(issues[0]?.refs?.[0])}
        >
          {tr('定位')}
          <ArrowUpRight size={13} />
        </button>
      </div>
      {expanded && (
        <div className="wfEvidenceList">
          {fetchable && !details && <p>{tr('读取检查结果…')}</p>}
          {details?.error && <p role="alert">{details.error}</p>}
          {issues.map((issue, i) => (
            <div key={i}>
              <div>
                <b>{issue.code}</b> {tr(issue.message)}
              </div>
              {(issue.refs || []).map((ref) => (
                <button key={ref} className="tiny" onClick={() => jump(ref)}>
                  {report?.items.find((i) => i.path === ref)?.name || ref}
                  <ArrowUpRight size={13} />
                </button>
              ))}
            </div>
          ))}
          {report?.limitations.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </div>
      )}
    </div>
  )
}

export default function ProjectChecks({ product, tab, runs = [], openDoc }) {
  const rows = useMemo(() => projectRows(product, runs), [product, runs, getLocale()])
  const [state, filter] = useState('all')
  const categories = { all: tr('全部'), passed: tr('通过'), need: tr('待处理'), waiting: tr('待验证') }
  const match = (row, key) =>
    key === 'all' ||
    (key === 'passed'
      ? row.status === 'passed'
      : key === 'need'
        ? ['warning', 'failed', 'error'].includes(row.status)
        : !['warning', 'failed', 'error', 'passed'].includes(row.status))
  const groups = [...product.boards, ...product.assemblies, ...product.simulations]
  const target = tab?.assemblyId
  if (target) groups.sort((a, b) => Number(b.id === target) - Number(a.id === target))
  const filtered = rows.filter((r) => match(r, state))
  return (
    <div className="wfProjectChecks paneScroll">
      <header>
        <h2>{tr('项目验证')}</h2>
        <span>
          {tr('项目 v')}
          {product.revision}
        </span>
      </header>
      <p>{tr('内置初筛随设计更新。引擎结果按项目版本和设计区分，仿真还需满足设置的验收条件。')}</p>
      <div className="wfEvidenceFilters">
        {Object.entries(categories).map(([key, name]) => (
          <button
            key={key}
            className={'btn ' + (state === key ? 'active' : 'bare')}
            onClick={() => filter(key)}
          >
            {name} {rows.filter((r) => match(r, key)).length}
          </button>
        ))}
      </div>
      {groups.map((doc) => {
        const list = filtered.filter((r) => r.doc.id === doc.id)
        if (!list.length) return null
        return (
          <section key={doc.id}>
            <h3>
              {demoLabel(product, doc.name)} <small>v{doc.revision}</small>
            </h3>
            {list.map((row) => (
              <Row key={row.title} row={row} openDoc={openDoc} />
            ))}
          </section>
        )
      })}
      {!filtered.length && (
        <p>{rows.length ? tr('该分类没有结果。') : tr('添加电路板、装配体或仿真任务后即可检查。')}</p>
      )}
      {product.variants.length > 1 && (
        <section>
          <h3>
            <Layers3 size={15} />
            {tr('方案对比')}
          </h3>
          {product.variants.map((v) => {
            const assembly = product.assemblies.find((a) => a.id === v.assemblyId)
            const report = quickCheck(product, 'assembly', assembly)
            return (
              <button key={v.id} className="wfVariant" onClick={() => openDoc(v.id)}>
                <b>{v.name}</b>
                <span>{report.summary}</span>
                <ArrowUpRight size={14} />
              </button>
            )
          })}
        </section>
      )}
    </div>
  )
}
