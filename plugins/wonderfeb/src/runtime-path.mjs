import { readFileSync, realpathSync, readdirSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

// Desktop can keep a stdio client alive across a marketplace update. Resolve
// replacement binaries only in this plugin's trusted installed version root.
const release = /^\d+\.\d+\.\d+$/
function regular(file) {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile()
}
export function runtimeDist(dist) {
  if (regular(join(dist, 'server.cjs'))) return dist
  const version = dirname(dist)
  if (basename(dist) !== 'dist' || !release.test(basename(version))) return null
  const root = join(
    resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
    'plugins/cache/wonderfeb-plugin/wonderfeb',
  )
  try {
    if (realpathSync(dirname(version)) !== realpathSync(root)) return null
    const choices = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && release.test(e.name))
      .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))
    for (const { name } of choices) {
      const dir = join(root, name)
      const path = join(dir, 'dist')
      try {
        if (!lstatSync(path).isDirectory() || !regular(join(path, 'server.cjs'))) continue
        const manifest = JSON.parse(readFileSync(join(dir, '.codex-plugin/plugin.json'), 'utf8'))
        if (manifest.name === 'wonderfeb' && manifest.version === name) return path
      } catch {
        /* Ignore an incomplete replacement until installation finishes. */
      }
    }
  } catch {
    /* Temporary gap while the version directory is swapped. */
  }
  return null
}
