import { tr } from './i18n.mjs'
import { CanvasToolbar, ToolAction, ToolGroup, Divider } from './CanvasBars.jsx'
import { scopeQuery } from '../src/scope.mjs'
import React, { useEffect, useMemo, useState } from 'react'
import {
  Axis3D,
  Box,
  Boxes,
  ChevronDown,
  ChevronRight,
  Check,
  CodeXml,
  Cuboid,
  Eye,
  EyeOff,
  FileClock,
  Focus,
  History,
  Layers,
  LoaderCircle,
  LockKeyhole,
  LockKeyholeOpen,
  MousePointer2,
  PanelsTopLeft,
  Pencil,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Scissors,
  SquareDashed,
  Settings2,
  Square,
  Trash2,
  TriangleAlert,
  Undo2,
  Waypoints,
  X,
} from 'lucide-react'
import { nodeState, partPresets, resolveParameters, featureKinds } from '../src/parts.mjs'
import { LocalForm, Field, Modal, Section, fmt, stamp } from './primitives.jsx'
import { api } from './Workspace.jsx'
import SolidPreview from './SolidPreview.jsx'
import { outlinePoints } from '../src/outline.mjs'
import { useVisibility } from './visibility.mjs'
import './cad.css'

const groups = { enclosure: '外壳总成', internal: '内部结构', mount: '安装结构', custom: '自定义零件' }
const built = { board: 'PCB 板框', base: '底壳', lid: '上盖' }
const names = {
  extrude: '拉伸',
  cut: '切除',
  hole: '钻孔',
  fillet: '圆角',
  chamfer: '倒角',
  shell: '抽壳',
  array: '阵列',
  mirror: '镜像',
  boolean: '布尔运算',
  revolve: '旋转',
  loft: '放样',
  sweep: '扫掠',
  draft: '拔模',
  thread: '螺纹',
  solidcraft: '内核命令',
}
const sides = { left: '左壁', front: '前壁', back: '后壁', right: '右壁', lid: '上盖' }
const tags = {
  x: 'X',
  y: 'Y',
  z: 'Z',
  rotation: '旋转',
  width: '宽度',
  depth: '深度',
  height: '高度',
  radius: '圆角半径',
  diameter: '直径',
  angle: '角度',
  distance: '距离',
  thickness: '厚度',
  pitch: '螺距',
  count: '数量',
  dx: 'X 偏移',
  dy: 'Y 偏移',
  dz: 'Z 偏移',
  offset: '偏移',
  min: '下限',
  max: '上限',
  value: '位置',
  gap: '板侧间隙',
  wall: '壁厚',
  standoff: '支撑高度',
  topGap: '顶部间隙',
  notchWidth: '缺口宽',
  notchDepth: '缺口深',
}
function inputValue(v) {
  return v.trim() !== '' && Number.isFinite(+v) ? +v : v
}
function Pick({ label, value, choices, change }) {
  return (
    <label className="inputWrap">
      <span>{label}</span>
      <span className="fieldBox">
        <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
          {Object.entries(choices).map(([k, t]) => (
            <option key={k} value={k}>
              {k === t ? t : tr(t)}
            </option>
          ))}
        </select>
      </span>
    </label>
  )
}
const asMenu = (keys) => Object.fromEntries(keys.map((k) => [k, k]))
const command = (id, values) => ({ op: 'update_part', id, values })
function Coords({ src, keys, update, evaluated }) {
  return (
    <div className="grid2">
      {keys.map((k) => (
        <div key={k}>
          <Field
            label={tr(tags[k]) || k}
            value={String(src[k] ?? 0)}
            unit={['rotation', 'angle'].includes(k) ? '°' : k === 'count' ? '' : 'mm'}
            onCommit={(v) => update({ [k]: inputValue(v) })}
          />
          {evaluated && typeof src[k] === 'string' && (
            <small className="green">= {fmt(evaluated[k])}</small>
          )}
        </div>
      ))}
    </div>
  )
}
function Profile({ cad }) {
  const b = cad.model.board
  const outline = { radius: 0, notchWidth: 0, notchDepth: 0, slots: [], ...b.outline }
  const [fit, setFit] = useState(true)
  const apply = (delta) =>
    cad.stage({ op: 'set_outline', fitMounts: fit, outline: { ...outline, ...delta } })
  return (
    <>
      <Section title={tr('板框尺寸')}>
        <svg className="cadContour" viewBox={[-3, -3, b.width + 6, b.depth + 6].join(' ')}>
          <polygon
            points={outlinePoints(b)
              .map((a) => a.join(','))
              .join(' ')}
          />
          {cad.model.components
            .filter((c) => c.kind === 'HOLE')
            .map((c) => (
              <circle key={c.ref} cx={c.x} cy={c.y} r={c.w / 2} />
            ))}
          {outline.slots.map((s, i) => (
            <rect
              key={i}
              x={s.x - s.width / 2}
              y={s.y - s.depth / 2}
              width={s.width}
              height={s.depth}
              rx={Math.min(s.width, s.depth) / 2}
            />
          ))}
        </svg>
        <Coords
          src={b}
          keys={['width', 'depth', 'thickness']}
          update={(values) => cad.stage({ op: 'settings', section: 'board', values })}
        />
      </Section>
      <Section title={tr('圆角与右上避让')}>
        <label className="studioLine">
          <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
          {tr('同步调整越界的安装孔和支柱')}
        </label>
        <OutlineForm key={JSON.stringify(outline)} value={outline} apply={apply} />
      </Section>
      <Section
        title={tr('板内通槽 · ') + outline.slots.length}
        action={
          <button
            className="tiny"
            title={tr('新增通槽')}
            onClick={() =>
              apply({ slots: [...outline.slots, { x: b.width / 2, y: b.depth / 2, width: 4, depth: 8 }] })
            }
          >
            <Plus size={15} />
          </button>
        }
      >
        {outline.slots.map((s, i) => (
          <div key={i} className="cadBlock">
            <div className="studioLine">
              {tr('通槽 ')}
              {i + 1}
              <div className="spacer" />
              <button
                className="tiny"
                title={tr('移除通槽')}
                onClick={() => apply({ slots: outline.slots.filter((_, j) => j !== i) })}
              >
                <X size={14} />
              </button>
            </div>
            <Coords
              src={s}
              keys={['x', 'y', 'width', 'depth']}
              update={(v) =>
                apply({ slots: outline.slots.map((o, j) => (i === j ? { ...o, ...v } : o)) })
              }
            />
          </div>
        ))}
      </Section>
    </>
  )
}
function OutlineForm({ value, apply }) {
  const [v, set] = useState(value)
  return (
    <>
      <div className="grid2">
        {['radius', 'notchWidth', 'notchDepth'].map((k) => (
          <label key={k} className="inputWrap">
            <span>{tr(tags[k])}</span>
            <span className="fieldBox">
              <input
                type="number"
                min="0"
                step="any"
                aria-label={tr(tags[k])}
                value={v[k]}
                onChange={(e) => set({ ...v, [k]: e.target.value })}
              />
              <small>mm</small>
            </span>
          </label>
        ))}
      </div>
      <button
        className="btn fill"
        onClick={() => apply({ radius: +v.radius, notchWidth: +v.notchWidth, notchDepth: +v.notchDepth })}
      >
        {tr('更新板框')}
      </button>
    </>
  )
}
function LinkedCase({ cad }) {
  const p = cad.model,
    e = p.enclosure
  const link = p.mechanical?.enclosure
  const spec = link || {
    gap: Math.max(0, (e.width - p.board.width) / 2),
    wall: e.wall,
    standoff: e.standoff,
    topGap: e.margin,
  }
  const apply = (delta) => cad.stage({ op: 'update_enclosure', ...spec, ...delta, followBoard: true })
  return (
    <Section title={tr('外壳与板框')}>
      <p className="muted">
        {link ? tr('内腔随板框与最高元件更新。') : tr('启用联动后，内宽和内深随板框变化。')}
      </p>
      <Coords src={spec} keys={['gap', 'wall', 'standoff', 'topGap']} update={apply} />
      {!link && (
        <button className="btn fill" onClick={() => apply({})}>
          {tr('按板框关联外壳')}
        </button>
      )}
      <button
        className="btn fill"
        onClick={() => cad.stage({ op: 'create_mounting_structure', standoff: spec.standoff })}
      >
        {tr('按安装孔生成支柱')}
      </button>
      <button className="btn fill" onClick={() => cad.modal('cutout')}>
        {tr('关联元件开孔')}
      </button>
      {p.mechanical?.openings?.map((o) => (
        <div key={o.id} className="studioLine cadBlock">
          <span>
            {o.ref} · {tr(sides[o.side])}
          </span>
          <div className="spacer" />
          <button
            className="tiny"
            title={tr('解除开孔')}
            onClick={() => cad.stage({ op: 'create_connector_cutout', id: o.id, remove: true })}
          >
            <X size={15} />
          </button>
        </div>
      ))}
    </Section>
  )
}
function PartDetails({ cad, part, raw }) {
  const { stage, modal } = cad,
    id = part.id
  const edit = (values) => stage(command(id, values))
  const { sketch } = raw
  const sketchFields =
    sketch.kind === 'rect' ? ['width', 'depth', 'radius'] : sketch.kind === 'circle' ? ['diameter'] : []
  return (
    <>
      <Section title={tr('位置与约束')}>
        {part.anchor ? (
          <>
            <p className="muted">
              {part.anchor.kind} · {part.anchor.ref}
            </p>
            <Coords
              src={raw.anchor}
              keys={['dx', 'dy', 'dz']}
              update={(v) => edit({ anchor: { ...raw.anchor, ...v } })}
            />
            {['slider', 'hinge'].includes(part.anchor.kind) && (
              <>
                <p className="muted">
                  {tr('当前位置 ')}
                  {part.anchor.value} {part.anchor.kind === 'hinge' ? '°' : 'mm'}
                </p>
                <input
                  style={{ width: '100%' }}
                  aria-label={tr('运动位置')}
                  type="range"
                  min={part.anchor.min}
                  max={part.anchor.max}
                  step={0.1}
                  value={part.anchor.value}
                  onChange={(e) => stage({ op: 'set_motion', id, value: +e.target.value })}
                />
                <Coords
                  src={raw.anchor}
                  keys={['min', 'max']}
                  update={(v) => edit({ anchor: { ...raw.anchor, ...v } })}
                />
                <button
                  className="btn fill"
                  disabled={cad.waiting || part.locked}
                  onClick={() => cad.run(true, { id, samples: 9 })}
                >
                  {tr('行程干涉分析 · 9 点')}
                </button>
                {cad.ready?.motion?.id === id && (
                  <div className="cadMotion">
                    <p className="muted">
                      {tr('离散姿态检查。点击采样点切换位置，未覆盖点间扫掠空间。')}
                    </p>
                    {cad.ready.motion.rows.map((row, i) => (
                      <button
                        key={i}
                        className={row.violations ? 'red' : 'green'}
                        title={row.contacts.join('、')}
                        onClick={() => stage({ op: 'set_motion', id, value: row.value })}
                      >
                        {fmt(row.value)} {part.anchor.kind === 'hinge' ? '°' : 'mm'}　
                        {row.violations ? row.violations + tr(' 项冲突') : tr('未检出冲突')}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            <button
              className="btn fill"
              onClick={() =>
                edit({ anchor: null, x: part.x, y: part.y, z: part.z, rotation: part.rotation })
              }
            >
              {tr('解除约束并保留位置')}
            </button>
          </>
        ) : (
          <Coords src={raw} keys={['x', 'y', 'z', 'rotation']} evaluated={part} update={edit} />
        )}
        <button className="btn fill" onClick={() => modal('anchor')}>
          <Waypoints />
          {tr('设置装配约束')}
        </button>
      </Section>
      <Section
        title={tr('草图 · ') + { rect: tr('矩形'), polygon: tr('多边形'), circle: tr('圆') }[sketch.kind]}
      >
        <Sketch shape={part.sketch} />
        <Coords
          src={sketch}
          keys={sketchFields}
          evaluated={part.sketch}
          update={(v) => stage({ op: 'edit_sketch', id, sketch: { ...sketch, ...v } })}
        />
        <button className="btn fill" onClick={() => modal('sketch')}>
          {tr('编辑草图与约束')}
        </button>
      </Section>
      <Section
        title={tr('特征历史 · ') + raw.features.length}
        action={
          <button className="tiny" title={tr('新增特征')} onClick={() => modal('feature')}>
            <Plus size={16} />
          </button>
        }
      >
        {raw.features.map((f, i) => {
          const fields = Object.keys(f).filter(
            (k) =>
              !['id', 'kind', 'axis', 'mode', 'target', 'suppressed'].includes(k) &&
              ['string', 'number'].includes(typeof f[k]),
          )
          const op = { op: 'modify_feature', id, featureId: f.id }
          return (
            <details key={f.id} className="cadFeature" open={i === 0 || undefined}>
              <summary>
                {i + 1}　{tr(names[f.kind])} <small>{f.suppressed ? tr('已抑制') : f.id}</small>
              </summary>
              <Coords
                src={f}
                keys={fields}
                evaluated={part.features.find((x) => x.id === f.id)}
                update={(values) => stage({ ...op, values })}
              />
              <div className="studioLine">
                <button
                  className="btn bare"
                  onClick={() => modal({ type: 'edit', value: { ...op, values: f } })}
                >
                  {tr('编辑')}
                </button>
                {i > 0 && (
                  <button
                    className="btn bare"
                    onClick={() => stage({ ...op, values: { suppressed: !f.suppressed } })}
                  >
                    {f.suppressed ? tr('启用') : tr('抑制')}
                  </button>
                )}
                {i < raw.features.length - 1 && (
                  <button className="btn bare" onClick={() => stage({ ...op, op: 'rollback_feature' })}>
                    {tr('回滚至此')}
                  </button>
                )}
                {i > 0 && (
                  <button
                    title={tr('删除特征')}
                    className="tiny"
                    onClick={() => stage({ ...op, action: 'remove' })}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </details>
          )
        })}
        <button className="btn fill" onClick={() => modal('feature')}>
          <Plus />
          {tr('添加特征')}
        </button>
      </Section>
      <Section title={tr('零件版本')}>
        <button className="btn fill" onClick={() => modal('history')}>
          <History />
          {tr('从历史恢复此零件')}
        </button>
        <button className="btn fill" onClick={() => stage({ op: 'remove_part', id })}>
          {tr('移除零件')}
        </button>
      </Section>
    </>
  )
}
function Sketch({ shape }) {
  const points = shape.kind === 'polygon' ? shape.points : null
  const xs = points?.map((p) => p[0]) || [],
    ys = points?.map((p) => p[1]) || []
  const w = shape.width || shape.diameter || Math.max(...xs) - Math.min(...xs),
    d = shape.depth || shape.diameter || Math.max(...ys) - Math.min(...ys)
  const x = points ? Math.min(...xs) : -w / 2,
    y = points ? Math.min(...ys) : -d / 2,
    m = Math.max(w, d) * 0.12
  return (
    <svg className="cadContour" viewBox={[x - m, y - m, w + 2 * m, d + 2 * m].join(' ')}>
      {points ? (
        <polygon points={points.map((a) => a.join(',')).join(' ')} />
      ) : shape.kind === 'circle' ? (
        <ellipse cx="0" cy="0" rx={w / 2} ry={d / 2} />
      ) : (
        <rect className="sketchRect" x={x} y={y} width={w} height={d} rx={shape.radius || 0} />
      )}
    </svg>
  )
}
export function CadInspector({ cad }) {
  const { model: p, stage, selected: id } = cad
  const c = p.components.find((o) => o.ref === id)
  const part = cad.objects.find((x) => x.id === id),
    raw = p.mechanical?.parts?.find((x) => x.id === id)
  const flags = nodeState(p, id)
  const overrides = useVisibility(cad.visibility)
  const hidden = overrides.get(id) ?? flags.hidden
  const change = (v) => stage(command(id, v))
  return (
    <div className="pane inspector cadInspector">
      <div className="paneTitle">
        <Box size={16} />
        {part?.name || tr(built[id]) || c?.ref || tr('零件属性')}
        <div className="spacer" />
        <span className="mono">{id}</span>
      </div>
      <div className="paneScroll" key={id}>
        <Section title={tr('零件属性')}>
          {part && (
            <Field label={tr('零件名称')} value={part.name} onCommit={(name) => change({ name })} />
          )}
          <Field
            label={tr('材料')}
            value={flags.material}
            onCommit={(material) => change({ material })}
          />
          <div className="studioLine">
            <label>
              <input
                type="checkbox"
                checked={flags.locked}
                onChange={() => change({ locked: !flags.locked })}
              />
              {tr('锁定')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={!hidden}
                onChange={() => cad.visibility.hide(id, !hidden, flags.hidden)}
              />
              {c?.kind === 'HOLE' ? tr('显示孔位标记') : tr('显示')}
            </label>
          </div>
        </Section>
        {id === 'board' && <Profile cad={cad} />}
        {built[id] && <LinkedCase cad={cad} />}
        {c && (
          <Section title={c.kind === 'HOLE' ? tr('安装孔与支柱') : tr('元件位置')}>
            <Coords
              src={c}
              keys={['x', 'y', 'rotation']}
              update={(values) => stage({ op: 'component', ref: id, values })}
            />
            {c.kind === 'HOLE' ? (
              <button
                className="btn fill"
                onClick={() => stage({ op: 'create_mounting_structure', ref: id, x: c.x, y: c.y })}
              >
                {tr('对齐支柱')}
              </button>
            ) : (
              <button className="btn fill" onClick={() => cad.modal('cutout')}>
                {tr('按元件尺寸开孔')}
              </button>
            )}
          </Section>
        )}
        {part && <PartDetails cad={cad} part={part} raw={raw} />}
        <Section title={tr('实体测量')}>
          {cad.ready?.bodies
            ?.filter((o) => o.name === id)
            .map((o) => (
              <p className="muted" key={o.name}>
                {tr('体积 ')}
                {fmt(o.volume)} mm³
              </p>
            ))}
          {!cad.ready && <p className="muted">{tr('重建后显示实体结果。')}</p>}
        </Section>
      </div>
    </div>
  )
}
function JsonBox({ initial, submit, label = tr('预览命令'), hint }) {
  const [text, set] = useState(() => JSON.stringify(initial, null, 2)),
    [err, error] = useState('')
  return (
    <LocalForm
      onSubmit={(e) => {
        e.preventDefault()
        try {
          const input = JSON.parse(text)
          if (!submit(input)) error(tr('请检查尺寸、表达式、引用及命令字段。'))
        } catch (e) {
          error(e.message)
        }
      }}
    >
      {hint && <p className="muted">{hint}</p>}
      <textarea
        aria-label={tr('结构化命令')}
        className="cadJson"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          set(e.target.value)
          error('')
        }}
      />
      {err && <p className="notice">{err}</p>}
      <div className="dialogFoot">
        <button type="submit" className="btn primary">
          {label}
        </button>
      </div>
    </LocalForm>
  )
}
const examples = {
  rect: { kind: 'rect', width: 12, depth: 8, radius: 0 },
  circle: { kind: 'circle', diameter: 8 },
  polygon: {
    kind: 'polygon',
    points: [
      [-5, -3],
      [5, -3],
      [5, 3],
      [-5, 3],
    ],
    constraints: [
      { kind: 'horizontal', a: 0, b: 1 },
      { kind: 'vertical', a: 1, b: 2 },
    ],
  },
}
const defaults = {
  extrude: { height: 5 },
  revolve: { angle: 360, axis: 'z' },
  sweep: {
    path: [
      [0, 0, 0],
      [0, 0, 12],
      [6, 0, 18],
    ],
  },
  loft: { height: 6, sketch: { kind: 'circle', diameter: 5 } },
  hole: { diameter: 2, x: 0, y: 0 },
  cut: { sketch: { kind: 'rect', width: 4, depth: 3 }, height: 1, x: 0, y: 0 },
  fillet: { radius: 0.5 },
  chamfer: { distance: 0.5 },
  shell: { thickness: 1 },
  array: { count: 2, dx: 12, dy: 0, dz: 0 },
  mirror: { axis: 'x' },
  boolean: { mode: 'subtract', target: 'P2' },
  draft: { angle: 3 },
  thread: { diameter: 8, pitch: 1.25, height: 4 },
  solidcraft: {
    commands: [
      {
        command: 'solid.box',
        params: { length: 10, width: 6, height: 4, center: [0, 0, 2], operation: 'new' },
      },
    ],
  },
}
function CadForms({ cad, submit, kind, review }) {
  const { model: p, selected: id } = cad
  const part = p.mechanical?.parts?.find((a) => a.id === id)
  const [feature, setFeature] = useState('hole'),
    [shape, setShape] = useState('original')
  const [key, setKey] = useState(''),
    [val, setVal] = useState(''),
    [anchor, setAnchor] = useState('fixed')
  const [ref, choose] = useState(
    p.components.find((c) => c.ref === id && c.kind !== 'HOLE')?.ref ||
      p.components.find((c) => c.kind === 'USB')?.ref ||
      p.components.find((c) => !['VIA', 'HOLE'].includes(c.kind))?.ref ||
      'board',
  )
  const [face, setFace] = useState('auto'),
    [gap, setGap] = useState('0.5')
  const [versions, list] = useState([]),
    [notice, say] = useState('')
  useEffect(() => {
    if (kind === 'history')
      api('/' + p.id + '/history')
        .then(list)
        .catch((e) => say(e.message))
  }, [kind])
  const menu = asMenu(p.components.filter((c) => !['VIA', 'HOLE'].includes(c.kind)).map((c) => c.ref))
  switch (kind) {
    case 'add':
      return (
        <>
          <div className="cadTemplates">
            {partPresets.map((t) => (
              <button
                key={t.id}
                className="cadTemplate"
                onClick={() => submit({ op: 'create_part', preset: t.id })}
              >
                <Sketch shape={t.sketch} />
                <b>{tr(t.name)}</b>
                <span>
                  {t.material} · {t.features.length}
                  {tr(' 项特征')}
                </span>
              </button>
            ))}
          </div>
          <p className="muted">{tr('新零件初始位置在板中心。可通过尺寸、装配约束与参数表达式定位。')}</p>
        </>
      )
    case 'cutout':
      return (
        <div className="cadForm">
          <Pick label={tr('基准元件')} value={ref} choices={menu} change={choose} />
          <Pick
            label={tr('开孔面')}
            value={face}
            choices={{ auto: tr('自动 · 最近侧壁或显示窗'), ...sides }}
            change={setFace}
          />
          <label className="inputWrap">
            <span>{tr('单侧余量 mm')}</span>
            <input className="field" value={gap} onChange={(e) => setGap(e.target.value)} />
          </label>
          <p className="muted">
            {tr(
              '开孔位置会随所选元件的坐标、旋转和外形变化。显示窗默认取本体尺寸，可在命令中指定有效宽高。',
            )}
          </p>
          <button
            disabled={!menu[ref] || !gap}
            className="btn primary"
            onClick={() =>
              submit({
                op: 'create_connector_cutout',
                ref,
                ...(face === 'auto' ? {} : { side: face }),
                clearance: inputValue(gap),
              })
            }
          >
            {tr('关联开孔')}
          </button>
        </div>
      )
    case 'params':
      return (
        <div className="cadForm">
          <div className="cadParams">
            {Object.entries(p.mechanical?.parameters || {}).map(([name, value]) => (
              <button
                className="studioLine"
                key={name}
                onClick={() => {
                  setKey(name)
                  setVal(String(value))
                }}
              >
                <b>{name}</b>
                {value}
                <div className="spacer" />= {resolveParameters(p)[name]}
              </button>
            ))}
          </div>
          <label className="inputWrap">
            <span>{tr('名称')}</span>
            <input
              value={key}
              className="field"
              onChange={(e) => setKey(e.target.value)}
              placeholder="gap"
            />
          </label>
          <label className="inputWrap">
            <span>{tr('数值或表达式')}</span>
            <input
              value={val}
              className="field"
              onChange={(e) => setVal(e.target.value)}
              placeholder="board.width / 20"
            />
          </label>
          <p className="muted">
            {tr(
              '可引用 board.width、enclosure.wall、components.J1.x、parts.P1.height 和其他参数。支持四则运算与圆括号。',
            )}
          </p>
          <div className="dialogFoot">
            {Object.hasOwn(p.mechanical?.parameters || {}, key) && (
              <button
                className="btn"
                onClick={() => submit({ op: 'set_parameter', name: key, value: null })}
              >
                {tr('删除参数')}
              </button>
            )}
            <button
              className="btn primary"
              disabled={!key.trim() || !val.trim()}
              onClick={() => submit({ op: 'set_parameter', name: key, value: inputValue(val) })}
            >
              {tr('保存参数')}
            </button>
          </div>
        </div>
      )
    case 'anchor':
      return (
        <>
          <Pick
            label={tr('约束方式')}
            value={anchor}
            change={setAnchor}
            choices={{
              fixed: tr('固定偏移'),
              coincident: tr('重合'),
              concentric: tr('同心'),
              hinge: tr('绕 Z 轴转动'),
              slider: tr('滑动'),
            }}
          />
          <JsonBox
            key={anchor}
            initial={{
              op: 'bind_part',
              id,
              kind: anchor,
              ref: 'board',
              dx: 0,
              dy: 0,
              dz: 0,
              ...(anchor === 'hinge' || anchor === 'slider'
                ? {
                    axis: anchor === 'hinge' ? 'z' : 'x',
                    min: 0,
                    max: anchor === 'hinge' ? 90 : 10,
                    value: 0,
                  }
                : {}),
            }}
            submit={submit}
            hint={tr('ref 可填写 board、base、lid、元件位号或另一零件编号。dx、dy、dz 为相对偏移。')}
          />
        </>
      )
    case 'feature': {
      const base = ['extrude', 'revolve', 'sweep', 'loft', 'solidcraft'].includes(feature)
      const cmd = base
        ? { op: 'update_part', id, values: {} }
        : { op: 'modify_feature', id, action: 'add', feature: { kind: feature, ...defaults[feature] } }
      if (base)
        return (
          <>
            <Pick label={tr('特征')} value={feature} choices={names} change={setFeature} />
            <JsonBox
              key={feature}
              initial={{
                op: 'restore_part',
                id,
                part: { ...part, features: [{ kind: feature, id: 'f1', ...defaults[feature] }] },
              }}
              submit={submit}
              hint={tr(
                '此操作会重定义基础特征并替换后续加工步骤。可从旧版本恢复。旋转截面在局部 XZ 平面，绕 Z 轴。',
              )}
            />
          </>
        )
      return (
        <>
          <Pick label={tr('特征')} value={feature} choices={names} change={setFeature} />
          <JsonBox
            key={feature}
            initial={cmd}
            submit={submit}
            hint={tr(
              '先完成局部切除、倒角等加工，再添加布尔操作或阵列。几何不成立时会保留草稿并显示原因。',
            )}
          />
        </>
      )
    }
    case 'sketch':
      return (
        <>
          <Pick
            label={tr('截面草图')}
            value={shape}
            change={setShape}
            choices={{
              original: tr('当前草图'),
              rect: tr('矩形'),
              circle: tr('圆'),
              polygon: tr('多边形'),
            }}
          />
          <JsonBox
            key={shape}
            initial={shape === 'original' ? part.sketch : examples[shape]}
            submit={(sketch) => submit({ op: 'edit_sketch', id, sketch })}
            hint={tr('以零件中心为原点。约束中的点号从 0 开始，尺寸可填写参数名。')}
          />
        </>
      )
    case 'proposals': {
      const list = review.runs.filter(
        (r) =>
          r.engine === 'solidcraft' &&
          r.revision === p.revision &&
          r.state === 'done' &&
          r.options?.operations?.length,
      )
      return (
        <div className="cadParams">
          {list.length ? (
            list.map((r) => (
              <button
                key={r.job}
                disabled={cad.waiting || !!cad.ops.length}
                onClick={() => cad.importJob(r.job)}
              >
                <b>{stamp(r.created)}</b>　{r.summary}
              </button>
            ))
          ) : (
            <p className="muted">{tr('当前版本还没有已重建的提案。')}</p>
          )}
        </div>
      )
    }
    case 'history':
      return (
        <div>
          <p className="muted">
            {tr('仅替换 ')}
            {id}
            {tr('，保留当前项目的其余部分和参数。')}
          </p>
          {notice && <div className="notice">{notice}</div>}
          <div className="cadParams">
            {versions.map((v) => (
              <button
                key={v.revision}
                onClick={async () => {
                  try {
                    const old = await api(
                      '/' + p.id + '?revision=' + v.revision + '&' + scopeQuery(p.scope),
                    )
                    const found = old.mechanical?.parts?.find((o) => o.id === id)
                    if (!found) throw Error(tr('该版本不含此零件'))
                    submit({ op: 'restore_part', id, part: found })
                  } catch (e) {
                    say(e.message)
                  }
                }}
              >
                <b>v{v.revision}</b>　{v.note} <small>{stamp(v.updatedAt)}</small>
              </button>
            ))}
          </div>
        </div>
      )
    default:
      return (
        <JsonBox
          initial={
            cad.dialog?.value || [
              { op: 'create_enclosure', wall: 2, gap: 2, topGap: 2, followBoard: true },
            ]
          }
          submit={submit}
          hint={tr('输入与 MCP 共用的 JSON 对象或操作数组。确认后进入草稿，重建和复核后可保存。')}
        />
      )
  }
}
export function CadDialog({ cad, review }) {
  if (!cad.dialog) return null
  const kind = cad.dialog.type || cad.dialog,
    close = () => cad.modal(null)
  const submit = (v) => {
    const ok = cad.stage(v)
    if (ok) close()
    return ok
  }
  return (
    <Modal
      title={
        {
          proposals: tr('本版本机械提案'),
          add: tr('新建独立零件'),
          params: tr('全局尺寸参数'),
          anchor: tr('装配约束'),
          cutout: tr('关联元件开孔'),
          feature: tr('添加建模特征'),
          sketch: tr('编辑草图与几何约束'),
          history: tr('恢复零件版本'),
          edit: tr('重定义特征'),
          json: tr('结构化建模命令'),
        }[kind]
      }
      close={close}
      wide
    >
      <CadForms review={review} cad={cad} kind={kind} submit={submit} />
    </Modal>
  )
}
export function CadCanvas({ cad, project: p, busy, livePreview, tab, viewState }) {
  const {
    ops,
    waiting,
    ready,
    active,
    render,
    error,
    stale,
    onSelect,
    selected,
    stage,
    before,
    compare,
  } = cad
  const [inspect, toggle] = useState(false)
  const [commit, confirm] = useState(false)
  const result = ready || render?.run?.result
  const modified = ops.length > 0
  const meshes = before && ready?.previousMeshes ? ready.previousMeshes : result?.meshes
  const select = (ref) =>
    onSelect(
      ref && cad.objects.some((o) => o.id === ref)
        ? ref
        : ref && cad.model.components.some((c) => c.ref === ref)
          ? ref
          : 'board',
    )
  const count = ready?.issues?.length
  const notes = ready?.warnings || []
  return (
    <div className="cadCanvas">
      <CanvasToolbar className="cadTop studioLine" label={tr('建模工具')}>
        <span className="cadBrand">
          <Boxes size={16} aria-hidden="true" />
          SolidCraft
        </span>
        <ToolGroup label={tr('建模操作')}>
          <ToolAction icon={Plus} label={tr('零件')} onClick={() => cad.modal('add')} />
          <ToolAction icon={SquareDashed} label={tr('板框')} onClick={() => onSelect('board')} />
          <ToolAction icon={Scissors} label={tr('开孔')} onClick={() => cad.modal('cutout')} />
        </ToolGroup>
        <Divider />
        <ToolGroup label={tr('提案与命令')}>
          <ToolAction
            icon={History}
            iconOnly
            label={tr('查看机械提案')}
            disabled={modified}
            onClick={() => cad.modal('proposals')}
          />
          <ToolAction
            icon={CodeXml}
            iconOnly
            label={tr('结构化命令')}
            onClick={() => cad.modal('json')}
          />
        </ToolGroup>
        <ToolGroup label={tr('模型计算')} end>
          {waiting ? (
            <ToolAction
              icon={LoaderCircle}
              spin
              label={tr('停止')}
              disabled={!active}
              onClick={cad.cancel}
            />
          ) : (
            <ToolAction
              icon={RefreshCw}
              label={tr('重建')}
              disabled={busy || stale}
              onClick={() => cad.run()}
            />
          )}
        </ToolGroup>
      </CanvasToolbar>
      <div className="cadViewport" data-ref-job={!before && modified ? render?.run?.job : undefined}>
        {meshes?.length ? (
          <SolidPreview
            viewState={viewState}
            meshes={meshes}
            livePreview={before ? null : livePreview}
            preset={tab?.preset?.view === 'cad' ? tab.preset : null}
            visibility={cad.visibility}
            markerProject={before ? p : result?.candidate || cad.model}
            issues={before ? undefined : result.issues}
            selectedRef={selected}
            onSelect={select}
          />
        ) : (
          <div className="cadBlank">
            <Boxes size={40} />
            <p>{waiting ? tr('正在构建三维实体…') : result ? tr('当前没有可见实体') : tr('等待重建')}</p>
          </div>
        )}
        {livePreview && !before && (
          <span className="wfLive">
            {livePreview.openings.length
              ? livePreview.openings.map((h) => h.ref + tr(' 开孔偏移 ') + h.offset + ' mm').join(' · ')
              : tr('元件位置预览')}{' '}
            {tr('· 松开后重建')}
          </span>
        )}
        {(waiting || (modified && !ready)) && (
          <div className="cadBusy">
            {ready ? tr('已有结果') : waiting ? tr('计算中，画面为上次结果') : tr('草稿待重建')}
          </div>
        )}
        {error && <div className="cadError">{error}</div>}
        {inspect && (
          <section className="cadReport">
            <div className="studioLine">
              <b>{tr('装配与电路复核')}</b>
              <div className="spacer" />
              <button className="tiny" aria-label={tr('关闭报告')} onClick={() => toggle(false)}>
                <X size={15} />
              </button>
            </div>
            {ready ? (
              <>
                <div className="cadMetrics">
                  {Object.entries(ready.metrics).map(([k, v]) => (
                    <div key={k}>
                      {k}　<b>{v}</b>
                    </div>
                  ))}
                </div>
                {ready.motion && (
                  <p>
                    {tr('已检查 ')}
                    {ready.motion.rows.length}
                    {tr(' 个姿态，')}
                    {ready.motion.unsafe}
                    {tr(' 处存在干涉或间隙违规。')}
                  </p>
                )}
                {ready.checks?.map((r) => (
                  <p key={r.engine}>{r.summary}</p>
                ))}
                {ready.issues.map((i, k) => (
                  <button
                    key={k}
                    className={i.severity === 'error' ? 'red' : 'amber'}
                    onClick={() => select(i.refs?.[0])}
                  >
                    {i.message}
                  </button>
                ))}
                {notes.map((w, i) => (
                  <p key={i} className="muted">
                    {w}
                  </p>
                ))}
              </>
            ) : (
              <p>{tr('重建完成后显示检查结果。')}</p>
            )}
          </section>
        )}
      </div>
      <div className="cadResult studioLine wfResultRow">
        <button
          type="button"
          aria-expanded={inspect}
          className={'wfReportLabel ' + (count ? 'amber' : ready ? 'green' : '')}
          onClick={() => toggle(!inspect)}
        >
          <ListIcon ok={!!ready && !count} />
          {ready ? (count ? count + tr(' 项待处理') : tr('复核结果')) : tr('查看状态')}
        </button>
        <div className="spacer" />
        {modified ? (
          <>
            <button
              className="tiny"
              aria-label={tr('撤销草稿操作')}
              title={tr('撤销草稿操作')}
              disabled={!cad.ops.length}
              onClick={cad.undo}
            >
              <Undo2 size={14} />
            </button>
            <button
              className="tiny"
              aria-label={tr('恢复草稿操作')}
              title={tr('恢复草稿操作')}
              disabled={!cad.canRedo}
              onClick={cad.restore}
            >
              <Redo2 size={14} />
            </button>
            {ready?.previousMeshes && (
              <button className="btn" onClick={() => compare(!before)}>
                {before ? tr('查看修改后') : tr('查看修改前')}
              </button>
            )}
            <button className="btn bare" onClick={cad.reset}>
              {tr('放弃草稿')}
            </button>
            <button
              className="btn primary"
              disabled={busy || stale || waiting || before || !cad.canApply}
              onClick={() => confirm(true)}
            >
              {tr('采用 ')}
              {ops.length}
              {tr(' 项变更')}
            </button>
          </>
        ) : (
          <span className="wfResultMeta">
            v{p.revision}
            {tr(' · 单位 mm')}
          </span>
        )}
      </div>
      {stale && (
        <div className="cadError">
          {tr('项目已更新，当前草稿需重新检查。')}
          {!cad.waiting && (
            <button className="btn" onClick={cad.rebase}>
              {tr('在新版重放草稿')}
            </button>
          )}
        </div>
      )}
      {commit && (
        <Modal title={tr('确认保存机械变更')} close={() => confirm(false)} wide>
          <p>{tr('保存为 v{version}，当前版本仍可在历史记录中恢复。', { version: p.revision + 1 })}</p>
          {cad.model.components
            .filter((c) => c.kind === 'HOLE')
            .map((c) => {
              const saved = p.components.find((t) => t.ref === c.ref)
              return saved && (saved.x !== c.x || saved.y !== c.y) ? (
                <p className="muted" key={c.ref}>
                  {c.ref}
                  {tr(' 与支柱　(')}
                  {saved.x}, {saved.y}) → ({c.x}, {c.y}) mm
                </p>
              ) : null
            })}
          {count > 0 && (
            <div className="notice">
              {count}
              {tr(' 项待核对。')}
              {ready.issues
                .slice(0, 3)
                .map((i) => i.message)
                .join(' · ')}
            </div>
          )}
          <div className="operationList">
            {ops.map((o, i) => (
              <div key={i}>
                <b>{o.id || o.ref || o.op}</b>
                <code>{JSON.stringify(o)}</code>
              </div>
            ))}
          </div>
          <div className="dialogFoot">
            <button className="btn" onClick={() => confirm(false)}>
              {tr('取消')}
            </button>
            <button
              className="btn primary"
              disabled={stale || !cad.canApply || waiting || busy}
              onClick={() => {
                confirm(false)
                cad.commit()
              }}
            >
              {tr('保存新版本')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
function ListIcon({ ok }) {
  return ok ? <Check size={14} /> : <Layers size={14} />
}
