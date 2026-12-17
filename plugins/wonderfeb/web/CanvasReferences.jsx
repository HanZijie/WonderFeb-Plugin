import { tr } from './i18n.mjs'
import { appLink } from '../src/app-link.mjs'
import { frameHover } from './fastPick.mjs'
import { worldProjection } from './nativeMesh.mjs'
import { api } from './Workspace.jsx'
import { annotationOptions, canAnnotate, openAnnotation } from './annotation.mjs'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, ListChecks, X, Trash2, MessageSquarePlus } from 'lucide-react'
import {
  getHost,
  onHostReferences,
  updateHostReferences,
  appendHostDraft,
  canAppendDraft,
  hostFetch,
} from './host.mjs'
import { referenceAt, projectReference, canvasSelector } from './referenceSpace.mjs'
import { referenceSchema, maxReferences } from '../src/canvas-references.mjs'
import './references.css'

const viewNames = {
  pcb: 'PCB',
  schematic: '原理图',
  model: '3D 外形',
  cad: '3D 建模',
  scene: '装配',
  assembly: '装配预览',
  wave: '波形',
  simulation: '仿真',
  engines: '引擎',
}
const names = { board: '板框', lid: '上盖', base: '底壳' }
const round = (v) => +v.toFixed(6)
const asLabel = (r) =>
  r.instancePath ||
  (Object.hasOwn(names, r.ref) ? tr(names[r.ref]) : r.ref) ||
  (r.space === 'chart' ? tr('波形点') : r.space === 'focal-mm' ? tr('焦平面') : tr('位置'))
function description(r, sample = true) {
  return (
    (tr(viewNames[r.view]) ?? r.view) +
    ' · ' +
    asLabel(r) +
    (r.geometryId ? tr(' · 面 ') + (r.faceIndex + 1) : '') +
    '  (' +
    r.point.map((v) => +v.toFixed(3)).join(', ') +
    ')' +
    (r.space.endsWith('-mm') ? ' mm' : '') +
    (sample && r.sample ? ' · ' + r.sample : '')
  )
}
function content(projectId, r) {
  return {
    title: description(r, false),
    text: 'WonderFeb ' + JSON.stringify({ projectId, ...r }),
  }
}

// Keep a single ordered set per product, independent from the inspector's
// current editable object. Restored workspaces follow the same native bridge.
export function useCanvasReferences(product, initial, intent, message, binding) {
  const browser = canAnnotate()
  const draft = canAppendDraft() && getHost().referenceMode === 'local'
  const handedOff = useRef(null)
  const dirty = useRef(!!initial?.length)
  const [items, set] = useState(initial ?? [])
  const [mode, mark] = useState('local')
  // Slots reserve click order immediately. Provisional hits never cross the
  // workspace/host boundary and can be removed before the kernel responds.
  const [rows, renderRows] = useState(items)
  const slots = useRef(items),
    requests = useRef(new Map())
  const projecting = rows.length - items.length
  const abortAll = () => {
    for (const c of requests.current.values()) c.abort()
    requests.current.clear()
  }
  const activeRevision = useRef(product.revision)
  activeRevision.current = product.revision
  const current = useRef(items),
    sent = useRef(null),
    generation = useRef(0)
  const publish = (next) => {
    const seq = ++generation.current
    if (getHost().referenceMode === 'local') {
      mark('local')
      return
    }
    const attachments = next.map((r) => content(product.id, r))
    sent.current = attachments
    mark('pending')
    updateHostReferences(attachments)
      .then((result) => {
        if (seq === generation.current) mark(result)
      })
      .catch(() => {
        if (seq !== generation.current) return
        mark('error')
        message(tr('Codex 未确认引用更新，请核对输入框。画布引用仍可复制。'))
      })
  }
  function replace(next) {
    slots.current = next
    renderRows(next)
    const ready = next.filter((r) => !r.pending)
    if (current.current.length === ready.length && current.current.every((r, i) => ready[i] === r))
      return false
    current.current = ready
    set(ready)
    return true
  }
  function change(next) {
    if (!replace(next)) return
    intent()
    dirty.current = true
    publish(current.current)
  }
  function remove(id) {
    requests.current.get(id)?.abort()
    requests.current.delete(id)
    change(slots.current.filter((r) => r.id !== id))
  }
  function offer(target, explicit = false) {
    const refs = current.current
    if (!refs.length || (!explicit && !dirty.current)) return
    if (browser) {
      const batch = Array.from(crypto.getRandomValues(new Uint8Array(12)), (v) =>
        v.toString(16).padStart(2, '0'),
      ).join('')
      const options = annotationOptions(product, refs, batch, description)
      const tray = target.closest('.wfApp')?.querySelector('.wfRefTray')
      const accepted = openAnnotation(tray ?? target, options)
      if (!accepted) {
        mark('declined')
        message(tr('浏览器未接收批注，请点“打开批注”重试或复制引用'))
        return
      }
      dirty.current = false
      mark('offered')
      const suffix = binding ? '?binding=' + encodeURIComponent(binding) : ''
      hostFetch('/api/projects/' + product.id + '/workspace/references' + suffix, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WonderFeb': '1' },
        body: JSON.stringify({ batch, references: refs }),
      })
        .then((res) => {
          if (!res.ok) throw Error()
        })
        .catch(() => message(tr('批注引用快照未保存，请保留当前选点或复制引用')))
    } else if (draft) {
      if (handedOff.current === refs) return
      handedOff.current = refs
      const seq = ++generation.current
      mark('pending')
      appendHostDraft(refs.map((r) => content(product.id, r)))
        .then(() => {
          if (seq === generation.current) {
            dirty.current = false
            mark('draft')
          }
        })
        .catch(() => {
          if (seq === generation.current) {
            handedOff.current = null
            mark('error')
            message(tr('未确认加入草稿，请先核对输入框'))
          }
        })
    }
  }
  // The active native pane also follows selections made on a local canvas.
  // Never deliver to a background session or publish an empty initial set.
  useEffect(() => {
    const syncVisible = () => {
      if (document.hidden || getHost().referenceMode === 'local') return
      const next = current.current
      if (!next.length && !sent.current?.length) return
      if (
        sent.current?.length === next.length &&
        next.every((r, i) => sent.current[i].text === content(product.id, r).text)
      )
        return
      publish(next)
    }
    syncVisible()
    document.addEventListener('visibilitychange', syncVisible)
    return () => document.removeEventListener('visibilitychange', syncVisible)
  }, [product.id])
  useEffect(() => {
    const off = onHostReferences((texts) => {
      if (!sent.current?.length) return
      const remaining = new Set(texts)
      const removed = new Set(sent.current.filter((r) => !remaining.has(r.text)).map((r) => r.text))
      if (!removed.size) return
      sent.current = sent.current.filter((r) => remaining.has(r.text))
      intent()
      replace(slots.current.filter((r) => r.pending || !removed.has(content(product.id, r).text)))
    })
    return () => {
      off()
      abortAll()
      generation.current++
      if (sent.current?.length) updateHostReferences([]).catch(() => {})
    }
  }, [product.id])
  function validated(data, id) {
    const ref = referenceSchema.safeParse({
      ...data,
      id,
      point: data.geometryId ? data.point : data.point.map(round),
      normal: data.geometryId ? data.normal : data.normal?.map(round),
    })
    if (!ref.success) throw Error(tr('无法读取此位置，请重新选择'))
    return ref.data
  }
  function add(data) {
    if (slots.current.length >= maxReferences)
      return message(tr('已选满 {count} 个引用，请先移除一项', { count: maxReferences }))
    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('')
    if (!data.geometryId) {
      try {
        change([...slots.current, validated(data, id)])
      } catch (err) {
        message(err.message)
      }
      return
    }
    const ctrl = new AbortController()
    requests.current.set(id, ctrl)
    replace([...slots.current, { ...data, id, pending: true }])
    api(
      '/' + product.id + '/geometry',
      'POST',
      {
        action: 'project',
        revision: data.revision,
        doc: data.localPoint ? data.ref : data.documentId,
        geometryId: data.geometryId,
        faceIndex: data.faceIndex,
        point: data.localPoint ?? data.point,
      },
      ctrl.signal,
    )
      .then((precise) => {
        if (ctrl.signal.aborted) return
        if (
          activeRevision.current !== data.revision ||
          precise.geometryId !== data.geometryId ||
          precise.revision !== data.revision
        )
          throw Error(tr('零件版本已变化，请重新选点'))
        const hit = data.nativeMatrix
          ? worldProjection(data, precise)
          : { ...data, point: precise.point, normal: precise.normal, uv: precise.uv }
        const ref = validated(
          { ...hit, surfaceType: precise.type, projectionDistance: precise.distance },
          id,
        )
        const same = current.current.find(
          (r) =>
            r.geometryId === ref.geometryId &&
            r.revision === ref.revision &&
            r.documentId === ref.documentId &&
            r.instancePath === ref.instancePath &&
            r.faceIndex === ref.faceIndex &&
            Math.hypot(...r.point.map((n, i) => n - ref.point[i])) < 1e-5,
        )
        const next = slots.current
        if (!next.some((r) => r.id === id)) return
        if (same) change(next.filter((r) => r.id !== id && r.id !== same.id))
        else change(next.map((r) => (r.id === id ? ref : r)))
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return
        remove(id)
        message(tr('曲面选点失败 · ') + e.message)
      })
      .finally(() => requests.current.delete(id))
  }
  return {
    items,
    globalAppUrl: !getHost().embedded ? appLink(product.id, binding) : null,
    rows,
    projecting,
    mode,
    publish: () => publish(current.current),
    browser,
    draft,
    finish: (button) => offer(button),
    offer: (button) => offer(button, true),
    restore(next) {
      if (JSON.stringify(next) === JSON.stringify(current.current)) return
      abortAll()
      replace(next)
      dirty.current = !!next.length
      if (!document.hidden && (next.length || sent.current?.length)) publish(next)
      else mark('local')
    },
    remove,
    add,
    clear() {
      abortAll()
      change([])
    },
    async copy() {
      const text = current.current.map((r) => content(product.id, r).text).join('\n')
      try {
        await navigator.clipboard.writeText(text)
        message(tr('已复制 {count} 条画布引用', { count: current.current.length }))
      } catch {
        return text
      }
    },
  }
}

export function ReferenceTray({ references, revision }) {
  const { items, mode } = references
  const [expanded, show] = useState(false),
    [manual, select] = useState('')
  const root = useRef(),
    button = useRef()
  useEffect(() => {
    select('')
    if (!items.length) show(false)
  }, [items])
  useEffect(() => {
    if (!expanded) return
    const dismiss = (e) => {
      if (!root.current?.contains(e.target)) show(false)
    }
    const esc = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        show(false)
        button.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', esc, true)
    }
  }, [expanded])
  if (references.projecting)
    return (
      <div className="wfRefTray">
        <span className="wfProjecting" role="status">
          {tr('正在定位 · ')}
          {references.projecting}
        </span>
        <button title={tr('清空画布引用')} aria-label={tr('清空画布引用')} onClick={references.clear}>
          <Trash2 size={14} />
        </button>
      </div>
    )
  if (!items.length) return null
  const status = {
    attachments: tr('已加入 Codex 输入框'),
    context: tr('已加入 Codex 上下文'),
    local: tr('画布引用'),
    offered: tr('已请求批注，请在 Codex 中保存'),
    declined: tr('批注未打开'),
    draft: tr('已加入 Codex 草稿'),
    pending: tr('正在添加引用'),
    error: tr('引用未同步'),
  }[mode]
  const title = status + ' · ' + items.length + tr(' 项')
  return (
    <div className="wfRefTray" ref={root} oai-annotatable={'WonderFeb · ' + items.length + tr(' 项引用')}>
      <button
        ref={button}
        aria-expanded={expanded}
        title={title}
        aria-label={title}
        onClick={() => show(!expanded)}
      >
        <ListChecks size={16} />
        <span aria-live="polite">
          {mode === 'attachments'
            ? tr('已引用')
            : mode === 'draft'
              ? tr('已加入')
              : mode === 'declined'
                ? tr('未加入')
                : mode === 'offered'
                  ? tr('待保存')
                  : tr('引用')}{' '}
          {items.length}
        </span>
      </button>
      {(references.browser || references.draft) && (
        <button
          className="wfAttachPoints"
          aria-label={references.browser ? tr('打开批注') : tr('加入 Codex')}
          title={
            references.browser
              ? tr('在 Codex 中打开选点批注，保存后加入输入框')
              : tr('追加到当前 Codex 草稿')
          }
          disabled={references.draft && (mode === 'draft' || mode === 'pending')}
          onClick={(e) => references.offer(e.currentTarget)}
        >
          <MessageSquarePlus size={14} aria-hidden="true" />
          <span>{references.browser ? tr('打开批注') : tr('加入 Codex')}</span>
        </button>
      )}
      <button
        title={tr('复制画布引用')}
        aria-label={tr('复制画布引用')}
        onClick={async () => {
          const text = await references.copy()
          if (text) {
            select(text)
            show(true)
          }
        }}
      >
        <Copy size={14} />
      </button>
      <button title={tr('清空画布引用')} aria-label={tr('清空画布引用')} onClick={references.clear}>
        <Trash2 size={14} />
      </button>
      {expanded && (
        <div className="wfCanvasRefList" role="region" aria-label={tr('已选画布引用')}>
          <strong>{title}</strong>
          {references.globalAppUrl && (
            <p>
              <a className="wfNativeLink" href={references.globalAppUrl}>
                {tr('打开独立 MCP App ↗')}
              </a>{' '}
              {tr('· 使用独立对话')}
            </p>
          )}
          {references.browser ? (
            <p>
              {tr(
                '当前是网页模式。结束选点后可保存浏览器批注。要同步到当前输入框，请在此对话的应用侧栏打开 WonderFeb。',
              )}
            </p>
          ) : references.draft ? (
            <p>{tr('结束选点后会追加到当前草稿。再次选择不会修改已追加的文字。')}</p>
          ) : (
            getHost().referenceMode === 'local' && (
              <p>
                {tr(
                  '已在项目中保存。此页面没有输入框接口，可以复制引用，或在当前会话的 WonderFeb 应用面板中自动同步。',
                )}
              </p>
            )
          )}
          {['local', 'error'].includes(mode) && getHost().referenceMode !== 'local' && (
            <button className="btn" onClick={references.publish}>
              {tr('加入当前 Codex 对话')}
            </button>
          )}
          {manual && (
            <label>
              {tr('剪贴板不可用，请手动复制')}
              <textarea
                aria-label={tr('画布引用文本')}
                readOnly
                ref={(el) => el?.select()}
                value={manual}
              />
            </label>
          )}
          {items.map((r, i) => (
            <div className="wfRefRow" key={r.id}>
              <b>{i + 1}</b>
              <div>
                <small>
                  {r.documentId} · v{r.revision}
                  {r.draftJob ? tr(' · 草稿') : ''}
                  {r.sourceRevision ? tr(' · 计算 v') + r.sourceRevision : ''}
                  {r.revision !== revision ? tr(' · 旧版本') : ''}
                </small>
                <div>{description(r)}</div>
              </div>
              <button
                aria-label={tr('移除引用 ') + (i + 1)}
                title={tr('移除引用')}
                onClick={() => references.remove(r.id)}
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function sameLocation(a, b, el, rect, x, y) {
  if (
    a.geometryId !== b.geometryId ||
    a.faceIndex !== b.faceIndex ||
    a.plot !== b.plot ||
    a.sourceJob !== b.sourceJob ||
    a.space !== b.space ||
    a.ref !== b.ref ||
    a.body !== b.body ||
    a.instancePath !== b.instancePath
  )
    return false
  if (b.kind === 'object') return true
  if (a.normal && b.normal && a.normal.reduce((dot, v, i) => dot + v * b.normal[i], 0) < 0.96)
    return false
  const pos = projectReference(el, a, rect)
  if (!pos || Math.hypot(pos[0] - x, pos[1] - y) > 5) return false
  // Two parallel faces can project onto the same screen pixel.
  return !a.normal || Math.abs(a.normal.reduce((v, n, i) => v + n * (a.point[i] - b.point[i]), 0)) < 0.05
}

function visibleCanvases(root) {
  return Array.from(root.querySelectorAll(canvasSelector)).filter(
    (el) => el.clientWidth && el.clientHeight,
  )
}
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))

// One interaction layer per document. No transient hover coordinates go into
// React's product state, the shared snapshot or the user's undo stack.
export function ReferenceLayer({ tab, visible, revision, references }) {
  const layer = useRef(),
    check = useRef(),
    anchor = useRef(null),
    pins = useRef(new Map())
  const sheet = (tab.view === 'schematic' && tab.sheet) || undefined
  const entries = references.rows
    .map((r, i) => ({ r, i }))
    .filter(
      ({ r }) =>
        r.documentId === tab.id &&
        r.view === tab.view &&
        r.revision === revision &&
        r.sheet === sheet &&
        ['boardId', 'enclosureId', 'simulationId'].every(
          (k) => (r.scope?.[k] ?? null) === (tab.scope?.[k] ?? null),
        ),
    )
  const live = useRef()
  live.current = { tab, entries, references, revision, sheet }
  const toggle = () => {
    const data = anchor.current
    if (!data || !data.el.isConnected) return
    if (data.id) live.current.references.remove(data.id)
    else live.current.references.add(data.ref)
    anchor.current = null
    check.current.hidden = true
  }
  useLayoutEffect(() => {
    if (!visible) return
    const root = layer.current.parentElement,
      action = check.current
    const hoverFrame = frameHover(hover)
    const hide = () => {
      hoverFrame.cancel()
      anchor.current = null
      action.hidden = true
    }
    const display = (el, hit, x, y, direct = false) => {
      const { tab, entries, revision, sheet } = live.current
      if (!hit || !el || el.closest('[data-native-preview="candidate"]')) return hide()
      const bounds = el.getBoundingClientRect(),
        pane = root.getBoundingClientRect()
      const draftJob = el.closest('[data-ref-job]')?.dataset.refJob || undefined
      const source = el.closest('[data-source-job]')?.dataset
      const ref = {
        ...hit,
        sourceJob: source?.sourceJob,
        sourceRevision: source?.sourceRevision ? Number(source.sourceRevision) : undefined,
        revision,
        documentId: tab.id,
        view: tab.view,
        sheet,
        scope: tab.scope || undefined,
        draftJob,
      }
      const match = entries.find(
        ({ r }) => r.draftJob === draftJob && sameLocation(r, ref, el, bounds, x, y),
      )
      const dx = x + 38 < bounds.right ? 22 : -22,
        dy = y - 38 > bounds.top ? -22 : 22
      const cx = clamp(x + dx, bounds.left + 15, bounds.right - 15),
        cy = clamp(y + dy, bounds.top + 15, bounds.bottom - 15)
      anchor.current = { el, x, y, cx, cy, ref, id: match?.r.id }
      if (direct) return toggle()
      action.style.left = cx - pane.left + 'px'
      action.style.top = cy - pane.top + 'px'
      action.style.setProperty('--pin-x', x - cx + 'px')
      action.style.setProperty('--pin-y', y - cy + 'px')
      action.setAttribute('aria-pressed', String(!!match))
      action.setAttribute('aria-label', tr('引用 ') + description(ref))
      action.title = (match ? tr('取消引用') : tr('添加引用')) + ' · ' + description(ref)
      action.hidden = false
    }
    function hover(e) {
      if (e.buttons || e.pointerType === 'touch') return
      if (action.contains(e.target)) return
      const el = e.target.closest(canvasSelector)
      if (!el) return hide()
      const prev = anchor.current
      const { clientX: x, clientY: y } = e
      // Leave a corridor between the pinned point and the check mark. Otherwise
      // a button that follows the mouse can never actually be clicked.
      if (prev?.el === el) {
        const dx = prev.cx - prev.x,
          dy = prev.cy - prev.y,
          px = x - prev.x,
          py = y - prev.y
        const t = (px * dx + py * dy) / (dx * dx + dy * dy)
        if (t >= 0 && t <= 1.35 && Math.hypot(px - t * dx, py - t * dy) < 5 + 9 * t) return
      }
      display(el, referenceAt(el, e), x, y)
    }
    function direct(e) {
      if (tab.view !== 'cad' || !e.detail) return
      display(e.target, e.detail.hit, e.detail.x, e.detail.y, true)
    }
    function center(el, x, y) {
      const r = el.getBoundingClientRect()
      x = clamp(x ?? r.left + r.width / 2, r.left + 1, r.right - 1)
      y = clamp(y ?? r.top + r.height / 2, r.top + 1, r.bottom - 1)
      const target = document.elementFromPoint(x, y)
      display(el, referenceAt(el, { clientX: x, clientY: y, target }), x, y)
    }
    function move(e) {
      if (!anchor.current || e.target !== action) return
      if (e.key === 'Escape') {
        hide()
        return
      }
      const delta = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
      if (!delta) return
      e.preventDefault()
      e.stopPropagation()
      const { el, x, y } = anchor.current,
        k = e.shiftKey ? 1 : 10
      center(el, x + k * delta[0], y + k * delta[1])
    }
    function down(e) {
      if (!action.contains(e.target)) hide()
    }
    function draw() {
      if (!live.current.entries.length) return
      const rect = root.getBoundingClientRect()
      const canvases = visibleCanvases(root).filter(
        (el) => !el.closest('[data-native-preview="candidate"]'),
      )
      const views = canvases.map((el) => ({
        el,
        bounds: el.getBoundingClientRect(),
        sourceJob: el.closest('[data-source-job]')?.dataset.sourceJob,
        plot: el.dataset.wfPlot || undefined,
        draft: el.closest('[data-ref-job]')?.dataset.refJob || undefined,
      }))
      const moves = []
      for (const { r } of live.current.entries) {
        const pin = pins.current.get(r.id)
        if (!pin) continue
        const view = views.find(
          (v) => v.sourceJob === r.sourceJob && v.plot === r.plot && v.draft === r.draftJob,
        )
        const bounds = view?.bounds
        const pos = view && projectReference(view.el, r, bounds)
        const shown =
          pos &&
          pos[0] >= bounds.left &&
          pos[0] <= bounds.right &&
          pos[1] >= bounds.top &&
          pos[1] <= bounds.bottom
        moves.push([
          pin,
          shown
            ? 'translate(' +
              (pos[0] - rect.left) +
              'px,' +
              (pos[1] - rect.top) +
              'px) translate(-50%,-50%)'
            : '',
        ])
      }
      for (const [pin, transform] of moves) {
        if (pin.hidden !== !transform) pin.hidden = !transform
        if (transform && pin.style.transform !== transform) pin.style.transform = transform
      }
    }
    const scroll = () => {
      hide()
      draw()
    }
    const onDraw = () => draw()
    const keyboard = () => {
      const el = visibleCanvases(root)[0]
      if (el) {
        center(el)
        action.focus({ preventScroll: true })
      }
    }
    let touch = null
    const touchDown = (e) => {
      down(e)
      if (e.pointerType === 'touch' && !action.contains(e.target))
        touch = e.isPrimary ? { x: e.clientX, y: e.clientY, el: e.target.closest(canvasSelector) } : null
    }
    const touchUp = (e) => {
      if (e.pointerType !== 'touch' || !touch?.el) return
      const { el, x, y } = touch
      touch = null
      if (
        Math.hypot(e.clientX - x, e.clientY - y) < 4 &&
        !(tab.view === 'cad' && el.hasAttribute('data-wf-space'))
      )
        center(el, x, y)
    }
    const onKeyStart = (e) => {
      if (e.target.closest('.wfRefStart')) keyboard()
    }
    const onLeave = (e) => {
      if (e.target === root && document.activeElement !== action) hide()
    }
    const handlers = {
      pointermove: hoverFrame.move,
      pointerdown: touchDown,
      pointerup: touchUp,
      pointerleave: onLeave,
      wheel: hide,
      scroll,
      keydown: move,
      'wf-surface-hit': direct,
      'wf-draw': onDraw,
      click: onKeyStart,
    }
    for (const [type, fn] of Object.entries(handlers)) root.addEventListener(type, fn, true)
    const resize = new ResizeObserver(draw)
    resize.observe(root)
    const observer = new MutationObserver(draw)
    if (entries.length)
      observer.observe(root.querySelector('.wfSurface'), {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'transform',
          'viewBox',
          'data-native-preview',
          'data-ref-job',
          'data-wf-plot',
          'data-source-job',
        ],
      })
    draw()
    return () => {
      for (const [type, fn] of Object.entries(handlers)) root.removeEventListener(type, fn, true)
      resize.disconnect()
      observer.disconnect()
      hide()
    }
  }, [tab.view, tab.id, visible, sheet, revision, references.rows])
  return (
    <div className="wfRefLayer" ref={layer}>
      <button type="button" className="wfRefStart" aria-label={tr('用方向键定位画布引用')}>
        {tr('定位画布引用')}
      </button>
      {entries.map(({ r, i }) => (
        <button
          key={r.id}
          type="button"
          ref={(node) => {
            if (node) pins.current.set(r.id, node)
            else pins.current.delete(r.id)
          }}
          className="wfRefPin"
          data-pending={r.pending || undefined}
          title={r.pending ? tr('正在核对曲面位置，点击取消') : description(r) + tr(' · 点击移除')}
          aria-label={tr('取消引用 ') + (i + 1) + ' ' + asLabel(r)}
          onClick={() => references.remove(r.id)}
        >
          {i + 1}
        </button>
      ))}
      <button
        ref={check}
        className="wfRefCheck"
        type="button"
        hidden
        onClick={toggle}
        aria-label={tr('添加画布引用')}
      >
        <Check size={17} strokeWidth={2.5} />
      </button>
    </div>
  )
}
