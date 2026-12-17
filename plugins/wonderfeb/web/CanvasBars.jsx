import React, { useId, useLayoutEffect, useRef } from 'react'

// A single tab stop per toolbar. Older hosts need keyboard navigation in JS.
export function CanvasToolbar({ label, className = '', children }) {
  const bar = useRef(null)
  useLayoutEffect(() => {
    if ('focusGroup' in HTMLElement.prototype) return
    const root = bar.current
    const buttons = () => Array.from(root.querySelectorAll('button'))
    const focusItem = (button) =>
      buttons().forEach((b) => {
        b.tabIndex = b === button ? 0 : -1
      })
    const init = () => {
      const items = buttons()
      focusItem(
        items.find((b) => b === document.activeElement) ??
          items.find((b) => b.tabIndex === 0) ??
          items[0],
      )
    }
    const focus = (e) => focusItem(e.target)
    const move = (e) => {
      if (e.metaKey || e.altKey || e.ctrlKey) return
      const items = buttons(),
        i = items.indexOf(e.target)
      if (i < 0) return
      const step = getComputedStyle(root).direction === 'rtl' ? -1 : 1
      const next = { Home: 0, End: items.length - 1, ArrowRight: i + step, ArrowLeft: i - step }[e.key]
      if (next === undefined) return
      e.preventDefault()
      items[(next + items.length) % items.length]?.focus()
    }
    init()
    const observer = new MutationObserver(init)
    observer.observe(root, { childList: true, subtree: true })
    root.addEventListener('focusin', focus)
    root.addEventListener('keydown', move)
    return () => {
      observer.disconnect()
      root.removeEventListener('focusin', focus)
      root.removeEventListener('keydown', move)
    }
  }, [])
  return (
    <div
      className={'wfToolRow ' + className}
      role="toolbar"
      aria-label={label}
      focusgroup="toolbar wrap"
      ref={bar}
    >
      {children}
    </div>
  )
}
export function ToolGroup({ label, children, end = false }) {
  return (
    <div role="group" aria-label={label} className={'wfToolGroup' + (end ? ' atEnd' : '')}>
      {children}
    </div>
  )
}
export function Divider() {
  return <span role="separator" aria-orientation="vertical" className="wfBarRule" />
}
export function ToolAction({
  label,
  icon: Icon,
  iconOnly = false,
  disabled = false,
  pressed,
  onClick,
  spin,
}) {
  const id = useId()
  const hint =
    iconOnly &&
    typeof HTMLButtonElement !== 'undefined' &&
    'interestForElement' in HTMLButtonElement.prototype &&
    'popover' in HTMLElement.prototype &&
    CSS.supports('position-area: block-end') &&
    CSS.supports('anchor-name: --wf-control')
  return (
    <>
      <button
        type="button"
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
        aria-label={label}
        title={hint ? undefined : label}
        {...(hint ? { interestfor: id } : {})}
        onClick={disabled ? undefined : onClick}
      >
        <Icon aria-hidden="true" size={15} className={spin ? 'rotating' : undefined} />
        {!iconOnly && <span>{label}</span>}
      </button>
      {hint && (
        <span id={id} className="wfToolHint" popover="hint">
          {label}
        </span>
      )}
    </>
  )
}
