import { useSyncExternalStore } from 'react'
import { Languages } from 'lucide-react'
import { getPreference, setLanguage, subscribeLanguage, languages, tr } from './i18n.mjs'

export default function LanguagePicker() {
  const value = useSyncExternalStore(subscribeLanguage, getPreference)
  const label = tr('界面语言')
  return (
    <label className="btn bare icon wfLanguage" title={label}>
      <Languages aria-hidden="true" />
      <select aria-label={label} value={value} onChange={(event) => setLanguage(event.target.value)}>
        <option value="auto">{tr('自动检测')}</option>
        {Object.entries(languages).map(([code, name]) => (
          <option key={code} value={code} lang={code}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}
