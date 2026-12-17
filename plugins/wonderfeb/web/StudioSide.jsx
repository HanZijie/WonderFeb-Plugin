import LanguagePicker from './LanguagePicker.jsx'
import { tr, projectTitle } from './i18n.mjs'
import React, { useState, useEffect } from 'react'
import {
  Scan,
  Maximize,
  Minimize,
  LoaderCircle,
  Clock3,
  Power,
  PanelRightOpen,
  CloudCheck,
  TriangleAlert,
  FolderOpen,
} from 'lucide-react'
import { api } from './Workspace.jsx'
import { Modal, LocalForm } from './primitives.jsx'
import { catalog } from '../src/engines/catalog.mjs'
import { pending, labels, verdict } from '../src/verification.mjs'
import { workspaceRequest } from './useSharedWorkspace.jsx'

export function Tasks({ runs, go }) {
  return (
    <div className="studioList">
      <div className="paneScroll">
        {runs.map((run) => (
          <button
            key={run.job}
            className="sideLink engineTask"
            onClick={() => go('engines', run.engine, run.options?.scope)}
          >
            {pending(run) ? <LoaderCircle size={14} className="rotating" /> : <Clock3 size={14} />}
            <span>
              {catalog.find((e) => e.id === run.engine)?.name} ·{' '}
              {run.options?.scope?.boardId ?? tr('主板')}
            </span>
            <small>
              v{run.revision} · {tr(labels[verdict(run)])}
            </small>
          </button>
        ))}
        {!runs.length && <p className="studioBlank">{tr('这个项目还没有计算记录。')}</p>}
      </div>
    </div>
  )
}
export function ScreenButtons({ focus, toggleFocus, host, onMessage }) {
  return (
    <>
      <button
        className={'btn icon ' + (focus ? 'active' : 'bare')}
        aria-label={focus ? tr('退出专注') : tr('专注模式')}
        title={focus ? tr('退出专注 (Esc)') : tr('专注模式 (⇧F)')}
        onClick={toggleFocus}
      >
        <Scan />
      </button>
      <button
        className="btn bare icon screenButton"
        aria-label={host.isFull ? tr('退出全屏') : tr('全屏工作台')}
        title={host.isFull ? tr('退出全屏') : tr('全屏工作台')}
        onClick={async () => {
          try {
            await host.toggle()
          } catch (e) {
            if (!focus) toggleFocus()
            onMessage(e.message || tr('宿主未开放全屏，已展开画布'))
          }
        }}
      >
        {host.isFull ? <Minimize /> : <Maximize />}
      </button>
    </>
  )
}

export function ProjectMemory({ id, close, message }) {
  const [values, set] = useState(null),
    [original, baseline] = useState(null),
    [error, fail] = useState(''),
    [busy, save] = useState(false)
  useEffect(() => {
    let alive = true
    api('/' + id + '/memory')
      .then((data) => {
        if (alive) {
          baseline(data)
          set(data)
        }
      })
      .catch((e) => fail(e.message))
    return () => {
      alive = false
    }
  }, [id])
  const submit = async (e) => {
    e.preventDefault()
    if (busy || !values) return
    try {
      save(true)
      const edits = Object.fromEntries(
        Object.entries(values).filter(([k, value]) => value !== original[k]),
      )
      if (Object.keys(edits).length)
        await api('/' + id + '/memory', 'POST', { ...edits, expected: original })
      close()
      message(tr('已保存项目记忆'))
    } catch (err) {
      fail(err.message)
      save(false)
    }
  }
  return (
    <Modal title={tr('项目记忆')} close={close} wide>
      <LocalForm onSubmit={submit}>
        <p className="muted">{tr('当前项目的 Codex 会话可按需读取这些内容，对话历史各自保留。')}</p>
        {values &&
          [
            ['requirements', tr('设计需求')],
            ['constraints', tr('约束条件')],
            ['decisions', tr('技术决策')],
          ].map(([key, label]) => (
            <label className="studioForm" key={key}>
              {label}
              <textarea
                className="field"
                aria-label={label}
                value={values[key] || ''}
                maxLength={12000}
                onChange={(e) => set({ ...values, [key]: e.target.value })}
              />
            </label>
          ))}
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        <div className="dialogFoot">
          <button className="btn" type="button" onClick={close} disabled={busy}>
            {tr('取消')}
          </button>
          <button className="btn primary" disabled={!values || busy}>
            {tr('保存')}
          </button>
        </div>
      </LocalForm>
    </Modal>
  )
}
export function WorkspaceSwitch({ enabled, linked, toggle, busy = false }) {
  const title =
    (linked ? tr('已关联 Codex 项目 · ') : '') + (enabled ? tr('关闭并保留工作区') : tr('开启工作台'))
  return (
    <button
      type="button"
      className={'btn workspaceSwitch ' + (enabled ? 'bare' : 'primary')}
      disabled={busy}
      aria-pressed={enabled}
      title={title}
      aria-label={enabled ? tr('项目工作台') : tr('开启工作台')}
      onClick={toggle}
    >
      {enabled ? <Power /> : <PanelRightOpen />}
      <span>{enabled ? tr('工作台') : tr('开启工作台')}</span>
    </button>
  )
}
export function Paused({ initial, load, projects, message }) {
  const { product, record } = initial
  const [busy, set] = useState(false)
  const resume = async (announce = true) => {
    if (busy) return
    set(true)
    try {
      if (announce)
        await workspaceRequest(product.id, record.binding?.key, {
          action: '/switch',
          body: { enabled: true },
        })
      await load(product.id)
    } catch (e) {
      message(e.message)
      set(false)
    }
  }
  useEffect(() => {
    let live = true
    const poll = async () => {
      if (document.hidden || busy || !live) return
      try {
        const r = await workspaceRequest(product.id, record.binding?.key, { since: record.version })
        if (live && r.enabled) resume(false)
      } catch {}
    }
    const timer = setInterval(poll, 1800)
    window.addEventListener('focus', poll)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('focus', poll)
    }
  }, [busy])
  return (
    <main className="app wfPaused">
      <LanguagePicker />
      <div>
        <img src="/icon.svg" alt="WonderFeb" width="40" height="40" />
        <h1>{projectTitle(product)}</h1>
        <p>{tr('项目工作台已关闭。重新开启时恢复文档、视图和草稿。')}</p>
        <WorkspaceSwitch enabled={false} toggle={() => resume()} busy={busy} />
        <details>
          <summary>{tr('打开其他项目')}</summary>
          {projects
            .filter((p) => p.id !== product.id && !p.archived)
            .map((p) => (
              <button
                className="btn bare"
                key={p.id}
                onClick={() => load(p.id).catch((e) => message(e.message))}
              >
                <FolderOpen />
                {projectTitle(p)}
              </button>
            ))}
        </details>
      </div>
    </main>
  )
}
export function WorkspaceStatus({ sync, linked }) {
  const text = sync.error
    ? tr('工作区未同步')
    : sync.status === 'saving'
      ? tr('正在同步')
      : linked
        ? tr('项目已关联')
        : tr('工作区已同步')
  return (
    <span
      className={'wfSpaceStatus ' + (sync.error ? 'amber' : '')}
      title={linked ? tr('与本项目的其他会话共享设计工作区') : tr('本机按项目保存视图和草稿')}
    >
      {sync.error ? (
        <TriangleAlert />
      ) : sync.status === 'saving' ? (
        <LoaderCircle className="rotating" />
      ) : (
        <CloudCheck />
      )}
      {text}
    </span>
  )
}
