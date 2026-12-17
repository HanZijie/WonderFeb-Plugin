import { tr } from './i18n.mjs'
import React, { createContext, useContext } from 'react'
import { MousePointer2, ScanLine } from 'lucide-react'
import './point-mode.css'

export const PointMode = createContext(null)

// A single project preference, but each control lives in the actual viewport.
// Results, toolbars and split-pane separators don't count toward that area.
export function PointToggle() {
  const setting = useContext(PointMode)
  if (!setting) return null
  const { picking, toggle } = setting
  const Icon = picking ? ScanLine : MousePointer2
  return (
    <button
      type="button"
      className="wfPointToggle"
      aria-label={tr('选点模式')}
      aria-pressed={picking}
      title={picking ? tr('结束选点，保留已有引用') : tr('开启选点模式，点击表面或勾选位置')}
      onClick={(e) => toggle(e.currentTarget)}
    >
      <Icon size={15} aria-hidden="true" />
      <span>{picking ? tr('结束选点') : tr('选点')}</span>
    </button>
  )
}
