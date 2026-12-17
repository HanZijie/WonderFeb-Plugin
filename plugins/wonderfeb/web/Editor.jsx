import { tr, getLocale, demoLabel } from './i18n.mjs'
import { stackOf, boardLayers, layerName, viaLabels, viaSpan } from '../src/stackup.mjs'
import { StackButton } from './StackEditor.jsx'
import { PointToggle } from './PointMode.jsx'
import { useViewField, restorePath } from './viewState.mjs'
import React, { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownRight,
  ChevronDown,
  CircleDot,
  CirclePlus,
  Hand,
  Layers,
  Maximize,
  Minus,
  MousePointer2,
  Plus,
  RotateCw,
  Route,
  Ruler,
  Trash2,
  X,
} from 'lucide-react'
import { move, remove } from '../src/operations.mjs'
import {
  allPins,
  closestPin,
  closestTrack,
  connect,
  drawingLimits,
  editBend,
  extendRoute,
  hasSymbol,
  newTraceId,
  placeVia,
  round,
  samePoint,
  snapped,
} from './editorTools.mjs'
import BoardDrawing, { copper } from './Board.jsx'
import SchematicDrawing from './Schematic.jsx'
import './editor.css'

const Board = memo(BoardDrawing),
  Schematic = memo(SchematicDrawing)
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))

function position(project, ref, x, y, schematic) {
  return schematic
    ? {
        ...project,
        components: project.components.map((c) => (c.ref === ref ? { ...c, sx: x, sy: y } : c)),
      }
    : move(project, ref, x, y)
}

function Tool({ icon: Icon, title, ariaLabel, label, active, onClick, disabled, danger }) {
  return (
    <button
      type="button"
      className={'bl-tool' + (active ? ' is-active' : '') + (danger ? ' bl-danger' : '')}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={ariaLabel ?? title}
      aria-pressed={active}
    >
      <Icon size={16} strokeWidth={1.8} />
      {label && <span>{label}</span>}
    </button>
  )
}

function RulerLine({ from, to, scale }) {
  const dx = (to[0] - from[0]) * scale,
    dy = (to[1] - from[1]) * scale
  const distance = Math.hypot(dx, dy) / scale
  return (
    <g transform={`translate(${from}) scale(${1 / scale})`} pointerEvents="none">
      <g stroke="#e3f28b" strokeWidth="1.6" fill="#334543">
        <path d={`M0 0L${dx} ${dy}`} />
        <circle r="3" />
        <circle cx={dx} cy={dy} r="3" />
      </g>
      <rect x={dx / 2 - 50} y={dy / 2 - 30} width="100" height="23" rx="5" fill="#e3f28b" />
      <text
        x={dx / 2}
        y={dy / 2 - 18.5}
        fill="#25302a"
        textAnchor="middle"
        fontSize="12"
        dominantBaseline="central"
      >
        {distance.toFixed(3)} mm
      </text>
    </g>
  )
}

function Grid({ uid, size, scale, schematic }) {
  let step = size
  while (step * scale < 9) step *= 2
  const color = schematic ? '#b0b8b1' : '#557079'
  return (
    <defs>
      <pattern
        id={uid + 'grid'}
        width={step * 5}
        height={step * 5}
        patternUnits="userSpaceOnUse"
        x={-step * 0.5}
        y={-step * 0.5}
      >
        {Array.from({ length: 25 }, (_, i) => (
          <circle
            key={i}
            cx={((i % 5) + 0.5) * step}
            cy={(Math.floor(i / 5) + 0.5) * step}
            r={(i ? 0.84 : 1.15) / scale}
            fill={color}
            opacity={i ? 0.5 : 0.86}
          />
        ))}
      </pattern>
    </defs>
  )
}

function Stage({
  viewState,
  tab,
  onTool,
  onDragPreview,
  jump,
  project,
  sheet,
  onSheet,
  onChange,
  selected,
  onSelect,
  onAdd,
  issues = [],
  onMessage,
  mode,
}) {
  const schematic = mode === 'schematic'
  const uid = 'ed' + useId().replace(/[^A-Za-z0-9]/g, '')
  const root = useRef(null),
    canvas = useRef(null),
    gesture = useRef(null)
  const lastHandle = useRef(null)
  const [viewport, setViewport] = useState([900, 650])
  const [width, height] = viewport
  const startup = tab?.preset?.view === mode ? tab.preset : null
  const [tool, setTool] = useViewField(viewState, mode, 'tool', startup?.tool ?? 'select')
  const [menu, setMenu] = useState(false)
  const [chosenLayer, setLayer] = useViewField(viewState, mode, 'layer', startup?.layer ?? 'F')
  const ids = useMemo(() => boardLayers(project.board), [project.board]),
    multi = ids.length > 2
  const layer = ids.includes(chosenLayer) ? chosenLayer : 'F'
  const [towards, setTowards] = useState('B'),
    [micro, setMicro] = useState(false)
  const [viaNext, setViaNext] = useState(false)
  const [lineWidth, setLineWidth] = useViewField(
    viewState,
    mode,
    'lineWidth',
    Math.max(0.35, project.board.minWidth),
  )
  const [grid, setGrid] = useViewField(viewState, mode, 'grid', schematic ? 2 : 0.25)
  const [layerFlags, setLayers] = useViewField(viewState, mode, 'layers', {})
  const layers = useMemo(
    () => ({
      grid: true,
      ...Object.fromEntries(ids.map((k) => [k, true])),
      air: true,
      silk: true,
      bodies: true,
      issues: true,
      ...startup?.layers,
      ...layerFlags,
    }),
    [ids, startup?.layers, layerFlags],
  )
  const [cursor, setCursor] = useState(null)
  const [draft, setDraft] = useState(null)
  useLayoutEffect(() => {
    onTool?.(tool)
  }, [tool])
  useLayoutEffect(() => {
    if (!schematic) onDragPreview?.(draft)
  }, [draft])
  const [route, writeRoute] = useViewField(viewState, mode, 'route', null)
  const routeHistory = useRef(null)
  const [merge, setMerge] = useState(null)
  const [reverse, setReverse] = useViewField(viewState, mode, 'reverse', false)
  const [ruler, setRuler] = useState(null)
  const [camera, setCamera] = useViewField(viewState, mode, 'camera', null)
  const [grabbing, setGrabbing] = useState(false)
  // Restrict drawing and hit-testing to the sheet. Every edit still operates
  // on the full PCB so out-of-sheet components and routing are preserved.
  const page = useMemo(() => (schematic && sheet ? new Set(sheet.refs) : null), [schematic, sheet])
  const subset = (source) =>
    page ? { ...source, components: source.components.filter((c) => page.has(c.ref)) } : source
  const drawing = useMemo(() => subset(project), [project, page])
  const current = draft ? subset(draft) : drawing
  const component = drawing.components.find((c) => c.ref === selected && (!schematic || hasSymbol(c)))
  const trace = !schematic && project.traces.find((t) => t.id === selected)
  const pins = useMemo(() => allPins(drawing, schematic), [drawing, schematic])
  const path = useMemo(() => {
    if (tool !== 'route') return null
    const restored = restorePath(route, project, pins, schematic, sheet, layer)
    if (restored && route === routeHistory.current?.snapshot)
      restored.previous = routeHistory.current.previous
    return restored
  }, [route, tool, project, pins, schematic, sheet, layer])
  function setPath(next) {
    if (!next) {
      routeHistory.current = null
      if (route) writeRoute(null)
      return
    }
    const { ref, index, traceId } = next.start
    const snapshot = {
      revision: next.afterVia ?? project.revision,
      boardId: project.scope?.boardId ?? '',
      sheet: schematic ? (sheet?.id ?? '') : '',
      points: next.points,
      ref,
      index,
      traceId,
    }
    writeRoute(snapshot)
    routeHistory.current = { snapshot: viewState?.get(mode)?.route ?? snapshot, previous: next.previous }
  }
  const marks = useMemo(() => {
    const marks = Object.create(null)
    if (layers.issues)
      for (const item of issues) {
        if (item.domain !== (schematic ? 'ERC' : 'DRC')) continue
        for (const ref of item.refs) if (marks[ref] !== 'error') marks[ref] = item.severity
      }
    return marks
  }, [issues, layers.issues, schematic])

  useLayoutEffect(() => {
    const resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setViewport([width, height])
    })
    resize.observe(root.current)
    return () => resize.disconnect()
  }, [])

  const limits = useMemo(() => drawingLimits(drawing, schematic), [drawing, schematic])
  const [left, top, right, bottom] = limits
  const fit = Math.max(
    0.0001,
    Math.min(
      Math.max(40, width - (schematic ? 30 : 104)) / Math.max(1, right - left),
      Math.max(40, height - (schematic ? 130 : 172)) / Math.max(1, bottom - top),
      schematic ? 6 : 100,
    ),
  )
  const {
    x: cx,
    y: cy,
    scale,
  } = camera || {
    x: (left + right) / 2 - (schematic ? 0 : 12 / fit),
    y: (top + bottom) / 2 - (schematic ? 0 : 14) / fit,
    scale: fit,
  }
  const tx = width / 2 - cx * scale,
    ty = height / 2 - cy * scale
  const canvasPoint = (e) => {
    const b = canvas.current.getBoundingClientRect()
    return [(e.clientX - b.left - tx) / scale, (e.clientY - b.top - ty) / scale]
  }
  const zoom = useCallback(
    (factor, x = width / 2, y = height / 2) => {
      const next = clamp(scale * factor, fit / 6, Math.max(fit * 20, 100))
      setCamera({
        x: cx + (x - width / 2) * (1 / scale - 1 / next),
        y: cy + (y - height / 2) * (1 / scale - 1 / next),
        scale: next,
      })
    },
    [cx, cy, scale, width, height, fit],
  )
  useLayoutEffect(() => {
    const svg = canvas.current
    function wheel(e) {
      e.preventDefault()
      if (gesture.current) return
      const rect = svg.getBoundingClientRect()
      zoom(
        Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -130, 130) * 0.0028),
        e.clientX - rect.left,
        e.clientY - rect.top,
      )
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [zoom])
  useLayoutEffect(() => {
    setDraft(null)
    gesture.current = null
    setGrabbing(false)
    setMerge(null)
    setViaNext(false)
    // A new revision invalidates the route unless a via advanced its anchor.
    if (route && route.revision !== project.revision) routeHistory.current = null
  }, [project.revision])
  const firstLayout = useRef(true)
  useLayoutEffect(() => {
    if (!firstLayout.current) setCamera(null)
    firstLayout.current = false
  }, [
    project.components.filter((c) => c.kind !== 'VIA').length,
    project.board.width,
    project.board.depth,
  ])

  useLayoutEffect(() => {
    if (!jump || jump.ref !== selected) return
    const pt = component
      ? schematic
        ? [component.sx, component.sy]
        : [component.x, component.y]
      : trace?.points?.[0]
    if (pt) setCamera({ x: pt[0], y: pt[1], scale: Math.max(fit * 1.7, scale) })
  }, [jump])

  function activateLayer(id) {
    setLayer(id)
    const isolated = ids.every((k) => k === layer || !layers[k])
    setLayers({ ...layers, ...(isolated ? { [layer]: false } : {}), [id]: true })
  }
  const opposite = ids.includes(towards) && towards !== layer ? towards : layer === 'F' ? 'B' : 'F'
  const adjacent = multi && Math.abs(ids.indexOf(layer) - ids.indexOf(opposite)) === 1
  const span = viaSpan(project.board, layer, opposite, adjacent && micro ? 'micro' : undefined)
  const landing = useMemo(
    () => (schematic ? pins : pins.filter((p) => p.layers?.includes(layer))),
    [pins, schematic, layer],
  )
  const insertingVia = tool === 'via' || (tool === 'route' && path && viaNext)
  function anchor(point, via = insertingVia) {
    const pin = closestPin(tool === 'measure' ? pins : landing, point, scale, schematic)
    if (pin || schematic || tool === 'measure') return pin
    const track = layers[layer] && closestTrack(project.traces, point, scale, layer)
    return (
      track || (via && layers[opposite] && closestTrack(project.traces, point, scale, opposite)) || null
    )
  }
  const hover =
    cursor && (tool === 'route' || tool === 'measure' || tool === 'via') ? anchor(cursor) : null
  const target = hover?.point || (cursor ? snapped(cursor, grid) : null)
  const highlightNet = path?.start.net || hover?.net || trace?.net || ''
  const draw = { project: current, selected, highlightNet, issues: marks }
  function cancelDrag() {
    gesture.current = null
    setDraft(null)
    setGrabbing(false)
  }
  function switchTool(next) {
    cancelDrag()
    setPath(null)
    setMerge(null)
    setRuler(null)
    setTool(next)
    setViaNext(false)
    setMenu(false)
    root.current.focus({ preventScroll: true })
    if (next === 'route') setLayers(() => ({ ...layers, [layer]: true }))
  }
  function dropVia(point) {
    if (!point) return onMessage(tr('请先把光标移到过孔位置'))
    const hit = anchor(point, true)
    const at = hit?.point || snapped(point, grid)
    try {
      const leg = path && { path, layer, width: lineWidth, reverse }
      const { next, pin } = placeVia(
        project,
        at,
        hit?.net || path?.start.net || '',
        leg,
        multi ? span : {},
      )
      if (onChange(next, (leg ? tr('走线换层 · ') : tr('放置过孔 ')) + pin.ref) === false) return
      onSelect(pin.ref)
      setViaNext(false)
      if (leg) {
        setCamera({ x: cx, y: cy, scale })
        setTowards(layer)
        setLayer(opposite)
        setLayers({ ...layers, [opposite]: true })
        setPath({ start: pin, points: [pin.point], afterVia: project.revision + 1 })
      } else if (!pin.net) onMessage(tr('过孔已放置，可在属性面板指定网络'))
    } catch (error) {
      onMessage(tr(error.message))
    }
  }
  function viaTool() {
    if (tool === 'route' && path) {
      setViaNext(!viaNext)
      root.current.focus({ preventScroll: true })
    } else switchTool(tool === 'via' ? 'select' : 'via')
  }
  function routeClick(point, pin) {
    if (merge) return
    if (!pin) {
      if (!path || schematic)
        return onMessage(schematic ? tr('请选择元件引脚') : tr('请从焊盘或同层走线开始布线'))
      const end = snapped(point, grid)
      if (samePoint(path.points.at(-1), end)) return
      setPath({ ...path, points: extendRoute(path.points, end, reverse), previous: path })
      return
    }
    if (!schematic && !pin.traceId && !pin.layers?.includes(layer))
      return onMessage(tr('焊盘未连接当前层，请先切换铜层或放置过孔'))
    if (!path) {
      setPath({ start: pin, points: [pin.point] })
      onSelect(pin.ref || pin.traceId)
      return
    }
    const { start, points } = path
    if (start.ref && start.ref === pin.ref && start.index === pin.index) {
      setPath(null)
      return
    }
    if (start.net && pin.net && start.net !== pin.net) {
      if (schematic) setMerge(pin)
      else onMessage(tr('网络不同，请先在原理图中确认连接'))
      return
    }
    if (schematic) {
      if (start.net && start.net === pin.net) onMessage(tr('两个引脚已在同一网络'))
      else {
        const next = connect(project, start, pin)
        if (onChange(next, tr('连接引脚')) === false) return
        onMessage(tr('已连接到 ') + next.components.find((c) => c.ref === pin.ref).pads[pin.index].net)
      }
      onSelect(pin.ref || pin.traceId)
    } else {
      const final = extendRoute(points, pin.point, reverse)
      if (final.length < 2) return onMessage(tr('起点与终点重合'))
      const id = newTraceId(project)
      if (
        onChange(
          connect(project, start, pin, { id, points: final, width: lineWidth, layer }),
          tr('布线 ') + id,
        ) === false
      )
        return
      onSelect(id)
    }
    setPath(null)
  }

  function pointerDown(e) {
    if (e.button !== 0 && e.button !== 1) return
    if (gesture.current || merge) return
    e.preventDefault()
    root.current.focus({ preventScroll: true })
    setMenu(false)
    const point = canvasPoint(e)
    setCursor(point)
    const pan = tool === 'pan' || e.button === 1
    if (!pan && insertingVia) return dropVia(point)
    if (!pan && (tool === 'route' || tool === 'measure')) {
      const pin = anchor(point)
      if (tool === 'route') routeClick(point, pin)
      else {
        const end = pin?.point || snapped(point, grid)
        setRuler(!ruler || ruler.to ? { from: end } : { ...ruler, to: end })
      }
      return
    }
    const ref = e.target.closest('[data-ref]')?.dataset.ref
    const hitTrace = e.target.closest('[data-trace]')?.dataset.trace
    const item = !pan && project.components.find((c) => c.ref === ref)
    if (!pan) onSelect(ref || hitTrace || null)
    let bend = null
    if (!pan && hitTrace) {
      const trace = project.traces.find((t) => t.id === hitTrace)
      const handle = e.target.closest('[data-bend]')?.dataset.bend
      const anchor = closestTrack([trace], point, scale, trace.layer)
      if (handle) bend = { id: hitTrace, index: +handle, insert: false }
      else if (anchor) bend = { id: hitTrace, index: anchor.segment, insert: true }
      else return
    }
    canvas.current.setPointerCapture(e.pointerId)
    gesture.current = { id: e.pointerId, start: [e.clientX, e.clientY], cx, cy, scale, item, bend }
    if (!item && !bend) setGrabbing(true)
  }
  function pointerMove(e) {
    setCursor(canvasPoint(e))
    const drag = gesture.current
    if (!drag || drag.id !== e.pointerId) return
    const dx = e.clientX - drag.start[0],
      dy = e.clientY - drag.start[1]
    if (!drag.moved && Math.hypot(dx, dy) < 3) return
    drag.moved = true
    if (drag.bend) {
      const { id, index, insert } = drag.bend
      const target = snapped(canvasPoint(e), e.altKey ? 0.001 : grid)
      drag.preview = editBend(project, id, index, target, insert)
      setDraft(drag.preview)
      return
    }
    if (!drag.item) {
      setCamera({ x: drag.cx - dx / drag.scale, y: drag.cy - dy / drag.scale, scale: drag.scale })
      return
    }
    const c = drag.item
    const [x, y] = schematic ? [c.sx, c.sy] : [c.x, c.y]
    const end = snapped([x + dx / drag.scale, y + dy / drag.scale], e.altKey ? 0.001 : grid)
    drag.preview = position(project, c.ref, ...end, schematic)
    setDraft(drag.preview)
  }
  function pointerUp(e) {
    const drag = gesture.current
    if (!drag || drag.id !== e.pointerId) return
    // Pointer capture redirects click events to the SVG, so identify the handle
    // using its pointer-down record instead of the browser's dblclick target.
    if (drag.bend && !drag.bend.insert && !drag.moved) {
      const { id, index } = drag.bend
      const now = e.timeStamp
      const previous = lastHandle.current
      if (previous && previous.id === id && previous.index === index && now - previous.time < 430) {
        onChange(editBend(project, id, index, null), tr('移除拐点 ') + id)
        lastHandle.current = null
      } else lastHandle.current = { id, index, time: now }
    } else lastHandle.current = null
    if (drag.preview && drag.preview !== project) {
      setCamera({ x: drag.cx, y: drag.cy, scale: drag.scale })
      onChange(
        drag.preview,
        drag.bend
          ? tr('调整走线 ') + drag.bend.id
          : (schematic ? tr('移动符号 ') : tr('移动元件 ')) + drag.item.ref,
      )
    }
    cancelDrag()
  }
  function rotate() {
    if (component && !schematic)
      onChange(
        move(project, component.ref, component.x, component.y, component.rotation + 90),
        tr('旋转 ') + component.ref,
      )
  }
  function erase() {
    if (!component && !trace) return
    onChange(remove(project, selected), tr('删除 ') + selected)
    onSelect(null)
  }
  function keyDown(e) {
    if (e.shiftKey && e.key.toLowerCase() === 'f') return
    if (e.metaKey || e.ctrlKey || e.altKey || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName))
      return
    const key = e.key.toLowerCase()
    const arrows = { arrowup: [0, -1], arrowdown: [0, 1], arrowleft: [-1, 0], arrowright: [1, 0] }
    if (key === 'escape') {
      if (menu) setMenu(false)
      else if (viaNext) setViaNext(false)
      else if (path) {
        setMerge(null)
        setPath(null)
      } else switchTool('select')
    } else if (gesture.current || merge) return
    else if (key === 'w') switchTool('route')
    else if (key === 'h') switchTool('pan')
    else if (key === 'v' && !schematic && tool === 'route' && path) {
      if (!e.repeat) dropVia(cursor)
    } else if (key === 'v' && !schematic && e.shiftKey) viaTool()
    else if (key === 'v') switchTool('select')
    else if (key === 'm' && !schematic) switchTool('measure')
    else if (key === 'a') {
      switchTool('select')
      onAdd()
    } else if (key === 'f') setCamera(null)
    else if (key === '/' && !schematic) setReverse((v) => !v)
    else if (key === 'delete' || key === 'backspace') {
      if (path) {
        setPath(
          path.previous ??
            (path.points.length > 1 ? { start: path.start, points: path.points.slice(0, -1) } : null),
        )
        setViaNext(false)
      } else if (tool === 'select') erase()
    } else if (key === 'r' && tool === 'select') rotate()
    else if (key === '+' || key === '=') zoom(1.25)
    else if (key === '-') zoom(0.8)
    else if (arrows[key] && component && tool === 'select') {
      const [dx, dy] = arrows[key],
        step = grid * (e.shiftKey ? 10 : 1)
      const [x, y] = schematic ? [component.sx, component.sy] : [component.x, component.y]
      setCamera({ x: cx, y: cy, scale })
      onChange(
        position(project, selected, round(x + dx * step), round(y + dy * step), schematic),
        tr('移动 ') + selected,
      )
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  const toolLabels = schematic
    ? { grid: tr('网格'), issues: tr('ERC 标记') }
    : {
        ...Object.fromEntries(
          stackOf(project.board).copper.map((l) => [
            l.id,
            l.name !== l.id + '.Cu'
              ? l.id + ' · ' + l.name
              : l.id === 'F'
                ? tr('顶层铜箔')
                : l.id === 'B'
                  ? tr('底层铜箔')
                  : l.name,
          ]),
        ),
        silk: tr('丝印'),
        bodies: tr('元件本体'),
        air: tr('飞线'),
        grid: tr('网格'),
        issues: tr('DRC 标记'),
      }
  const info = insertingVia
    ? path
      ? tr('点击放置过孔并切换铜层')
      : tr('点击放置过孔，可吸附到走线')
    : tool === 'measure'
      ? ruler?.to
        ? tr('点击开始下一次测量')
        : ruler
          ? tr('点击终点')
          : tr('点击起点测量距离')
      : tool === 'route'
        ? path
          ? schematic
            ? tr('选择目标引脚')
            : tr('点击焊盘或走线完成 · V 过孔换层')
          : schematic
            ? tr('依次点击两个引脚连接网络')
            : tr('点击焊盘或同层走线开始布线')
        : ''
  return (
    <div
      ref={root}
      tabIndex={0}
      className={
        'bl-editor ' +
        (schematic ? 'bl-sch' : 'bl-pcb') +
        ' bl-' +
        tool +
        (grabbing ? ' is-grabbing' : '')
      }
      onKeyDown={keyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false)
      }}
      aria-label={schematic ? tr('原理图编辑器') : tr('PCB 编辑器')}
    >
      <svg
        className="bl-surface"
        ref={canvas}
        width="100%"
        height="100%"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onPointerLeave={() => setCursor(null)}
        onContextMenu={(e) => {
          e.preventDefault()
          switchTool('select')
        }}
      >
        <g transform={`translate(${tx} ${ty}) scale(${scale})`}>
          <Grid uid={uid} scale={scale} size={grid} schematic={schematic} />
          {layers.grid && (
            <rect
              x={-tx / scale}
              y={-ty / scale}
              width={width / scale}
              height={height / scale}
              fill={'url(#' + uid + 'grid)'}
            />
          )}
          {schematic ? (
            <Schematic {...draw} locale={getLocale()} />
          ) : (
            <Board
              {...draw}
              locale={getLocale()}
              activeLayer={layer}
              handles={tool === 'select'}
              uid={uid}
              layers={layers}
              scale={scale}
            />
          )}
          {path && (
            <g pointerEvents="none" data-route-draft="">
              <polyline
                points={(target
                  ? schematic
                    ? [path.start.point, [target[0], path.start.point[1]], target]
                    : extendRoute(path.points, target, reverse)
                  : path.points
                ).join(' ')}
                fill="none"
                stroke={schematic ? '#0b9474' : copper[layer]}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={schematic ? 0.7 : lineWidth}
                strokeDasharray={schematic ? '2 1' : undefined}
              />
              <circle
                cx={path.start.point[0]}
                cy={path.start.point[1]}
                r={4 / scale}
                fill={schematic ? '#0b9474' : '#b3ffcf'}
              />
            </g>
          )}
          {insertingVia && target && (
            <g transform={`translate(${target})`} pointerEvents="none">
              <circle r=".5" fill="#ffdc85" stroke="#eefff7" strokeWidth={1.2 / scale} />
              <circle r=".2" fill="#15252d" />
            </g>
          )}
          {hover && (
            <circle
              cx={hover.point[0]}
              cy={hover.point[1]}
              r={Math.max(7 / scale, (hover.diameter || 2) / 2 + 0.2)}
              fill="none"
              stroke={schematic ? '#177964' : '#95ffdf'}
              strokeWidth={2 / scale}
              pointerEvents="none"
            />
          )}
          {ruler && (ruler.to || target) && (
            <RulerLine from={ruler.from} to={ruler.to || target} scale={scale} />
          )}
        </g>
      </svg>
      <PointToggle />
      <div className="bl-float bl-bar" role="toolbar" aria-label={tr('画布工具')}>
        <Tool
          icon={MousePointer2}
          title={tr('选择与移动 (V)')}
          active={tool === 'select'}
          onClick={() => switchTool('select')}
        />
        <Tool
          icon={Hand}
          title={tr('平移 (H)')}
          active={tool === 'pan'}
          onClick={() => switchTool('pan')}
        />
        <i />
        <Tool
          icon={CirclePlus}
          label={tr('元件')}
          title={tr('添加元件 (A)')}
          ariaLabel={tr('添加元件')}
          onClick={() => {
            switchTool('select')
            onAdd()
          }}
        />
        <Tool
          icon={Route}
          label={schematic ? tr('连线') : tr('布线')}
          title={schematic ? tr('连接引脚 (W)') : tr('交互布线 (W)')}
          active={tool === 'route'}
          onClick={() => switchTool(tool === 'route' ? 'select' : 'route')}
        />
        {!schematic && (
          <Tool
            icon={CircleDot}
            title={path ? tr('放置过孔并换层 (V)') : tr('放置过孔 (Shift+V)')}
            active={!!insertingVia}
            onClick={viaTool}
          />
        )}
        {!schematic && (
          <Tool
            icon={Ruler}
            title={tr('测量距离 (M)')}
            active={tool === 'measure'}
            onClick={() => switchTool(tool === 'measure' ? 'select' : 'measure')}
          />
        )}
        <i />
        {!schematic && (
          <Tool
            icon={RotateCw}
            title={tr('顺时针旋转 90° (R)')}
            disabled={!component || !!path || component.kind === 'VIA' || component.kind === 'HOLE'}
            onClick={rotate}
          />
        )}
        <Tool
          icon={Trash2}
          title={tr('删除所选对象 (Delete)')}
          disabled={!(component || trace) || !!path}
          danger
          onClick={erase}
        />
        <i />
        <Tool
          icon={Layers}
          label={schematic ? tr('显示') : tr('图层')}
          title={tr('显示设置')}
          active={menu}
          onClick={() => setMenu(!menu)}
        />
        {menu && (
          <div
            className="bl-float bl-layers"
            style={{
              maxHeight: Math.max(100, height - 110),
              overflowY: 'auto',
              width: multi ? 204 : 166,
            }}
          >
            {!schematic && <StackButton project={project} onChange={onChange} />}
            {!schematic && multi && (
              <>
                <label className="wfLayerActive">
                  {tr('当前层')}
                  <select disabled={!!path} value={layer} onChange={(e) => activateLayer(e.target.value)}>
                    {ids.map((id) => (
                      <option key={id} value={id}>
                        {id}.Cu
                      </option>
                    ))}
                  </select>
                </label>
                <div className="wfLayerQuick">
                  <button
                    type="button"
                    onClick={() =>
                      setLayers({ ...layers, ...Object.fromEntries(ids.map((k) => [k, k === layer])) })
                    }
                  >
                    {tr('仅 ')}
                    {layer}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setLayers({ ...layers, ...Object.fromEntries(ids.map((k) => [k, true])) })
                    }
                  >
                    {tr('全部显示')}
                  </button>
                </div>
              </>
            )}
            {Object.entries(toolLabels).map(([key, name]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={layers[key]}
                  disabled={tool === 'route' && key === layer}
                  onChange={() => setLayers({ ...layers, [key]: !layers[key] })}
                />
                <span title={name}>{name}</span>
                {copper[key] && <b style={{ background: copper[key] }} />}
              </label>
            ))}
          </div>
        )}
      </div>
      {(tool === 'route' || (tool === 'via' && multi)) && !schematic && (
        <div className="bl-float bl-routing">
          <label>
            {tr('铜层')}
            <select value={layer} disabled={!!path} onChange={(e) => activateLayer(e.target.value)}>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {id === 'F' || id === 'B' ? tr(layerName(id)) : id + '.Cu'}
                </option>
              ))}
            </select>
          </label>
          {multi && (
            <>
              <label>
                {tr('转至')}
                <select value={opposite} onChange={(e) => setTowards(e.target.value)}>
                  {ids
                    .filter((id) => id !== layer)
                    .map((id) => (
                      <option key={id} value={id}>
                        {id}.Cu
                      </option>
                    ))}
                </select>
              </label>
              {adjacent && (
                <label>
                  <input type="checkbox" checked={micro} onChange={(e) => setMicro(e.target.checked)} />
                  {tr('微孔')}
                </label>
              )}
              {!adjacent && <span>{tr(viaLabels[span.type])}</span>}
            </>
          )}
          {tool === 'route' && (
            <>
              <label>
                {tr('线宽')}
                <select value={lineWidth} onChange={(e) => setLineWidth(+e.target.value)}>
                  {[
                    ...new Set([
                      project.board.minWidth,
                      0.15,
                      0.2,
                      0.25,
                      0.3,
                      0.35,
                      0.4,
                      0.5,
                      0.65,
                      0.8,
                      1,
                      1.5,
                      2,
                      3,
                    ]),
                  ]
                    .sort((a, b) => a - b)
                    .map((n) => (
                      <option key={n} value={n}>
                        {n} mm
                      </option>
                    ))}
                </select>
              </label>
              <Tool
                icon={ArrowDownRight}
                title={tr('切换拐角方向 (/)')}
                active={reverse}
                onClick={() => setReverse(!reverse)}
              />
            </>
          )}
        </div>
      )}
      {schematic && (project.sheets?.length > 1 || sheet) && (
        <select
          className="bl-float bl-sheet"
          aria-label={tr('原理图分页')}
          value={sheet?.id ?? ''}
          onChange={(e) => {
            onSheet(e.target.value)
            onSelect(null)
          }}
        >
          <option value="">{tr('全部元件')}</option>
          {project.sheets.map((s) => (
            <option key={s.id} value={s.id}>
              {s.parentId ? '↳ ' : ''}
              {demoLabel(project, s.name)} · {s.refs.length}
            </option>
          ))}
        </select>
      )}
      {schematic && !drawing.components.some(hasSymbol) && (
        <div className="bl-empty">
          <button className="btn" onClick={onAdd}>
            <CirclePlus size={16} />
            {tr('添加第一个元件')}
          </button>
        </div>
      )}
      {merge && path && (
        <div className="bl-float bl-merge">
          <div>
            {tr('将网络 ')}
            <strong>{merge.net}</strong>
            {tr(' 的全部引脚与走线并入 ')}
            <strong>{path.start.net}</strong>？
          </div>
          <span>
            <button className="btn" onClick={() => setMerge(null)}>
              {tr('取消')}
            </button>
            <button
              className="btn primary"
              onClick={() => {
                onChange(connect(project, path.start, merge), tr('合并网络'))
                switchTool('select')
              }}
            >
              {tr('合并网络')}
            </button>
          </span>
        </div>
      )}
      {info && !merge && (
        <div className="bl-float bl-hint">
          {path?.start.net && <b>{path.start.net}</b>}
          {info}
          <Tool icon={X} title={tr('结束工具 (Esc)')} onClick={() => switchTool('select')} />
        </div>
      )}
      <div className="bl-status">
        <label className="bl-grid">
          {tr('吸附')}
          <select
            aria-label={tr('吸附步长')}
            value={grid}
            onChange={(e) => {
              setGrid(+e.target.value)
              root.current.focus()
            }}
          >
            {(schematic ? [0.5, 1, 2, 5] : [0.05, 0.1, 0.25, 0.5, 1, 1.27, 2.54]).map((n) => (
              <option key={n} value={n}>
                {n}
                {!schematic ? ' mm' : ''}
              </option>
            ))}
          </select>
          <ChevronDown size={12} />
        </label>
        {cursor && (
          <span className="bl-coord">
            {hover && (hover.traceId || hover.ref + '.' + (hover.index + 1)) + ' · '}X{' '}
            {cursor[0].toFixed(2)} &nbsp; Y {cursor[1].toFixed(2)}
            {!schematic ? ' mm' : ''}
          </span>
        )}
        {!cursor && !schematic && (
          <span className="bl-coord">
            {multi ? (
              <>
                <b style={{ background: copper[layer] }} />
                {layer}.Cu · {ids.length}
                {tr(' 层')}
              </>
            ) : (
              <>
                <b style={{ background: copper.F }} />
                {tr('顶层')}
                <b style={{ background: copper.B }} />
                {tr('底层')}
              </>
            )}
          </span>
        )}
        {!cursor && schematic && <span className="bl-coord">{tr('同名网络相连')}</span>}
      </div>
      <div className="bl-float bl-zoom">
        <Tool icon={Minus} title={tr('缩小 (-)')} onClick={() => zoom(0.8)} />
        <button title={tr('适应窗口 (F)')} className="bl-ratio" onClick={() => setCamera(null)}>
          {Math.round((scale / fit) * 100)}%
        </button>
        <Tool icon={Plus} title={tr('放大 (+)')} onClick={() => zoom(1.25)} />
        <i />
        <Tool icon={Maximize} title={tr('适应窗口 (F)')} onClick={() => setCamera(null)} />
      </div>
    </div>
  )
}

export default function Editor(props) {
  return (
    <Stage
      key={
        props.project.id + '_' + props.mode + (props.mode === 'schematic' ? props.sheet?.id || '' : '')
      }
      {...props}
    />
  )
}
