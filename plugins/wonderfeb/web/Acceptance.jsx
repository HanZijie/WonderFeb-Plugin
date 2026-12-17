import { tr } from './i18n.mjs'
import { LocalForm } from './primitives.jsx'
import React, { useState } from 'react'
import { Target } from 'lucide-react'
import { matchesStepSettings, validAcceptance } from '../src/validate.mjs'
import './acceptance.css'

function RangeEditor({ range, save, close }) {
  const [low, setLow] = useState(range?.minV ?? '')
  const [high, setHigh] = useState(range?.maxV ?? '')
  const draft = { minV: Number(low), maxV: Number(high) }
  const complete = low !== '' && high !== ''
  const valid = complete && validAcceptance(draft)
  const unchanged = range?.minV === draft.minV && range?.maxV === draft.maxV
  return (
    <LocalForm
      className="wf-range"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid && !unchanged) save(draft)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
      {[
        [low, setLow, tr('电压下限')],
        [high, setHigh, tr('电压上限')],
      ].map(([value, set, label], i) => (
        <label key={label} className="inputWrap">
          <span>{label}</span>
          <div className="fieldBox">
            <input
              autoFocus={i === 0}
              type="number"
              step="any"
              required
              aria-label={label}
              value={value}
              onChange={(e) => set(e.target.value)}
            />
            <small>V</small>
          </div>
        </label>
      ))}
      <div className="wf-range-actions">
        <button type="submit" className="btn primary" disabled={!valid || unchanged}>
          {tr('保存范围')}
        </button>
        <button type="button" className="btn" onClick={close}>
          {tr('取消')}
        </button>
        {range && (
          <button type="button" className="btn bare" onClick={() => save(null)}>
            {tr('清除范围')}
          </button>
        )}
      </div>
      <p className={complete && !valid ? 'red' : ''} role="status">
        {complete && !valid
          ? tr('下限不得高于上限。')
          : tr('上下限均包含在内。保存后请运行 ngspice 或项目复核。')}
      </p>
    </LocalForm>
  )
}

export default function Acceptance({ project, onChange, options }) {
  const [editing, edit] = useState(false)
  const s = project.simulation
  const range = s.acceptance
  const applies = matchesStepSettings(s, options)
  const save = (next) => {
    const simulation = { ...s }
    if (next) simulation.acceptance = next
    else delete simulation.acceptance
    if (
      onChange(
        { ...project, simulation },
        next ? tr('设置末端电压验收范围') : tr('清除末端电压验收范围'),
      ) !== false
    )
      edit(false)
  }
  return (
    <section className="wf-accept" aria-label={tr('末端电压验收')}>
      <div className="wf-accept-head">
        <Target size={17} aria-hidden="true" />
        <div>
          <b>{tr('末端电压验收')}</b>
          <span className="wf-accept-range">
            {range ? range.minV + tr(' 至 ') + range.maxV + ' V' : tr('未设置范围')}
          </span>
          <p>
            {tr(
              'ngspice · {source} 输入 {voltage} V 阶跃，27 °C 下检查 {probe} 在 {durationMs} ms 时的电压。',
              s,
            )}
          </p>
          {options && !applies && (
            <p className="amber">{tr('当前仿真条件与项目设置不同，本次仅计算波形或工作点。')}</p>
          )}
          {!options && (
            <p>
              {tr('快速计算仅供预览，验收以 ngspice 结果为准。')}
              {range && tr('切换激励或探测网络会清除当前范围。')}
            </p>
          )}
        </div>
        {!editing && (
          <button className="btn" type="button" onClick={() => edit(true)}>
            {range ? tr('修改范围') : tr('设置范围')}
          </button>
        )}
      </div>
      {editing && (
        <RangeEditor
          key={project.id + ':' + project.revision}
          range={range}
          save={save}
          close={() => edit(false)}
        />
      )}
    </section>
  )
}
