import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { engineHome } from './runtime.mjs'
import { toolInfo } from './tool-info.mjs'

// Prefer an explicit setting even when it is broken. Falling back silently
// could run a different installation than the one the user selected.
function setting(name) {
  const value = process.env[name]
  if (value && !isAbsolute(value))
    throw Object.assign(Error(name + ' requires an absolute path'), { code: 'INVALID_PATH' })
  return value
}
export function commandLocation(id) {
  const key = toolInfo[id].settings[0]
  const override = setting(key)
  if (override) return { file: override, via: key }
  const mac = process.platform === 'darwin',
    win = process.platform === 'win32'
  const exe = (name) => name + (win ? '.exe' : '')
  const local = (...parts) => join(engineHome, ...parts)
  const kicad = [
    exe('kicad-cli'),
    local('kicad', 'bin', exe('kicad-cli')),
    ...(mac
      ? [
          local('kicad', 'KiCad.app/Contents/MacOS/kicad-cli'),
          '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
          '/Applications/KiCad.app/Contents/MacOS/kicad-cli',
        ]
      : []),
  ]
  const specs = {
    codex: [exe('codex'), join(homedir(), '.local', 'bin', exe('codex'))],
    'kicad-erc': kicad,
    'kicad-drc': kicad,
    'kicad-tools': [
      exe('kicad-tools'),
      local('kicad-tools', win ? 'Scripts' : 'bin', exe('kicad-tools')),
    ],
    freerouting: [exe('freerouting-cli'), local('freerouting', exe('freerouting-cli'))],
    ngspice: [
      exe('ngspice'),
      local('ngspice', 'bin', exe('ngspice')),
      ...(mac ? ['/opt/homebrew/bin/ngspice', '/usr/local/bin/ngspice'] : []),
    ],
    solidcraft: [
      exe('solidcraft-cli'),
      local('solidcraft', exe('solidcraft-cli')),
      ...(mac
        ? [
            local('solidcraft', 'SolidCraft.app/Contents/MacOS/solidcraft-cli'),
            '/Applications/SolidCraft.app/Contents/MacOS/solidcraft-cli',
          ]
        : []),
    ],
  }
  const [name, ...paths] = specs[id]
  const found = paths.find((p) => existsSync(p))
  return found
    ? { file: found, via: found.startsWith(engineHome) ? 'engine directory' : 'standard location' }
    : { file: name, via: 'PATH' }
}
export function mechanicalLocation(engine) {
  const win = process.platform === 'win32'
  if (engine === 'cadquery' || engine === 'ocp') {
    const override = setting('WONDERFEB_CADQUERY_PYTHON')
    return {
      python: override || join(engineHome, 'cadquery', win ? 'Scripts/python.exe' : 'bin/python'),
      via: override ? 'WONDERFEB_CADQUERY_PYTHON' : 'engine directory',
      freeRoot: '',
      ksuRoot: '',
    }
  }
  if (engine !== 'freecad' && engine !== 'stepup') throw Error('Unknown mechanical engine')
  const root = setting('WONDERFEB_FREECAD_ROOT')
  const freeRoot =
    root ||
    (process.platform === 'darwin'
      ? '/Applications/FreeCAD.app/Contents/Resources'
      : join(engineHome, 'freecad'))
  const python = setting('WONDERFEB_FREECAD_PYTHON')
  const ksuRoot =
    engine === 'stepup' ? setting('WONDERFEB_STEPUP_ROOT') || join(engineHome, 'stepup') : ''
  return {
    freeRoot,
    ksuRoot,
    python: python || join(freeRoot, 'bin', win ? 'python.exe' : 'python'),
    via: python ? 'WONDERFEB_FREECAD_PYTHON' : root ? 'WONDERFEB_FREECAD_ROOT' : 'standard location',
  }
}
