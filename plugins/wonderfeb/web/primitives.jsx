import { tr, getLocale } from './i18n.mjs'
import React, { useEffect, useState } from 'react'
import { X, ChevronDown, ChevronRight } from 'lucide-react'

export function Modal({ title, close, children, wide = false }) {
  useEffect(() => {
    function escape(e) {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  })
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <section
        className={'dialog' + (wide ? ' wide' : '')}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          <button className="btn icon bare" aria-label={tr('关闭')} onClick={close}>
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}
export function Section({ title, children, action, initial = true }) {
  const [opened, set] = useState(initial)
  return (
    <section className="section">
      <div className="sectionHead">
        <button onClick={() => set(!opened)} aria-expanded={opened}>
          {opened ? <ChevronDown /> : <ChevronRight />}
          {title}
        </button>
        {action}
      </div>
      {opened && <div className="sectionBody">{children}</div>}
    </section>
  )
}
export function Field({
  label,
  value,
  onCommit,
  unit,
  options,
  placeholder,
  min,
  max,
  list,
  span = false,
}) {
  const [draft, set] = useState(String(value ?? ''))
  const numeric = typeof value === 'number'
  useEffect(() => set(String(value ?? '')), [value])
  const apply = () => {
    const v = numeric ? Number(draft) : draft.trim()
    set(String(value ?? ''))
    if (numeric && (!draft.trim() || !Number.isFinite(v) || v < min || v > max)) return
    if (v !== value) onCommit(v)
  }
  return (
    <label className={'inputWrap' + (span ? ' span' : '')}>
      <span>{label}</span>
      <div className="fieldBox">
        {options ? (
          <select
            aria-label={label}
            value={value}
            onChange={(e) => onCommit(numeric ? Number(e.target.value) : e.target.value)}
          >
            {options.map((o) => (
              <option value={o} key={o}>
                {o === '' ? tr('请选择') : o}
              </option>
            ))}
          </select>
        ) : (
          <input
            type={numeric ? 'number' : 'text'}
            aria-label={label}
            step="any"
            list={list}
            min={min}
            max={max}
            value={draft}
            placeholder={placeholder}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.target.blur()
              if (e.key === 'Escape') {
                set(String(value))
                e.target.value = String(value)
                e.target.blur()
              }
            }}
            onBlur={apply}
          />
        )}
        {unit && <small>{unit}</small>}
      </div>
    </label>
  )
}
export function download(file, content) {
  const href = URL.createObjectURL(
    content instanceof Blob ? content : new Blob([content], { type: 'application/octet-stream' }),
  )
  const a = document.createElement('a')
  a.href = href
  a.download = file.replace(/[\\/:*?"<>|]/g, '_')
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 8000)
}
let formatter
function formats() {
  const locale = getLocale()
  if (formatter?.locale !== locale) {
    formatter = {
      locale,
      number: new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }),
      date: new Intl.DateTimeFormat(locale, {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
    }
  }
  return formatter
}
export const fmt = (x) => formats().number.format(x)
export const stamp = (s) => {
  const date = new Date(s)
  return Number.isNaN(date.getTime()) ? '—' : formats().date.format(date)
}
export const netNames = (p) =>
  [...new Set(p.components.flatMap((c) => c.pads.map((p) => p.net)).filter(Boolean))].sort()

// A host may allow scripts but disable native form navigation. This surface
// only runs a local React callback. Preserve field validation and Enter.
export function LocalForm({ onSubmit, onKeyDown, ...props }) {
  if (!document.documentElement.hasAttribute('data-wonderfeb-app'))
    return <form {...props} onSubmit={onSubmit} onKeyDown={onKeyDown} />
  const submit = (e, button) => {
    if (!button || button.type !== 'submit' || button.form !== e.currentTarget) return
    e.preventDefault()
    if (!button.disabled && e.currentTarget.reportValidity()) onSubmit(e)
  }
  return (
    <form
      {...props}
      onSubmit={(e) => e.preventDefault()}
      onClick={(e) => submit(e, e.target.closest('button'))}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        if (
          !e.defaultPrevented &&
          e.key === 'Enter' &&
          !e.nativeEvent.isComposing &&
          e.target.tagName === 'INPUT'
        )
          submit(
            e,
            Array.from(e.currentTarget.elements).find((el) => el.type === 'submit'),
          )
      }}
    />
  )
}

// A marketplace installation ships the plugin directory, not the source-root scripts.
export function ToolCommands({ id }) {
  return (
    <>
      <div>
        {tr('源码根目录')} · <code>{id ? 'node scripts/doctor.mjs --require=' + id : 'npm run doctor'}</code>
      </div>
      <div>
        {tr('已安装插件目录')} · <code>node dist/cli.cjs doctor</code>
      </div>
    </>
  )
}
