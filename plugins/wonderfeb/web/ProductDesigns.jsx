import { tr } from './i18n.mjs'
import React, { useState } from 'react'
import { Activity, Box, Boxes, CircuitBoard, FileText, GitFork, Package, Workflow } from 'lucide-react'
import { partPresets } from '../src/parts-features.mjs'
import { defaults } from '../src/projects.mjs'
import { LocalForm, Modal, stamp } from './primitives.jsx'

export const kinds = {
  board: ['PCB', CircuitBoard],
  schematic: ['原理图', Workflow],
  enclosure: ['外壳', Package],
  part: ['机械零件', Box],
  assembly: ['装配体', Boxes],
  variant: ['备选方案', GitFork],
  simulation: ['仿真任务', Activity],
  asset: ['设计文档', FileText],
}

export function designTitle(kind, editing = false) {
  if (kind === 'board') return editing ? tr('编辑 PCB') : tr('新建 PCB')
  const name = tr(kinds[kind][0])
  return editing ? tr('编辑{name}', { name }) : tr('新建{name}', { name })
}

export const uid = (kind) =>
  kind +
  '_' +
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
export const choice = (docs) => docs.map((d) => [d.id, d.name])
export const fieldNum = (fd, name) => Number(fd.get(name))
export function Input({ label, name, value, options, unit, optional = false, ...attrs }) {
  const control = { name, defaultValue: value, required: !optional, 'aria-label': label, ...attrs }
  return (
    <label className="pdInput">
      <span>
        {label}
        {unit && <i>{unit}</i>}
      </span>
      {options ? (
        <select className="field" {...control}>
          {options.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      ) : (
        <input
          className="field"
          type={unit ? 'number' : 'text'}
          step={unit ? 'any' : undefined}
          {...control}
        />
      )}
    </label>
  )
}

export function Submit({
  title,
  button,
  children,
  save,
  close,
  busy,
  wide,
  disabled,
  destructive = false,
}) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  async function submit(e) {
    e.preventDefault()
    if (busy || pending || disabled) return
    setError('')
    setPending(true)
    try {
      await save(new FormData(e.currentTarget))
      close()
    } catch (e) {
      setError(e.message)
    } finally {
      setPending(false)
    }
  }
  return (
    <Modal
      title={title}
      close={() => {
        if (!pending) close()
      }}
      wide={wide}
    >
      <LocalForm className="pdForm" onSubmit={submit}>
        <fieldset disabled={pending || busy}>{children}</fieldset>
        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
        <div className="dialogFoot">
          <button type="button" className="btn" onClick={close} disabled={pending}>
            {tr('取消')}
          </button>
          <button
            className={'btn ' + (destructive ? 'pdDanger' : 'primary')}
            disabled={disabled || busy || pending}
          >
            {pending ? tr('保存中…') : button}
          </button>
        </div>
      </LocalForm>
    </Modal>
  )
}

function CheckList({ name, options, selected = [], onToggle }) {
  return (
    <div className="pdChecks">
      {options.map(([id, nameText]) => (
        <label key={id}>
          <input
            type="checkbox"
            name={name}
            value={id}
            defaultChecked={selected.includes(id)}
            onChange={onToggle}
          />
          {nameText}
        </label>
      ))}
    </div>
  )
}

const sizeLabels = {
  width: '宽度',
  depth: '深度',
  height: '高度',
  wall: '壁厚',
  thickness: '板厚',
  diameter: '直径',
  standoff: '支撑高度',
  margin: '安全余量',
  gap: '围板间距',
  topGap: '盖板净空',
}
function Dimensions({ values, fields }) {
  return (
    <div className="pdGrid">
      {fields.map((key) => (
        <Input key={key} label={tr(sizeLabels[key])} name={key} value={values[key]} unit="mm" min={0} />
      ))}
    </div>
  )
}
function nums(data, keys) {
  return Object.fromEntries(keys.map((k) => [k, fieldNum(data, k)]))
}

export function DesignForm({ product, kind, doc, scope, assembly, save, ...props }) {
  const type = tr(kinds[kind][0])
  const [boardId, setBoard] = useState(
    doc?.boardId || (kind === 'part' ? '' : scope?.boardId || product.boards[0]?.id || ''),
  )
  const board = product.boards.find((b) => b.id === boardId)
  const [shellIds, setShells] = useState(doc?.boardIds || (scope?.boardId ? [scope.boardId] : []))
  const [follow, setFollow] = useState(false)
  const bindShell = follow && shellIds.length > 0
  const [preset, setPreset] = useState('custom')
  const body = doc?.part || partPresets.find((p) => p.id === preset)
  const sketch = body.sketch || {}
  const fields = {
    board: ['width', 'depth', 'thickness'],
    enclosure: ['width', 'depth', 'height', 'wall', 'margin', 'standoff'],
    bind: ['gap', 'wall', 'standoff', 'topGap'],
    part: [
      ...(sketch.kind === 'rect' ? ['width', 'depth'] : sketch.kind === 'circle' ? ['diameter'] : []),
      ...(body.features[0]?.kind === 'extrude' ? ['height'] : []),
    ].filter((k) => typeof (k === 'height' ? body.features[0].height : sketch[k]) === 'number'),
  }
  const names = product[kind === 'assembly' ? 'assemblies' : kind + 's'].map((d) => d.name)
  let seq = names.length + 1
  while (names.includes(type + ' ' + seq)) seq++
  const sheetList = product.schematics.filter((s) => s.boardId === boardId && s.id !== doc?.id)
  const needsPCB = ['schematic', 'simulation'].includes(kind)
  const shell = doc?.enclosure
  const linked = doc?.mechanical?.enclosure && doc?.boardIds?.length
  const sim = doc?.simulation
  const id = doc?.id
  const submit = async (data) => {
    const patch = { name: data.get('name').trim() }
    if (!patch.name) throw Error(tr('请填写名称'))
    if (kind === 'board') {
      if (doc) patch.board = { ...doc.board, ...nums(data, fields.board) }
      else patch.template = data.get('template')
    }
    if (kind === 'assembly' && !doc && data.get('copyFrom')) {
      const src = product.assemblies.find((a) => a.id === data.get('copyFrom'))
      patch.instances = src.instances
      patch.connections = src.connections
    }
    if (kind === 'enclosure') {
      const driver = data.get('driver')
      patch.boardIds = driver ? [driver, ...shellIds.filter((id) => id !== driver)] : shellIds
      if (bindShell) Object.assign(patch, { followBoard: true, ...nums(data, fields.bind) })
      else if (!linked) patch.enclosure = { ...(shell || defaults), ...nums(data, fields.enclosure) }
    }
    if (kind === 'part') {
      if (!doc) patch.preset = preset
      if ((doc?.boardId || '') !== boardId) patch.boardId = boardId || null
      const params = { ...nums(data, fields.part), material: data.get('material').trim() }
      // Keep constraints and expressions intact on a rename.
      for (const [k, v] of Object.entries(params)) {
        const old =
          k === 'height' ? body.features[0]?.height : k === 'material' ? body.material : sketch[k]
        if (!doc || old !== v) patch[k] = v
      }
    }
    if (needsPCB) patch.boardId = boardId
    if (kind === 'simulation')
      patch.simulation = {
        ...sim,
        source: data.get('source').trim(),
        probe: data.get('probe').trim(),
        ...nums(data, ['voltage', 'durationMs']),
      }
    if (kind === 'schematic') {
      patch.parentId = data.get('parentId') || null
      patch.refs = data.getAll('refs')
    }
    if (kind === 'asset') patch.text = data.get('text')
    if (kind === 'variant') patch.assemblyId = data.get('assemblyId')
    const op = doc ? { op: 'update', id, patch } : { op: 'create', kind, id: uid(kind), ...patch }
    await save([op], designTitle(kind, doc) + ' · ' + patch.name, op.id)
  }
  return (
    <Submit
      {...props}
      save={submit}
      button={doc ? tr('保存设计') : tr('创建')}
      title={designTitle(kind, doc)}
    >
      <Input
        label={tr('名称')}
        name="name"
        value={doc?.name || type + ' ' + seq}
        maxLength={80}
        autoFocus
        onFocus={(e) => e.target.select()}
      />
      {kind === 'board' &&
        (!doc ? (
          <Input
            label={tr('电路模板')}
            name="template"
            value="blank"
            options={[
              ['blank', tr('空白 PCB')],
              ['filter', tr('双通道低通滤波板')],
              ['display', tr('显示模块板')],
              ['transistor', tr('晶体管电路')],
            ]}
          />
        ) : (
          <Dimensions values={doc.board} fields={fields.board} />
        ))}
      {(needsPCB || (kind === 'part' && !body.native && product.boards.length > 0)) && (
        <Input
          label={needsPCB ? tr('所属 PCB') : tr('关联 PCB')}
          name="boardId"
          value={boardId}
          optional={!needsPCB}
          options={[...(!needsPCB ? [['', tr('独立零件')]] : []), ...choice(product.boards)]}
          onChange={(e) => setBoard(e.target.value)}
        />
      )}
      {kind === 'schematic' && (
        <React.Fragment key={boardId}>
          <Input
            label={tr('上级原理图')}
            name="parentId"
            value={doc?.parentId || ''}
            optional
            options={[['', tr('顶层')], ...choice(sheetList)]}
          />
          <div>
            <b>{tr('关联元件')}</b>
            {board?.components.length ? (
              <CheckList
                name="refs"
                options={board.components.map((c) => [c.ref, c.ref + ' · ' + c.value])}
                selected={doc?.refs ?? []}
              />
            ) : (
              <p className="muted">{tr('此 PCB 尚无元件。')}</p>
            )}
          </div>
        </React.Fragment>
      )}
      {kind === 'simulation' && (
        <React.Fragment key={boardId}>
          <datalist id="pdNets">
            {[...new Set(board?.components.flatMap((c) => c.pads.map((p) => p.net)).filter(Boolean))].map(
              (n) => (
                <option key={n}>{n}</option>
              ),
            )}
          </datalist>
          <div className="pdGrid">
            <Input
              label={tr('输入网络')}
              name="source"
              list="pdNets"
              value={sim?.source ?? 'IN_A'}
              optional
            />
            <Input
              label={tr('输出网络')}
              name="probe"
              list="pdNets"
              value={sim?.probe ?? 'OUT_A'}
              optional
            />
            <Input label={tr('激励电压')} name="voltage" value={sim?.voltage ?? 3.3} unit="V" />
            <Input
              label={tr('仿真时长')}
              name="durationMs"
              value={sim?.durationMs ?? 12}
              unit="ms"
              min={0.000001}
            />
          </div>
        </React.Fragment>
      )}
      {kind === 'enclosure' && (
        <>
          {product.boards.length > 0 && (
            <div>
              <b>{tr('适配 PCB')}</b>
              <CheckList
                name="boardIds"
                options={choice(product.boards)}
                selected={shellIds}
                onToggle={(e) => {
                  const id = e.target.value
                  setShells(e.target.checked ? [...shellIds, id] : shellIds.filter((i) => i !== id))
                }}
              />
              <p className="muted">{tr('可选择多块 PCB。装配位置由各个实例决定。')}</p>
            </div>
          )}
          {shellIds.length > 0 && (
            <Input
              label={tr('基准 PCB')}
              name="driver"
              options={choice(product.boards.filter((b) => shellIds.includes(b.id)))}
              value={shellIds[0]}
            />
          )}
          {shellIds.length > 0 && !doc && (
            <label className="row">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
              {tr('外壳尺寸跟随基准 PCB')}
            </label>
          )}
          {linked ? (
            <p className="muted">{tr('外壳尺寸跟随基准 PCB，可在「3D 建模」调整参数。')}</p>
          ) : bindShell ? (
            <Dimensions values={{ ...defaults, gap: 2, topGap: 2 }} fields={fields.bind} />
          ) : (
            <Dimensions values={shell || defaults} fields={fields.enclosure} />
          )}
        </>
      )}
      {kind === 'part' && (
        <>
          {!doc && (
            <Input
              label={tr('零件模板')}
              name="preset"
              options={partPresets.map((p) => [p.id, tr(p.name)])}
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
            />
          )}
          <React.Fragment key={preset}>
            <Input label={tr('材料')} name="material" value={body.material || 'ABS'} maxLength={80} />
            <Dimensions values={{ ...sketch, height: body.features[0]?.height }} fields={fields.part} />
          </React.Fragment>
        </>
      )}
      {kind === 'assembly' && !doc && product.assemblies.length > 0 && (
        <Input
          label={tr('初始布局')}
          optional
          name="copyFrom"
          value=""
          options={[
            ['', tr('空装配体')],
            ...product.assemblies.map((a) => [a.id, tr('复制布局 · ') + a.name]),
          ]}
        />
      )}
      {kind === 'asset' && (
        <label className="pdInput">
          {tr('正文')}
          <textarea
            name="text"
            defaultValue={doc?.text || ''}
            className="field"
            placeholder={tr('设计说明、需求或技术决策…')}
          />
        </label>
      )}
      {kind === 'variant' && (
        <Input
          label={tr('关联装配体')}
          name="assemblyId"
          value={doc?.assemblyId || assembly?.id}
          options={choice(product.assemblies)}
        />
      )}
      {kind === 'assembly' && !doc && (
        <p className="muted">
          {tr('在装配体中放置 PCB、外壳、机械零件或子装配的实例，同一设计可重复使用。')}
        </p>
      )}
      {doc && <p className="muted">{tr('修改会同步到使用这份设计的所有装配实例。')}</p>}
    </Submit>
  )
}

export function Versions({ doc, history, onRestore, ...props }) {
  const [selected, choose] = useState(doc.revision)
  return (
    <Submit
      {...props}
      button={tr('恢复为新版本')}
      title={tr('设计历史 · ') + doc.name}
      save={async () => {
        if (selected === doc.revision) throw Error(tr('请选择历史版本'))
        await onRestore(doc.id, selected)
      }}
      disabled={selected === doc.revision}
    >
      <div className="pdVersions">
        {history.map((v) => (
          <label key={v.revision}>
            <input
              type="radio"
              name="designRev"
              checked={selected === v.revision}
              onChange={() => choose(v.revision)}
            />
            <div>
              <b>
                v{v.revision} · {v.note}
              </b>
              <small>
                {tr('整机 v')}
                {v.projectRevision} · {stamp(v.updatedAt)} · {v.author}
              </small>
            </div>
            {doc.revision === v.revision && <em>{tr('当前')}</em>}
          </label>
        ))}
      </div>
      <p className="muted">{tr('仅恢复这份定义。所有引用它的实例一起更新。')}</p>
    </Submit>
  )
}
