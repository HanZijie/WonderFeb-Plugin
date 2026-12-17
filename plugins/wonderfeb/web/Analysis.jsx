import { tr, demoLabel } from './i18n.mjs'
import { PointToggle } from './PointMode.jsx'
import { setSampleReader } from './referenceSpace.mjs'
import React, { useMemo, useState } from 'react'
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Download,
  Play,
  ShieldCheck,
  TriangleAlert,
  XCircle,
} from 'lucide-react'
import { simulate, check } from '../src/analysis.mjs'
import Acceptance from './Acceptance.jsx'
import { download, Field, fmt, netNames } from './primitives.jsx'

function Wave({ result, settings }) {
  const [hover, set] = useState(null)
  const { volts, timeMs, dc } = result
  const min = Math.min(...volts, 0, dc),
    max = Math.max(...volts, 0, dc)
  const dy = (max - min || 1) * 1.12
  const x = (i) => 62 + (708 * i) / (volts.length - 1),
    y = (v) => 308 - (264 * (v - min)) / dy
  const nearest = (x) =>
    Math.max(0, Math.min(volts.length - 1, Math.round(((x - 62) * (volts.length - 1)) / 708)))
  const i = hover ?? volts.length - 1
  const ticks = [0, 1, 2, 3, 4, 5]
  return (
    <div className="wave">
      <div className="chartHead">
        <b>
          <i />
          {settings.probe}
        </b>
        <span className="mono">
          {fmt(timeMs[i])} ms　{fmt(volts[i])} V
        </span>
      </div>
      <svg
        data-wf-plot="quick"
        ref={(el) =>
          setSampleReader(el, (px) => {
            const j = nearest(px)
            return settings.probe + ' ' + fmt(timeMs[j]) + ' ms ' + fmt(volts[j]) + ' V'
          })
        }
        viewBox="0 0 800 358"
        onMouseMove={(e) => {
          const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(
            e.currentTarget.getScreenCTM().inverse(),
          )
          set(nearest(pt.x))
        }}
        onMouseLeave={() => set(null)}
      >
        <text x="25" y="25">
          V
        </text>
        {ticks.map((j) => (
          <g key={j}>
            <path
              d={`M62 ${308 - (264 * j) / 5}h708M${62 + (708 * j) / 5} 44v264`}
              stroke="#2d3944"
              fill="none"
            />
            <text textAnchor="end" x="51" y={312 - (264 * j) / 5}>
              {fmt(min + (dy * j) / 5)}
            </text>
            <text textAnchor="middle" x={62 + (708 * j) / 5} y="331">
              {fmt((timeMs.at(-1) * j) / 5)}
            </text>
          </g>
        ))}
        <path d={`M62 ${y(dc)}h708`} stroke="#84a59e" strokeDasharray="5 4" />
        <polyline
          points={volts.map((v, j) => [x(j), y(v)].join(',')).join(' ')}
          stroke="#51dab1"
          strokeWidth="2.5"
          fill="none"
          strokeLinejoin="round"
        />
        <path d={`M${x(i)} 44v264`} stroke="#648a85" />
        <circle cx={x(i)} cy={y(volts[i])} r={4} fill="#13272e" stroke="#51dab1" strokeWidth={2} />
        <text x="765" y="352">
          ms
        </text>
      </svg>
      <PointToggle />
    </div>
  )
}
export function Simulation({ project: p, onChange, go, issues, onMessage }) {
  const [run, setRun] = useState(0)
  const s = p.simulation
  const nets = netNames(p).filter((x) => x !== 'GND')
  const result = useMemo(() => {
    try {
      return simulate(p)
    } catch (e) {
      return { error: e.message }
    }
  }, [p, run])
  const field = (key, label, unit, options) => (
    <Field
      {...{ label, unit, options }}
      value={s[key]}
      onCommit={(v) => {
        const simulation = { ...s, [key]: v }
        const reset = s.acceptance && (key === 'source' || key === 'probe') && v !== s[key]
        if (reset) delete simulation.acceptance
        const saved = onChange(
          { ...p, simulation },
          reset ? tr('切换网络并清除电压验收范围') : tr('调整仿真参数'),
        )
        if (reset && saved !== false) onMessage?.(tr('仿真网络已切换，请为新网络设置验收范围。'))
      }}
    />
  )
  const options = (v) => [...new Set([...(nets.includes(v) ? [] : [v]), ...nets])]
  return (
    <div className="analysis">
      <div className="page">
        <div className="titleRow">
          <div>
            <h1>{tr('快速仿真 · 阶跃响应')}</h1>
            <div className="muted">
              {demoLabel(p, p.boardName)} ·{' '}
              {demoLabel(p, p.simulationName) || tr('临时参数，编辑后创建仿真任务')}
            </div>
            <p>{tr('按原理图网络计算直流工作点与瞬态波形，参考地为 GND。')}</p>
          </div>
          <div className="row">
            <button className="btn" onClick={() => go('engines', 'ngspice')}>
              ngspice <ArrowRight />
            </button>
            <button className="btn primary" onClick={() => setRun((r) => r + 1)}>
              <Play size={14} />
              {tr('重新计算')}
            </button>
          </div>
        </div>
        <div className="simSetup">
          {field('source', tr('激励网络'), null, options(s.source))}
          {field('probe', tr('探测网络'), null, options(s.probe))}
          {field('voltage', tr('阶跃电压'), 'V')}
          {field('durationMs', tr('仿真时长'), 'ms')}
        </div>
        <Acceptance project={p} onChange={onChange} />
        {result.error ? (
          <div className="notice">
            <TriangleAlert size={17} />
            {result.error}
          </div>
        ) : (
          <>
            <Wave key={run} result={result} settings={s} />
            <div className="stats">
              {[
                [tr('直流稳态'), fmt(result.dc) + ' V'],
                [tr('末端电压'), fmt(result.volts.at(-1)) + ' V'],
                [tr('采样点'), result.volts.length],
              ].map(([title, v]) => (
                <div key={title}>
                  <span>{title}</span>
                  <strong>{v}</strong>
                </div>
              ))}
              <button
                className="btn"
                onClick={() =>
                  download(
                    p.name + '-wave.csv',
                    'time_ms,voltage_V\n' +
                      result.timeMs.map((t, i) => t + ',' + result.volts[i]).join('\n'),
                  )
                }
              >
                <Download size={14} />
                {tr('波形 CSV')}
              </button>
            </div>
            {result.warnings.map((w, i) => (
              <div className="notice" key={i}>
                <TriangleAlert size={15} />
                {w}
              </div>
            ))}
          </>
        )}
        {issues.some((i) => i.domain !== 'Assembly') && (
          <button className="notice" onClick={() => go('checks')}>
            {tr('电路还有待核对项，计算未考虑实际布线状态。查看检查结果 ')}
            <ChevronRight size={14} />
          </button>
        )}
        <p className="muted">
          {tr(
            '理想线性 R、L、C 网络，零初始储能。仅在选定网络施加一个理想电压源。未计入寄生参数、温度或器件容差。',
          )}
        </p>
      </div>
    </div>
  )
}
export function Checks({ project: p, issues, go, onSelect, onMessage }) {
  const [domain, set] = useState('all')
  const found = issues.filter((i) => domain === 'all' || i.domain === domain)
  return (
    <div className="analysis">
      <div className="page">
        <div className="titleRow">
          <div>
            <h1>{tr('快速检查')}</h1>
            <button className="btn" style={{ marginTop: 12 }} onClick={() => go('engines', 'review')}>
              {tr('项目复核 ')}
              <ArrowRight />
            </button>
            <p>{tr('随设计更新。点击问题可跳转到相关对象。')}</p>
          </div>
          <button
            className="btn primary"
            onClick={() =>
              onMessage(
                check(p).length
                  ? tr('快速检查 · ') + check(p).length + tr(' 项待核对')
                  : tr('快速检查通过'),
              )
            }
          >
            <ShieldCheck size={15} />
            {tr('运行检查')}
          </button>
        </div>
        <div className="checkGrid">
          {[
            ['ERC', tr('电气连接'), tr('网络、引脚、元件参数')],
            ['DRC', tr('PCB 规则'), tr('短路、间距、板边和连通性')],
            ['Assembly', tr('装配检查'), tr('器件、外壳、安装孔与支柱')],
          ].map(([key, title, hint]) => {
            const count = issues.filter((i) => i.domain === key).length
            return (
              <button
                className={domain === key ? 'chosen' : ''}
                key={key}
                onClick={() => set(domain === key ? 'all' : key)}
              >
                <div>
                  {count ? (
                    <TriangleAlert size={18} className="amber" />
                  ) : (
                    <CheckCircle2 size={18} className="green" />
                  )}
                  {title}
                </div>
                <strong>{count ? count + tr(' 项') : tr('通过')}</strong>
                <span>{hint}</span>
              </button>
            )
          })}
        </div>
        <div className="titleRow">
          <h3>
            {domain === 'all' ? tr('全部问题') : domain === 'Assembly' ? tr('装配检查') : domain} ·{' '}
            {found.length}
          </h3>
          {domain !== 'all' && (
            <button className="btn bare" onClick={() => set('all')}>
              {tr('查看全部')}
            </button>
          )}
        </div>
        <div className="issues">
          {found.map((i, k) => (
            <button
              key={k}
              onClick={() => {
                go({ Assembly: 'assembly', ERC: 'schematic', DRC: 'pcb' }[i.domain])
                onSelect(i.refs[0] || null)
              }}
            >
              {i.severity === 'error' ? (
                <XCircle className="red" size={16} />
              ) : (
                <TriangleAlert className="amber" size={16} />
              )}
              <small>{i.domain === 'Assembly' ? tr('装配') : i.domain}</small>
              <span>{tr(i.message)}</span>
              <ArrowRight size={15} />
            </button>
          ))}
          {!found.length && (
            <div className="empty">
              <CheckCircle2 className="green" />
              {tr('当前范围没有待核对项')}
            </div>
          )}
        </div>
        <p className="muted">
          {tr(
            '仅覆盖内置规则。未核验具体器件的引脚功能、额定值、接口开窗和工厂工艺要求。装配按尺寸包围盒近似计算。',
          )}
        </p>
      </div>
    </div>
  )
}
