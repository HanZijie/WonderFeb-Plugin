// This entry point must work before npm dependencies or dist exist.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { probeCodex } from '../plugins/wonderfeb/src/host-probe.mjs'

const file = (path) => fileURLToPath(new URL('../plugins/wonderfeb/' + path, import.meta.url))
const [major, minor] = process.versions.node.split('.').map(Number)
const args = process.argv.slice(2)
const json = args.includes('--json')
const selection = args.filter((a) => a.startsWith('--require=')).flatMap((a) => a.slice(10).split(','))
if (args.some((a) => a !== '--json' && !a.startsWith('--require=')) || selection.some((id) => !id)) {
  console.error('Usage: node scripts/doctor.mjs [--json] [--require=codex,kicad-drc,...]')
  process.exit(1)
}
let sqlite = false
try {
  sqlite = typeof (await import('node:sqlite')).DatabaseSync === 'function'
} catch {}
const runtime = (major > 22 || (major === 22 && minor >= 13)) && sqlite
const missing = [
  'cli.cjs',
  'server.cjs',
  'mcp.cjs',
  'app.js',
  'app.css',
  'icon.svg',
  'index.html',
].filter((n) => !existsSync(file('dist/' + n)))
if (!runtime || missing.length) {
  const host = await probeCodex()
  const hint = !runtime
    ? 'Node.js >=22.13 with node:sqlite is required. 需要带 SQLite 的 Node.js 22.13 或以上。'
    : 'Build the plugin first. From the source root, prepare dependencies and run npm run build. 请先准备依赖并构建插件。'
  const report = {
    ok: false,
    node: process.version,
    sqlite,
    missingBuildFiles: missing,
    codex: host,
    hint,
  }
  if (json) console.log(JSON.stringify(report))
  else console.error(hint, '\nCodex CLI', host.available ? host.version : host.reason)
  process.exitCode = 1
} else {
  const params = selection.length ? { require: selection } : {}
  const result = spawnSync(process.execPath, [file('dist/cli.cjs'), 'doctor', JSON.stringify(params)], {
    encoding: 'utf8',
    timeout: 90000,
  })
  if (result.error || ![0, 2].includes(result.status)) {
    console.error(
      'Diagnostic command failed. Check the build or run node plugins/wonderfeb/dist/cli.cjs doctor --help.',
    )
    process.exitCode = 1
  } else {
    const report = JSON.parse(result.stdout)
    if (json) console.log(JSON.stringify(report))
    else {
      console.log('WonderFeb CLI ·', report.platform, report.architecture, report.node, '· SQLite OK')
      console.log('External tools are feature-specific. 外部工具按功能选用。')
      for (const tool of report.tools) {
        console.log(tool.available ? '[OK]' : '[--]', tool.id, tool.version, tool.via, '·', tool.purpose)
        if (!tool.available)
          console.log(
            '    ',
            tool.reason,
            '·',
            tool.settings.join(', '),
            '·',
            tool.check,
            '\n    ',
            tool.hint,
          )
        if (tool.id === 'kicad-drc' && tool.available)
          console.log('     --refill-zones', tool.refill, '--save-board', tool.saveBoard)
      }
      console.log('Setup / 配置说明 → README.md · README.en.md')
    }
    process.exitCode = result.status
  }
}
