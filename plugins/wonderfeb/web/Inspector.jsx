import { tr, reviewText } from './i18n.mjs'
import { boardLayers, configureStack } from '../src/stackup.mjs'
import { StackButton, ViaFields } from './StackEditor.jsx'
import { Cutouts, ElectricalFields } from './EngineeringFields.jsx'
import React from 'react'
import {
  Box,
  Check,
  ChevronRight,
  Focus,
  RotateCw,
  Trash2,
  Plus,
  TriangleAlert,
  Settings2,
  X,
} from 'lucide-react'
import { move, remove, rename } from '../src/operations.mjs'
import { Field, Section, fmt, netNames } from './primitives.jsx'
import { padAt } from '../src/geometry.mjs'

function Dimensions({ w, d, z, holes }) {
  const k = Math.min(124 / w, 58 / d)
  const a = (w * k) / 2,
    b = (d * k) / 2
  return (
    <svg className="dimension" viewBox="-103 -52 206 104">
      <rect
        x={-a}
        y={-b + 8}
        width={2 * a}
        height={2 * b}
        rx={Math.min(4, a, b)}
        fill="#e0f0eb"
        stroke="#369581"
      />
      {holes
        .filter((c) => c.x >= 0 && c.y >= 0 && c.x <= w && c.y <= d)
        .map((c) => (
          <circle
            key={c.ref}
            cx={c.x * k - a}
            cy={8 + c.y * k - b}
            r={(c.w * k) / 2}
            fill="white"
            stroke="#369581"
          />
        ))}
      <path
        d={`M${-a} ${-b + 2}v-9m0 4H${a}m0 5v-9M${a + 5} ${8 - b}h9m-4 0v${2 * b}m-5 0h9`}
        fill="none"
        stroke="#869791"
      />
      <text y={-b - 7}>{w} mm</text>
      <text transform={`translate(${a + 23} 8) rotate(-90)`}>{d} mm</text>
      {a > 25 && b > 8 && (
        <text y={12} fill="#08765d">
          {z} mm
        </text>
      )}
    </svg>
  )
}
function Board({ project: p, onChange, go, onMessage }) {
  const b = p.board
  const item = (key, label) => (
    <Field
      {...{ key, label }}
      unit="mm"
      value={b[key]}
      onCommit={(v) => {
        try {
          onChange(
            {
              ...p,
              board:
                key === 'thickness' && b.stackup
                  ? configureStack(b, { thickness: v })
                  : { ...b, [key]: v },
            },
            tr('调整') + label,
          )
        } catch (e) {
          onMessage(e.message)
        }
      }}
    />
  )
  return (
    <>
      <Section title={tr('板框尺寸')}>
        <Dimensions
          w={b.width}
          d={b.depth}
          z={b.thickness}
          holes={p.components.filter((c) => c.kind === 'HOLE')}
        />
        <div className="grid2">
          {item('width', tr('宽度'))}
          {item('depth', tr('深度'))}
          {item('thickness', tr('板厚'))}
          <div className="inputWrap">
            <span>{tr('铜层')}</span>
            <StackButton project={p} onChange={onChange} compact />
          </div>
        </div>
      </Section>
      <button
        className="btn fill"
        style={{ width: 'calc(100% - 32px)', margin: '12px 16px 0' }}
        onClick={() => go('engines', 'freerouting')}
      >
        {tr('自动布线')}
      </button>
      <Section title={tr('设计规则')}>
        <div className="grid2">
          {item('minWidth', tr('最小线宽'))}
          {item('clearance', tr('最小间距'))}
          {item('edgeClearance', tr('板边间距'))}
        </div>
      </Section>
      <Section title={tr('机械结构')}>
        <button className="linked" onClick={() => go('assembly')}>
          <Box size={17} />
          <span>{tr('外壳与装配')}</span>
          <ChevronRight size={15} />
        </button>
        <p className="muted">
          {p.enclosure.enabled
            ? tr('内腔 ') + [p.enclosure.width, p.enclosure.depth, p.enclosure.height].join(' × ') + ' mm'
            : tr('当前未启用外壳')}
        </p>
      </Section>
    </>
  )
}
function Case({ project: p, onChange, issues, onSelect, go }) {
  const e = p.enclosure,
    b = p.board
  const set = (delta) => onChange({ ...p, enclosure: { ...e, ...delta } }, tr('调整外壳'))
  const field = (key, label) => (
    <Field label={label} unit="mm" value={e[key]} onCommit={(v) => set({ [key]: v })} />
  )
  const top = Math.max(0, ...p.components.map((c) => c.h)),
    free = e.height - b.thickness - e.standoff - top
  const errors = issues.filter((i) => i.domain === 'Assembly')
  return (
    <>
      <Section
        title={tr('参数化外壳')}
        action={
          <input
            type="checkbox"
            aria-label={tr('启用外壳')}
            checked={e.enabled}
            onChange={(a) => set({ enabled: a.target.checked })}
          />
        }
      >
        {e.enabled && p.mechanical?.enclosure ? (
          <>
            <div className="muted">
              {tr('外壳尺寸随板框更新。内腔 ')}
              {e.width} × {e.depth} × {e.height}
              {tr(' mm，壁厚 ')}
              {e.wall} mm。
            </div>
            <button
              className="btn fill"
              onClick={() => {
                onSelect('base')
                go('cad')
              }}
            >
              {tr('编辑关联参数')}
            </button>
          </>
        ) : e.enabled ? (
          <>
            <div className="grid2">
              {field('width', tr('内宽'))}
              {field('depth', tr('内深'))}
              {field('height', tr('内高'))}
              {field('wall', tr('壁厚'))}
              {field('standoff', tr('支撑柱高'))}
              {field('margin', tr('最小顶隙'))}
            </div>
            <button
              className="btn fill"
              onClick={() =>
                set({
                  width: b.width + 4,
                  depth: b.depth + 4,
                  height: +(e.standoff + b.thickness + top + e.margin + 1).toFixed(4),
                })
              }
            >
              <Focus size={15} />
              {tr('根据板框和元件适配')}
            </button>
            <div className="statline">
              <span>{tr('实际顶隙')}</span>
              <b className={free < e.margin ? 'red' : 'green'}>{fmt(free)} mm</b>
            </div>
          </>
        ) : (
          <p className="muted">{tr('勾选后可调整外壳尺寸并检查间隙。')}</p>
        )}
      </Section>
      <Cutouts e={e} set={set} go={go} />
      <Section title={tr('装配检查')}>
        {errors.length ? (
          errors.map((i, k) => (
            <button className="problem" key={k} onClick={() => onSelect(i.refs[0] || null)}>
              <TriangleAlert />
              {tr(i.message)}
            </button>
          ))
        ) : (
          <div className="success">
            <Check size={15} />
            {tr('未检出几何冲突')}
          </div>
        )}
        <p className="muted">
          {tr('按元件包围盒、板框、孔位和外壳内腔检查。接口开窗、螺钉和制造公差需另行确认。')}
        </p>
      </Section>
    </>
  )
}
function Component({ c, project: p, onChange, onSelect, onMessage, go }) {
  const set = (delta) =>
    onChange(
      { ...p, components: p.components.map((v) => (c === v ? { ...c, ...delta } : v)) },
      tr('修改 ') + c.ref,
    )
  const position = (x, y, r) => onChange(move(p, c.ref, x, y, r), tr('移动 ') + c.ref)
  const changePad = (i, delta) =>
    set({
      ...(c.kind === 'VIA' && delta.diameter ? { w: delta.diameter, d: delta.diameter } : {}),
      pads: c.pads.map((pad, j) => (i === j ? { ...pad, ...delta } : pad)),
    })
  const hole = c.kind === 'HOLE'
  const via = c.kind === 'VIA'
  return (
    <>
      <Section
        title={tr('元件信息')}
        action={
          <button className="tiny" title={tr('取消选择')} onClick={() => onSelect(null)}>
            <X size={15} />
          </button>
        }
      >
        <div className="grid2">
          <Field
            label={tr('位号')}
            value={c.ref}
            onCommit={(ref) => {
              try {
                if (onChange(rename(p, c.ref, ref), tr('更改位号')) !== false) onSelect(ref)
              } catch (e) {
                onMessage(e.message)
              }
            }}
          />
          <Field label={tr('数值 / 型号')} value={c.value} onCommit={(value) => set({ value })} />
          <Field label="X" unit="mm" value={c.x} onCommit={(x) => position(x, c.y, c.rotation)} />
          <Field label="Y" unit="mm" value={c.y} onCommit={(y) => position(c.x, y, c.rotation)} />
          {!hole && (
            <>
              <Field
                label={tr('旋转')}
                value={c.rotation}
                options={[0, 90, 180, 270]}
                unit="°"
                onCommit={(r) => position(c.x, c.y, r)}
              />
              <button className="btn bottom" onClick={() => position(c.x, c.y, c.rotation + 90)}>
                <RotateCw size={14} />
                90°
              </button>
            </>
          )}
        </div>
      </Section>
      {!via && (
        <Section title={hole ? tr('孔径') : tr('本体尺寸')}>
          <div className="grid2">
            {hole ? (
              <Field label={tr('直径')} value={c.w} unit="mm" onCommit={(v) => set({ w: v, d: v })} />
            ) : (
              ['w', 'd', 'h'].map((k, i) => (
                <Field
                  key={k}
                  label={[tr('宽度'), tr('深度'), tr('高度')][i]}
                  value={c[k]}
                  unit="mm"
                  onCommit={(v) => set({ [k]: v })}
                />
              ))
            )}
          </div>
        </Section>
      )}
      {!hole && (
        <>
          <Section title={tr('引脚网络 · ') + c.pads.length}>
            <datalist id="known-nets">
              {netNames(p).map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            {c.pads.map((pad, i) => (
              <div className="padline" key={i}>
                <b>{i + 1}</b>
                <Field
                  label={tr('引脚 ') + (i + 1)}
                  value={pad.net}
                  list="known-nets"
                  placeholder={tr('未分配')}
                  onCommit={(net) => changePad(i, { net })}
                />
              </div>
            ))}
            <p className="muted">{tr('同名引脚在原理图中相连。改名后请重新核对 PCB 走线。')}</p>
          </Section>
          {!via && <ElectricalFields c={c} set={set} changePad={changePad} go={go} />}
          {via && (
            <ViaFields
              key={JSON.stringify(c.via)}
              c={c}
              board={p.board}
              apply={set}
              onMessage={onMessage}
            />
          )}
          <Section title={tr('焊盘几何')} initial={via}>
            {c.pads.map((pad, i) => (
              <div key={i} className="padDetail">
                <div className="statline">
                  <b>#{i + 1}</b>
                  <span>{padAt(c, pad).map(fmt).join(' , ')}</span>
                  <button
                    hidden={via}
                    style={via ? { display: 'none' } : {}}
                    className="tiny"
                    aria-label={tr('移除焊盘')}
                    onClick={() => set({ pads: c.pads.filter((_, j) => i !== j) })}
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="grid2">
                  {['x', 'y', 'diameter', 'drill'].map((k, j) =>
                    via && j < 2 ? null : (
                      <Field
                        key={k}
                        value={pad[k] ?? 0}
                        unit="mm"
                        label={[tr('偏移 X'), tr('偏移 Y'), tr('直径'), tr('钻孔')][j]}
                        onCommit={(v) => changePad(i, { [k]: v })}
                      />
                    ),
                  )}
                </div>
              </div>
            ))}
            <button
              style={via ? { display: 'none' } : {}}
              className="btn fill"
              onClick={() => set({ pads: [...c.pads, { x: 0, y: 0, diameter: 1.4, drill: 0, net: '' }] })}
            >
              <Plus size={14} />
              {tr('新增焊盘')}
            </button>
          </Section>
        </>
      )}
    </>
  )
}
export default function Inspector(props) {
  const { project: p, selected, onSelect, onChange, mode } = props
  const c = p.components.find((c) => c.ref === selected),
    t = p.traces.find((t) => t.id === selected)
  const patch = (delta) =>
    onChange(
      { ...p, traces: p.traces.map((o) => (o === t ? { ...o, ...delta } : o)) },
      tr('调整走线 ') + t.id,
    )
  return (
    <div className="inspector pane">
      <div className="paneTitle">
        <Settings2 size={16} />
        {c ? c.ref : t ? t.id : mode === 'assembly' ? tr('机械设计') : tr('电路板属性')}
        {(c || t) && (
          <button
            className="tiny delete"
            aria-label={tr('删除所选')}
            title={tr('删除所选')}
            onClick={() => {
              onChange(remove(p, selected), tr('删除 ') + selected)
              onSelect(null)
            }}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
      <div className="paneScroll" key={selected || mode}>
        {c ? (
          <Component {...props} c={c} />
        ) : t ? (
          <Section title={tr('走线属性')}>
            <div className="grid2">
              <Field label={tr('网络')} value={t.net} onCommit={(net) => patch({ net })} span />
              <Field
                label={tr('线宽')}
                value={t.width}
                unit="mm"
                onCommit={(width) => patch({ width })}
              />
              <Field
                label={tr('铜层')}
                options={boardLayers(p.board)}
                value={t.layer}
                onCommit={(layer) => patch({ layer })}
              />
            </div>
            <div className="statline">
              <span>{tr('长度')}</span>
              <b>
                {fmt(
                  t.points
                    .slice(1)
                    .reduce((s, [x, y], i) => s + Math.hypot(x - t.points[i][0], y - t.points[i][1]), 0),
                )}{' '}
                mm
              </b>
            </div>
            <button className="btn fill" onClick={() => onSelect(null)}>
              {tr('返回属性')}
            </button>
          </Section>
        ) : mode === 'assembly' ? (
          <Case {...props} />
        ) : (
          <Board {...props} />
        )}
      </div>
      <button className="verificationLink" onClick={() => props.go('checks')}>
        <span>{tr('验证结果')}</span>
        <b>
          {props.review.loading
            ? tr('读取中')
            : props.review.error
              ? tr('未连接')
              : reviewText(props.review.result, true)}
        </b>
        <ChevronRight size={14} />
      </button>
    </div>
  )
}
