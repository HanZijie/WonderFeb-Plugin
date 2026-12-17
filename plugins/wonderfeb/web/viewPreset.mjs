import { copperIds, boardLayers, layerId } from '../src/stackup.mjs'
import { z } from 'zod'
import { makeTab } from './documents.mjs'
import { occurrencePaths } from '../src/occurrences.mjs'
import { engineIds } from '../src/engines/catalog.mjs'
// The embedded workbench does not permit dynamic code generation.
if (typeof window !== 'undefined') z.config({ jitless: true })
const key = z.string().max(96).min(1)
const flag = z.boolean().optional()
const pane = z
  .object({
    doc: key,
    view: z
      .enum([
        'pcb',
        'schematic',
        'model',
        'cad',
        'assembly',
        'simulation',
        'checks',
        'engines',
        'scene',
        'links',
        'motion',
        'system',
        'wave',
        'acceptance',
        'data',
        'asset',
        'features',
      ])
      .optional(),
    ref: key.optional(),
    path: z.string().min(1).max(1164).optional(),
    scope: z
      .object({
        boardId: key,
        enclosureId: key.nullable().optional(),
        simulationId: key.nullable().optional(),
      })
      .strict()
      .optional(),
    engine: z.enum([...engineIds, 'review', 'quick', 'manage']).optional(),
    sheet: key.optional(),
    hidden: z.array(z.string().min(1).max(1164)).max(256).optional(),
    exploded: flag,
    shell: flag,
    wires: flag,
    transparent: flag,
    isolate: flag,
    camera: z.enum(['iso', 'front', 'top', 'bottom']).optional(),
    zoom: z.number().min(0.1).max(20).optional(),
    section: z
      .object({ axis: z.enum(['x', 'y', 'z']), ratio: z.number().min(0).max(1) })
      .strict()
      .optional(),
    tool: z.enum(['select', 'pan', 'route', 'measure', 'via', 'move', 'rotate']).optional(),
    layer: layerId.optional(),
    layers: z
      .object({
        ...Object.fromEntries(copperIds.map((id) => [id, flag])),
        air: flag,
        bodies: flag,
        silk: flag,
        issues: flag,
        grid: flag,
      })
      .strict()
      .optional(),
  })
  .strict()
export const layout = z
  .object({
    tabs: z.array(pane).min(1).max(12),
    active: z.number().int().nonnegative().default(0),
    beside: z.number().int().nonnegative().optional(),
    focus: flag,
  })
  .strict()
const need = (ok, why) => {
  if (!ok) throw Error('文档视图 · ' + why)
}
export const orientations = { top: '俯视', iso: '等轴', front: '前视', bottom: '底视' }
export function workspacePreset(product, options) {
  const { tabs, active, beside, focus } = layout.parse(options)
  const keys = new Set()
  const result = tabs.map((spec, n) => {
    const key = keys.has(spec.doc) ? spec.doc + '~' + n : spec.doc
    keys.add(key)
    const tab = makeTab(product, spec.doc, { ...spec, key })
    need(tab, '找不到文档 ' + spec.doc)
    need(!spec.view || spec.view === tab.view, '文档不支持该视图 ' + spec.doc)
    if (spec.scope)
      for (const k of Object.keys(spec.scope))
        need(tab.scope?.[k] === spec.scope[k], '文档未关联指定的 ' + k)
    if (spec.engine) need(tab.view === 'engines', '指定 engine 需要使用 engines 视图')
    const board = product.boards.find((b) => b.id === tab.scope?.boardId)
    const items = new Set([
      'board',
      'base',
      'lid',
      ...(board?.components ?? []).map((c) => c.ref),
      ...(board?.traces ?? []).map((t) => t.id),
      ...product.parts.filter((p) => p.boardId === board?.id).map((d) => d.part.id),
    ])
    if (spec.ref) need(board && items.has(spec.ref), '无效的位号、走线或 CAD 节点')
    if (spec.sheet)
      need(
        tab.view === 'schematic' &&
          product.schematics.some((d) => d.boardId === board?.id && d.id === spec.sheet),
        '找不到该板图纸',
      )
    const scene = tab.view === 'scene'
    if (spec.path || spec.isolate || spec.wires !== undefined)
      need(scene, '装配路径、隔离及跨板连线显示仅用于 scene')
    if (scene) {
      const tree = occurrencePaths(product, tab.assemblyId)
      if (spec.path)
        need(
          tree.some((d) => d.path === spec.path),
          '找不到实例 ' + spec.path,
        )
      if (spec.isolate) need(spec.path, '隔离需要 path')
      for (const k of spec.hidden ?? [])
        need(
          tree.some((r) => r.path === k || r.definition.id === k),
          '未找到显隐对象 ' + k,
        )
    } else if (spec.hidden?.length) {
      need(board && ['model', 'assembly', 'cad'].includes(tab.view), '请选择三维视图')
      for (const k of spec.hidden) need(items.has(k), '未找到显隐对象 ' + k)
    }
    if (spec.section) need(tab.view === 'cad' && board, '剖切需要关联板卡的建模视图')
    if (
      spec.camera ||
      spec.zoom ||
      spec.shell !== undefined ||
      spec.exploded !== undefined ||
      spec.transparent !== undefined
    )
      need(
        scene || (board && ['model', 'assembly', 'cad'].includes(tab.view)),
        '请选择板卡或装配的三维视图',
      )
    if (spec.transparent !== undefined) need(!scene, '透明度切换适用于板卡三维视图')
    if (spec.layers || spec.layer) need(['pcb', 'schematic'].includes(tab.view), '图层设置需要电路视图')
    for (const id of [spec.layer, ...Object.keys(spec.layers ?? {})]) {
      if (copperIds.includes(id))
        need(board && boardLayers(board.board).includes(id), '图层不在当前板上 ' + id)
    }
    if (spec.camera === 'bottom')
      need(['model', 'assembly'].includes(tab.view), '底视仅适用于板卡快速三维预览')
    if (tab.view === 'schematic' && spec.ref)
      need(
        board?.components.some((c) => c.ref === spec.ref && !['HOLE', 'VIA'].includes(c.kind)),
        '当前对象没有原理图符号',
      )
    if (spec.tool === 'route') need(spec.layers?.[spec.layer ?? 'F'] !== false, '布线时不能隐藏当前层')
    if (spec.exploded) need(!['move', 'rotate'].includes(spec.tool), '请先退出爆炸图再移动实例')
    if (spec.tool) {
      const tools = scene
        ? ['select', 'move', 'rotate']
        : tab.view === 'pcb'
          ? ['select', 'pan', 'route', 'measure', 'via']
          : tab.view === 'schematic'
            ? ['select', 'pan', 'route']
            : []
      need(tools.includes(spec.tool), '此视图不支持该工具')
    }
    tab.preset = { ...spec, view: tab.view }
    tab.hidden = new Set(spec.hidden)
    tab.exploded = !!spec.exploded
    tab.tool = spec.tool ?? tab.tool
    if (spec.tool) tab.tools[tab.view] = spec.tool
    return tab
  })
  need(
    result[active] && (beside === undefined || (result[beside] && beside !== active)),
    '标签下标无效或重复',
  )
  return {
    tabs: result,
    active: result[active].key,
    pair: beside === undefined ? null : [result[active].key, result[beside].key],
    focus,
  }
}
