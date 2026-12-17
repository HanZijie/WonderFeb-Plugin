import { tr } from './i18n.mjs'
import React, { useState } from 'react'
import { ArrowRight, Cable, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { Input, Submit, choice, fieldNum, kinds, uid } from './ProductDesigns.jsx'

export function pathsOf(assembly, docs) {
  const rows = new Map()
  function visit(owner, path = '', label = '', depth = 0) {
    for (const instance of owner?.instances || []) {
      const node = docs.get(instance.definitionId)
      const joined = path + instance.id
      const title = label + instance.name
      rows.set(joined, { ...node, assemblyId: assembly.id, owner, instance, path: joined, title, depth })
      if (node.kind === 'assembly') visit(node.doc, joined + '/', title + ' / ', depth + 1)
    }
  }
  visit(assembly)
  return rows
}

const pose = ['x', 'y', 'z', 'rx', 'ry', 'rz']
function XYZ({ axes, defaults }) {
  return (
    <div className="pdGrid">
      {axes.map((k) => (
        <Input
          key={k}
          label={k.toUpperCase()}
          unit={k.startsWith('r') ? '°' : 'mm'}
          name={k}
          value={defaults[k] ?? 0}
        />
      ))}
    </div>
  )
}
function width(doc) {
  return doc.board?.width ?? doc.enclosure?.width ?? doc.resolved?.width ?? 90
}
export function InstanceForm({ assembly, docs, selected, definitionId, save, ...props }) {
  const editing = !!selected
  const current = selected?.instance
  const owner = selected?.owner || assembly
  const [count, amount] = useState(1)
  const allowed = [...docs.values()].filter(
    ({ doc, kind }) =>
      ['board', 'part', 'enclosure'].includes(kind) ||
      (kind === 'assembly' &&
        doc.id !== owner.id &&
        ![...pathsOf(doc, docs).values()].some((r) => r.doc.id === owner.id)),
  )
  const [defId, change] = useState(current?.definitionId || definitionId || allowed[0]?.doc.id)
  const def = docs.get(defId)?.doc
  if (!def)
    return (
      <Submit {...props} title={tr('添加实例')} disabled button={tr('添加')} save={() => {}}>
        <p>{tr('此装配没有可引用的设计。请先新建 PCB、外壳或机械零件。')}</p>
      </Submit>
    )
  const step = width(def) + 6
  const siblings = owner.instances.filter((i) => i.id !== current?.id)
  const index = 1 + siblings.filter((i) => i.definitionId === defId).length
  const x =
    siblings.length && !def.enclosure
      ? Math.max(
          ...siblings
            .filter((s) => !s.relativeTo)
            .map((i) => i.x + width(docs.get(i.definitionId).doc) / 2),
          -step / 2,
        ) +
        step / 2 +
        3
      : 0
  async function submit(fd) {
    const name = fd.get('name').trim()
    if (!name) throw Error(tr('请填写实例名称'))
    const base = {
      name,
      definitionId: defId,
      relativeTo: fd.get('relativeTo') || null,
      ...Object.fromEntries(pose.map((k) => [k, fieldNum(fd, k)])),
    }
    const assemblyId = owner.id
    if (editing)
      await save(
        [{ op: 'edit_occurrence', assemblyId: assembly.id, path: selected.path, patch: base }],
        tr('调整实例 · ') + name,
        selected.path,
      )
    else {
      const ops = Array.from({ length: count }, (_, i) => {
        const instance = { ...base, id: uid('i') }
        if (count > 1) {
          instance.name = name + ' ' + (index + i)
          for (const key of ['x', 'y', 'z']) instance[key] += i * fieldNum(fd, 'd' + key)
        }
        return { op: 'add_instance', assemblyId, instance }
      })
      await save(ops, tr('添加实例 · ') + name + (count > 1 ? ' × ' + count : ''), ops[0].instance.id)
    }
  }
  return (
    <Submit
      {...props}
      save={submit}
      title={editing ? tr('编辑实例') : tr('添加实例')}
      button={editing ? tr('保存实例') : tr('添加')}
    >
      <Input
        label={tr('设计定义')}
        name="definition"
        options={allowed.map(({ doc, kind }) => [doc.id, tr(kinds[kind][0]) + ' · ' + doc.name])}
        value={defId}
        onChange={(e) => change(e.target.value)}
      />
      <React.Fragment key={defId}>
        <div className="pdGrid">
          <Input
            label={tr('实例名称')}
            name="name"
            maxLength={90}
            key={count > 1 ? 'batch' : 'single'}
            value={current?.name || def.name + (count > 1 ? '' : ' ' + index)}
          />
          {!editing && (
            <Input
              label={tr('数量')}
              name="count"
              unit={tr('个')}
              min="1"
              max="256"
              step="1"
              value={count}
              onChange={(e) => amount(Math.min(256, Math.max(1, Math.trunc(Number(e.target.value)))))}
            />
          )}
        </div>
        <Input
          label={tr('定位基准')}
          name="relativeTo"
          value={current?.relativeTo || ''}
          optional
          options={[['', tr('装配原点 · ') + owner.name], ...choice(siblings)]}
        />
        <div>
          <b>{tr('位置与旋转')}</b>
          <XYZ axes={pose.slice(0, 3)} defaults={current || { x }} />
          <XYZ axes={pose.slice(3)} defaults={current || {}} />
        </div>
        {count > 1 && (
          <div>
            <b>{tr('相邻实例间距')}</b>
            <XYZ axes={['dx', 'dy', 'dz']} defaults={{ dx: step }} />
          </div>
        )}
        <p className="muted">
          {selected?.depth ? tr('仅修改所选实例，保留其他子装配的布局。') : ''}
          {tr('位置与角度相对所选基准，随基准一起移动。')}
          {def.board
            ? tr('PCB 原点在顶面中心。')
            : def.enclosure
              ? tr('外壳原点在内底面中心。')
              : def.part
                ? tr('零件原点在底面中心。')
                : ''}
        </p>
      </React.Fragment>
    </Submit>
  )
}

const pinsOf = (row) =>
  row.doc.components.flatMap((c) =>
    c.pads.map((pad, i) => [
      c.ref + '.' + (i + 1),
      c.ref + '.' + (i + 1) + ' · ' + (pad.net || tr('未分配网络')),
    ]),
  )
function Endpoint({ label, name, boards, initial, start }) {
  const [path, select] = useState(initial?.path || boards[start].path)
  const row = boards.find((b) => b.path === path)
  return (
    <div className="pdGrid">
      <Input
        label={label + tr(' PCB 实例')}
        name={name}
        value={path}
        options={boards.map((b) => [b.path, b.title])}
        onChange={(e) => select(e.target.value)}
      />
      <Input
        key={path}
        label={label + tr('引脚')}
        name={name + 'Pin'}
        value={initial?.path === path ? initial.ref + '.' + initial.pin : ''}
        options={[['', tr('选择引脚')], ...pinsOf(row)]}
      />
    </div>
  )
}
export function WireForm({ assembly, boards, connection, save, ...props }) {
  const submit = async (fd) => {
    function endpoint(name) {
      const [ref, pin] = fd.get(name + 'Pin').split('.')
      return { path: fd.get(name), ref, pin: Number(pin) }
    }
    const link = { id: connection?.id || uid('link'), from: endpoint('from'), to: endpoint('to') }
    if (link.from.path === link.to.path) throw Error(tr('请选择不同 PCB 实例上的引脚'))
    const connections = connection
      ? assembly.connections.map((c) => (c.id === connection.id ? link : c))
      : [...assembly.connections, link]
    await save([{ op: 'update', id: assembly.id, patch: { connections } }], tr('更新跨板连接'))
  }
  return (
    <Submit
      {...props}
      save={submit}
      title={connection ? tr('编辑跨板连接') : tr('新建跨板连接')}
      button={tr('保存连接')}
      wide
    >
      <Endpoint label={tr('起点')} name="from" boards={boards} start={0} initial={connection?.from} />
      <Endpoint label={tr('终点')} name="to" boards={boards} start={1} initial={connection?.to} />
      <p className="muted">
        {tr('同名网络在不同实例中相互独立。添加连接后，系统会检查两端引脚和板间网络。')}
      </p>
    </Submit>
  )
}

export function Wiring({ assembly, paths, boards, select, edit, remove, open }) {
  const sub = [...paths.values()].filter((r) => r.doc.connections?.length)
  function point(end) {
    const row = paths.get(end.path)
    const pad = row?.doc.components.find((c) => c.ref === end.ref)?.pads[end.pin - 1]
    return (
      <button className="pdLink" onClick={() => select(end.path)}>
        <b>{row?.title || end.path}</b>
        <small>
          {end.ref}.{end.pin} · {pad?.net || tr('无有效网络')}
        </small>
      </button>
    )
  }
  return (
    <div className="pdTable paneScroll">
      <div className="pdHeading">
        <h2>{tr('跨板连接')}</h2>
        <em>{assembly.connections.length}</em>
        <div className="spacer" />
        <button className="btn primary" disabled={boards.length < 2} onClick={() => edit()}>
          <Plus />
          {tr('新建连接')}
        </button>
      </div>
      <p className="muted">
        {boards.length < 2
          ? tr('请先放置至少两个 PCB 实例。')
          : tr('每条连接指定两个实例上的引脚。点击端点可在装配视图中定位。')}
      </p>
      {assembly.connections.map((c) => (
        <div key={c.id} className="pdWire">
          {point(c.from)}
          <ArrowRight size={15} />
          {point(c.to)}
          <button className="tiny" aria-label={tr('编辑连接')} onClick={() => edit(c)}>
            <Pencil size={14} />
          </button>
          <button className="tiny" aria-label={tr('删除连接')} onClick={() => remove(c)}>
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      {!assembly.connections.length && (
        <div className="pdBlank">
          <Cable />
          <p>{tr('此层尚无跨板连接')}</p>
        </div>
      )}
      {sub.length > 0 && (
        <>
          <h3>{tr('子装配连接')}</h3>
          {sub.map((r) => (
            <button className="pdLine" key={r.path} onClick={() => open(r.doc.id)}>
              <span>{r.title}</span>
              <small>
                {r.doc.connections.length}
                {tr(' 条')}
              </small>
              <ChevronRight size={14} />
            </button>
          ))}
        </>
      )}
    </div>
  )
}
