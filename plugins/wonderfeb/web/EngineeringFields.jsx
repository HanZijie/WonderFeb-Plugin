import { tr } from './i18n.mjs'
import React from 'react'
import { Plus, X, Box, ArrowRight } from 'lucide-react'
import { Field, Section } from './primitives.jsx'
import { sides, pinTypes, modelTypes } from '../src/engines/catalog.mjs'
import { modelOf, modelDefaults, modelPins } from '../src/engines/models.mjs'
const faceNames = {
  left: '左侧',
  right: '右侧',
  front: '前侧 · 板下边',
  back: '后侧 · 板上边',
  lid: '上盖',
}
const types = { auto: '自动', off: '忽略', closed: '闭合开关', open: '断开开关' }
const pins = {
  passive: '无源',
  input: '输入',
  output: '输出',
  bidirectional: '双向',
  tri_state: '三态',
  open_collector: '集电极开路',
  open_emitter: '发射极开路',
  power_in: '电源输入',
  power_out: '电源输出',
  unspecified: '未定义',
  free: '自由',
}
export function Select({ label, value, choices, names = {}, onChange }) {
  return (
    <label className="inputWrap">
      <span>{label}</span>
      <div className="fieldBox">
        <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
          {choices.map((k) => (
            <option key={k} value={k}>
              {tr(names[k]) ?? k}
            </option>
          ))}
        </select>
      </div>
    </label>
  )
}

export function Cutouts({ e, set, go }) {
  const cuts = (e.cutouts ?? []).filter((x) => !x.linkId)
  const change = (i, values) => set({ cutouts: cuts.map((v, k) => (k === i ? { ...v, ...values } : v)) })
  if (!e.enabled) return null
  return (
    <Section
      title={tr('外壳开孔 · ') + cuts.length}
      action={
        <button
          className="tiny"
          title={tr('新建开孔')}
          onClick={() =>
            set({
              cutouts: [
                ...cuts,
                { side: 'front', width: 10, height: 5, z: +(e.height / 2).toFixed(2), offset: 0 },
              ],
            })
          }
        >
          <Plus size={16} />
        </button>
      }
    >
      {cuts.map((c, i) => (
        <div key={i} className="padDetail">
          <div className="statline">
            <span>
              {tr('开孔 ')}
              {i + 1}
            </span>
            <button
              className="tiny"
              title={tr('移除开孔')}
              onClick={() => set({ cutouts: cuts.filter((_, k) => i !== k) })}
            >
              <X size={14} />
            </button>
          </div>
          <Select
            label={tr('开孔面')}
            choices={sides}
            names={faceNames}
            value={c.side}
            onChange={(side) =>
              change(i, { side, z: side === 'lid' ? 0 : c.side === 'lid' ? e.height / 2 : c.z })
            }
          />
          <div className="grid2" style={{ marginTop: 10 }}>
            {['offset', 'z', 'width', 'height'].map((key, j) => (
              <Field
                key={key}
                value={c[key]}
                label={
                  [
                    tr('中心偏移'),
                    c.side === 'lid' ? tr('Y 偏移') : tr('中心离底'),
                    tr('孔宽'),
                    c.side === 'lid' ? tr('孔深') : tr('孔高'),
                  ][j]
                }
                unit="mm"
                onCommit={(v) => change(i, { [key]: v })}
              />
            ))}
          </div>
        </div>
      ))}
      {cuts.length > 0 && (
        <p className="muted">
          {tr(
            '偏移从面中心量起，向右或向板下为正。侧壁高度从内底量起。开孔仅在实体引擎中计算，快速预览与原有 STL 不含开孔。',
          )}
        </p>
      )}
      <button className="btn fill" onClick={() => go('engines', 'cadquery')}>
        <Box />
        {tr('查看实体与干涉')}
      </button>
    </Section>
  )
}
export function ElectricalFields({ c, set, changePad, go }) {
  const kind = modelOf(c)
  const params = { ...modelDefaults[kind], ...c.spice?.params }
  return (
    <>
      <Section title={tr('KiCad 引脚类型')} initial={false}>
        <div className="grid2">
          {c.pads.map((pad, i) => (
            <Select
              key={i}
              label={tr('引脚 ') + (i + 1) + tr(' 类型')}
              value={pad.pinType || 'passive'}
              choices={pinTypes}
              names={pins}
              onChange={(pinType) => changePad(i, { pinType })}
            />
          ))}
        </div>
        <button className="btn fill" onClick={() => go('engines', 'kicad-erc')}>
          {tr('检查驱动冲突')}
          <ArrowRight />
        </button>
      </Section>
      <Section title={tr('ngspice 模型')} initial={false}>
        <Select
          label={tr('元件模型')}
          choices={modelTypes}
          names={{
            ...types,
            auto:
              tr('自动 · ') +
              (tr(types[modelOf({ ...c, spice: null })]) || modelOf({ ...c, spice: null })),
          }}
          value={c.spice?.type || 'auto'}
          onChange={(type) => set({ spice: { type, params: {} } })}
        />
        {modelPins[kind] && <p className="muted">{modelPins[kind]}</p>}
        {Object.keys(params).length > 0 && (
          <>
            <p className="muted">{tr('参数采用 SI 基本单位。默认值为通用近似，需按器件模型核实。')}</p>
            <div className="grid2" style={{ marginTop: 10 }}>
              {Object.entries(params).map(([k, v]) => (
                <Field
                  key={k}
                  label={k}
                  value={v}
                  onCommit={(n) => set({ spice: { type: kind, params: { ...params, [k]: n } } })}
                />
              ))}
            </div>
          </>
        )}
        <button className="btn fill" onClick={() => go('engines', 'ngspice')}>
          {tr('配置分析')}
          <ArrowRight />
        </button>
      </Section>
    </>
  )
}
