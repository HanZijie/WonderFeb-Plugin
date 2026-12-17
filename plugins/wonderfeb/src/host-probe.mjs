import { commandLocation } from './engines/locations.mjs'
import { execute, probeFailure } from './engines/runtime.mjs'

// Help/version checks only. Never read authentication, enumerate projects,
// configure a marketplace or start an app-server session here.
export async function probeCodex() {
  try {
    const { file } = commandLocation('codex')
    const run = async (args) => {
      const { stdout, stderr } = await execute(file, args, { timeout: 6000, maxBuffer: 256 * 1024 })
      return stdout + '\n' + stderr
    }
    const version = (await run(['--version'])).match(/\bcodex(?:-cli)?\s+v?(\d+\.\d+\.\d+)/i)?.[1]
    if (!version) throw Error('version')
    const supports = async (args) => {
      try {
        return (await run([...args, '--help'])).includes(
          args.filter((a) => !a.startsWith('--')).join(' '),
        )
      } catch {
        return false
      }
    }
    const [marketplace, install, appServerHelp] = await Promise.all([
      supports(['plugin', 'marketplace', 'add']),
      supports(['plugin', 'add']),
      supports(['app-server', '--stdio']),
    ])
    const available = marketplace && install
    return {
      available,
      version,
      marketplace,
      install,
      appServerHelp,
      ...(!available && { reason: 'plugin_commands_missing' }),
    }
  } catch (error) {
    return probeFailure(error, 'Check the native Codex CLI or set WONDERFEB_CODEX.')
  }
}
