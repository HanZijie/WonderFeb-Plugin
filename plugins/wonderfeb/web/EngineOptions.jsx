import { tr } from './i18n.mjs'
import React from 'react'
import { netNames, Field } from './primitives.jsx'
import { Select } from './EngineeringFields.jsx'
import { ArrowRight } from 'lucide-react'
export function toOptions(engine, options) {
  const { json, ...result } = options
  if (json?.trim()) {
    try {
      if (engine === 'tscircuit') result.add = JSON.parse(json)
      if (engine === 'freerouting') result.netWidths = JSON.parse(json)
    } catch {
      throw Error(tr('请检查 JSON 参数格式'))
    }
  }
  return result
}
export function fromOptions(engine, options) {
  const { netWidths, add, ...rest } = options
  if (netWidths || add) rest.json = JSON.stringify(netWidths || add, null, 2)
  return rest
}
export default function EngineOptions({ engine, project: p, options: o, set, go }) {
  const field = (key, label, def, unit) => (
    <Field label={label} value={o[key] ?? def} unit={unit} onCommit={(v) => set({ ...o, [key]: v })} />
  )
  const choice = (key, label, def, choices, names) => (
    <Select
      label={label}
      value={o[key] ?? def}
      choices={choices}
      names={names}
      onChange={(v) => set({ ...o, [key]: v })}
    />
  )
  const net = netNames(p).filter((x) => x !== 'GND')
  const sim = p.simulation
  const example = JSON.stringify(
    [
      { index: 0, value: '10k', nets: ['VIN', 'DIV'], x: 18, y: 20 },
      { index: 0, value: '10k', nets: ['DIV', 'GND'], x: 32, y: 20 },
    ],
    null,
    2,
  )
  const goto = (view, text) => (
    <button className="btn" onClick={() => go(view)}>
      {text}
      <ArrowRight />
    </button>
  )
  const custom = (title, placeholder) => (
    <details open={!!o.json}>
      <summary>{title}</summary>
      <textarea
        className="field mono"
        value={o.json ?? ''}
        onChange={(e) => set({ ...o, json: e.target.value })}
        placeholder={placeholder}
      />
    </details>
  )
  if (engine === 'ngspice') {
    const mode = o.mode || 'tran'
    const offset = mode === 'tran' || mode === 'op' || mode === 'ac'
    const nets = (x) => [...new Set([x, ...net])]
    return (
      <>
        <div className="engRow modes">
          {[
            ['tran', tr('瞬态')],
            ['ac', tr('交流扫频')],
            ['dc', tr('直流扫描')],
            ['op', tr('工作点')],
          ].map(([id, name]) => (
            <button
              key={id}
              className={'btn ' + (mode === id ? 'active' : 'bare')}
              onClick={() => set({ ...o, mode: id })}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="engInputs">
          {choice('source', tr('激励网络'), sim.source, nets(sim.source))}
          {choice('probe', tr('观测节点'), sim.probe, nets(sim.probe))}
          {offset && field('voltage', mode === 'ac' ? tr('直流偏置') : tr('输入电压'), sim.voltage, 'V')}
          {field('temperature', tr('温度'), 27, '°C')}
          {mode === 'tran' && (
            <>
              {choice('wave', tr('波形'), 'step', ['step', 'sine', 'pulse'], {
                step: tr('阶跃'),
                sine: tr('正弦'),
                pulse: tr('方波'),
              })}
              {field('durationMs', tr('时长'), sim.durationMs, 'ms')}
              {o.wave && o.wave !== 'step' && field('frequency', tr('频率'), 1000, 'Hz')}
              {o.wave === 'pulse' && field('duty', tr('占空比'), 50, '%')}
            </>
          )}
          {mode === 'ac' && (
            <>
              {field('startHz', tr('起始频率'), 1, 'Hz')}
              {field('endHz', tr('截止频率'), 1e6, 'Hz')}
            </>
          )}
          {mode === 'dc' && (
            <>
              {field('startV', tr('起始电压'), 0, 'V')}
              {field('endV', tr('终止电压'), o.voltage ?? sim.voltage, 'V')}
            </>
          )}
        </div>
        <details>
          <summary>
            {tr('同时观测其它节点 · ')}
            {(o.probes || []).length}
          </summary>
          <div className="engRow">
            {net
              .filter((n) => n !== (o.probe ?? sim.probe))
              .map((n) => {
                const selected = o.probes || [],
                  on = selected.includes(n)
                return (
                  <label key={n}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && selected.length >= 5}
                      onChange={() =>
                        set({ ...o, probes: on ? selected.filter((v) => v !== n) : [...selected, n] })
                      }
                    />
                    {n}
                  </label>
                )
              })}
          </div>
        </details>
        <p className="muted">
          {tr(
            '参考地 GND。用右侧元件属性设置二极管、晶体管和独立直流源模型。交流幅值为 1 V，瞬态从零储能开始。',
          )}
        </p>
      </>
    )
  }
  if (engine === 'freerouting')
    return (
      <>
        <div className="engInputs">
          {field('width', tr('线宽'), Math.max(0.25, p.board.minWidth), 'mm')}
          {field('viaDiameter', tr('过孔直径'), 0.8, 'mm')}
          {field('viaDrill', tr('钻孔直径'), 0.4, 'mm')}
          {field('passes', tr('最多迭代'), 10, tr('次'))}
        </div>
        <label className="engRow reroute">
          <input
            type="checkbox"
            checked={!!o.reroute}
            onChange={(e) => set({ ...o, reroute: e.target.checked })}
          />
          {tr('全部重布，替换现有走线和过孔')}
        </label>
        {custom(tr('按网络设置线宽 · mm'), '{"GND": 0.5, "5V": 0.45}')}
        <p className="muted">
          {tr('默认保留已有布线。最小线宽 ')}
          {p.board.minWidth}
          {tr(' mm，铜间距 ')}
          {p.board.clearance}
          {tr(' mm，板边间距')} {p.board.edgeClearance} mm。
        </p>
      </>
    )
  if (engine === 'tscircuit')
    return (
      <>
        <div className="engRow">
          {goto('schematic', tr('编辑原理图'))}
          <button className="btn" onClick={() => set({ json: example })}>
            {tr('填入分压电路示例')}
          </button>
        </div>
        {custom(tr('增量设计 · JSON 元件数组'), example)}
        <p className="muted">
          {tr(
            '留空时编译当前电路。增量可指定库索引 index、参数 value、按引脚顺序排列的网络 nets 和 PCB 坐标 x、y。索引 0、1、2 对应电阻、电容、电感。请先预览位置与连接。',
          )}
        </p>
      </>
    )
  if (engine === 'solidcraft')
    return (
      <div className="engRow">
        {field('clearance', tr('最小间隙'), 0, 'mm')}
        {field('chord', tr('网格弦高'), 0.04, 'mm')}
        {goto('cad', tr('编辑参数化零件'))}
      </div>
    )
  if (['cadquery', 'stepup', 'freecad'].includes(engine)) {
    const e = p.enclosure
    return (
      <>
        <div className="engRow">
          {field('clearance', tr('器件与侧壁最小间隙'), 0, 'mm')}
          {goto('assembly', tr('编辑外壳和开孔'))}
        </div>
        <p className="muted">
          {e.enabled
            ? tr('内腔 ') +
              [e.width, e.depth, e.height].join(' × ') +
              tr(' mm　·　壁厚 ') +
              e.wall +
              ' mm　·　' +
              (e.cutouts?.length || 0) +
              tr(' 个开孔')
            : tr('外壳未启用')}
          {tr('。本体以设定尺寸的简化实体计算。')}
        </p>
      </>
    )
  }
  const typed = p.components
    .flatMap((c) => c.pads)
    .filter((a) => a.pinType && a.pinType !== 'passive').length
  return (
    <div className="engRow">
      {engine === 'kicad-erc' ? (
        <>
          <span>
            {tr('已设置 ')}
            {typed}
            {tr(' 个非无源引脚，其余按无源处理。')}
          </span>
          {goto('schematic', tr('设置电气类型'))}
        </>
      ) : (
        <>
          <span>
            {p.board.stackup?.copper.length ?? 2}
            {tr(' 层板　·　线宽 ≥ ')}
            {p.board.minWidth}
            {tr(' mm　·　间距 ≥')} {p.board.clearance} mm
          </span>
          {goto('pcb', tr('查看布线'))}
        </>
      )}
    </div>
  )
}
