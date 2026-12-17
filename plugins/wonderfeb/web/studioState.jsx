import { tr } from './i18n.mjs'
import { useEffect, useState } from 'react'
import { getHost, requestMode } from './host.mjs'

export function stored(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key)
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* An embedded sandbox can deny persistent browser storage. */
  }
}
export function useHost() {
  const [host, update] = useState(() => getHost())
  const [full, fullscreen] = useState(!!document.fullscreenElement)
  useEffect(() => {
    const refresh = () => {
      update({ ...getHost() })
      fullscreen(!!document.fullscreenElement)
    }
    window.addEventListener('wonderfeb-host', refresh)
    document.addEventListener('fullscreenchange', refresh)
    return () => {
      window.removeEventListener('wonderfeb-host', refresh)
      document.removeEventListener('fullscreenchange', refresh)
    }
  }, [])
  const isFull = full || host.displayMode === 'fullscreen'
  async function toggle() {
    if (host.embedded && host.canFullscreen) await requestMode(isFull ? 'inline' : 'fullscreen')
    else if (document.fullscreenElement) await document.exitFullscreen()
    else if (!host.embedded && document.fullscreenEnabled)
      await document.documentElement.requestFullscreen()
    else throw Error(tr('当前宿主没有开放全屏请求，可使用专注模式展开画布。'))
    update({ ...getHost() })
  }
  return { ...host, isFull, toggle }
}
