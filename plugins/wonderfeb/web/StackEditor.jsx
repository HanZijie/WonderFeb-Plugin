import { tr } from './i18n.mjs'
import React, { useState, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Layers, Plus, Trash2 } from 'lucide-react'
import { Modal, Section, netNames } from './primitives.jsx'
import {
  boardLayers,
  stackOf,
  stackThickness,
  configureStack,
  stackProfile,
  slabs,
  spanOf,
  viaSpan,
  viaLabels,
  validateStack,
} from '../src/stackup.mjs'
import { signalMetrics, impedanceEstimate } from '../src/line-rules.mjs'
import { check } from '../src/analysis.mjs'
import { copper } from './Board.jsx'
import './stack.css'
const errorText = (e) =>
  e.issues
    ?.map((i) => i.path.join('.') + ' ' + i.message)
    .slice(0, 3)
    .join(' · ') || e.message
const rounded = (n) => +n.toFixed(6)
const options = (ids) =>
  ids.map((l) => (
    <option key={l} value={l}>
      {l}.Cu
    </option>
  ))
export function ViaFields({ c, board, apply, onMessage }) {
  const ids = boardLayers(board),
    v = spanOf(c)
  const [from, start] = useState(v.from),
    [to, end] = useState(v.to),
    [micro, mode] = useState(v.type === 'micro')
  const adjacent = Math.abs(ids.indexOf(from) - ids.indexOf(to)) === 1 && ids.length > 2
  const next = from !== to && viaSpan(board, from, to, adjacent && micro ? 'micro' : undefined)
  return (
    <Section title={tr(viaLabels[v.type]) + ' · ' + v.from + ' → ' + v.to}>
      <div className="wfStackRow">
        <label>
          {tr('起始层')}
          <select value={from} onChange={(e) => start(e.target.value)}>
            {options(ids)}
          </select>
        </label>
        <label>
          {tr('终止层')}
          <select value={to} onChange={(e) => end(e.target.value)}>
            {options(ids)}
          </select>
        </label>
        {adjacent && (
          <label>
            <input type="checkbox" checked={micro} onChange={(e) => mode(e.target.checked)} />
            {tr('微孔')}
          </label>
        )}
        <button
          className="btn"
          disabled={!next || JSON.stringify(next) === JSON.stringify(v)}
          onClick={() => {
            try {
              apply({ via: next })
            } catch (e) {
              onMessage(e.message)
            }
          }}
        >
          {next ? tr('更新为{type}', { type: tr(viaLabels[next.type]) }) : tr('请选择不同层')}
        </button>
      </div>
    </Section>
  )
}
export function StackButton({ project, onChange, compact = false }) {
  const [open, set] = useState(false)
  return (
    <>
      <button
        type="button"
        className="btn wfStackOpen"
        title={tr('叠层与约束')}
        aria-label={tr('叠层与约束')}
        onClick={() => set(true)}
      >
        <Layers size={15} />
        {compact
          ? tr('{count} 层 · 设置', { count: boardLayers(project.board).length })
          : tr('叠层与约束')}
      </button>
      {open &&
        createPortal(
          <StackEditor
            key={project.revision}
            project={project}
            onChange={onChange}
            close={() => set(false)}
          />,
          document.body,
        )}
    </>
  )
}
function NumberBox({ value, onChange, label, optional = false }) {
  return (
    <input
      aria-label={label}
      type="number"
      step="any"
      min="0"
      value={value ?? ''}
      placeholder={optional ? tr('继承') : ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.valueAsNumber)}
    />
  )
}
function Laminate({ board, update, resize }) {
  const s = stackOf(board),
    ids = boardLayers(board)
  const [total, setTotal] = useState(board.thickness)
  const patch = (i, j, delta) => {
    const next = structuredClone(s)
    Object.assign(j == null ? next.copper[i] : slabs(next.dielectrics[i])[j], delta)
    update({ ...board, stackup: next, thickness: stackThickness(next) })
  }
  return (
    <>
      <div className="wfStackRow">
        <label>
          {tr('铜层数量')}
          <select
            value={ids.length}
            onChange={(e) => resize({ layers: +e.target.value, thickness: total })}
          >
            {Array.from({ length: 16 }, (_, i) => (
              <option key={i} value={2 * i + 2}>
                {2 * i + 2}
                {tr(' 层')}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('目标板厚 mm')}
          <NumberBox label={tr('目标板厚 mm')} value={total} onChange={setTotal} />
        </label>
        <button className="btn" disabled={!total} onClick={() => resize({ thickness: total })}>
          {tr('按比例调整介质')}
        </button>
      </div>
      <div className="wfSectionBar" aria-label={tr('板厚截面')}>
        {stackProfile(board).map((l, i) => (
          <i
            key={i}
            style={{
              flexGrow: l.thickness || 0,
              background: l.kind === 'copper' ? copper[l.id] : l.type === 'core' ? '#a5babc' : '#dce7e9',
            }}
            title={(l.name || l.type) + ' · ' + l.thickness + ' mm'}
          />
        ))}
      </div>
      <p>{tr('按照顶层到底层排列。改变层数会重建介质，编辑单层厚度会同步更新总板厚。')}</p>
      <div className="wfStackTable">
        <table>
          <thead>
            <tr>
              {[
                tr('层位'),
                tr('名称 / 材料'),
                tr('用途 / 类型'),
                tr('厚度 mm'),
                tr('介电常数 εr'),
                tr('损耗 tanδ'),
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {s.copper.map((l, i) => {
              const d = s.dielectrics[i]
              return (
                <React.Fragment key={l.id}>
                  <tr>
                    <th>
                      <i style={{ background: copper[l.id] }} />
                      {l.id}.Cu
                    </th>
                    <td>
                      <input
                        aria-label={l.id + tr(' 名称')}
                        value={l.name}
                        onChange={(e) => patch(i, null, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        aria-label={l.id + tr(' 用途')}
                        value={l.type}
                        onChange={(e) => patch(i, null, { type: e.target.value })}
                      >
                        <option value="signal">{tr('信号')}</option>
                        <option value="power">{tr('电源 / 地')}</option>
                        <option value="mixed">{tr('混合')}</option>
                        <option value="jumper">{tr('跳线')}</option>
                      </select>
                    </td>
                    <td>
                      <NumberBox
                        label={l.id + tr(' 铜厚')}
                        value={l.thickness}
                        onChange={(v) => patch(i, null, { thickness: v })}
                      />
                    </td>
                    <td colSpan={2}>
                      <label className="wfMetal">
                        {tr('导体')}
                        <input
                          aria-label={l.id + tr(' 铜层材料')}
                          value={l.material}
                          onChange={(e) => patch(i, null, { material: e.target.value })}
                        />
                      </label>
                    </td>
                  </tr>
                  {d &&
                    slabs(d).map((ply, j) => {
                      const label = tr('介质 ') + (i + 1) + (j ? '.' + (j + 1) : '')
                      return (
                        <tr className="wfPly" key={j}>
                          <th>{label}</th>
                          <td>
                            <input
                              aria-label={label + tr(' 材料')}
                              value={ply.material}
                              onChange={(e) => patch(i, j, { material: e.target.value })}
                            />
                          </td>
                          <td>
                            <select
                              aria-label={label + tr(' 类型')}
                              value={ply.type}
                              onChange={(e) => patch(i, j, { type: e.target.value })}
                            >
                              <option value="core">{tr('芯板')}</option>
                              <option value="prepreg">{tr('半固化片')}</option>
                            </select>
                          </td>
                          {['thickness', 'epsilonR', 'lossTangent'].map((k) => (
                            <td key={k}>
                              <NumberBox
                                label={label + ' ' + k}
                                value={ply[k]}
                                onChange={(v) => patch(i, j, { [k]: v })}
                              />
                            </td>
                          ))}
                        </tr>
                      )
                    })}
                </React.Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
function NetRules({ board, update, nets }) {
  const ids = boardLayers(board),
    via = board.viaRules ?? {},
    rules = board.netConstraints ?? []
  const viaChange = (delta) => update({ ...board, viaRules: { ...via, ...delta } })
  const set = (rows) => update({ ...board, netConstraints: rows })
  const change = (i, d) => set(rules.map((r, j) => (j === i ? { ...r, ...d } : r)))
  const unused = nets.find((n) => !rules.some((r) => r.net === n))
  return (
    <>
      <h3>{tr('过孔工艺')}</h3>
      <div className="wfStackRow">
        {[
          ['minDrill', tr('最小钻径 mm')],
          ['minAnnular', tr('最小焊环 mm')],
          ['maxAspectRatio', tr('最大深径比')],
        ].map(([k, l]) => (
          <label key={k}>
            {l}
            <NumberBox optional label={l} value={via[k]} onChange={(v) => viaChange({ [k]: v })} />
          </label>
        ))}
      </div>
      <div className="wfChecks">
        {Object.entries(viaLabels).map(([k, label]) => {
          const types = via.types ?? Object.keys(viaLabels)
          return (
            <label key={k}>
              <input
                type="checkbox"
                checked={types.includes(k)}
                onChange={(e) =>
                  viaChange({ types: e.target.checked ? [...types, k] : types.filter((n) => n !== k) })
                }
              />
              {tr(label)}
            </label>
          )
        })}
      </div>
      <div className="wfStackHeading">
        <h3>{tr('网络约束')}</h3>
        <button className="btn" disabled={!unused} onClick={() => set([...rules, { net: unused }])}>
          <Plus size={14} />
          {tr('添加网络')}
        </button>
      </div>
      <p>
        {tr(
          '未填写的参数沿用网络类或板级规则。长度按该网络所有平面线段求和。网络类、差分对和等长组可在高级规则中设置。',
        )}
      </p>
      {rules.map((r, i) => (
        <div className="wfRule" key={i}>
          <div className="wfStackHeading">
            <label>
              {tr('网络')}{' '}
              <select value={r.net} onChange={(e) => change(i, { net: e.target.value })}>
                {[...new Set([r.net, ...nets])].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <button
              className="btn icon"
              aria-label={tr('删除 ') + r.net + tr(' 约束')}
              onClick={() => set(rules.filter((_, j) => j !== i))}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <div className="wfStackRow">
            {Object.entries({
              width: tr('默认线宽 mm'),
              minWidth: tr('最小线宽 mm'),
              maxWidth: tr('最大线宽 mm'),
              clearance: tr('间距 mm'),
              maxVias: tr('过孔上限'),
              minLength: tr('最短 mm'),
              maxLength: tr('最长 mm'),
              impedance: tr('目标 Ω'),
              tolerancePct: tr('容差 %'),
            }).map(([k, l]) => (
              <label key={k}>
                {l}
                <NumberBox
                  optional
                  label={r.net + ' ' + l}
                  value={r[k]}
                  onChange={(v) => change(i, { [k]: v })}
                />
              </label>
            ))}
            <label>
              {tr('参考层')}
              <select
                value={r.referenceLayer ?? ''}
                onChange={(e) => change(i, { referenceLayer: e.target.value || undefined })}
              >
                <option value="">{tr('相邻层')}</option>
                {options(ids)}
              </select>
            </label>
          </div>
          <p>{tr('允许布线层')}</p>
          <div className="wfChecks">
            {ids.map((id) => {
              const allowed = r.allowedLayers ?? ids
              return (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={allowed.includes(id)}
                    onChange={(e) =>
                      change(i, {
                        allowedLayers: e.target.checked
                          ? [...allowed, id]
                          : allowed.filter((k) => k !== id),
                      })
                    }
                  />
                  {id}
                </label>
              )
            })}
          </div>
        </div>
      ))}
    </>
  )
}
function Zones({ board: b, nets, update }) {
  const ids = boardLayers(b),
    rows = b.zones ?? []
  const set = (zones) => update({ ...b, zones })
  function add() {
    let i = 1
    while (rows.some((z) => z.id === 'Z' + i)) i++
    set([
      ...rows,
      {
        id: 'Z' + i,
        net: nets.includes('GND') ? 'GND' : (nets[0] ?? 'GND'),
        layer: ids[1],
        priority: rows.length,
        points: [
          [0, 0],
          [b.width, 0],
          [b.width, b.depth],
          [0, b.depth],
        ],
      },
    ])
  }
  return (
    <>
      <div className="wfStackHeading">
        <h3>{tr('实心铺铜')}</h3>
        <button className="btn" onClick={add}>
          <Plus size={14} />
          {tr('添加整板铜区')}
        </button>
      </div>
      <p>{tr('按板框、槽孔、异网铜箔及间距裁切。高优先级先填充，轮廓点以板框左上角为原点。')}</p>
      {rows.map((z, i) => {
        const patch = (delta) => set(rows.map((v, j) => (i === j ? { ...v, ...delta } : v)))
        return (
          <div key={i} className="wfRule">
            <div className="wfStackRow">
              <label>
                {tr('编号')}
                <input value={z.id} onChange={(e) => patch({ id: e.target.value })} />
              </label>
              <label>
                {tr('网络')}
                <select value={z.net} onChange={(e) => patch({ net: e.target.value })}>
                  {[...new Set([z.net, ...nets])].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                {tr('铜层')}
                <select value={z.layer} onChange={(e) => patch({ layer: e.target.value })}>
                  {options([...new Set([...ids, z.layer])])}
                </select>
              </label>
              {Object.entries({
                priority: tr('优先级'),
                clearance: tr('间距 mm'),
                minThickness: tr('最小宽度 mm'),
              }).map(([k, l]) => (
                <label key={k}>
                  {l}
                  <NumberBox
                    optional
                    label={z.id + ' ' + l}
                    value={z[k]}
                    onChange={(v) => patch({ [k]: v })}
                  />
                </label>
              ))}
              <button
                className="btn icon"
                aria-label={tr('删除铜区 ') + z.id}
                onClick={() => set(rows.filter((_, j) => j !== i))}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <details>
              <summary>
                {tr('轮廓点 · ')}
                {z.points.length}
              </summary>
              {z.points.map((pt, j) => (
                <div className="wfStackRow" key={j}>
                  {['X', 'Y'].map((k, a) => (
                    <label key={k}>
                      {k + ' mm'}
                      <NumberBox
                        label={z.id + ' #' + (j + 1) + ' ' + k}
                        value={pt[a]}
                        onChange={(v) =>
                          patch({
                            points: z.points.map((p, m) =>
                              j === m ? p.map((x, u) => (u === a ? v : x)) : p,
                            ),
                          })
                        }
                      />
                    </label>
                  ))}
                  <button
                    className="btn"
                    disabled={z.points.length <= 3}
                    onClick={() => patch({ points: z.points.filter((_, k) => k !== j) })}
                  >
                    {tr('删除')}
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      const points = [...z.points]
                      points.splice(
                        j + 1,
                        0,
                        pt.map((x, a) => (x + z.points[(j + 1) % z.points.length][a]) / 2),
                      )
                      patch({ points })
                    }}
                  >
                    {tr('插入中点')}
                  </button>
                </div>
              ))}
            </details>
          </div>
        )
      })}
    </>
  )
}
function Report({ project: p }) {
  const report = useMemo(() => {
    try {
      validateStack(p)
      return { issues: check(p).filter((i) => i.domain === 'DRC'), metrics: signalMetrics(p) }
    } catch (e) {
      return { error: errorText(e) }
    }
  }, [p])
  if (report.error) return <p role="alert">{report.error}</p>
  return (
    <>
      <h3>
        {tr('当前草稿 · ')}
        {report.issues.filter((i) => i.severity === 'error').length}
        {tr(' 错误 ·')} {report.issues.filter((i) => i.severity === 'warning').length}
        {tr(' 提醒')}
      </h3>
      {report.issues.map((r, i) => (
        <p key={i}>
          {r.code} · {r.message}
        </p>
      ))}
      <h3>{tr('线长与过孔')}</h3>
      <p>{tr('竖向长度按过孔所跨铜层中心距求和。阻抗仅为假设相邻参考面连续的几何估算。')}</p>
      <div className="wfStackTable">
        <table>
          <thead>
            <tr>
              {[tr('网络'), tr('平面 mm'), tr('竖向 mm'), tr('过孔'), tr('走线层'), tr('估算 Ω')].map(
                (k) => (
                  <th key={k}>{k}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {report.metrics.map((r) => {
              const values = p.traces
                .filter((t) => t.net === r.net)
                .map((t) => impedanceEstimate(p.board, t.layer, t.width).singleOhm)
                .filter(Boolean)
              return (
                <tr key={r.net}>
                  <th>{r.net}</th>
                  <td>{rounded(r.planar)}</td>
                  <td>{rounded(r.vertical)}</td>
                  <td>{r.vias}</td>
                  <td>{r.layers.join(' / ')}</td>
                  <td>
                    {values.length ? [...new Set(values.map((n) => n.toFixed(1)))].join(' / ') : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
const advanced = ['netClasses', 'netConstraints', 'viaRules', 'diffPairs', 'lengthGroups']
function StackEditor({ project, onChange, close }) {
  const [b, set] = useState(() => ({ ...project.board, stackup: stackOf(project.board) })),
    [page, show] = useState(0),
    [json, edit] = useState(''),
    [error, fail] = useState('')
  const update = (next) => {
    fail('')
    set(next)
  }
  const nets = useMemo(
    () => [...new Set([...netNames(project), ...project.traces.map((t) => t.net)])],
    [project],
  )
  function resize(settings) {
    try {
      update(configureStack(b, settings))
    } catch (e) {
      fail(errorText(e))
    }
  }
  function parse() {
    if (page !== 3) return b
    const spec = JSON.parse(json)
    if (
      !spec ||
      Array.isArray(spec) ||
      typeof spec !== 'object' ||
      Object.keys(spec).some((k) => !advanced.includes(k))
    )
      throw Error(tr('请仅填写所示的网络和过孔规则字段'))
    return configureStack(b, spec)
  }
  function tab(i) {
    try {
      const next = parse()
      if (i === 3)
        edit(
          JSON.stringify(
            Object.fromEntries(advanced.map((k) => [k, next[k] ?? (k === 'viaRules' ? {} : [])])),
            null,
            2,
          ),
        )
      update(next)
      show(i)
    } catch (e) {
      fail(errorText(e))
    }
  }
  function save() {
    try {
      const board = parse()
      if (!(board.thickness >= 0.1 && board.thickness <= 30))
        throw Error(tr('板厚应在 0.1 至 30 mm 之间'))
      const next = { ...project, board }
      validateStack(next)
      if (onChange(next, tr('修改 PCB 叠层与约束')) !== false) close()
    } catch (e) {
      fail(errorText(e))
    }
  }
  return (
    <Modal title={tr('叠层与约束')} close={close} wide>
      <div className="wfStack" onKeyDown={(e) => e.stopPropagation()}>
        <nav>
          {[tr('物理叠层'), tr('过孔与网络'), tr('铜区'), tr('高级规则'), tr('检查草稿')].map((l, i) => (
            <button key={l} aria-pressed={i === page} onClick={() => tab(i)}>
              {l}
            </button>
          ))}
        </nav>
        <div className="wfStackBody" key={page}>
          {page === 0 && <Laminate board={b} update={update} resize={resize} />}
          {page === 1 && <NetRules board={b} nets={nets} update={update} />}
          {page === 2 && <Zones board={b} nets={nets} update={update} />}
          {page === 3 && (
            <>
              <p>{tr('单位为 mm 和 Ω。要清空某组规则，将数组设为空。可以在切换页签前编辑下方内容。')}</p>
              <div className="wfStackRow">
                {[
                  [
                    'netClasses',
                    tr('网络类'),
                    { name: 'Signals', nets: nets.slice(0, 2), width: 0.25, clearance: 0.2 },
                  ],
                  [
                    'diffPairs',
                    tr('差分对'),
                    { positive: nets[0] || 'D+', negative: nets[1] || 'D-', gap: 0.25, maxSkew: 0.5 },
                  ],
                  ['lengthGroups', tr('等长组'), { name: 'Bus', nets: nets.slice(0, 2), maxSkew: 0.2 }],
                ].map(([key, label, row]) => (
                  <button
                    key={key}
                    className="btn"
                    onClick={() => {
                      try {
                        const o = JSON.parse(json)
                        o[key] = [...(o[key] ?? []), row]
                        edit(JSON.stringify(o, null, 2))
                        fail('')
                      } catch (e) {
                        fail(errorText(e))
                      }
                    }}
                  >
                    <Plus size={14} />
                    {label}
                  </button>
                ))}
              </div>
              <label>
                {tr('网络类、网络约束、过孔、差分对与等长组 JSON')}
                <textarea spellCheck={false} value={json} onChange={(e) => edit(e.target.value)} />
              </label>
            </>
          )}
          {page === 4 && <Report project={{ ...project, board: b }} />}
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="wfStackFoot">
          <strong>
            {b.stackup.copper.length}
            {tr(' 层铜 · ')}
            {b.stackup.dielectrics.flatMap(slabs).length}
            {tr(' 层介质 ·')} {Number.isFinite(b.thickness) ? rounded(b.thickness) : '—'} mm
          </strong>
          <button className="btn" onClick={close}>
            {tr('取消')}
          </button>
          <button className="btn primary" onClick={save}>
            {tr('应用叠层')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
