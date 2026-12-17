import { z } from 'zod'
import { probeCodex } from './host-probe.mjs'
import { adapters } from './engines/service.mjs'
import { commandLocation, mechanicalLocation } from './engines/locations.mjs'
import { probe as mechanicalProbe } from './engines/mechanical.mjs'
import { toolInfo } from './engines/tool-info.mjs'
import { probeFailure } from './engines/runtime.mjs'

export const toolIds = Object.keys(toolInfo)
async function check(id) {
  let via
  try {
    if (['cadquery', 'ocp', 'stepup', 'freecad'].includes(id)) via = mechanicalLocation(id).via
    else if (id === 'tscircuit') via = 'engine directory'
    else via = commandLocation(id).via
    const status =
      id === 'codex'
        ? await probeCodex()
        : id === 'ocp'
          ? await mechanicalProbe(id)
          : await adapters[id].probe(id)
    const { detail, ...result } = status
    return { id, via, ...result, ...toolInfo[id] }
  } catch (error) {
    const { reason } = probeFailure(error)
    return { id, via: via || 'configuration', available: false, version: '', reason, ...toolInfo[id] }
  }
}
export async function diagnose({ only = toolIds, require: required = [] } = {}) {
  const ids = [...new Set([...only, ...required])]
  const tools = await Promise.all(ids.map(check))
  const missing = tools.filter((t) => !t.available).map((t) => t.id)
  const unmet = required.filter((id) => missing.includes(id))
  return {
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
    ok: !unmet.length,
    missing,
    unmet,
    tools,
  }
}
const list = z.array(z.enum(toolIds)).min(1).max(toolIds.length).optional()
export const commands = {
  doctor: {
    summary:
      '检查本机 CLI 和可选引擎，不安装软件、不读取设计。Check local tools without installing anything.',
    schema: z.object({ only: list, require: list }).strict(),
    run: diagnose,
  },
}
