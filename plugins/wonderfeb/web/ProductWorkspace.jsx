import { tr, projectTitle, demoLabel } from './i18n.mjs'
import { beginDimensionEdit, dimensions } from './InPlace.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  ArrowUpRight,
  Box,
  Boxes,
  Cable,
  ChevronDown,
  ChevronRight,
  Circle,
  CircuitBoard,
  CircleAlert,
  CircleCheck,
  CodeXml,
  Copy,
  CopyPlus,
  CornerDownRight,
  Cpu,
  Cuboid,
  Ellipsis,
  Eye,
  EyeOff,
  FileBox,
  Folder,
  History,
  Layers,
  Link2,
  LockKeyhole,
  LockKeyholeOpen,
  Network,
  Pencil,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  SquareDashed,
  Trash2,
  TriangleAlert,
  Unlink,
  Upload,
  Workflow,
  X,
} from 'lucide-react'
import { DesignForm, Submit, Versions, Input, kinds, uid, designTitle } from './ProductDesigns.jsx'
import { pathsOf, InstanceForm, WireForm } from './ProductAssembly.jsx'
import { Modal, fmt } from './primitives.jsx'
import { nodeState } from '../src/parts.mjs'
import { useVisibility } from './visibility.mjs'
import { designStatus } from './projectChecks.mjs'
import { indexDesigns } from './documents.mjs'
import './product.css'
const draggable = ['board', 'enclosure', 'part', 'assembly']
const mime = 'application/x-wonderfeb-design'
const indexCache = new WeakMap()
function index(product) {
  if (indexCache.has(product)) return indexCache.get(product)
  const docs = indexDesigns(product)
  const paths = new Map()
  const parents = new Set(product.assemblies.flatMap((a) => a.instances.map((i) => i.definitionId)))
  const roots = product.assemblies.filter((a) => !parents.has(a.id))
  const positions = (a) => {
    if (!paths.has(a.id)) paths.set(a.id, pathsOf(a, docs))
    return paths.get(a.id)
  }
  // A subassembly mounted twice contributes two occurrences, not three.
  function refs(id) {
    return roots.flatMap((a) => [...positions(a).values()].filter((r) => r.doc.id === id))
  }
  const data = { docs, positions, refs }
  indexCache.set(product, data)
  return data
}
function related(product, id) {
  return [...index(product).docs.values()].filter(
    ({ doc: d }) =>
      d.boardId === id || d.boardIds?.includes(id) || d.assemblyId === id || d.parentId === id,
  )
}
function warning(ctx, fn) {
  return async () => {
    try {
      await fn()
    } catch (e) {
      ctx.message(e.message)
    }
  }
}
function openAssembly(ctx, id, path = '') {
  ctx.openDoc(id, { view: 'scene', path })
}
function rowDialog(ctx, type, r) {
  ctx.setDialog({ type, kind: r.kind, doc: r.doc, assemblyId: r.assemblyId, path: r.path })
}
const opFor = (r, patch) =>
  r.path
    ? { op: 'edit_occurrence', assemblyId: r.assemblyId, path: r.path, patch }
    : { op: 'update', id: r.doc.id, patch }
function toggleLock(ctx, r) {
  const locked = !(r.instance || r.doc).locked
  return warning(ctx, () =>
    ctx.onEdit(
      [opFor(r, { locked })],
      (locked ? tr('锁定') : tr('解锁')) + ' · ' + (r.instance || r.doc).name,
    ),
  )()
}
const featureNames = {
  extrude: '拉伸',
  cut: '切除',
  hole: '钻孔',
  fillet: '圆角',
  chamfer: '倒角',
  shell: '抽壳',
  array: '阵列',
  mirror: '镜像',
  boolean: '布尔',
  revolve: '旋转',
  loft: '放样',
  sweep: '扫掠',
  draft: '拔模',
  thread: '螺纹',
  solidcraft: '内核命令',
}
const sections = [
  ['electronic', '电子设计', CircuitBoard, ['board', 'schematic']],
  ['mechanical', '机械设计', Box, ['enclosure', 'part']],
  ['assembly', '装配设计', Boxes, ['assembly', 'variant']],
  ['verification', '仿真与验证', Activity, ['simulation']],
  ['assets', '项目资产', Folder, ['asset']],
]
const statusIcon = {
  passed: [CircleCheck, 'green', '通过'],
  warning: [TriangleAlert, 'amber', '待复核'],
  failed: [CircleAlert, 'red', '有错误'],
  error: [CircleAlert, 'red', '运行失败'],
  running: [Activity, 'green', '执行中'],
  queued: [Circle, '', '排队中'],
  stale: [History, 'amber', '结果已过期'],
  incomplete: [CircleAlert, 'amber', '检查不完整'],
  missing: [Circle, '', '未验证'],
  unrated: [Circle, '', '待验收'],
  cancelled: [Circle, '', '已取消'],
}
function Badge({ state }) {
  const [Glyph, color, label] = statusIcon[state] || statusIcon.missing
  return (
    <span className={'wfNodeState ' + color} title={tr(label)} aria-label={tr(label)}>
      <Glyph size={13} />
    </span>
  )
}
function structure(ctx) {
  const { product: p, tab, scope, cad, openDoc, openChecks, runs = [], selectRef } = ctx
  const { docs, positions } = index(p)
  const active = (id) => id === tab.id
  const docNode = (doc, children = [], extra = {}) => {
    const target = docs.get(doc.id)
    return {
      id: doc.id,
      label: demoLabel(p, doc.name),
      icon: kinds[target.kind][1],
      target,
      children,
      active: active(doc.id),
      action: () => openDoc(doc.id),
      ...extra,
    }
  }
  const cadMode = tab.view === 'cad' && cad?.model
  const showNode = (id, view, ref) => () => {
    if (active(id) && view === tab.view) selectRef(ref)
    else openDoc(id, { view, ref })
  }
  const cadNode = (id, ref, label, icon = Cuboid) => ({
    id: 'node.' + ref,
    label,
    icon,
    action: showNode(id, 'cad', ref),
    active: active(id) && tab.view === 'cad' && tab.ref === ref,
    cadRef: cadMode && active(id) ? ref : null,
  })
  function board(b) {
    const activeBoard = scope?.boardId === b.id
    const boardView = activeBoard && cadMode ? cad.model : b
    const units = boardView.components.filter((c) => c.kind !== 'VIA' && c.kind !== 'HOLE')
    const holes = boardView.components.filter((c) => c.kind === 'HOLE')
    const nets = new Map()
    for (const c of units)
      for (const pad of c.pads) if (pad.net && !nets.has(pad.net)) nets.set(pad.net, c.ref)
    const sheets = p.schematics.filter((s) => s.boardId === b.id)
    const sheetRows = (parent) =>
      sheets.filter((s) => (s.parentId || null) === parent).map((s) => docNode(s, sheetRows(s.id)))
    const view = (key, label, icon, children = []) => ({
      id: key,
      label,
      icon,
      action: () => openDoc(b.id, { view: key }),
      info: active(b.id) && tab.view === key ? tr('当前') : '',
      children,
    })
    return docNode(
      b,
      [
        view('schematic', tr('原理图'), Workflow, sheetRows(null)),
        view('pcb', tr('PCB 布局'), CircuitBoard),
        view('model', tr('3D 外形'), Box),
        {
          ...cadNode(b.id, 'board', tr('板框与通槽'), SquareDashed),
          children: holes.map((c) => cadNode(b.id, c.ref, c.ref + tr(' · 安装孔'), Circle)),
        },
        {
          id: 'components',
          label: tr('电子元件'),
          icon: Cpu,
          count: units.length,
          children: () =>
            units.map((c) => ({
              id: c.ref,
              label: c.ref,
              info: c.value,
              icon: Cpu,
              active: activeBoard && tab.ref === c.ref,
              action:
                activeBoard && ['cad', 'model', 'pcb', 'schematic'].includes(tab.view)
                  ? () => selectRef(c.ref)
                  : showNode(b.id, 'pcb', c.ref),
              cadRef: activeBoard && cadMode ? c.ref : null,
            })),
        },
        {
          id: 'nets',
          label: tr('网络'),
          icon: Network,
          count: nets.size,
          children: () =>
            [...nets].map(([net, ref]) => ({
              id: net,
              label: net,
              icon: Cable,
              action: showNode(b.id, 'pcb', boardView.traces.find((t) => t.net === net)?.id || ref),
            })),
        },
      ],
      {
        expanded: active(b.id) || (activeBoard && !!cadMode),
        active: active(b.id) && (!tab.ref || tab.view !== 'cad'),
      },
    )
  }
  function enclosure(d) {
    const shell = (ref, label) => ({
      ...cadNode(d.id, ref, label),
      cadRef: cadMode && scope?.enclosureId === d.id ? ref : null,
      children: (d.enclosure.cutouts || [])
        .filter((c) => (c.side === 'lid') === (ref === 'lid'))
        .map((c, i) => ({
          id: 'cut' + i,
          label: (c.ref || c.side) + tr(' · 开孔 ') + (i + 1),
          icon: SquareDashed,
          action: showNode(d.id, 'cad', ref),
        })),
    })
    return docNode(d, [shell('lid', tr('上盖')), shell('base', tr('底壳'))], {
      expanded: active(d.id) || (!!cadMode && scope?.enclosureId === d.id),
      active: active(d.id) && !tab.ref,
    })
  }
  function part(d) {
    if (d.part.native) {
      const labels = {
        thicken: tr('加厚'),
        hole: tr('钻孔'),
        boss: tr('凸台'),
        cut: tr('切除'),
        sew: tr('缝合'),
      }
      return docNode(
        d,
        [
          {
            id: 'base',
            label: d.part.native.format.toUpperCase() + tr(' 原始几何'),
            icon: Box,
            action: () => openDoc(d.id, { view: 'cad' }),
          },
          ...d.part.features.map((f, i) => ({
            id: 'f' + i,
            label: labels[f.kind] + ' · ' + f.id,
            icon: Layers,
            action: () => openDoc(d.id, { view: 'features' }),
          })),
        ],
        { expanded: active(d.id), active: active(d.id) },
      )
    }
    const local = cadMode && d.boardId === scope?.boardId
    const value = local ? cad.objects.find((o) => o.id === d.part.id) || d.part : d.part
    const action = () => (local ? selectRef(value.id) : openDoc(d.id, { ref: value.id }))
    const nodes = [
      { id: 'profile', label: tr('草图'), icon: SquareDashed, action },
      ...value.features.map((f, i) => ({
        id: 'f' + i,
        label: (tr(featureNames[f.kind]) || f.kind) + ' ' + (i + 1),
        icon: Layers,
        action,
        info: f.suppressed ? tr('已抑制') : '',
      })),
    ]
    return docNode(d, nodes, {
      expanded: active(d.id),
      active: active(d.id) || (local && tab.ref === value.id),
      cadRef: local ? value.id : null,
    })
  }
  function assembly(a) {
    const rows = positions(a)
    function nest(parent, prefix = '') {
      return parent.instances.map((i) => {
        const path = prefix + i.id
        const r = rows.get(path)
        return {
          id: path,
          label: demoLabel(p, i.name),
          info: r.kind === 'assembly' ? String(r.doc.instances.length) : '',
          icon: kinds[r.kind][1],
          target: r,
          alias: demoLabel(p, r.doc.name),
          active: active(a.id) && tab.path === path,
          action: () => openAssembly(ctx, a.id, path),
          double: () => openDoc(r.doc.id),
          expanded: active(a.id) && tab.path?.startsWith(path + '/'),
          children: r.kind === 'assembly' ? nest(r.doc, path + '/') : [],
        }
      })
    }
    const constraints = [...rows.values()].filter((r) => r.instance.relativeTo)
    return docNode(
      a,
      [
        ...nest(a),
        {
          id: 'mates',
          label: tr('装配约束'),
          icon: Link2,
          count: constraints.length,
          children: constraints.map((r) => ({
            id: r.path,
            label: r.title,
            icon: Link2,
            action: () => openAssembly(ctx, a.id, r.path),
          })),
        },
        {
          id: 'wires',
          label: tr('跨板连接'),
          icon: Cable,
          count: a.connections.length,
          active: active(a.id) && tab.view === 'links',
          action: () => openDoc(a.id, { view: 'links' }),
        },
      ],
      { expanded: active(a.id), active: active(a.id) && !tab.path && tab.view !== 'links', drop: a },
    )
  }
  const drafts = cadMode
    ? (cad.objects || [])
        .filter((obj) => !p.parts.some((d) => d.boardId === scope?.boardId && d.part.id === obj.id))
        .map((obj) => ({
          id: 'draft.' + obj.id,
          label: obj.name,
          info: tr('草稿'),
          icon: Box,
          cadRef: obj.id,
          action: () => selectRef(obj.id),
          active: tab.ref === obj.id,
        }))
    : []
  const entries = [
    p.boards.map(board),
    [...p.enclosures.map(enclosure), ...p.parts.map(part), ...drafts],
    [...p.assemblies.map(assembly), ...p.variants.map((v) => docNode(v))],
    [
      {
        id: '$checks',
        label: tr('项目验证中心'),
        icon: ShieldCheck,
        active: tab.kind === 'checks',
        action: () => openChecks(ctx.assemblyId),
      },
      ...p.simulations.map((s) =>
        docNode(s, [], {
          alias: demoLabel(p, docs.get(s.boardId)?.doc.name),
          info: p.boards.length > 1 ? docs.get(s.boardId)?.doc.name : '',
          status: designStatus(p, 'simulation', s, runs),
        }),
      ),
      ...p.boards.map((b) => ({
        id: 'check.' + b.id,
        label: demoLabel(p, b.name) + tr(' · 电气检查'),
        icon: CircuitBoard,
        status: designStatus(p, 'board', b, runs),
        action: () => openDoc(b.id, { view: 'checks' }),
      })),
      ...p.assemblies.map((a) => ({
        id: 'system.' + a.id,
        label: demoLabel(p, a.name) + tr(' · 系统验证'),
        icon: Boxes,
        status: designStatus(p, 'assembly', a, runs),
        action: () => openChecks(a.id),
      })),
    ],
    p.assets.map((a) => docNode(a)),
  ]
  return sections.map(([id, label, icon, types], i) => ({
    id,
    label: tr(label),
    icon,
    types,
    children: entries[i],
    expanded: id !== 'assets' || tab.kind === 'asset',
    section: true,
  }))
}

function Action({ label, icon: Glyph, onClick, disabled, className = '' }) {
  return (
    <button
      type="button"
      className={'tiny ' + className}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Glyph size={14} />
    </button>
  )
}
function menuOptions(ctx, node, flags) {
  const { openDoc, product, create, setDialog } = ctx
  if (node.types) {
    const items = node.types.map((k) => [designTitle(k), kinds[k][1], () => create(k)])
    if (node.types.includes('part') && ctx.onImport)
      items.push([tr('导入 STEP / IGES / BREP'), Upload, ctx.onImport])
    return items
  }
  const r = node.target
  if (!r) return []
  const occurrence = !!r.instance
  const locked = !!(r.instance || r.doc).locked
  const action = (type) => () => rowDialog(ctx, type, r)
  const root = r.path && product.assemblies.find((a) => a.id === r.assemblyId)
  const restricted = root?.locked || ctx.busy
  const editable = !locked && !restricted
  return [
    [
      occurrence ? tr('编辑实例') : tr('编辑设计'),
      Pencil,
      action(occurrence ? 'instance' : 'design'),
      !editable,
    ],
    occurrence && [tr('查看原始设计'), ArrowUpRight, () => openDoc(r.doc.id)],
    [tr('重命名'), Pencil, action('rename'), !editable],
    [occurrence ? tr('复制实例') : tr('复制设计'), Copy, action('copy'), restricted],
    occurrence && [tr('独立化'), Unlink, action('detach'), !editable],
    !occurrence &&
      draggable.includes(r.kind) && [
        tr('插入装配'),
        CopyPlus,
        () => setDialog({ type: 'insert', doc: r.doc }),
        !product.assemblies.some((a) => a !== r.doc),
      ],
    r.kind === 'assembly' &&
      !occurrence && [tr('添加实例'), Plus, () => ctx.addInstance(undefined, r.doc.id), !editable],
    !occurrence &&
      r.kind === 'board' && [
        tr('新建原理图'),
        Workflow,
        () => setDialog({ type: 'design', kind: 'schematic', boardId: r.doc.id }),
      ],
    flags.eye && [flags.hidden ? tr('显示') : tr('隐藏'), flags.hidden ? Eye : EyeOff, flags.eye],
    [
      locked ? tr('解锁') : tr('锁定'),
      locked ? LockKeyholeOpen : LockKeyhole,
      () => toggleLock(ctx, r),
      restricted,
    ],
    [tr('查看引用关系'), Link2, action('refs')],
    [tr('设计历史'), History, action('history')],
    [occurrence ? tr('删除实例') : tr('删除设计'), Trash2, action('remove'), !editable, 'red'],
  ].filter(Boolean)
}
function Popup({ menu, close }) {
  const el = useRef(null)
  useEffect(() => {
    const dismiss = (e) => {
      if (!el.current?.contains(e.target)) close()
    }
    const escape = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', close)
    }
  }, [close])
  return createPortal(
    <div
      role="menu"
      className="wfTreeMenu"
      ref={el}
      style={{
        left: Math.max(6, Math.min(menu.x, innerWidth - 198)),
        top: Math.max(6, Math.min(menu.y, innerHeight - menu.options.length * 32 - 25)),
      }}
    >
      {menu.options.map(([label, Glyph, action, disabled, cls]) => (
        <button
          role="menuitem"
          key={label}
          disabled={disabled}
          className={cls}
          onClick={() => {
            close()
            action()
          }}
        >
          <Glyph size={14} />
          {label}
        </button>
      ))}
    </div>,
    document.body,
  )
}
function rowFlags(ctx, n, overrides) {
  const r = n.target
  if (n.cadRef) {
    const id = n.cadRef
    const f = nodeState(ctx.cad.model, id)
    const hidden = overrides.get(id) ?? f.hidden
    return {
      hidden,
      eye: () => ctx.cad.visibility.hide(id, !hidden, f.hidden),
      locked: f.locked,
      lock: () => ctx.cad.stage({ op: 'update_part', id, values: { locked: !f.locked } }),
    }
  }
  if (!r) return {}
  const key = r.path || r.doc.id
  const scene = ctx.tab.view === 'scene' || ctx.tab.view === 'motion'
  const visible =
    scene &&
    (r.path
      ? r.assemblyId === ctx.assemblyId
      : ctx.assembly &&
        [...index(ctx.product).positions(ctx.assembly).values()].some((item) => item.doc.id === r.doc.id))
  return {
    hidden: ctx.hidden?.has(key),
    eye: visible ? () => ctx.toggleHidden(key) : null,
    locked: (r.instance || r.doc).locked,
    lock: () => toggleLock(ctx, r),
  }
}
const childrenOf = (n) => (typeof n.children === 'function' ? n.children() : n.children || [])
function filtered(rows, q) {
  if (!q) return rows
  return rows.flatMap((n) => {
    const hit = [n.label, n.info, n.alias, n.target?.doc.id, n.target?.path].some(
      (t) => t && String(t).toLowerCase().includes(q),
    )
    const children = filtered(childrenOf(n), q)
    return hit || children.length ? [{ ...n, children }] : []
  })
}
export function UnifiedTree(ctx) {
  const { product, cad, tab, setDialog, scope, busy } = ctx
  const overrides = useVisibility(cad?.visibility)
  const [fold, expand] = useState({})
  const [query, search] = useState('')
  const [menu, popup] = useState(null)
  const [drop, drag] = useState(null)
  const region = useRef(null)
  const q = query.trim().toLowerCase()
  const rows = filtered(structure(ctx), q)
  const editing = tab.view === 'cad' && cad?.model
  useEffect(() => {
    const section = sections.find(
      ([id, label, I, types]) =>
        types.includes(tab.kind) || (tab.kind === 'checks' && id === 'verification'),
    )
    expand((old) => {
      const next = { ...old }
      if (section) next[section[0]] = true
      if (tab.kind === 'schematic' && scope?.boardId) {
        const key = 'electronic/' + scope.boardId
        next[key] = true
        next[key + '/schematic'] = true
        let current = index(product).docs.get(tab.id)?.doc
        const parents = []
        while (current?.parentId) {
          parents.unshift(current.parentId)
          current = index(product).docs.get(current.parentId)?.doc
        }
        parents.forEach((p, i) => {
          next[key + '/schematic/' + parents.slice(0, i + 1).join('/')] = true
        })
      }
      if (scope?.boardId && tab.ref) {
        const component = ctx.boardView?.components.find((c) => c.ref === tab.ref)
        const key = 'electronic/' + scope.boardId
        if (component) {
          next.electronic = true
          next[key] = true
          next[key + (component.kind === 'HOLE' ? '/node.board' : '/components')] = true
        }
        if (['base', 'lid'].includes(tab.ref) && scope.enclosureId) {
          next.mechanical = true
          next['mechanical/' + scope.enclosureId] = true
        }
      }
      if (tab.kind === 'assembly') {
        let key = 'assembly/' + tab.id
        next[key] = true
        const parts = tab.path?.split('/') || []
        for (let i = 1; i < parts.length; i++) {
          key += '/' + parts.slice(0, i).join('/')
          next[key] = true
        }
      }
      return next
    })
  }, [tab.id, tab.path, tab.kind, tab.ref])
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      region.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [tab.id, tab.path, tab.ref, tab.view])
  const place = (a, id) =>
    warning(ctx, async () => {
      const source = index(product).docs.get(id)
      if (!source || !draggable.includes(source.kind) || a.id === id)
        throw Error(tr('请选择其他设计作为实例'))
      const step =
        source.doc.board?.width ?? source.doc.resolved?.width ?? source.doc.enclosure?.width ?? 60
      const next = uid('i')
      const x = a.instances.length ? Math.max(...a.instances.map((i) => i.x)) + step + 6 : 0
      const name = source.doc.name + ' ' + (1 + a.instances.filter((i) => i.definitionId === id).length)
      await ctx.onEdit(
        [{ op: 'add_instance', assemblyId: a.id, instance: { id: next, definitionId: id, name, x } }],
        tr('插入实例 · ') + name,
      )
      openAssembly(ctx, a.id, next)
    })()
  function branch(nodes, depth = 0, prefix = '') {
    return nodes.map((n) => {
      const key = prefix + n.id
      const r = n.target
      const canExpand = !!(typeof n.children === 'function' ? n.count : n.children?.length)
      const expanded = canExpand && (q ? true : (fold[key] ?? n.expanded ?? false))
      const toggle = () => expand((prev) => ({ ...prev, [key]: !expanded }))
      const primary = n.action || (canExpand ? toggle : () => n.types && newMenu(n))
      const flags = rowFlags(ctx, n, overrides)
      const menuAt = (e) => {
        e.preventDefault()
        const options = menuOptions(ctx, n, flags)
        if (options.length) popup({ x: e.clientX, y: e.clientY, options })
      }
      const movable = r && !r.instance && draggable.includes(r.kind)
      const droppable = n.drop && !n.drop.locked && !busy
      const Glyph = n.icon
      const secondary = n.info ?? (n.count != null ? String(n.count) : null)
      return (
        <React.Fragment key={key}>
          <div
            className={
              'wfBranch' +
              (n.section ? ' wfSection' : '') +
              (n.active ? ' currentNode' : '') +
              (drop === key ? ' dropHere' : '') +
              (flags.hidden ? ' fadedNode' : '')
            }
            data-kind={r?.kind}
            style={{ '--depth': Math.min(depth, 7) }}
            onContextMenu={r || n.section ? menuAt : undefined}
            onDragOver={(e) => {
              if (droppable && e.dataTransfer.types.includes(mime)) {
                e.preventDefault()
                drag(key)
                e.dataTransfer.dropEffect = 'copy'
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) drag(null)
            }}
            onDrop={(e) => {
              drag(null)
              if (droppable && e.dataTransfer.types.includes(mime)) {
                e.preventDefault()
                place(n.drop, e.dataTransfer.getData(mime))
              }
            }}
          >
            {canExpand ? (
              <button
                className="wfFold"
                aria-label={
                  expanded ? tr('折叠{name}', { name: n.label }) : tr('展开{name}', { name: n.label })
                }
                aria-expanded={!!expanded}
                onClick={toggle}
              >
                {expanded ? <ChevronDown /> : <ChevronRight />}
              </button>
            ) : (
              <span className="wfFold" />
            )}
            <button
              className={n.status && !r ? 'wfNode wfCheckNode' : 'wfNode'}
              aria-current={n.active || undefined}
              title={n.alias ? n.label + ' · ' + n.alias : n.label}
              data-doc-id={r && !r.path ? r.doc.id : undefined}
              data-path={r?.path}
              data-assembly-id={r?.assemblyId}
              draggable={!!movable}
              onDragStart={(e) => {
                e.dataTransfer.setData(mime, r.doc.id)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onDragEnd={() => drag(null)}
              onClick={primary}
              onDoubleClick={n.double}
              onKeyDown={(e) => {
                if (e.key === 'F2' && r) rowDialog(ctx, 'rename', r)
              }}
            >
              <Glyph size={15} />
              <span>{n.label}</span>
            </button>
            {secondary && <small title={secondary}>{secondary}</small>}
            {n.status && <Badge state={n.status} />}
            {n.types ? (
              <Action
                icon={Plus}
                label={tr('新建{name}', { name: n.label })}
                onClick={() => newMenu(n)}
              />
            ) : (
              <>
                {flags.eye && (
                  <Action
                    icon={flags.hidden ? EyeOff : Eye}
                    className={flags.hidden ? '' : 'wfQuiet'}
                    label={(flags.hidden ? tr('显示 ') : tr('隐藏 ')) + (n.cadRef || n.label)}
                    onClick={flags.eye}
                  />
                )}
                {flags.lock && (
                  <Action
                    icon={flags.locked ? LockKeyhole : LockKeyholeOpen}
                    className={flags.locked ? '' : 'wfQuiet'}
                    label={(flags.locked ? tr('解锁 ') : tr('锁定 ')) + (n.cadRef || n.label)}
                    onClick={flags.lock}
                    disabled={busy}
                  />
                )}
                {r && (
                  <Action
                    label={tr('更多操作 · ') + n.label}
                    className="wfQuiet"
                    icon={Ellipsis}
                    onClick={menuAt}
                  />
                )}
              </>
            )}
          </div>
          {expanded && branch(childrenOf(n), depth + 1, key + '/')}
        </React.Fragment>
      )
    })
  }
  function newMenu(n) {
    if (n.types.length === 1) ctx.create(n.types[0])
    else setDialog({ type: 'new', types: n.types })
  }
  return (
    <>
      <label className="search wfTreeSearch">
        <Search size={14} />
        <input
          aria-label={tr('搜索项目设计')}
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder={tr('搜索设计、实例或位号')}
        />
        {query && (
          <button title={tr('清空搜索')} onClick={() => search('')}>
            <X size={14} />
          </button>
        )}
      </label>
      <div className="paneScroll wfTree" ref={region}>
        {branch(rows)}
        {!rows.length && <div className="studioBlank">{tr('未找到匹配的设计或实例。')}</div>}
      </div>
      {editing && (
        <div className="wfCadFooter">
          {overrides.size > 0 && (
            <button className="btn" onClick={cad.visibility.reset}>
              {tr('恢复显示')}
            </button>
          )}
          <button className="btn" onClick={() => cad.modal('params')}>
            <Settings2 />
            {tr('全局参数')}
          </button>
          <Action icon={CodeXml} label={tr('命令')} onClick={() => cad.modal('json')} />
          <Action icon={Plus} label={tr('添加零件')} onClick={() => cad.modal('add')} />
        </div>
      )}
      {menu && <Popup menu={menu} close={() => popup(null)} />}
    </>
  )
}
function Facts({ pairs }) {
  return (
    <dl className="pdFacts">
      {pairs.filter(Boolean).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}
const size = (d) =>
  d
    ? [d.width, d.depth, d.thickness ?? d.height].filter(Number.isFinite).map(fmt).join(' × ') + ' mm'
    : '—'
function Metadata({ doc: d, kind, docs }) {
  const bd =
    d.boardId && ['part', 'schematic', 'simulation'].includes(kind)
      ? [tr('所属 PCB'), docs.get(d.boardId)?.doc.name]
      : null
  switch (kind) {
    case 'board':
      return (
        <Facts
          pairs={[
            [tr('板框'), size(d.board)],
            [tr('电子元件'), d.components.length],
            [tr('走线'), d.traces.length],
          ]}
        />
      )
    case 'enclosure':
      return (
        <Facts
          pairs={[
            [tr('内部尺寸'), size(d.enclosure)],
            [tr('壁厚'), fmt(d.enclosure.wall) + ' mm'],
            [
              tr('适配 PCB'),
              d.boardIds.length
                ? d.boardIds.map((id) => docs.get(id).doc.name).join('、')
                : tr('独立外壳'),
            ],
          ]}
        />
      )
    case 'assembly':
      return (
        <Facts
          pairs={[
            [tr('直接实例'), d.instances.length],
            [tr('此层连接'), d.connections.length],
          ]}
        />
      )
    case 'variant':
      return <Facts pairs={[[tr('关联装配'), docs.get(d.assemblyId)?.doc.name]]} />
    case 'part':
      if (d.part.native) {
        const n = d.part.native,
          s = n.stats
        return (
          <Facts
            pairs={[
              [tr('来源'), n.filename],
              [tr('模式'), d.part.features.length ? tr('混合建模') : tr('原生几何')],
              [tr('几何类型'), s.mixed ? tr('混合') : s.solids ? tr('实体') : tr('开放曲面')],
              [tr('尺寸'), size(d.resolved)],
              [tr('面 / 实体'), s.faces + ' / ' + s.solids],
              [tr('表面积'), fmt(s.area) + ' mm²'],
              [tr('体积'), s.solids ? fmt(s.volume) + ' mm³' : '—'],
              [tr('材料'), d.part.material],
              [tr('新增特征'), d.part.features.length],
            ]}
          />
        )
      }
      return (
        <Facts
          pairs={[
            bd,
            [tr('材料'), d.part.material || '—'],
            [tr('尺寸'), size(d.resolved)],
            [tr('特征'), d.part.features.length],
          ]}
        />
      )
    case 'simulation':
      return (
        <Facts
          pairs={[
            bd,
            [tr('输入'), d.simulation.source || '—'],
            [tr('输出'), d.simulation.probe || '—'],
            [tr('激励与时长'), d.simulation.voltage + ' V · ' + d.simulation.durationMs + ' ms'],
          ]}
        />
      )
    case 'schematic':
      return (
        <Facts
          pairs={[
            bd,
            d.parentId && [tr('上级图纸'), docs.get(d.parentId)?.doc.name],
            [tr('关联元件'), d.refs.join('、') || tr('无')],
          ]}
        />
      )
    case 'asset':
      return <div className="pdText">{d.text || tr('暂无正文')}</div>
  }
}

function References({ ctx, doc, detail = false, close }) {
  const { product, openDoc, setDialog } = ctx
  const { refs, docs } = index(product)
  const occurrences = refs(doc.id)
  const relatedDocs = related(product, doc.id)
  return (
    <div className="wfRefs">
      <div className="row">
        <b>
          {tr('装配引用 · ')}
          {occurrences.length}
        </b>
        <div className="spacer" />
        {!detail && (
          <button className="green" onClick={() => setDialog({ type: 'refs', doc })}>
            {tr('查看关系')}
          </button>
        )}
      </div>
      {occurrences.length > 0 && (
        <p>{tr('修改原始设计后同步更新 {count} 个实例', { count: occurrences.length })}</p>
      )}
      {occurrences.length > 0 && (
        <div className={detail ? '' : 'wfRefList'}>
          {occurrences.map((r) => (
            <button
              type="button"
              key={r.assemblyId + ':' + r.path}
              className="pdLine"
              title={docs.get(r.assemblyId).doc.name + ' / ' + r.title}
              onClick={() => {
                close?.()
                openAssembly(ctx, r.assemblyId, r.path)
              }}
            >
              <CornerDownRight size={13} />
              <span>
                {detail ? docs.get(r.assemblyId).doc.name + ' / ' : ''}
                {demoLabel(product, r.title)}
              </span>
              <ChevronRight size={13} />
            </button>
          ))}
        </div>
      )}
      {detail &&
        relatedDocs.map((r) => (
          <button
            type="button"
            key={r.doc.id}
            className="pdLine"
            onClick={() => {
              close?.()
              openDoc(r.doc.id)
            }}
          >
            <Link2 size={14} />
            <span>{r.doc.name}</span>
            <small>{tr(kinds[r.kind][0])}</small>
          </button>
        ))}
      {detail && !occurrences.length && !relatedDocs.length && <p>{tr('暂无其他设计引用此文档。')}</p>}
    </div>
  )
}

export function ProductInspector(ctx) {
  const { product, tab, doc, assembly, scope, openDoc, compact, addInstance } = ctx
  const { docs, positions } = index(product)
  const selected = tab.path && assembly && positions(assembly).get(tab.path)
  const target = selected || docs.get(doc?.id)
  if (!target) return null
  const { doc: d, kind, instance: i } = target
  const locked = !!(i || d).locked
  const dialog = (t) => rowDialog(ctx, t, target)
  const canPlace = draggable.includes(kind)
  const shells = kind === 'board' ? product.enclosures.filter((e) => e.boardIds.includes(d.id)) : []
  const Glyph = kinds[kind][1]
  return (
    <div className={'wfDocProps ' + (compact ? 'compact' : 'paneScroll')}>
      <div className="pdBox">
        <div className="pdHeadline">
          <Glyph size={16} />
          <h3>{demoLabel(product, i?.name || d.name)}</h3>
          <Action label={tr('设计历史')} icon={History} onClick={() => dialog('history')} />
          <Action
            label={locked ? tr('解锁') : tr('锁定')}
            icon={locked ? LockKeyhole : LockKeyholeOpen}
            onClick={() => toggleLock(ctx, target)}
          />
        </div>
        {i && (
          <>
            <button className="pdLine" title={tr('查看原始设计')} onClick={() => openDoc(d.id)}>
              <Link2 size={14} />
              <span>{demoLabel(product, d.name)}</span>
              <small>v{d.revision}</small>
              <ArrowUpRight size={14} />
            </button>
            <Facts
              pairs={[
                [
                  tr('定位基准'),
                  selected.owner.instances.find((s) => s.id === i.relativeTo)?.name || tr('装配原点'),
                ],
                [tr('位置'), [i.x, i.y, i.z].map(fmt).join(' / ') + ' mm'],
                [tr('旋转'), [i.rx, i.ry, i.rz].map(fmt).join(' / ') + ' °'],
              ]}
            />
          </>
        )}
        {i && Object.keys(dimensions(d)).length > 0 && (
          <button
            className="btn"
            disabled={locked || assembly.locked || ctx.busy || !!tab.localEdit}
            onClick={() => beginDimensionEdit(ctx, selected)}
          >
            {tr('在装配中编辑尺寸')}
          </button>
        )}
        {!i && !compact && <Metadata doc={d} kind={kind} docs={docs} />}
        <div className="pdGrid">
          <button className="btn" disabled={locked} onClick={() => dialog(i ? 'instance' : 'design')}>
            <Pencil />
            {i ? tr('编辑实例') : tr('编辑设计')}
          </button>
          <button className="btn" onClick={() => dialog('copy')}>
            <Copy />
            {i ? tr('复制实例') : tr('复制设计')}
          </button>
        </div>
        {i && (
          <button className="btn" disabled={locked} onClick={() => dialog('detach')}>
            <Unlink />
            {tr('另存为独立设计')}
          </button>
        )}
        {!i && !!shells.length && (
          <label className="pdInput">
            {tr('适配外壳')}
            <select
              className="field"
              value={scope?.enclosureId || ''}
              onChange={(e) =>
                openDoc(d.id, {
                  view: tab.view,
                  scope: { ...scope, boardId: d.id, enclosureId: e.target.value || null },
                })
              }
            >
              <option value="">{tr('仅 PCB')}</option>
              {shells.map((s) => (
                <option key={s.id} value={s.id}>
                  {demoLabel(product, s.name)}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === 'assembly' && !i && (
          <>
            <button
              className="btn primary"
              disabled={locked}
              onClick={() => addInstance(undefined, d.id)}
            >
              <Plus />
              {tr('添加实例')}
            </button>
            {d.instances.map((item) => (
              <button className="pdLine" key={item.id} onClick={() => openAssembly(ctx, d.id, item.id)}>
                <Box size={13} />
                <span>{demoLabel(product, item.name)}</span>
                <ChevronRight size={13} />
              </button>
            ))}
          </>
        )}
        {kind === 'variant' && (
          <button className="btn" onClick={() => openDoc(d.assemblyId)}>
            <Boxes />
            {tr('查看方案装配')}
          </button>
        )}
        {canPlace && <References {...{ ctx, doc: d }} />}
        {!i && canPlace && index(product).refs(d.id).length > 0 && (
          <button className="btn" onClick={() => dialog('chooseDetach')}>
            <Unlink />
            {tr('另存为独立设计')}
          </button>
        )}
      </div>
    </div>
  )
}

function HistoryDialog({ ctx, doc, close }) {
  const [history, load] = useState(null)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    ctx
      .onHistory(doc.id)
      .then((list) => {
        if (active) load(list)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [doc.id])
  if (!history)
    return (
      <Modal title={tr('设计历史')} close={close}>
        {error || tr('正在加载…')}
      </Modal>
    )
  return <Versions {...{ doc, history, close, busy: ctx.busy, onRestore: ctx.onRestore }} />
}
function DesignChoices({ ctx, types = Object.keys(kinds), close }) {
  const { product, create, onImport } = ctx
  return (
    <div className="wfChoices">
      {types.map((k) => {
        const Glyph = kinds[k][1]
        const need =
          k === 'variant' && !product.assemblies.length
            ? tr('请先创建装配体')
            : ['simulation', 'schematic'].includes(k) && !product.boards.length
              ? tr('请先创建 PCB')
              : ''
        return (
          <button
            className="btn"
            key={k}
            disabled={!!need}
            onClick={() => create(k)}
            title={need || designTitle(k)}
          >
            <Glyph />
            <span>
              {designTitle(k)}
              {need && <small>{need}</small>}
            </span>
          </button>
        )
      })}
      {onImport && (types.length > 2 || types.includes('part')) && (
        <button
          className="btn"
          onClick={() => {
            close?.()
            onImport()
          }}
        >
          <Upload />
          {types.length <= 2 ? tr('导入 STEP / IGES / BREP') : tr('导入已有设计')}
        </button>
      )}
    </div>
  )
}
export function EmptyProject(ctx) {
  return (
    <div className="wfStart">
      <FileBox size={42} />
      <h2>{projectTitle(ctx.product)}</h2>
      <p>{tr('你想从哪里开始设计？')}</p>
      <DesignChoices ctx={ctx} types={['board', 'part', 'assembly']} />
    </div>
  )
}

export function ProductDialogs(ctx) {
  const { dialog: d, setDialog, product, busy, onEdit, openDoc } = ctx
  if (!d) return null
  const close = () => setDialog(null)
  const { type, doc, path, connection } = d
  const { docs, positions, refs } = index(product)
  const kind = d.kind || docs.get(doc?.id)?.kind
  const assembly = d.assemblyId ? docs.get(d.assemblyId)?.doc : ctx.assembly || product.assemblies[0]
  const positionsInAssembly = assembly ? positions(assembly) : new Map()
  const selected = path && positionsInAssembly.get(path)
  const fail = (text) => (
    <Modal title={tr('设计操作')} close={close}>
      <p role="alert" className="notice">
        {text}
      </p>
    </Modal>
  )
  if (type === 'new')
    return (
      <Modal title={tr('新建设计')} close={close}>
        <DesignChoices ctx={ctx} types={d.types} close={close} />
      </Modal>
    )
  if (type === 'history') return <HistoryDialog {...{ ctx, doc, close }} />
  if (type === 'chooseDetach')
    return (
      <Modal title={tr('选择独立修改的实例')} close={close}>
        <p className="muted">{tr('只有所选实例会切换到新的设计副本。')}</p>
        {refs(doc.id).map((r) => (
          <button
            disabled={r.instance.locked || docs.get(r.assemblyId).doc.locked}
            className="pdLine"
            key={r.assemblyId + ':' + r.path}
            onClick={() => rowDialog(ctx, 'detach', r)}
          >
            <Unlink size={14} />
            <span>{docs.get(r.assemblyId).doc.name + ' / ' + r.title}</span>
            {r.instance.locked ? <LockKeyhole size={14} /> : <ChevronRight size={14} />}
          </button>
        ))}
      </Modal>
    )
  if (type === 'refs')
    return (
      <Modal title={tr('引用关系 · ') + doc.name} close={close}>
        <References {...{ ctx, doc, close }} detail />
      </Modal>
    )
  if (d.revision != null && d.revision !== product.revision && !busy)
    return fail(tr('项目已更新，请重新打开编辑窗口。'))
  if (path && !selected) return fail(tr('此实例已移除。'))
  if (type === 'design' && ['schematic', 'simulation'].includes(kind) && !product.boards.length)
    return fail(tr('请先创建 PCB。'))
  if (type === 'design' && kind === 'variant' && !product.assemblies.length)
    return fail(tr('请先创建装配体。'))
  const save = async (ops, note, id) => {
    await onEdit(ops, note)
    if (type === 'design' && id && !doc) openDoc(id)
    if (type === 'instance') openAssembly(ctx, assembly.id, id)
  }
  const form = { close, busy, save }
  if (type === 'design')
    return (
      <DesignForm
        {...form}
        {...{ kind, doc, product, assembly }}
        scope={d.boardId ? { boardId: d.boardId } : ctx.scope}
      />
    )
  if (type === 'insert')
    return (
      <Modal title={tr('插入装配')} close={close}>
        {product.assemblies
          .filter((a) => a.id !== doc.id)
          .map((a) => (
            <button
              key={a.id}
              className="pdLine"
              disabled={a.locked}
              onClick={() => ctx.addInstance(doc.id, a.id)}
            >
              <Boxes size={15} />
              <span>{a.name}</span>
              <ChevronRight size={15} />
            </button>
          ))}
      </Modal>
    )
  if (type === 'instance') {
    if (!assembly) return fail(tr('请先创建装配体。'))
    return <InstanceForm {...form} {...{ docs, assembly, selected, definitionId: d.definitionId }} />
  }
  if (type === 'wire') {
    const boards = [...positionsInAssembly.values()].filter((r) => r.kind === 'board')
    if (boards.length < 2) return fail(tr('请先放置两个 PCB 实例。'))
    return <WireForm {...form} {...{ assembly, connection, boards }} />
  }
  if (type === 'removeWire')
    return (
      <Submit
        {...form}
        destructive
        title={tr('删除连接')}
        button={tr('确认删除')}
        save={() =>
          onEdit(
            [
              {
                op: 'update',
                id: assembly.id,
                patch: { connections: assembly.connections.filter((c) => c.id !== connection.id) },
              },
            ],
            tr('删除跨板连接'),
          )
        }
      >
        {tr('断开这对引脚之间的跨板连接。')}
      </Submit>
    )
  if (!doc) return null
  const base = selected?.instance || doc
  const deleteLabel = path ? tr('删除实例') : tr('删除设计')
  if (type === 'remove') {
    const blocked = !path && refs(doc.id).length + related(product, doc.id).length > 0
    const op = path
      ? { op: 'remove_occurrence', assemblyId: assembly.id, path }
      : { op: 'delete', id: doc.id }
    return (
      <Submit
        {...form}
        title={deleteLabel + ' · ' + base.name}
        destructive
        disabled={blocked}
        button={tr('确认删除')}
        save={async () => {
          await onEdit([op], deleteLabel + ' · ' + base.name)
          if (path) openAssembly(ctx, assembly.id)
        }}
      >
        <p>
          {path
            ? tr('移除此实例及其相关跨板连接，原始设计保留。')
            : blocked
              ? tr('请先移除以下引用，再删除这份设计。')
              : tr('删除此设计，历史版本仍将保留。')}
        </p>
        {blocked && <References {...{ ctx, doc, close }} detail />}
      </Submit>
    )
  }
  const detached = type === 'detach'
  const title = detached
    ? tr('独立化')
    : type === 'rename'
      ? tr('重命名')
      : path
        ? tr('复制实例')
        : tr('复制设计')
  const commit = async (fd) => {
    const name = fd.get('name').trim()
    if (!name) throw Error(tr('请填写名称'))
    if (type === 'rename') return onEdit([opFor(selected || { doc }, { name })], title + ' · ' + name)
    const newId = uid(path && !detached ? 'i' : kind)
    const op = path
      ? {
          assemblyId: assembly.id,
          path,
          newId,
          name,
          op: detached ? 'detach_occurrence' : 'copy_occurrence',
        }
      : { op: 'copy_design', id: doc.id, newId, name }
    if (path && !detached) op.patch = { x: base.x + Number(fd.get('offset')) }
    await onEdit([op], title + ' · ' + name)
    if (path && !detached)
      openAssembly(ctx, assembly.id, path.slice(0, path.lastIndexOf('/') + 1) + newId)
    else openDoc(newId)
  }
  return (
    <Submit
      {...form}
      title={title}
      button={type === 'rename' ? tr('保存') : detached ? tr('确认独立化') : tr('复制')}
      save={commit}
    >
      <Input
        label={tr('名称')}
        name="name"
        maxLength={100}
        autoFocus
        onFocus={(e) => e.target.select()}
        value={
          type === 'rename' ? base.name : (detached ? doc.name : base.name).slice(0, 96) + tr(' 副本')
        }
      />
      {path && type === 'copy' && (
        <>
          <Input
            label={tr('X 偏移')}
            name="offset"
            unit="mm"
            value={(doc.board?.width ?? doc.resolved?.width ?? doc.enclosure?.width ?? 24) + 5}
          />
          <p className="muted">{tr('新实例引用同一份设计，可独立调整位置和方向。')}</p>
        </>
      )}
      {detached && (
        <p className="muted">
          {tr('将「{title}」关联到新建的设计副本。之后修改副本不会影响其他实例。', {
            title: selected.title,
          })}
        </p>
      )}
    </Submit>
  )
}
