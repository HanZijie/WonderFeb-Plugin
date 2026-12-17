import { tr } from './i18n.mjs'
import { boardLayers, innerIds, padLayers, spanOf, layerName, viaLabels } from '../src/stackup.mjs'
import { filledZones } from '../src/pours.mjs'
import { outlinePoints, capsulePoints } from '../src/outline.mjs'
import React, { useMemo } from 'react'
import { bounds, padAt } from '../src/geometry.mjs'
import { ratsnest } from '../src/analysis.mjs'

export const copper = {
  F: '#ffad62',
  B: '#76b7ff',
  ...Object.fromEntries(innerIds.map((l, i) => [l, 'hsl(' + ((155 + i * 137.508) % 360) + ' 80% 69%)'])),
}

function silkLabels(components, scale, board) {
  const boxes = components.map((c) => {
    const b = bounds(c)
    for (const p of c.pads) {
      const [x, y] = padAt(c, p)
      b.left = Math.min(b.left, x - p.diameter / 2)
      b.top = Math.min(b.top, y - p.diameter / 2)
      b.right = Math.max(b.right, x + p.diameter / 2)
      b.bottom = Math.max(b.bottom, y + p.diameter / 2)
    }
    return b
  })
  const font = Math.min(1.8, Math.max(1.02, 10.5 / scale))
  return components.map((c, i) => {
    if (c.kind === 'VIA') return null
    const { left, right, top, bottom } = boxes[i]
    const hw = (c.ref.length * 0.32 + 0.12) * font
    const hh = font * 0.58
    const choices = [
      [c.x, top - hh - 0.45],
      [c.x, bottom + hh + 0.45],
      [left - hw - 0.5, c.y],
      [right + hw + 0.5, c.y],
    ]
    function penalty([x, y]) {
      const outside = x - hw < 0 || y - hh < 0 || x + hw > board.width || y + hh > board.depth
      const overlap = boxes.some(
        (b) => b.left < x + hw && b.right > x - hw && b.top < y + hh && b.bottom > y - hh,
      )
      return (outside ? 1 : 0) + (overlap ? 2 : 0)
    }
    const [x, y] = choices.sort((a, b) => penalty(a) - penalty(b))[0]
    boxes.push({ left: x - hw, right: x + hw, top: y - hh, bottom: y + hh })
    return { x, y, font }
  })
}

function Dimension({ length, scale, label }) {
  const size = length * scale
  const gap = (label.length + 1) * 3.6
  return (
    <g transform={'scale(' + 1 / scale + ')'} stroke="#8ba3ac" strokeWidth="1">
      {size > gap * 2 + 14 && (
        <path
          d={`M0 -5V-32 M${size} -5V-32 M0 -24H${size / 2 - gap} M${size / 2 + gap} -24H${size} M-4 -20L4 -28 M${size - 4} -20L${size + 4} -28`}
          fill="none"
        />
      )}
      <text
        x={size / 2}
        y={-24}
        fill="#afc3c6"
        stroke="none"
        fontSize="11.5"
        textAnchor="middle"
        dominantBaseline="central"
      >
        {label}
      </text>
    </g>
  )
}

function Body({ c, uid }) {
  const { w, d, kind, pads } = c
  const x = -w / 2,
    y = -d / 2
  const label = c.value.length <= 10 ? c.value : c.value.slice(0, 9) + '…'
  const shell = { x, y, width: w, height: d, rx: Math.min(0.25, w / 6, d / 6) }
  const url = (name) => 'url(#' + uid + name + ')'
  if (kind === 'HOLE')
    return (
      <>
        <circle
          r={w / 2 + 0.24}
          stroke="#d4efdd"
          strokeWidth=".09"
          fill="none"
          strokeDasharray=".53 .22"
        />
        <circle r={w / 2} fill="#121f27" stroke="#082925" strokeWidth=".11" />
        <circle r={w / 2 - 0.06 > 0 ? w / 2 - 0.06 : 0} fill="none" stroke="#53736e" strokeWidth=".08" />
      </>
    )
  if (kind === 'USB')
    return (
      <>
        <rect {...shell} fill={url('metal')} stroke="#1a3033" strokeWidth=".13" />
        <rect
          x={x + w * 0.06}
          y={y + d * 0.06}
          width={w * 0.88}
          height={d * 0.88}
          fill="none"
          stroke="#577075"
          strokeWidth=".12"
        />
        {[-1, 1].map((v) => (
          <rect
            key={v}
            x={w * v * 0.23 - w * 0.055}
            y={y + d * 0.33}
            width={w * 0.11}
            height={d * 0.32}
            rx=".15"
            fill="#647578"
          />
        ))}
      </>
    )
  if (kind === 'HEADER') return <rect {...shell} fill="#17292a" stroke="#475653" strokeWidth=".11" />
  if (['D', 'LED', 'R', 'C', 'L'].includes(kind))
    return (
      <>
        <rect
          {...shell}
          fill={{ R: '#253032', C: '#c69a6a', D: '#212a2d', LED: '#f7edcb', L: '#405151' }[kind]}
          stroke="#173b37"
          strokeWidth=".09"
        />
        {kind === 'LED' && (
          <rect x={x * 0.54} y={y * 0.74} width={w * 0.54} height={d * 0.74} rx=".18" fill="#db9b38" />
        )}
        {(kind === 'LED' || kind === 'D') && (
          <path
            d={`M${w * 0.17} ${y}v${d}`}
            stroke={kind === 'D' ? '#b3beb7' : '#188e76'}
            strokeWidth={w * 0.08}
          />
        )}
        {kind === 'R' && (
          <rect width={w * 0.42} height={d * 0.64} x={x * 0.42} y={y * 0.64} fill="#182426" />
        )}
      </>
    )
  if (kind === 'SW')
    return (
      <>
        <rect {...shell} fill={url('metal')} />
        <circle r={Math.min(w, d) * 0.35} fill="#263237" stroke="#a4b6b1" strokeWidth=".14" />
      </>
    )
  return (
    <>
      {pads.map((p, i) => (
        <path
          key={i}
          d={`M${Math.max(x, Math.min(-x, p.x))} ${Math.max(y, Math.min(-y, p.y))} L${p.x} ${p.y}`}
          stroke="#bcc4bd"
          strokeWidth={p.diameter * 0.5}
        />
      ))}
      <rect {...shell} fill={url('chip')} stroke="#101d1f" strokeWidth=".12" />
      <rect
        x={x * 0.9}
        y={y * 0.9}
        width={w * 0.9}
        height={d * 0.9}
        fill="none"
        stroke="#526462"
        strokeWidth=".07"
        rx=".16"
      />
      {kind === 'DISPLAY' && (
        <rect
          x={x * 0.86}
          y={y * 0.82}
          width={w * 0.86}
          height={d * 0.82}
          rx=".45"
          fill="#061e2e"
          stroke="#617781"
          strokeWidth=".13"
        />
      )}
      {pads.length > 0 && (
        <circle
          cx={Math.sign(pads[0].x) * w * 0.36}
          cy={Math.sign(pads[0].y) * d * 0.36}
          r={Math.min(w, d) * 0.045}
          fill="#abb3a2"
        />
      )}
      <text
        fontSize={Math.min((w * 1.16) / Math.max(1, label.length), d * 0.23, 1.35)}
        fill="#c1cfc9"
        dominantBaseline="central"
        textAnchor="middle"
      >
        {label}
      </text>
    </>
  )
}

function Footprint({ c, board, layers, label, selected, highlightNet, silk, bodies, scale, uid, issue }) {
  const { x, y, w, d, rotation } = c
  const isHole = c.kind === 'HOLE'
  const outline = {
    x: -w / 2 - 0.34,
    y: -d / 2 - 0.34,
    width: w + 0.68,
    height: d + 0.68,
    rx: 0.28,
    fill: 'none',
  }
  const ring = selected ? '#7bffdf' : issue === 'error' ? '#ff7686' : '#ffca7c'
  if (c.kind === 'VIA') {
    const v = spanOf(c)
    if (!padLayers(board, c, c.pads[0]).some((l) => layers[l])) return null
    const pad = c.pads[0],
      r = pad.diameter / 2
    const lit = !!highlightNet && highlightNet === pad.net
    return (
      <g data-ref={c.ref} className="bl-object" transform={`translate(${x} ${y})`}>
        <title>{`${c.ref} · ${pad.net || tr('未分配网络')} · ${tr(viaLabels[v.type])} ${v.from} → ${v.to} Ø${pad.drill} mm`}</title>
        <circle r={Math.max(r, 5 / scale)} fill="transparent" />
        <circle
          r={r}
          fill={lit ? '#fffabb' : 'url(#' + uid + 'gold)'}
          stroke="#bb9044"
          strokeWidth=".05"
          data-pad="0"
        />
        <circle r={pad.drill / 2} fill="#12232a" stroke="#ad894d" strokeWidth=".05" />
        {(selected || issue) && (
          <circle r={r + 2 / scale} stroke={ring} strokeWidth={1.8 / scale} fill="none" />
        )}
      </g>
    )
  }
  return (
    <g data-ref={c.ref} className="bl-object">
      <title>{`${c.ref} · ${c.value} · ${x}, ${y} mm`}</title>
      <g transform={`translate(${x} ${y}) rotate(${rotation})`}>
        <rect {...outline} fill="transparent" />
        {(isHole || bodies) && <Body c={c} uid={uid} />}
        {silk && !isHole && (
          <>
            <rect {...outline} stroke="#d1e7d5" strokeWidth=".105" />
            {c.pads.length > 1 && c.kind !== 'R' && c.kind !== 'C' && (
              <circle
                cx={Math.sign(c.pads[0].x) * w * 0.42}
                cy={Math.sign(c.pads[0].y || -1) * (d / 2 + 0.34)}
                r=".205"
                fill="#e7f0d8"
              />
            )}
          </>
        )}
        {(selected || issue) && (
          <rect
            {...outline}
            stroke={ring}
            strokeWidth={Math.max(0.14, 1.8 / scale)}
            strokeDasharray={selected ? undefined : '.6 .24'}
          />
        )}
        {c.pads.map((p, i) => {
          if (!padLayers(board, c, p).some((l) => layers[l])) return null
          const radius = p.diameter / 2
          const active = highlightNet && p.net === highlightNet
          return (
            <g key={i} transform={`translate(${p.x} ${p.y})`} data-pad={i}>
              <title>{`${c.ref}.${i + 1} · ${p.net || tr('未分配网络')}${p.drill ? tr(' · 通孔') : tr(' · 顶层')}`}</title>
              <circle
                r={radius}
                fill={active ? '#fff6c9' : 'url(#' + uid + 'gold)'}
                stroke={active ? '#fbfce1' : '#b08a43'}
                strokeWidth={active ? 0.16 : 0.06}
              />
              {p.drill > 0 && (
                <circle r={p.drill / 2} fill="#15252d" stroke="#92773f" strokeWidth=".06" />
              )}
              {!p.drill && p.diameter * scale > 14 && (
                <text
                  transform={'rotate(' + -rotation + ')'}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={p.diameter * 0.49}
                  fill="#574526"
                >
                  {i + 1}
                </text>
              )}
            </g>
          )
        })}
      </g>
      {(silk || selected) && (
        <text
          x={label.x}
          y={label.y}
          fontSize={label.font}
          textAnchor="middle"
          dominantBaseline="central"
          fill={selected ? '#70ffdb' : '#ecf7eb'}
          stroke="#104137"
          strokeWidth=".26"
          paintOrder="stroke"
          fontWeight={600}
        >
          {c.ref}
        </text>
      )}
    </g>
  )
}

function TrackLabels({ traces, scale, layer }) {
  const visible = new Map()
  for (const t of traces) {
    if (t.layer !== layer || t.width * scale < 11) continue
    for (let i = 1; i < t.points.length; i++) {
      const [x, y] = t.points[i - 1],
        [u, v] = t.points[i]
      const length = Math.hypot(x - u, y - v)
      const font = Math.min(t.width * 0.75, 12 / scale)
      if (length < (t.net.length + 3) * font * 0.63 || length <= (visible.get(t.net)?.length || 0))
        continue
      const angle = (Math.atan2(v - y, u - x) * 180) / Math.PI
      visible.set(t.net, {
        x: (x + u) / 2,
        y: (y + v) / 2,
        angle: Math.abs(angle) > 90 ? angle + 180 : angle,
        font,
        length,
      })
    }
  }
  return (
    <g stroke="none" fill={layer === 'F' ? '#773d12' : '#17385b'} pointerEvents="none">
      {Array.from(visible, ([net, { x, y, angle, font }]) => (
        <text
          key={net}
          textAnchor="middle"
          dominantBaseline="central"
          transform={`translate(${x},${y}) rotate(${angle})`}
          fontSize={font}
        >
          {net}
        </text>
      ))}
    </g>
  )
}

export default function Board({
  project,
  activeLayer = 'F',
  scale,
  selected,
  highlightNet,
  layers,
  issues,
  uid,
  handles,
}) {
  const { board, components, traces } = project
  const { width, depth } = board
  const frame = useMemo(
    () =>
      [outlinePoints(board), ...(board.outline?.slots || []).map((s) => capsulePoints(s))]
        .map((path) => 'M' + path.map((point) => point.join(',')).join('L') + 'Z')
        .join(' '),
    [board],
  )
  const order = boardLayers(board)
    .reverse()
    .filter((l) => l !== activeLayer)
    .concat(activeLayer)
  const byLayer = useMemo(() => {
    const m = new Map()
    for (const t of traces) {
      if (!m.has(t.layer)) m.set(t.layer, [])
      m.get(t.layer).push(t)
    }
    return m
  }, [traces])
  const regions = useMemo(
    () =>
      filledZones(project).map((r) => ({
        ...r,
        d: r.rings.map((pts) => 'M' + pts.map((pt) => pt.join(',')).join('L') + 'Z').join(' '),
      })),
    [project],
  )
  const focused = handles && traces.find((t) => t.id === selected && layers[t.layer])
  const labels = useMemo(() => silkLabels(components, scale, board), [components, scale, board])
  const missing = useMemo(() => (layers.air ? ratsnest(project) : []), [project, layers.air])
  const mm = (n) => +n.toFixed(3) + ' mm'
  const gradient = (name, a, b, mid) => (
    <linearGradient id={uid + name} x1="0" y1="0" x2="0.3" y2="1">
      <stop stopColor={a} />
      {mid && <stop offset=".53" stopColor={mid} />}
      <stop offset="1" stopColor={b} />
    </linearGradient>
  )
  return (
    <>
      <defs>
        {gradient('mask', '#116456', '#0a463d', '#0c564b')}
        {gradient('metal', '#d6ddde', '#7c908e', '#b9c6c7')}
        {gradient('chip', '#364445', '#1d292d')}
        {gradient('gold', '#ffeaa5', '#c9953a', '#eec971')}
      </defs>
      <path d={frame} fillRule="evenodd" fill={'url(#' + uid + 'mask)'} className="bl-board-bg" />
      {layers.grid && <path d={frame} fillRule="evenodd" fill={'url(#' + uid + 'grid)'} opacity=".44" />}
      <path d={frame} stroke="#8ac5ac" strokeWidth={1.2 / scale} fill="none" />
      <g pointerEvents="none">
        <Dimension scale={scale} length={width} label={mm(width)} />
        <g transform={`translate(0 ${depth}) rotate(-90)`}>
          <Dimension scale={scale} length={depth} label={mm(depth)} />
        </g>
      </g>
      {regions.map(
        (r, i) =>
          layers[r.layer] && (
            <path
              key={i}
              data-zone={r.id}
              data-layer={r.layer}
              d={r.d}
              fillRule="evenodd"
              fill={copper[r.layer]}
              fillOpacity={highlightNet === r.net ? 0.48 : r.layer === activeLayer ? 0.3 : 0.11}
              pointerEvents="none"
            />
          ),
      )}
      {order.map(
        (layer) =>
          layers[layer] && (
            <g
              data-layer={layer}
              key={layer}
              opacity={order.length > 2 && layer !== activeLayer ? 0.58 : 1}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {(byLayer.get(layer) ?? []).map((t) => {
                const active = selected === t.id || (highlightNet && t.net === highlightNet)
                const points = t.points.map((p) => p.join(',')).join(' ')
                return (
                  <g key={t.id} data-trace={t.id} className="bl-object">
                    <title>{`${t.net} · ${layer.startsWith('In') ? tr('内层 {index}', { index: layer.slice(2) }) : tr(layerName(layer))} · ${t.width} mm · ${tr('拖动线段添加拐点')}`}</title>
                    <polyline points={points} stroke="transparent" strokeWidth={t.width + 7 / scale} />
                    {(active || issues[t.id]) && (
                      <polyline
                        points={points}
                        stroke={active ? '#80ffde' : '#ff7583'}
                        strokeWidth={t.width + 4 / scale}
                        opacity=".72"
                      />
                    )}
                    <polyline
                      points={points}
                      stroke={active ? '#fff5da' : copper[layer]}
                      strokeWidth={t.width}
                      opacity={highlightNet && !active ? '.4' : '.96'}
                    />
                  </g>
                )
              })}
              <TrackLabels traces={byLayer.get(layer) ?? []} layer={layer} scale={scale} />
            </g>
          ),
      )}
      {components.map((c, i) => (
        <Footprint
          board={board}
          layers={layers}
          key={c.ref}
          c={c}
          selected={selected === c.ref}
          label={labels[i]}
          highlightNet={highlightNet}
          silk={layers.silk}
          bodies={layers.bodies}
          scale={scale}
          uid={uid}
          issue={issues[c.ref]}
        />
      ))}
      {focused && (
        <g data-trace={focused.id}>
          {focused.points.slice(1, -1).map(([x, y], i) => (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={4.5 / scale}
              strokeWidth={1.6 / scale}
              stroke="#8efae2"
              fill="#184642"
              data-bend={i + 1}
              cursor="move"
            >
              <title>{tr('拖动调整拐点，双击删除')}</title>
            </circle>
          ))}
        </g>
      )}
      <g
        fill="none"
        strokeWidth={1.15 / scale}
        strokeDasharray={`${4 / scale} ${3 / scale}`}
        pointerEvents="none"
      >
        {missing.map(({ net, from, to }, i) => (
          <path
            key={i}
            d={'M' + from + 'L' + to}
            stroke={highlightNet === net ? '#fff9bf' : '#b0f4e9'}
            opacity={highlightNet && net !== highlightNet ? '.34' : '.88'}
          />
        ))}
      </g>
    </>
  )
}
