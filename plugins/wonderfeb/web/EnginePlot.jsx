import { tr } from './i18n.mjs'
import { PointToggle } from './PointMode.jsx'
import { setSampleReader } from './referenceSpace.mjs'
import React, { useState } from 'react'
const colors = ['#5fdcba', '#ffba64', '#85baff', '#e0abff', '#ef8576', '#e0dc69']
const short = (n) => {
  const a = Math.abs(n)
  return a !== 0 && (a < 0.001 || a > 99999) ? n.toExponential(2) : String(+n.toPrecision(5))
}
export default function EnginePlot({ chart, run }) {
  const { x, mode, series, unit, axis } = chart
  const [active, setActive] = useState(series[0].unit)
  const [cursor, point] = useState(null)
  const [muted, mute] = useState([])
  const units = [...new Set(series.map((s) => s.unit))]
  const lines = series.filter((s) => s.unit === active)
  const visible = lines.filter((s) => !muted.includes(s.name))
  if (mode === 'op') return null
  const toX = mode === 'ac' ? Math.log10 : (v) => v
  const x0 = toX(x[0]),
    dx = toX(x.at(-1)) - x0 || 1
  const xx = (i) => 78 + (786 * (toX(x[i]) - x0)) / dx
  let min = Infinity,
    max = -Infinity
  for (const l of visible)
    for (const n of l.values) {
      min = Math.min(min, n)
      max = Math.max(max, n)
    }
  if (!Number.isFinite(min)) {
    min = 0
    max = 1
  }
  const gap = (max - min || Math.max(1, Math.abs(max))) * 0.08
  min -= gap
  max += gap
  const yy = (n) => 286 - (250 * (n - min)) / (max - min)
  const i = cursor ?? x.length - 1
  function move(e) {
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(
      e.currentTarget.getScreenCTM().inverse(),
    )
    point(nearest(pt.x))
  }
  function nearest(px) {
    let l = 0,
      r = x.length - 1
    while (l < r) {
      const m = (l + r) >> 1
      if (xx(m) < px) l = m + 1
      else r = m
    }
    return l > 0 && Math.abs(xx(l - 1) - px) < Math.abs(xx(l) - px) ? l - 1 : l
  }
  return (
    <div className="engPlot">
      <div className="engRow">
        {units.map((u) => (
          <button
            key={u}
            className={active === u ? 'selected' : ''}
            onClick={() => {
              setActive(u)
              mute([])
            }}
          >
            {u === '°' ? tr('相位') : u === 'dB' ? tr('增益') : u === 'mA' ? tr('电流') : tr('电压')} ·{' '}
            {u}
          </button>
        ))}
        <div className="spacer" />
        <span className="mono">
          {axis}　{short(x[i])} {unit}
        </span>
      </div>
      <svg
        data-wf-plot={mode + '-' + active}
        data-source-job={run?.job}
        data-source-revision={run?.revision}
        ref={(el) =>
          setSampleReader(el, (px) => {
            const j = nearest(px)
            return (
              short(x[j]) +
              ' ' +
              unit +
              ' · ' +
              visible.map((l) => l.name + ' ' + short(l.values[j]) + ' ' + l.unit).join(' · ')
            )
          })
        }
        viewBox="0 0 895 330"
        onMouseMove={move}
        onMouseLeave={() => point(null)}
      >
        {[0, 1, 2, 3, 4, 5, 6].map((k) => {
          const tick = x0 + (dx * k) / 6
          return (
            <g key={k}>
              <path
                d={'M' + (78 + 131 * k) + ' 36v250M78 ' + (286 - (250 * k) / 6) + 'h786'}
                stroke="#334350"
                strokeWidth=".9"
              />
              <text x={68} y={290 - (250 * k) / 6} textAnchor="end">
                {short(min + ((max - min) * k) / 6)}
              </text>
              <text x={78 + 131 * k} y="310" textAnchor="middle">
                {short(mode === 'ac' ? 10 ** tick : tick)}
              </text>
            </g>
          )
        })}
        {visible.map((s) => (
          <polyline
            key={s.name}
            points={s.values.map((n, k) => xx(k).toFixed(2) + ',' + yy(n).toFixed(2)).join(' ')}
            fill="none"
            stroke={colors[lines.indexOf(s)]}
            strokeWidth="2"
            strokeLinejoin="round"
          />
        ))}
        <path d={'M' + xx(i) + ' 36v250'} stroke="#99b8bd" strokeDasharray="3 3" />
        {visible.map((s) => (
          <circle key={s.name} cx={xx(i)} cy={yy(s.values[i])} r="4" fill={colors[lines.indexOf(s)]} />
        ))}
      </svg>
      <PointToggle />
      <div className="engRow">
        {lines.map((s, k) => (
          <button
            key={s.name}
            style={{ color: colors[k], opacity: muted.includes(s.name) ? 0.45 : 1 }}
            onClick={() =>
              mute(muted.includes(s.name) ? muted.filter((a) => a !== s.name) : [...muted, s.name])
            }
          >
            {s.name}　{short(s.values[i])} {active}
          </button>
        ))}
      </div>
    </div>
  )
}
