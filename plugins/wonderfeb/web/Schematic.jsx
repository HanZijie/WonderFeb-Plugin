import { tr } from './i18n.mjs'
import React, { useMemo } from 'react'
import { symbolGeometry, inlineWires, isPassive, hasSymbol } from './editorTools.mjs'

const wireColor = '#177f6e'
const ink = '#384656'
const symbol = '#8b4238'

function Passive({ kind }) {
  switch (kind) {
    case 'R':
      return <rect x={-5.5} y={-2} width={11} height={4} fill="#fff4da" />
    case 'C':
      return <path d="M-5.5 0H-1.15 M1.15 0H5.5 M-1.15 -3.2V3.2 M1.15 -3.2V3.2" />
    case 'L':
      return <path d="M-5.5 0Q-4.125 -5.5 -2.75 0Q-1.375 -5.5 0 0Q1.375 -5.5 2.75 0Q4.125 -5.5 5.5 0" />
    case 'SW':
      return (
        <>
          <circle cx={-4.8} r=".7" />
          <circle cx={4.8} r=".7" />
          <path d="M-4.8 0L4 -3.4" />
        </>
      )
    case 'LED':
    case 'D':
      return (
        <>
          <path d="M-5.5 0H-3 M3 0H5.5 M-3 -3V3L3 0Z M3 -3V3" fill="#f6d195" />
          {kind === 'LED' && (
            <path
              d="M0 -3.1l2.2 -2.2h-1.5 M2.2 -5.3v1.4 M3 -3.1l2.2 -2.2H3.7 M5.2 -5.3v1.4"
              strokeWidth=".45"
            />
          )}
        </>
      )
  }
}

function Label({ x, y, font = 4.2, fill = ink, anchor = 'middle', children, weight = 500 }) {
  return (
    <text
      x={x}
      y={y}
      fontWeight={weight}
      fontSize={font}
      fill={fill}
      textAnchor={anchor}
      stroke="none"
      dominantBaseline="central"
    >
      {children}
    </text>
  )
}

function Ground({ x, y }) {
  return (
    <g stroke={wireColor} strokeWidth=".58">
      <path d={`M${x} ${y}v3.2m-3 0h6m-5 1.3h4m-3 1.3h2`} />
      <Label x={x} y={y + 8.6} font={3.1} fill={wireColor}>
        GND
      </Label>
    </g>
  )
}

function Symbol({ c, components, selected, active, issue, used }) {
  const { w, h, pins, shunt, test } = symbolGeometry(c, components)
  const x = c.sx,
    y = c.sy
  const small = isPassive(c)
  const top = y - h / 2,
    bottom = y + h / 2
  const value = c.value.length > 12 ? c.value.slice(0, 11) + '…' : c.value
  const mark = selected ? '#099e80' : issue === 'error' ? '#cb3a44' : '#d38a2b'
  const refTitle = c.ref.length > 10 ? c.ref.slice(0, 9) + '…' : c.ref
  const refY = small && c.kind === 'LED' ? y - 9.5 : test ? y - 11.2 : top - 3.9
  return (
    <g data-ref={c.ref} className="bl-object">
      <title>{`${c.ref} · ${c.value}`}</title>
      <rect
        x={x - (w / 2 + 3)}
        y={top - 7}
        width={w + 6}
        height={h + 14}
        rx="1.5"
        fill={selected ? '#53d7b61a' : 'transparent'}
        stroke={selected || issue ? mark : 'none'}
        strokeWidth=".45"
        strokeDasharray={selected ? undefined : '1.8 1.2'}
      />
      <g stroke={symbol} strokeWidth=".72" strokeLinejoin="round" strokeLinecap="round" fill="none">
        {small ? (
          <g transform={`translate(${x} ${y}) rotate(${shunt ? 90 : 0})`}>
            <Passive kind={c.kind} />
          </g>
        ) : test ? (
          <circle cx={x} cy={y} r="2.1" fill="#fee4ac" />
        ) : (
          <rect x={x - w / 2} y={top} width={w} height={h} rx=".65" fill="#fff4d6" />
        )}
      </g>
      <Label
        x={shunt ? x + 4 : x}
        y={shunt ? y - 3 : refY}
        anchor={shunt ? 'start' : 'middle'}
        weight={650}
        font={4.7}
      >
        {refTitle}
      </Label>
      <Label
        x={shunt ? x + 4 : x}
        y={shunt ? y + 3 : test ? y - 5.5 : bottom + 3.7}
        font={Math.min(4.1, 48 / Math.max(1, value.length))}
        anchor={shunt ? 'start' : 'middle'}
      >
        {value}
      </Label>
      {pins.map(({ point: [px, py], side, net, index, sign }) => {
        const title = c.ref + '.' + (index + 1) + ' · ' + (net || tr('未分配网络'))
        const color = net && net === active ? '#09ae86' : net ? wireColor : '#97a5b1'
        const ground =
          net === 'GND' && (sign > 0 || (side && pins.every((p) => p.side !== side || p.point[1] <= py)))
        const connected = used.has(c.ref + ':' + index)
        const name = net.length > 11 ? net.slice(0, 10) + '…' : net
        return (
          <g key={index} data-pad={index}>
            <title>{title}</title>
            <path
              d={
                side
                  ? `M${x + (side * w) / 2} ${py}H${px}`
                  : `M${px} ${y + sign * (test ? 2.1 : 5.5)}V${py}`
              }
              stroke={color}
              strokeWidth=".6"
            />
            {!small && !test && (
              <Label x={x + side * (w / 2 - 2.4)} y={py} font={3.35} fill={symbol}>
                {index + 1}
              </Label>
            )}
            {!connected &&
              (ground ? (
                <Ground x={px} y={py} />
              ) : (
                <Label
                  x={px + side * 1.85}
                  y={py + (sign || 0) * 3.6}
                  anchor={!side ? 'middle' : side > 0 ? 'start' : 'end'}
                  font={Math.min(3.7, 26 / Math.max(name.length, 1))}
                  fill={color}
                >
                  {name || '○'}
                </Label>
              ))}
            <circle
              cx={px}
              cy={py}
              r={net ? 0.95 : 1.2}
              stroke={color}
              strokeWidth=".45"
              fill={net ? color : '#fff'}
            />
            <circle cx={px} cy={py} r="2.25" fill="transparent" />
          </g>
        )
      })}
    </g>
  )
}

export default function Schematic({ project, selected, highlightNet, issues }) {
  const components = useMemo(() => project.components.filter(hasSymbol), [project.components])
  const { wires, branches, used } = useMemo(() => inlineWires(components), [components])
  return (
    <>
      <g strokeWidth=".66" strokeLinejoin="round" fill="none">
        {wires.map(({ x, y, u, v, mid, net }, i) => (
          <g key={i} stroke={net === highlightNet ? '#09b67b' : wireColor}>
            <title>{net}</title>
            <path d={`M${x} ${y}H${mid}V${v}H${u}`} />
            {u - x > net.length * 2.3 + 4 && (
              <Label
                x={x + Math.min((mid - x) / 2, net.length * 1.1 + 4)}
                y={y > v ? y + 3.4 : y - 3.4}
                font={3.65}
                fill={wireColor}
              >
                {net}
              </Label>
            )}
          </g>
        ))}
        {branches.map(({ x, y, v, net }, i) => (
          <g key={i} stroke={net === highlightNet ? '#09b67b' : wireColor}>
            <title>{net}</title>
            <path d={`M${x} ${y}V${v}`} />
            <circle cx={x} cy={v} r="1.04" fill={wireColor} />
          </g>
        ))}
      </g>
      {components.map((c) => (
        <Symbol
          key={c.ref}
          c={c}
          components={components}
          selected={c.ref === selected}
          active={highlightNet}
          issue={issues[c.ref]}
          used={used}
        />
      ))}
    </>
  )
}
