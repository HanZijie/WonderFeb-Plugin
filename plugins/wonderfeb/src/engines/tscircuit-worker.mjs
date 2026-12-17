import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
// Only load the local, pinned compiler. Designs are data, never evaluated as JS.
const root = process.argv[2]
const load = (name) => import(pathToFileURL(join(root, 'node_modules', name)).href)
const { Circuit } = await load('@tscircuit/core/dist/index.js')
const { default: React } = await load('react/index.js')
const { convertCircuitJsonToSchematicSvg } = await load('circuit-to-svg/dist/index.js')
if (process.argv[3] === 'probe') {
  const { version } = JSON.parse(
    await readFile(join(root, 'node_modules/@tscircuit/core/package.json'), 'utf8'),
  )
  console.log('CORE=' + version)
} else {
  const { parts, width, depth } = JSON.parse(await readFile('input.json', 'utf8'))
  const circuit = new Circuit()
  circuit.pcbDisabled = true
  const h = React.createElement
  const children = parts.map((part, i) => {
    const { tag, name, props, nets, sx, sy } = part
    const connections = Object.fromEntries(
      nets.flatMap((n, k) => (n ? [['pin' + (k + 1), 'net.' + n]] : [])),
    )
    const labels = Object.fromEntries(nets.map((_, k) => ['pin' + (k + 1), 'P' + (k + 1)]))
    return h(tag, {
      key: i,
      name,
      schX: sx / 11,
      schY: -sy / 11,
      connections,
      ...(tag === 'chip' ? { pinLabels: labels, pinCount: nets.length } : {}),
      ...props,
    })
  })
  circuit.add(h('board', { width, height: depth }, ...children))
  await circuit.renderUntilSettled()
  const circuitJson = circuit.getCircuitJson()
  const svg = convertCircuitJsonToSchematicSvg(circuitJson, { width: 1300, height: 760 })
  await writeFile('result.json', JSON.stringify({ circuitJson, svg }))
}
