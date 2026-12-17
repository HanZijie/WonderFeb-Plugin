import React from 'react'
import {
  CheckCircle2,
  XCircle,
  TriangleAlert,
  Clock3,
  LoaderCircle,
  RefreshCw,
  CircleHelp,
  Activity,
  Info,
  Ban,
} from 'lucide-react'
import { tr } from './i18n.mjs'
import { labels } from '../src/verification.mjs'
const glyph = {
  passed: CheckCircle2,
  failed: XCircle,
  error: XCircle,
  missing: Clock3,
  queued: Clock3,
  cancelled: Ban,
  stale: RefreshCw,
  warning: TriangleAlert,
  unrated: CircleHelp,
  running: LoaderCircle,
  calculated: Activity,
  unsaved: TriangleAlert,
  offline: TriangleAlert,
  loading: LoaderCircle,
}
export default function Verdict({ state, children, variant = '', title }) {
  const Icon = glyph[state] || Info
  return (
    <span title={title} className={'wf-verdict ' + variant} data-outcome={state}>
      <Icon
        size={14}
        aria-hidden="true"
        className={['running', 'loading'].includes(state) ? 'rotating' : ''}
      />
      <span>{children || tr(labels[state])}</span>
    </span>
  )
}
