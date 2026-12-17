import en from './locales/en.json' with { type: 'json' }
import zhTW from './locales/zh-TW.json' with { type: 'json' }
import ja from './locales/ja.json' with { type: 'json' }
import ko from './locales/ko.json' with { type: 'json' }
import es from './locales/es.json' with { type: 'json' }
import fr from './locales/fr.json' with { type: 'json' }
import de from './locales/de.json' with { type: 'json' }
import pt from './locales/pt.json' with { type: 'json' }

// Source messages are Simplified Chinese. Keep all translations in the bundle
// so the same code works in an offline, opaque-origin MCP Apps frame.
export const languages = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português',
}
const messages = { 'zh-TW': zhTW, en, ja, ko, es, fr, de, pt }
const storageKey = 'wonderfeb.language'

export function matchLanguage(tags) {
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag) continue
    try {
      const locale = new Intl.Locale(tag.replaceAll('_', '-'))
      if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-TW' : 'zh-CN'
      if (Object.hasOwn(languages, locale.language)) return locale.language
    } catch {
      // A malformed host value should not hide the browser's preferences.
    }
  }
  return 'en'
}

let preference = 'auto'
let hostLanguage
let locale = 'zh-CN'
const listeners = new Set()
export const getLocale = () => locale
export const getPreference = () => preference
export function subscribeLanguage(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function refresh() {
  locale =
    preference === 'auto'
      ? matchLanguage([hostLanguage, ...(window.navigator.languages || []), window.navigator.language])
      : preference
  document.documentElement.lang = locale
  for (const listener of listeners) listener()
}

export function initLanguage() {
  try {
    const saved = localStorage.getItem(storageKey)
    if (Object.hasOwn(languages, saved)) preference = saved
  } catch {
    // Storage is optional in a sandbox. The selection still lasts for this panel.
  }
  refresh()
  window.addEventListener('languagechange', refresh)
}

export function setHostLanguage(tag) {
  if (tag === hostLanguage) return
  hostLanguage = tag
  if (preference === 'auto') refresh()
}

export function setLanguage(next) {
  if (next !== 'auto' && !Object.hasOwn(languages, next)) return
  preference = next
  try {
    if (next === 'auto') localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, next)
  } catch {
    // An embedded frame can deny access to localStorage.
  }
  refresh()
}

// Call only for interface copy, never on arbitrary document names or user text.
// Interpolate after lookup so placeholders can move without parsing their values.
export function tr(source, values) {
  if (typeof source !== 'string' || !source || (locale === 'zh-CN' && !values)) return source
  const key = source.trim()
  if (!key) return source
  const table = messages[locale]
  const message =
    locale === 'zh-CN'
      ? key
      : table && Object.hasOwn(table, key)
        ? table[key]
        : Object.hasOwn(en, key)
          ? en[key]
          : key
  const text = values
    ? message.replace(/\{(\w+)\}/g, (token, name) => (Object.hasOwn(values, name) ? values[name] : token))
    : message
  return (
    source.slice(0, source.length - source.trimStart().length) +
    text +
    source.slice(source.trimEnd().length)
  )
}

// Only translate names assigned by the app. A user can name their own design
// "项目验证" without turning it into a system tab.
export function demoLabel(project, text) {
  return project?.author === 'WonderFeb' && project.revision === 1 && project.note === '创建示例'
    ? tr(text)
    : text
}
export const tabTitle = (tab, project) =>
  tab.id.startsWith('$') ? tr(tab.title) : demoLabel(project, tab.title)
export const projectTitle = (project) =>
  project.revision === 1 &&
  project.author === 'WonderFeb' &&
  ['未命名项目', '双通道低通滤波板'].includes(project.name)
    ? tr(project.name)
    : project.name

// Verification records are also returned by the CLI and MCP. Render their
// structured counts locally without rewriting the recorded title or verdict.
export function reviewText(result, compact = false) {
  if (!result) return
  if (locale === 'zh-CN') return compact ? result.compact : result.title
  const { state, passed, failed, warnings, running, total, revision, stale } = result
  switch (state) {
    case 'passed':
      return tr('全部 {total} 项检查通过', { total })
    case 'failed':
      return tr('{failed} 项未通过', { failed })
    case 'warning':
      return tr('{warnings} 项需确认', { warnings })
    case 'unrated':
      return tr('{passed}/{total} 通过', { passed, total })
    case 'running':
      return tr('验证中 {done}/{total}', { done: total - running, total })
    case 'stale':
      return stale && !compact ? tr('历史结果 · v{revision}', { revision }) : tr('需重测')
    case 'incomplete':
      return tr('未完成')
    case 'missing':
      return compact ? tr('未复核') : tr('当前版本尚未验证')
    default:
      return tr(compact ? result.compact : result.title)
  }
}
