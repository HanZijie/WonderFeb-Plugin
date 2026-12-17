import { build } from 'esbuild'
import { gzipSync } from 'node:zlib'
import { chmod, mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises'
import { chdir } from 'node:process'
import { resolve, join } from 'node:path'
import { workbenchDocument } from './plugins/wonderfeb/src/mcp-app.mjs'

chdir('plugins/wonderfeb')
await mkdir('dist', { recursive: true })
const packages = new Set()
const license = async (name) => (await readFile('../../scripts/licenses/' + name, 'utf8')).trim()
const [credits, boost, jsbn, icons] = await Promise.all(
  ['Clipper-credits.txt', 'BSL-1.0.txt', 'JSBN.txt', 'Lucide-Feather.txt'].map(license),
)

// Keep notices readable even when Codex opens the self-contained HTML
// without the files next to it. Existing comment blocks must remain intact.
function licenseComment(text) {
  if (text.includes('*/')) throw Error('Unexpected comment terminator in license text')
  return '/*!\n' + text + '\n*/'
}
const clipping = [credits, boost, jsbn].join('\n\n')
const clipFooter = [credits, licenseComment(boost), jsbn].join('\n\n')
const uiFooter = clipFooter + '\n\n' + licenseComment(icons)
const clipMarkers = ['Angus Johnson 2010-2017', '2005  Tom Wu', '2005-2009  Tom Wu']
const iconMarkers = ['ISC License', 'Lucide Icons and Contributors', 'Feather project', 'MIT License', 'Cole Bemis']
function requireMarkers(text, markers, name) {
  for (const marker of markers) {
    if (!text.includes(marker)) throw Error('Review third-party notices for ' + name)
  }
}
requireMarkers(credits, clipMarkers, 'clipper-lib')
requireMarkers(jsbn, ['2003-2005  Tom Wu', 'All redistributions', 'intact copy'], 'JSBN')
requireMarkers(icons, iconMarkers, 'Lucide and Feather')

async function bundle(options) {
  const { metafile } = await build({
    absWorkingDir: process.cwd(),
    bundle: true,
    minify: true,
    legalComments: 'eof',
    metafile: true,
    footer: { js: options.platform === 'browser' || options.outfile === 'dist/mcp.cjs' ? uiFooter : clipFooter },
    ...options,
  })
  for (const file of Object.keys(metafile.inputs)) {
    const m = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)
    if (m) packages.add(resolve(m[1]))
  }
}
await Promise.all(
  ['server', 'cli'].map((name) =>
    bundle({
      entryPoints: ['src/' + name + '.mjs'],
      outfile: 'dist/' + name + '.cjs',
      ...(name === 'cli' ? { banner: { js: '#!/usr/bin/env node' } } : {}),
      platform: 'node',
      target: 'node22',
      define: { 'import.meta.url': 'undefined' },
    }),
  ),
)
await chmod('dist/cli.cjs', 0o755)
await Promise.all(['index.html', 'icon.svg'].map((name) => copyFile('web/' + name, 'dist/' + name)))
await bundle({
  entryPoints: ['web/App.jsx'],
  outfile: 'dist/app.js',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
})
// The running MCP process owns the HTML it advertises even if the desktop
// replaces its package directory before the very first resources/read.
const html = await workbenchDocument(resolve('dist'))
requireMarkers(html, [credits, boost, jsbn, icons], 'embedded workbench')
const resource = gzipSync(html, { level: 9 }).toString('base64')
await bundle({
  entryPoints: ['src/mcp.mjs'],
  outfile: 'dist/mcp.cjs',
  platform: 'node',
  target: 'node22',
  define: { 'import.meta.url': 'undefined', __WONDERFEB_APP_GZIP__: JSON.stringify(resource) },
})

const notices = []
for (const dir of [...packages].sort()) {
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const label = pkg.name + ' ' + pkg.version
  if (pkg.name === 'clipper-lib') {
    const source = (await readFile(join(dir, 'clipper.js'), 'utf8')).replaceAll('\r\n', '\n')
    const header = source.split('(function')[0].trim()
    if (pkg.version !== '6.4.2' || !credits.startsWith(header) || !source.includes(credits.slice(header.length).trim())) {
      throw Error('Review Clipper and JSBN notices before changing the dependency')
    }
    requireMarkers(source, clipMarkers, 'clipper-lib')
    notices.push(label + ' · Boost Software License 1.0 and JSBN notices\n' + clipping)
    continue
  }
  const name = (await readdir(dir)).find((n) => /^LICEN[CS]E(\.md|\.txt)?$/i.test(n))
  if (!name) throw Error('Missing license file for ' + label)
  const text = await readFile(join(dir, name), 'utf8')
  if (pkg.name === 'lucide-react') {
    if (pkg.version !== '1.92.0' || text.replaceAll('\r\n', '\n').trim() !== icons)
      throw Error('Review Lucide and Feather notices before changing the dependency')
    notices.push(label + ' · ISC and Feather MIT\n' + icons)
  } else {
    notices.push(label + ' · ' + pkg.license + '\n' + text)
  }
}
const combined = notices.join('\n\n')
requireMarkers(combined, [credits, boost, jsbn, icons], 'THIRD_PARTY_NOTICES.txt')
await writeFile('dist/THIRD_PARTY_NOTICES.txt', combined + '\n')
