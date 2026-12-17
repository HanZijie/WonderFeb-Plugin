import { Matrix4, Vector3 } from 'three'
import { padAt } from './geometry.mjs'

// This is a naming heuristic, not evidence of the actual rail voltage.
// Normalize only unambiguous rail labels and leave signal names untouched.
function railHint(net) {
  const label = net.trim().toUpperCase()
  if (/^(?:[ADP]?GND|VSS|0V)$/.test(label)) return 0
  const numeric = /^([+-]?\d+(?:\.\d+)?)V$/.exec(label)
  if (numeric) return Number(numeric[1])
  const short = /^([+-]?\d+)V(\d+)$/.exec(label)
  if (short) return Number(short[1] + '.' + short[2])
}

// Equal local net names on different instances never create an implicit cable.
// Only explicit endpoint pairs join the corresponding two instance-local nets.
export function checkConnections(boards, items, links, issue, limits) {
  const byPath = new Map(items.filter((i) => i.kind === 'board').map((i) => [i.path, i]))
  const nodes = new Map()
  const seen = new Set()
  const wired = new Set()
  const connections = []
  if (byPath.size > 1 && !links.length) {
    issue('warning', 'WIRING_UNDEFINED', '尚未定义跨板连接，无法检查板间网络。', [])
  }
  const root = (node) => {
    while (node.parent !== node) {
      node.parent = node.parent.parent
      node = node.parent
    }
    return node
  }

  function endpoint(pin, id) {
    const { path, ref, pin: number } = pin
    const item = byPath.get(path)
    const board = item && boards.get(item.definitionId)
    const component = board?.components.find((c) => c.ref === ref)
    const pad = Number.isInteger(number) && component?.pads[number - 1]
    const label = path + '/' + ref + '.' + number
    if (!pad) {
      issue('error', 'PIN_MISSING', id + ' 找不到引脚 ' + label, [path])
      return
    }
    if (!pad.net?.trim()) {
      issue('error', 'PIN_UNASSIGNED', id + ' 的 ' + label + ' 尚未分配板内网络。', [path])
      return
    }
    const net = pad.net
    const key = JSON.stringify([path, net])
    if (!nodes.has(key)) {
      const node = { path, net }
      node.parent = node
      nodes.set(key, node)
    }
    const [x, y] = padAt(component, pad)
    const position = new Vector3(x - board.board.width / 2, board.board.depth / 2 - y, 0)
      .applyMatrix4(new Matrix4().fromArray(item.matrix))
      .toArray()
    return { node: nodes.get(key), label, pin: { path, ref, pin: number, net, position } }
  }
  for (const link of links) {
    const a = endpoint(link.from, link.id)
    const b = endpoint(link.to, link.id)
    if (!a || !b) continue
    const refs = [a.pin.path, b.pin.path]
    if (a.pin.path === b.pin.path) {
      issue('error', 'SAME_BOARD_LINK', link.id + ' 的两端指向同一个板实例。', [a.pin.path])
      continue
    }
    const key = JSON.stringify([a.label, b.label].sort())
    if (seen.has(key)) {
      issue('warning', 'DUPLICATE_LINK', link.id + ' 重复指定了同一对引脚。', refs)
      continue
    }
    seen.add(key)
    refs.forEach((path) => wired.add(path))
    root(a.node).parent = root(b.node)
    connections.push({ id: link.id, from: a.pin, to: b.pin })
  }
  if (links.length) {
    const missing = [...byPath.keys()].filter((path) => !wired.has(path))
    if (missing.length)
      issue('warning', 'UNWIRED_BOARD', missing.length + ' 块板未参与有效跨板连接。', missing)
  }
  // A driver may be anywhere on a board net, including behind a passive header.
  // Group all participating nets after the union step, including chained links.
  const groups = new Map()
  for (const node of nodes.values()) {
    const head = root(node)
    if (!groups.has(head)) groups.set(head, [])
    groups.get(head).push(node)
  }
  let untyped = 0
  const index = new Map()
  function pinsByNet(id) {
    if (!index.has(id)) {
      const nets = new Map()
      for (const c of boards.get(id).components)
        c.pads.forEach((p, i) => {
          if (!p.net) return
          if (!nets.has(p.net)) nets.set(p.net, [])
          nets.get(p.net).push({ type: p.pinType, ref: c.ref + '.' + (i + 1) })
        })
      index.set(id, nets)
    }
    return index.get(id)
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const refs = [...new Set(group.map((n) => n.path))]
    const outputs = []
    const inputs = []
    const types = new Set()
    const local = new Map()
    for (const { path, net } of group) {
      if (!local.has(path)) local.set(path, [])
      local.get(path).push(net)
      for (const pin of pinsByNet(byPath.get(path).definitionId).get(net)) {
        types.add(pin.type)
        if (!pin.type || pin.type === 'unspecified') untyped++
        if (['output', 'power_out'].includes(pin.type)) outputs.push(path + '/' + pin.ref)
        if (['input', 'power_in'].includes(pin.type)) inputs.push(path + '/' + pin.ref)
      }
    }
    const rails = new Map()
    for (const { net } of group) {
      const hint = railHint(net)
      if (hint !== undefined) rails.set(hint, net)
    }
    if (rails.size > 1)
      issue(
        'warning',
        'RAIL_LABEL_MISMATCH',
        '连通的电源网络名称暗示不同电压，请核实 ' + [...rails.values()].slice(0, 4).join('、'),
        refs,
      )
    if (outputs.length > 1)
      issue(
        'error',
        'DRIVER_CONFLICT',
        '同一跨板网络有多个输出驱动 ' + outputs.slice(0, 3).join('、'),
        refs,
      )
    if (
      inputs.length &&
      !outputs.length &&
      !['bidirectional', 'tri_state', 'open_collector', 'open_emitter'].some((type) => types.has(type))
    )
      issue(
        'warning',
        'DRIVER_UNKNOWN',
        inputs[0] + ' 所在网络未声明驱动，请复核引脚类型或外部供电。',
        refs,
      )
    for (const [path, nets] of local)
      if (nets.length > 1)
        issue(
          'warning',
          'LOCAL_NET_BRIDGE',
          path + ' 的不同网络被跨板连线接通 ' + nets.slice(0, 4).join('、'),
          refs,
        )
  }
  if (untyped)
    limits.add('参与连接的板内网络中有 ' + untyped + ' 个引脚未声明电气类型，无法完整判断驱动冲突。')
  if (byPath.size > 1 || links.length)
    limits.add('只检查已声明的引脚和跨板连线，未校验电压兼容性、线束长度或实物接线。')
  return connections
}
