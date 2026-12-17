import LanguagePicker from './LanguagePicker.jsx'
import {
  tr,
  initLanguage,
  subscribeLanguage,
  getLocale,
  tabTitle,
  projectTitle,
  reviewText,
} from './i18n.mjs'
import { workspacePreset } from './viewPreset.mjs'
import NativeImport, { supportedFiles } from './NativeImport.jsx'
import { isNativeFile } from '../src/native-schema.mjs'
import { PointMode } from './PointMode.jsx'
import { useCanvasReferences, ReferenceTray, ReferenceLayer } from './CanvasReferences.jsx'
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useReducer,
  useCallback,
} from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Box,
  Boxes,
  BrainCircuit,
  Check,
  ChevronDown,
  CircuitBoard,
  Columns2,
  Download,
  FileText,
  FolderTree,
  History,
  Layers,
  ListChecks,
  PanelRight,
  Plus,
  Redo2,
  Settings2,
  ShieldCheck,
  Undo2,
  Workflow,
  X,
  TriangleAlert,
} from 'lucide-react'
import './app.css'
import './studio.css'
import { Dialogs, api } from './Workspace.jsx'
import { useHost, stored } from './studioState.jsx'
import {
  WorkspaceStatus,
  WorkspaceSwitch,
  ProjectMemory,
  Paused,
  ScreenButtons,
  Tasks,
} from './StudioSide.jsx'
import { createViewState } from './viewState.mjs'
import { launchWorkspace } from './workspaceSnapshot.mjs'
import { useSharedWorkspace, workspaceRequest } from './useSharedWorkspace.jsx'
import { CadDialog, CadInspector } from './CadStudio.jsx'
import Inspector from './Inspector.jsx'
import { Modal, download, stamp } from './primitives.jsx'
import { hostFetch, initHost } from './host.mjs'
import { useReview } from './useReview.jsx'
import useProduct from './useProduct.jsx'
import { UnifiedTree, ProductInspector, ProductDialogs } from './ProductWorkspace.jsx'
import DocumentCanvas, { viewProps, reviewFor } from './DocumentCanvas.jsx'
import { editTabs, initialTab, makeTab, indexDesigns, importOperations, defaultId } from './documents.mjs'
import { importBoard } from '../src/kicad.mjs'
import { scopeKeys, scopeQuery, queryScope, sameScope } from '../src/scope.mjs'
import { pathsOf } from './ProductAssembly.jsx'
import { pending, labels } from '../src/verification.mjs'
import { designStatus } from './projectChecks.mjs'
import { ratsnest } from '../src/analysis.mjs'
import Verdict from './Verdict.jsx'
import './unified.css'
import './canvas-bars.css'
import './project-session.css'

const params = new URLSearchParams(location.search)
const icons = {
  board: CircuitBoard,
  schematic: Workflow,
  enclosure: Box,
  part: Box,
  simulation: Activity,
  assembly: Boxes,
  variant: Layers,
  checks: ShieldCheck,
  settings: Settings2,
  asset: FileText,
  empty: FolderTree,
}
function App() {
  React.useSyncExternalStore(subscribeLanguage, getLocale)
  const host = useHost()
  const [initial, start] = useState(null),
    [projects, setProjects] = useState([]),
    [error, fail] = useState('')
  const [toast, tell] = useState(''),
    timer = useRef(null)
  const message = useCallback((text) => {
    clearTimeout(timer.current)
    tell(text)
    timer.current = setTimeout(() => tell(''), 3600)
  }, [])
  const refresh = async () => {
    const rows = await api()
    setProjects(rows)
    return rows
  }
  const load = async (item, first = false) => {
    const id = typeof item === 'string' ? item : item.id
    const locationParams =
      first instanceof URLSearchParams
        ? first
        : first
          ? new URLSearchParams(params)
          : new URLSearchParams()
    const [product, record] = await Promise.all([
      api('/' + id + '/product'),
      workspaceRequest(id, locationParams.get('workspace')),
    ])
    if (locationParams.get('previewJob') && !locationParams.has('boardId')) {
      const run = await api('/' + id + '/runs/' + locationParams.get('previewJob') + '?detail=0').catch(
        () => null,
      )
      if (run?.options?.scope)
        for (const [k, v] of new URLSearchParams(scopeQuery(run.options.scope))) locationParams.set(k, v)
    }
    let layout
    const raw = locationParams.get('layout')
    if (raw) {
      try {
        if (raw.length > 14000) throw Error(tr('文档布局过大'))
        layout = workspacePreset(product, JSON.parse(raw))
      } catch (e) {
        message(tr('无法还原布局 · ') + tr(e.message))
      }
    }
    const explicit =
      !locationParams.has('resume') &&
      (!!layout ||
        [
          'doc',
          'view',
          'engine',
          'path',
          'previewJob',
          'boardId',
          'sheet',
          'enclosureId',
          'simulationId',
        ].some((k) => locationParams.has(k)))
    layout = launchWorkspace(product, record, locationParams, layout)
    start({ product, record, layout, explicit, tab: layout.tabs.find((t) => t.key === layout.active) })
    if (!host.embedded) stored('wonderfeb-id', id)
  }
  useEffect(() => {
    refresh()
      .then(async (rows) => {
        const active = rows.filter((r) => !r.archived)
        const requested = params.get('id')
        if (requested && active.some((r) => r.id === requested)) return load(requested, true)
        if (requested && host.embedded)
          throw Error(tr('所选项目不存在或已归档，请核对 WonderFeb 项目关联'))
        if (requested) message(tr('原项目不存在或已归档，已打开可用的工作区'))
        if (!params.has('choose') && active.length) {
          const local = host.embedded ? null : stored('wonderfeb-id')
          const id = active.find((row) => row.id === local)?.id ?? active[0].id
          return load(id, !requested)
        }
        const { id } = await api('/startup', 'POST', { key: params.get('startup') || 'default' })
        await refresh()
        return load(id, !requested)
      })
      .catch((e) => fail(e.message))
  }, [])
  if (!initial)
    return (
      <div className="empty boot">
        {error ? (
          <span role="alert">{tr(error)}</span>
        ) : (
          <span role="status">{tr('正在打开 WonderFeb 工作台…')}</span>
        )}
        {error && (
          <button className="btn" onClick={() => location.reload()}>
            {tr('重试')}
          </button>
        )}
      </div>
    )
  return (
    <>
      {!initial.record.enabled ? (
        <Paused {...{ initial, load, projects, message }} />
      ) : (
        <Workbench
          key={initial.product.id}
          {...{ initial, host, projects, load, refresh, message }}
          pause={(record) =>
            start((prev) => ({ ...prev, record: { ...prev.record, ...record, enabled: false } }))
          }
        />
      )}
      {toast && (
        <div role="status" className="toast">
          {tr(toast)}
        </div>
      )}
    </>
  )
}
function Workbench({ initial, host, projects, load, refresh, message, pause }) {
  const [workspace, dispatch] = useReducer(
    editTabs,
    null,
    () => initial.layout ?? editTabs({}, { type: 'reset', tab: initial.tab }),
  )
  const { active, tabs, pair } = workspace
  const initialUi = initial.layout?.ui ?? {}
  const [panel, setPanel] = useState(
    ['parts', 'tasks', 'versions'].includes(initialUi.panel) ? initialUi.panel : 'parts',
  )
  const views = useRef(new Map())
  const [focus, setFocus] = useState(initial.layout?.focus ?? false),
    [left, side] = useState(initialUi.left ?? innerWidth >= 920),
    [right, inspector] = useState(initialUi.right ?? innerWidth >= 760)
  const [which, setModal] = useState(''),
    [history, records] = useState([]),
    [overlay, showOverlay] = useState(null)
  const [closing, closePrompt] = useState(null),
    [splitMenu, pickSplit] = useState(false)
  const [recentAssembly, remember] = useState(initialUi.recentAssembly ?? initial.tab.assemblyId)
  const file = useRef(),
    cadByTab = useRef(new Map()),
    [cadTick, publish] = useReducer((n) => n + 1, 0)
  const [drag, setDrag] = useState(null),
    [dragging, drop] = useState(null)
  const patch = (key, changes) => dispatch({ type: 'patch', key, patch: changes })
  const state = useProduct(initial.product, message, (target, scope) => {
    if (!sameScope(target.scope, scope)) patch(target.key, { scope })
  })
  const { product, change, busy, fault, adopted, restore, onHistory, onRestore } = state
  const onEdit = async (operations, note) => {
    for (const op of operations)
      if (
        op.op === 'delete' &&
        tabs.some((t) => t.id === op.id && (t.localEdit || cadByTab.current.get(t.key)?.ops?.length))
      )
        throw Error(tr('这份设计有未采用的草稿，请先保存或放弃草稿'))
    return state.onEdit(operations, note)
  }
  const docs = useMemo(() => indexDesigns(product), [product])
  const tab = tabs.find((t) => t.key === active) ?? tabs[0]
  const doc = docs.get(tab.id)?.doc
  const assembly =
    product.assemblies.find((a) => a.id === tab.assemblyId) ??
    product.assemblies.find((a) => a.id === recentAssembly) ??
    product.assemblies[0]
  const assemblyId = assembly?.id
  const paths = useMemo(() => pathsOf(assembly, docs), [assembly, docs])
  const selectedOccurrence = paths.get(tab.path)
  const cad = cadByTab.current.get(active)
  const hasDraft = () =>
    tabs.some((t) => t.localEdit) || [...cadByTab.current.values()].some((c) => c.ops?.length)
  const review = useReview(product, message)
  const frames = useMemo(() => {
    const result = new Map()
    for (const item of tabs) {
      const next = makeTab(product, item.id, {}, item)
      if (!next) continue
      const info = viewProps(product, next)
      result.set(item.key, { ...info, tab: next })
    }
    return result
  }, [product, tabs])
  const boardView = frames.get(active)?.project
  const scoped = useMemo(
    () => reviewFor(review, boardView),
    [review.allRuns, review.loading, review.error, boardView],
  )
  const issues = frames.get(active)?.issues ?? []
  const workBusy = busy || !!fault
  const setDialog = (value) => showOverlay(value ? { revision: product.revision, ...value } : null)
  const create = (kind) => setDialog(kind ? { type: 'design', kind } : { type: 'new' })
  const addInstance = (definitionId, target = assemblyId) =>
    target ? setDialog({ type: 'instance', definitionId, assemblyId: target }) : create('assembly')
  const modal = async (name) => {
    try {
      if (name === 'projects') await refresh()
      if (name === 'history' || name === 'versions') records(await api('/' + product.id + '/history'))
      setModal(name)
    } catch (e) {
      message(e.message)
    }
  }
  // Global app deep links may also arrive while an instance is open.
  // Drain edits before changing project and keep an existing same-ID view.
  useEffect(() => {
    if (!host.embedded) return
    const navigate = async ({ detail }) => {
      if (detail.id === product.id) return
      try {
        if (references.projecting || workBusy || which || overlay)
          throw Error(tr('请先完成当前工作台操作再切换项目'))
        await sync.flush()
        await load(detail.id, new URLSearchParams(detail))
      } catch (e) {
        message(e.message)
      }
    }
    window.addEventListener('wonderfeb-launch', navigate)
    return () => window.removeEventListener('wonderfeb-launch', navigate)
  })
  const open = async (item) => {
    if ((typeof item === 'string' ? item : item.id) === product.id) {
      setModal('')
      return
    }
    if (references.projecting) throw Error(tr('请等待曲面坐标计算完成'))
    if (workBusy) throw Error(tr('请先完成项目保存'))
    await sync.flush()
    await load(item)
  }
  const openDoc = (id, opt = {}) => {
    const current = tabs.find((t) => (opt.key ? t.key === opt.key : t.id === id))
    const dest = makeTab(state.latest.current, id, opt, current)
    if (!dest) return message(tr('当前版本未找到这份设计'))
    if (dest.path && current?.localEdit && dest.path !== current.localEdit.path) {
      message(tr('请先保存尺寸或取消就地编辑'))
      return
    }
    if (
      current &&
      !sameScope(dest.scope, current.scope) &&
      cadByTab.current.get(current.key)?.ops?.length
    ) {
      message(tr('此标签有建模草稿，已保留原来的关联范围'))
      dest.scope = current.scope
    }
    dispatch({ type: 'open', tab: dest })
    if (dest.assemblyId) remember(dest.assemblyId)
    if (innerWidth < 920) side(false)
    if (opt.ref && innerWidth >= 760) inspector(true)
    pickSplit(false)
  }
  const focusDoc = (key) => {
    dispatch({ type: 'focus', key })
    const a = tabs.find((t) => t.key === key)?.assemblyId
    if (a) remember(a)
  }
  const closeTab = (target, force = false) => {
    if (!force && (target.localEdit || cadByTab.current.get(target.key)?.ops?.length)) {
      closePrompt(target)
      return
    }
    dispatch({ type: 'close', key: target.key, fallback: makeTab(product, '$empty') })
    closePrompt(null)
  }
  const split = (key) => {
    if (!key && pair) {
      setDrag(null)
      dispatch({ type: 'split' })
      return
    }
    const other = tabs.filter((t) => t.key !== active && t.kind !== 'empty')
    let dest = key ?? other.at(-1)?.key
    if (!dest && boardView) {
      const view = tab.view === 'pcb' ? 'schematic' : 'pcb'
      const clone = makeTab(product, tab.scope.boardId, {
        view,
        scope: tab.scope,
        key: tab.key + '~' + view,
      })
      dispatch({ type: 'open', tab: clone })
      dispatch({ type: 'focus', key: active })
      dest = clone.key
    }
    if (!dest) return message(tr('先打开另一份设计，再并排查看'))
    dispatch({ type: 'split', key: dest })
    pickSplit(false)
  }
  const openChecks = (id = assemblyId) => openDoc('$checks', { assemblyId: id })
  const actionsFor = (target) => {
    const selectRef = (ref) => {
      patch(target.key, { ref, jump: ref ? { ref } : null })
      if (ref && innerWidth >= 960) inspector(true)
    }
    const go = (view, engine, scope) => {
      if (scope?.boardId) return openDoc(scope.boardId, { view, engine, scope })
      if (view === 'engines' && engine === 'manage') return openDoc('$settings')
      if (view === 'system' && target.kind === 'checks') return
      if (view === 'assembly' && !target.scope && assemblyId)
        return openDoc(assemblyId, { view: 'scene' })
      if (!target.scope && ['checks', 'pcb', 'schematic', 'engines'].includes(view)) return openChecks()
      const opt = {
        view,
        engine: engine ?? target.engine,
        visited: [...new Set([...target.visited, view])],
      }
      if (!['cad', 'model', 'assembly'].includes(view) && ['base', 'board', 'lid'].includes(target.ref))
        opt.ref = null
      if (!['board', 'schematic'].includes(target.kind) && view === 'pcb' && target.scope)
        return openDoc(target.scope.boardId, { view, scope: target.scope })
      patch(target.key, opt)
    }
    return {
      go,
      selectRef,
      onSelect: selectRef,
      selectPath: (path) => patch(target.key, { path: path || '' }),
      onSheet: (sheet) => patch(target.key, { sheet }),
      onChange: (next, note) => change(target, next, note),
      onAdd: () => modal('library'),
      onMessage: message,
      onTool: (tool) => {
        if ((target.tools[target.view] ?? 'select') !== tool)
          patch(target.key, { tools: { ...target.tools, [target.view]: tool } })
      },
      afterApply: (next) => adopted(next, target),
      onApplied: (next) => adopted(next, target),
      toggleHidden: (key) => {
        const hidden = new Set(target.hidden)
        if (hidden.has(key)) hidden.delete(key)
        else hidden.add(key)
        patch(target.key, { hidden })
      },
      patchTab: (changes) => patch(target.key, changes),
    }
  }
  const actions = actionsFor(tab)
  const showOriginal = (id) => openDoc(id)
  const onImport = () => file.current?.click()
  const importFile = async (e) => {
    const source = e.target.files[0]
    e.target.value = ''
    if (!source) return
    try {
      if (isNativeFile(source.name)) {
        setModal({ nativeFile: source, target: { id: product.id, revision: product.revision } })
        return
      }
      if (source.size > 16000000) throw Error(tr('请导入小于 16 MB 的设计'))
      const data = await source.text()
      const parsed = /\.kicad_pcb$/i.test(source.name)
        ? importBoard(data, source.name.slice(0, -10))
        : null
      const operations = importOperations(product, parsed ? parsed.project : JSON.parse(data))
      setModal({ import: operations, name: source.name, warnings: parsed?.warnings || [] })
    } catch (e) {
      message(e.message)
    }
  }
  const ctx = {
    product,
    doc,
    tab,
    scope: tab.scope,
    assembly,
    assemblyId,
    paths,
    openDoc,
    openOriginal: showOriginal,
    openChecks,
    addInstance,
    create,
    setDialog,
    dialog: overlay,
    busy: workBusy,
    onEdit,
    onHistory,
    onRestore,
    message,
    hidden: tab.hidden,
    boardView,
    cad,
    runs: review.allRuns,
    onImport,
    ...actions,
  }
  const isCad = boardView && tab.view === 'cad'
  const undoable = isCad && cad?.ops?.length
  const travel = (back) => {
    if (isCad && (cad?.ops?.length || cad?.canRedo)) back ? cad.undo() : cad.restore()
    else state.travel(back)
  }
  const statusDoc =
    tab.kind === 'simulation' ? doc : boardView ? docs.get(boardView.scope.boardId)?.doc : assembly
  const statusKind = tab.kind === 'simulation' ? 'simulation' : boardView ? 'board' : 'assembly'
  const localStatus = statusDoc ? designStatus(product, statusKind, statusDoc, review.allRuns) : 'missing'
  const selection = useMemo(
    () => ({
      activeDocumentId: tab.id,
      documentId: selectedOccurrence?.doc.id ?? doc?.id,
      documentRevision: doc?.revision,
      assemblyId,
      instancePath: tab.path || null,
      view: tab.view,
      tool: tab.tools[tab.view] ?? tab.tool,
      selected: tab.ref,
      draft: tab.localEdit
        ? {
            count: 1,
            stale: tab.localEdit.revision !== product.revision,
            operations: [{ op: 'update', id: tab.localEdit.id, patch: tab.localEdit.fields }],
          }
        : { count: cad?.ops?.length || 0, stale: !!cad?.stale, operations: cad?.ops ?? [] },
      verification:
        scoped.result?.batch && tab.kind !== 'simulation'
          ? { state: scoped.result.state, title: scoped.result.title, revision: scoped.result.revision }
          : {
              state: localStatus,
              title: (statusKind === 'assembly' ? '装配初筛 · ' : '') + labels[localStatus],
              revision: product.revision,
            },
      openDocs: tabs.map((t) => t.id),
    }),
    [tab, product, assemblyId, cadTick, scoped.result?.state, scoped.result?.title, tabs, localStatus],
  )
  const [picking, setPicking] = useState(initialUi.picking === true)
  const ui = useMemo(
    () => ({ left, right, focus, panel, recentAssembly, picking }),
    [left, right, focus, panel, recentAssembly, picking],
  )
  const linked = !!initial.record.binding
  const references = useCanvasReferences(
    product,
    initial.layout?.references,
    () => sync.intent(),
    message,
    initial.record.binding?.key,
  )
  const sync = useSharedWorkspace({
    references: references.items,
    initial,
    product,
    workspace,
    ui,
    selection,
    cadByTab,
    views,
    busy: workBusy,
    editing: !!(references.projecting || which || overlay || closing || cad?.dialog || drag),
    pause,
    replace: (restored) => {
      const prior = new Map(tabs.map((t) => [t.key, t]))
      for (const t of restored.tabs) {
        const old = prior.get(t.key)
        const runtime = cadByTab.current.get(t.key)
        t.generation = old?.generation ?? 0
        if (
          JSON.stringify(t.cadDraft?.ops ?? []) !== JSON.stringify(runtime?.ops ?? []) ||
          t.cadDraft?.revision !== runtime?.savedDraft?.revision
        )
          t.generation++
        views.current.get(t.key)?.replace(t.views)
        runtime?.visibility.replace(t.visibility)
        if (t.cadDraft) runtime?.compare(!!t.cadDraft.before)
      }
      references.restore(restored.references)
      dispatch({ type: 'workspace', value: restored })
      const u = restored.ui
      if (typeof u.left === 'boolean') side(u.left)
      if (typeof u.right === 'boolean') inspector(u.right)
      if (['parts', 'tasks', 'versions'].includes(u.panel)) setPanel(u.panel)
      setPicking(u.picking === true)
      setFocus(!!u.focus)
      remember(u.recentAssembly)
    },
  })
  const togglePicking = (button) => {
    if (picking && references.projecting) return message(tr('请等待曲面坐标计算完成'))
    if (picking) references.finish(button)
    setPicking(!picking)
  }
  const switchOff = () => sync.disable().catch((e) => message(e.message))
  useLayoutEffect(() => {
    dispatch({ type: 'sync', product })
  }, [product])
  useEffect(() => {
    const small = matchMedia('(max-width:919px)'),
      tiny = matchMedia('(max-width:759px)')
    const resize = () => {
      side(!small.matches)
      inspector(!tiny.matches)
    }
    small.addEventListener('change', resize)
    tiny.addEventListener('change', resize)
    return () => {
      small.removeEventListener('change', resize)
      tiny.removeEventListener('change', resize)
    }
  }, [])
  useEffect(() => {
    if (host.embedded) return
    const url = new URL(location.href)
    url.search = ''
    const q = url.searchParams
    q.set('id', product.id)
    q.set('doc', tab.id)
    q.set('view', tab.view)
    if (tab.view === 'engines') q.set('engine', tab.engine)
    if (tab.path) q.set('path', tab.path)
    if (tab.sheet) q.set('sheet', tab.sheet)
    if (assemblyId && tab.kind === 'checks') q.set('assemblyId', assemblyId)
    if (tab.previewJob && (cad?.ops?.length || cad?.waiting || !cad)) q.set('previewJob', tab.previewJob)
    q.set('resume', '1')
    if (initial.record.binding) q.set('workspace', initial.record.binding.key)
    for (const [k, v] of new URLSearchParams(scopeQuery(tab.scope))) q.set(k, v)
    window.history.replaceState(null, '', url)
    document.title = tabTitle(tab, product) + ' · ' + projectTitle(product) + ' · WonderFeb'
  }, [
    getLocale(),
    product.name,
    product.revision,
    tab,
    host.embedded,
    assemblyId,
    cad?.ops?.length,
    cad?.waiting,
  ])
  useEffect(() => {
    // Bound products share the SQLite workspace; /context is the legacy,
    // unbound fallback and would otherwise decode the entire product per pick.
    if (workBusy || linked) return
    const controller = new AbortController()
    const report = () => {
      if (document.hidden) return
      hostFetch('/api/context', {
        method: 'POST',
        headers: { 'X-WonderFeb': '1', 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          id: product.id,
          revision: product.revision,
          scope: tab.scope ?? undefined,
          view: boardView ? tab.view : 'product',
          engine: tab.engine,
          selected: tab.ref,
          selection,
          references: references.items,
          split: !!pair,
        }),
      }).catch(() => {})
    }
    report()
    window.addEventListener('focus', report)
    return () => {
      controller.abort()
      window.removeEventListener('focus', report)
    }
  }, [selection, workBusy, pair, references.items, linked])
  useEffect(() => {
    const keys = (e) => {
      if (
        which ||
        overlay ||
        closing ||
        cad?.dialog ||
        e.target.closest('input,select,textarea,[contenteditable]') ||
        document.querySelector('[role=dialog]')
      )
        return
      if (e.key === 'Escape') {
        setFocus(false)
        pickSplit(false)
      }
      if (e.shiftKey && !e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFocus(!focus)
      }
      if (e.metaKey || e.ctrlKey) {
        const k = e.key.toLowerCase()
        if (k === 'z') {
          e.preventDefault()
          travel(!e.shiftKey)
        }
        if (k === 'b') {
          e.preventDefault()
          side(!left)
        }
        if (k === 's') {
          e.preventDefault()
          message(
            hasDraft()
              ? tr('建模草稿需在对应文档确认采用')
              : workBusy
                ? tr('正在保存')
                : tr('已自动保存 · v') + product.revision,
          )
        }
      }
    }
    const guard = (e) => {
      if (workBusy || sync.error) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('keydown', keys)
    window.addEventListener('beforeunload', guard)
    return () => {
      window.removeEventListener('keydown', keys)
      window.removeEventListener('beforeunload', guard)
    }
  })
  const frame = frames.get(active)
  if (!frame) return null
  const canUndo = isCad && cad?.ops?.length ? undoable : state.canUndo
  const canRedo = isCad && (cad?.ops?.length || cad?.canRedo) ? cad?.canRedo : state.canRedo
  const common = {
    project: boardView || product,
    mode: boardView ? tab.view : 'product',
    selected: boardView ? tab.ref : selection.documentId,
    issues,
    review: scoped,
    cad,
    modal,
    ...actions,
  }
  return (
    <div
      className={'app studioApp wfApp ' + (focus ? 'wfFocus ' : '') + (host.embedded ? 'embedded' : '')}
    >
      <header className="top">
        <div className="identity">
          <button className="brand" onClick={() => modal('projects')} title={tr('我的项目')}>
            <img src="/icon.svg" alt="" />
            WonderFeb
          </button>
          <span className="slash">/</span>
          <button className="current" title={tr('切换与管理项目')} onClick={() => modal('projects')}>
            <b>{projectTitle(product)}</b>
            <ChevronDown size={14} />
          </button>
        </div>
        <div className="actions">
          {host.embedded && (
            <span
              className="wfAppConnection"
              role="status"
              title={
                host.referenceMode === 'attachments'
                  ? tr('确认后的选点直接加入此面板所属的 Codex 输入框')
                  : tr('宿主未提供可移除的输入框附件')
              }
            >
              MCP App ·{' '}
              {host.referenceMode === 'attachments'
                ? tr('引用同步')
                : host.referenceMode === 'context'
                  ? tr('上下文')
                  : tr('仅工作区')}
            </span>
          )}
          <LanguagePicker />
          <WorkspaceSwitch enabled linked={linked} busy={workBusy} toggle={switchOff} />
          <button
            className="btn bare icon"
            title={tr('撤销 ⌘Z')}
            aria-label={tr('撤销')}
            disabled={workBusy || !canUndo}
            onClick={() => travel(true)}
          >
            <Undo2 />
          </button>
          <button
            className="btn bare icon"
            title={tr('重做 ⇧⌘Z')}
            aria-label={tr('重做')}
            disabled={workBusy || !canRedo}
            onClick={() => travel(false)}
          >
            <Redo2 />
          </button>
          <button
            className="btn bare icon"
            aria-label={tr('版本历史')}
            title={tr('整机版本历史')}
            onClick={() => modal('history')}
          >
            <History />
          </button>
          <i className="wfDivider" />
          <button
            className={'btn icon ' + (pair ? 'active' : 'bare')}
            title={pair ? tr('退出分屏') : tr('分屏')}
            aria-label={tr('分屏')}
            aria-pressed={!!pair}
            onClick={() => split()}
          >
            <Columns2 />
          </button>
          <button
            className="btn bare icon"
            title={tr('设置 · 引擎管理')}
            aria-label={tr('引擎管理')}
            onClick={() => openDoc('$settings')}
          >
            <Settings2 />
          </button>
          <ScreenButtons
            host={host}
            onMessage={message}
            focus={focus}
            toggleFocus={() => setFocus((v) => !v)}
          />
          <button
            className="btn bare icon"
            title={tr('切换属性面板')}
            aria-label={tr('切换属性面板')}
            onClick={() => {
              inspector(!right || focus)
              setFocus(false)
              if (innerWidth < 920) side(false)
            }}
          >
            <PanelRight />
          </button>
          {boardView && (
            <button className="btn primary" onClick={() => modal('export')}>
              <Download />
              {tr('导出')}
            </button>
          )}
        </div>
      </header>
      {fault && (
        <div className="saveError">
          <TriangleAlert size={15} />
          {fault}
          <button
            className="btn"
            onClick={() => download(product.name + '.wonderfeb.json', JSON.stringify(product))}
          >
            {tr('下载本地备份')}
          </button>
          <button className="btn" onClick={() => modal('copy')}>
            {tr('另存副本')}
          </button>
          <button className="btn" onClick={() => state.refresh().catch((e) => message(e.message))}>
            {tr('放弃本地编辑并刷新')}
          </button>
        </div>
      )}
      <div className="layout">
        {!focus && (
          <Navigation {...{ ctx, left, side, modal, inspector, history, records, panel, setPanel }} />
        )}
        <div className="studioCenter">
          <TabStrip
            product={product}
            references={references}
            revision={product.revision}
            {...{
              tabs,
              active,
              pair,
              cadByTab,
              focusDoc,
              closeTab,
              create,
              split,
              splitMenu,
              pickSplit,
            }}
          />
          <PointMode.Provider value={{ picking, toggle: togglePicking }}>
            <main className={'wfDeck stage ' + (pair ? 'wfSplit' : '')}>
              {tabs.map((item) => {
                const f = frames.get(item.key)
                if (!f) return null
                const target = f.tab
                const shown = pair ? pair.includes(item.key) : item.key === active
                const a = target.assemblyId
                  ? product.assemblies.find((d) => d.id === target.assemblyId)
                  : assembly
                if (!views.current.has(item.key)) views.current.set(item.key, createViewState(item.views))
                const local = {
                  viewState: views.current.get(item.key),
                  ...ctx,
                  ...actionsFor(target),
                  tab: target,
                  hidden: target.hidden,
                  doc: docs.get(item.id)?.doc,
                  assembly: a,
                  assemblyId: a?.id,
                  scope: target.scope,
                  boardView: f.project,
                }
                return (
                  <section
                    key={item.key + ':' + (item.generation ?? 0)}
                    hidden={!shown}
                    data-document={item.id}
                    data-view={target.view}
                    className={
                      'wfDocument ' +
                      (item.key === active ? 'wfCurrent' : '') +
                      (dragging === item.key ? ' wfDrop' : '')
                    }
                    style={{ order: pair?.indexOf(item.key) }}
                    onPointerDownCapture={() => {
                      if (item.key !== active) focusDoc(item.key)
                    }}
                    onFocusCapture={() => {
                      if (item.key !== active) focusDoc(item.key)
                    }}
                    onDragOver={(e) => {
                      if (a && e.dataTransfer.types.includes('application/x-wonderfeb-design')) {
                        e.preventDefault()
                        drop(item.key)
                      }
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget)) drop(null)
                    }}
                    onDrop={(e) => {
                      drop(null)
                      const id = e.dataTransfer.getData('application/x-wonderfeb-design')
                      if (!id || !a) return
                      e.preventDefault()
                      addInstance(id, a.id)
                    }}
                  >
                    <DocumentCanvas
                      {...local}
                      {...f}
                      references={references}
                      picking={picking}
                      togglePicking={togglePicking}
                      applyGeometry={state.applyGeometry}
                      current={item.key === active}
                      visible={shown}
                      review={reviewFor(review, f.project)}
                      modal={modal}
                      cadByTab={cadByTab}
                      publish={publish}
                      split={!!pair}
                      drag={shown && pair && drag?.key !== item.key ? drag?.value : null}
                      onDragPreview={(value) => {
                        if (pair && shown) setDrag(value ? { key: item.key, value } : null)
                      }}
                    />
                    {picking && shown && (
                      <ReferenceLayer
                        tab={target}
                        visible={shown}
                        revision={product.revision}
                        references={references}
                      />
                    )}
                  </section>
                )
              })}
            </main>
          </PointMode.Provider>
        </div>
        {right && !focus && doc && (
          <aside className="pane wfInspector" key={active}>
            {boardView ? (
              <>
                <ProductInspector {...ctx} compact />
                {isCad && cad?.model ? (
                  <CadInspector cad={cad} />
                ) : (
                  !['simulation', 'checks', 'engines', 'data', 'wave', 'acceptance'].includes(
                    tab.view,
                  ) && <Inspector {...common} />
                )}
              </>
            ) : (
              <ProductInspector {...ctx} />
            )}
          </aside>
        )}
      </div>
      {sync.error && (
        <div role="alert" className="wfWorkspaceError">
          <span>{sync.error.text}</span>
          {sync.error.conflict && (
            <button className="btn" onClick={() => sync.retry(false).catch((e) => message(e.message))}>
              {tr('载入其他窗口的工作区')}
            </button>
          )}
          <button className="btn" onClick={() => sync.retry(true).catch((e) => message(e.message))}>
            {sync.error.conflict ? tr('以当前布局覆盖共享工作区') : tr('重试保存工作区')}
          </button>
        </div>
      )}
      <Status
        sync={sync}
        linked={linked}
        {...{
          product,
          tab,
          doc,
          boardView,
          issues,
          scoped,
          busy,
          fault,
          pair,
          split,
          modal,
          openChecks,
          actions,
          focus,
          side,
          left,
          setFocus,
          cad,
        }}
      />
      {cad?.dialog && cad.model && <CadDialog cad={cad} review={scoped} />}
      {which === 'memory' && (
        <ProjectMemory id={product.id} message={message} close={() => setModal('')} />
      )}
      {overlay && <ProductDialogs {...ctx} />}
      {which && which !== 'memory' && typeof which === 'string' && (
        <Dialogs
          key={which}
          {...common}
          {...{ which, projects, history, refresh, open }}
          busy={busy}
          restoreProduct={(rev) => restore(rev)}
          renameProduct={(name) => onEdit([{ op: 'rename', name }], tr('重命名项目'))}
          fullProduct={product}
        />
      )}
      <input hidden ref={file} type="file" accept={supportedFiles} onChange={importFile} />
      {which?.nativeFile && (
        <NativeImport
          file={which.nativeFile}
          target={which.target}
          close={() => setModal('')}
          submit={async (body) => {
            const result = await state.applyGeometry(body)
            dispatch({ type: 'open', tab: makeTab(result, body.doc, { view: 'cad' }) })
            message(tr('已导入 {name} · 可在右下角开启选点', { name: body.name }))
            return result
          }}
        />
      )}
      {which?.import && (
        <Modal title={tr('导入设计到当前项目')} close={() => setModal('')}>
          <p>
            {which.name} · {which.import.filter((o) => o.op === 'create').length}
            {tr(' 份设计，自动避让重复编号')}
          </p>
          {which.warnings.map((w, i) => (
            <p key={i} className="notice">
              {w}
            </p>
          ))}
          <div className="dialogFoot">
            <button className="btn" onClick={() => setModal('')}>
              {tr('取消')}
            </button>
            <button
              className="btn primary"
              disabled={workBusy}
              onClick={async () => {
                try {
                  const result = await onEdit(which.import, tr('导入已有设计'))
                  setModal('')
                  dispatch({ type: 'open', tab: makeTab(result, which.import[0].id) })
                } catch (e) {
                  message(e.message)
                }
              }}
            >
              {tr('确认导入')}
            </button>
          </div>
        </Modal>
      )}
      {closing && (
        <Modal title={tr('有未采用的建模草稿')} close={() => closePrompt(null)}>
          <p>
            {tr('关闭「{title}」会丢弃这个标签页中的草稿。其余文档不受影响。', {
              title: tabTitle(closing, product),
            })}
          </p>
          <div className="dialogFoot">
            <button className="btn" onClick={() => closePrompt(null)}>
              {tr('保留标签页')}
            </button>
            <button className="btn red" onClick={() => closeTab(closing, true)}>
              {tr('放弃草稿并关闭')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
function Navigation({ ctx, left, side, modal, inspector, history, records, panel, setPanel }) {
  const { product, runs } = ctx
  const panes = [
    ['parts', tr('项目设计'), FolderTree],
    ['tasks', tr('计算任务'), ListChecks],
    ['versions', tr('版本历史'), History],
  ]
  const choose = async (key) => {
    if (panel === key && left) {
      side(false)
      return
    }
    if (key === 'versions') records(await api('/' + product.id + '/history'))
    setPanel(key)
    side(true)
    if (innerWidth < 760) inspector(false)
  }
  useEffect(() => {
    if (panel === 'versions' && left)
      api('/' + product.id + '/history')
        .then(records)
        .catch((e) => ctx.message(e.message))
  }, [panel, product.revision, left])
  const count = runs.filter(pending).length
  return (
    <>
      <div className="wfRail" role="toolbar" aria-label={tr('项目侧栏')}>
        {panes.map(([key, name, Icon]) => (
          <button
            key={key}
            className={left && panel === key ? 'active' : ''}
            aria-label={tr('打开{name}', { name })}
            title={name}
            aria-pressed={left && panel === key}
            onClick={() => choose(key).catch((e) => ctx.message(e.message))}
          >
            <Icon />
            {key === 'tasks' && count > 0 && <em>{count}</em>}
          </button>
        ))}
        <button aria-label={tr('项目记忆')} title={tr('项目记忆')} onClick={() => modal('memory')}>
          <BrainCircuit />
        </button>
      </div>
      <aside hidden={!left} className="pane wfLibrary">
        <div className="wfPanelHeading">
          <b>{panes.find((r) => r[0] === panel)?.[1] || tr('项目设计')}</b>
          <div className="spacer" />
          {panel === 'parts' && (
            <button
              className="tiny"
              aria-label={tr('新建设计')}
              title={tr('新建设计')}
              onClick={() => ctx.create()}
            >
              <Plus size={16} />
            </button>
          )}
          {panel === 'versions' && (
            <button className="btn bare" onClick={() => modal('history')}>
              {tr('恢复版本')}
            </button>
          )}
        </div>
        <div className="wfTreeSlot" hidden={panel !== 'parts'}>
          <UnifiedTree {...ctx} />
        </div>
        {panel === 'tasks' && <Tasks runs={runs} go={ctx.go} />}
        {panel === 'versions' && (
          <div className="paneScroll wfVersions">
            {ctx.doc && (
              <button className="btn" onClick={() => ctx.setDialog({ type: 'history', doc: ctx.doc })}>
                {tr('当前设计 · v')}
                {ctx.doc.revision}
              </button>
            )}
            <h3>{tr('整机版本')}</h3>
            {history.map((v) => (
              <div key={v.revision}>
                <span>v{v.revision}</span>
                <b>{v.note}</b>
                <small>
                  {stamp(v.updatedAt)}　{v.author}
                </small>
              </div>
            ))}
          </div>
        )}
      </aside>
    </>
  )
}
function TabStrip({
  product,
  references,
  revision,
  tabs,
  active,
  pair,
  cadByTab,
  focusDoc,
  closeTab,
  create,
  split,
  splitMenu,
  pickSplit,
}) {
  const current = useRef()
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])
  return (
    <div className="wfTabStrip">
      <div role="tablist" aria-label={tr('已打开的设计')} className="wfTabs">
        {tabs.map((t) => {
          const Icon = icons[t.kind],
            dirty = t.localEdit ? 1 : cadByTab.current.get(t.key)?.ops?.length
          return (
            <div
              className={
                'wfTab ' + (t.key === active ? 'selected' : pair?.includes(t.key) ? 'beside' : '')
              }
              key={t.key}
              ref={t.key === active ? current : null}
              onAuxClick={(e) => {
                if (e.button === 1) closeTab(t)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                if (t.key !== active) split(t.key)
                else pickSplit(true)
              }}
            >
              <button
                role="tab"
                data-tab={t.key}
                aria-selected={t.key === active}
                title={tabTitle(t, product) + (dirty ? tr(' · 草稿 ') + dirty : '')}
                onClick={() => focusDoc(t.key)}
              >
                <Icon size={15} />
                <span>{tabTitle(t, product)}</span>
                {!!dirty && <i aria-label={tr('草稿 ') + dirty} />}
              </button>
              {t.kind !== 'empty' && (
                <button
                  className="wfClose"
                  aria-label={tr('关闭 ') + tabTitle(t, product)}
                  onClick={() => closeTab(t)}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )
        })}
        <button
          className="tiny wfAddTab"
          title={tr('新建设计')}
          aria-label={tr('新建文档')}
          onClick={() => create()}
        >
          <Plus size={16} />
        </button>
      </div>
      <ReferenceTray references={references} revision={revision} />
      <button
        className="tiny"
        title={tr('选择分屏文档')}
        aria-label={tr('选择分屏文档')}
        onClick={() => pickSplit(!splitMenu)}
      >
        <ChevronDown size={15} />
      </button>
      {splitMenu && (
        <>
          <div className="wfDismiss" onClick={() => pickSplit(false)} />
          <div className="wfChoose">
            <b>{tr('与当前文档并排查看')}</b>
            {tabs
              .filter((t) => t.key !== active)
              .map((t) => (
                <button key={t.key} onClick={() => split(t.key)}>
                  {tabTitle(t, product)}
                </button>
              ))}
            {tabs.length < 2 && <small>{tr('打开多个文档后，可在这里选择另一侧。')}</small>}
            {pair && (
              <button
                onClick={() => {
                  split()
                  pickSplit(false)
                }}
              >
                {tr('退出分屏')}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
function Status({
  sync,
  linked,
  product,
  doc,
  tab,
  boardView,
  scoped,
  busy,
  fault,
  pair,
  split,
  modal,
  openChecks,
  actions,
  cad,
  issues,
}) {
  const result = scoped.result
  const missing = useMemo(() => (boardView ? ratsnest(boardView).length : 0), [boardView])
  const status = fault
    ? 'unsaved'
    : busy || scoped.loading
      ? 'loading'
      : scoped.error
        ? 'offline'
        : result?.state
  return (
    <footer>
      <button className="status" title={tr('查看版本历史')} onClick={() => modal('history')}>
        <i className={fault ? 'err' : busy ? 'saving' : ''} />
        {fault ? tr('未保存') : busy ? tr('保存中') : tr('已保存')}{' '}
        <span className="mono">v{product.revision}</span>
      </button>
      <i className="sep" />
      <span className="wfDocStatus">
        {tabTitle(tab, product)}
        {doc ? ' · v' + doc.revision : ''}
      </span>
      {!!cad?.ops?.length && (
        <button className="amber" onClick={() => actions.go('cad')}>
          {cad.stale ? tr('待复核') : tr('草稿')} {cad.ops.length}
        </button>
      )}
      {boardView ? (
        <span className="footInfo">
          {boardView.board.width} × {boardView.board.depth} mm
        </span>
      ) : (
        <span className="footInfo">
          {tr('{boards} 份 PCB · {assemblies} 个装配体', {
            boards: product.boards.length,
            assemblies: product.assemblies.length,
          })}
        </span>
      )}
      <WorkspaceStatus sync={sync} linked={linked} />
      <div className="spacer" />
      <button
        title={pair ? tr('退出分屏') : tr('分屏查看文档')}
        onClick={() => split()}
        className={pair ? 'green' : ''}
      >
        <Columns2 />
        {pair ? tr('退出分屏') : tr('分屏')}
      </button>
      {boardView && (
        <>
          <button
            className={'wireCount ' + (missing ? 'amber' : '')}
            onClick={() => actions.go('engines', 'quick')}
          >
            {missing}
            {tr(' 未布线')}
          </button>
          <button
            className="wf-footer-quick"
            title={tr('查看内置实时检查')}
            onClick={() => actions.go('engines', 'quick')}
          >
            <Verdict state={issues.length ? 'warning' : 'passed'} variant="plain">
              {issues.length ? tr('快速检查 · {count} 项', { count: issues.length }) : tr('快速检查通过')}
            </Verdict>
          </button>
          <button
            className="wf-footer-review"
            title={reviewText(result)}
            onClick={() => actions.go('checks')}
          >
            <Verdict state={status} variant="plain">
              {status === result?.state ? tr('复核 · ') + reviewText(result, true) : undefined}
            </Verdict>
          </button>
        </>
      )}
      <button title={tr('项目验证中心')} aria-label={tr('项目验证中心')} onClick={() => openChecks()}>
        <ShieldCheck />
        {tr('项目验证')}
      </button>
    </footer>
  )
}
initLanguage()
const root = createRoot(document.getElementById('root'))
initHost()
  .then((launch) => {
    if (launch)
      for (const key of [
        'id',
        'view',
        'engine',
        'workspace',
        'choose',
        'startup',
        'previewJob',
        'doc',
        'path',
        'assemblyId',
        ...scopeKeys,
      ])
        if (launch[key] !== undefined) params.set(key, launch[key])
    root.render(<App />)
  })
  .catch((e) =>
    root.render(
      <div className="empty boot" role="alert">
        {tr('无法连接 MCP Apps 宿主 · ')}
        {e.message}
      </div>,
    ),
  )
