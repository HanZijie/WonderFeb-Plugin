import { appLink } from './app-link.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  readFileSync,
  statSync,
  writeFileSync,
  closeSync,
  openSync,
  fstatSync,
  lstatSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { Store } from './store.mjs'
import { commands as diagnostics } from './doctor.mjs'
import { commands as projects } from './cli-projects.mjs'
import { commands as electronics } from './cli-electronics.mjs'
import { commands as pcb } from './cli-pcb.mjs'
import { commands as geometry } from './cli-geometry.mjs'
import { commands as cad } from './cli-cad.mjs'
import { commands as assembly } from './cli-assembly.mjs'
import { commands as checks } from './cli-setup.mjs'
import { commands as simulation } from './cli-simulation.mjs'
import { commands as workspace } from './cli-workspace.mjs'

const version = '1.0.0'
const groups = {
  diagnostics,
  projects,
  electronics,
  pcb,
  cad,
  geometry,
  assembly,
  checks,
  simulation,
  workspace,
}
const local = new Map()
for (const [group, commands] of Object.entries(groups))
  for (const [name, cmd] of Object.entries(commands)) {
    if (local.has(name)) throw Error('重复命令 ' + name)
    local.set(name, { ...cmd, group })
  }
let client, tools, database, ready, fd, destination
const dist = __dirname
const store = () => (database ??= new Store())
async function connect() {
  if (tools) return tools
  client = new Client({ name: 'wonderfeb-cli', version })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(dist, 'mcp.cjs')],
      env: { ...process.env, WONDERFEB_CLIENT_ROOT: process.cwd() },
    }),
  )
  tools = new Map(
    (await client.listTools()).tools
      .filter((t) => !t.name.startsWith('wonderfeb_ui_'))
      .map((t) => [t.name, t]),
  )
  for (const name of local.keys()) if (tools.has(name)) throw Error('CLI 与 MCP 重名 ' + name)
  return tools
}
async function call(name, args = {}) {
  if (!(await connect()).has(name)) throw Error('未找到公开命令 ' + name)
  const keys = (await connect()).get(name).inputSchema?.properties ?? {}
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('MCP 入参必须是 JSON 对象')
  const unknown = Object.keys(args).filter((k) => !Object.hasOwn(keys, k))
  if (unknown.length)
    throw Error(
      '未知参数 ' +
        unknown.join(', ') +
        '。' +
        (['edit_product', 'edit_project'].includes(name)
          ? '此命令用 dryRun:true 预演，省略将提交。'
          : '请查看命令帮助。'),
    )
  if (
    process.env.WONDERFEB_HOME &&
    !process.env.WONDERFEB_PORT &&
    [
      'engine_status',
      'open_workbench',
      'workbench_context',
      'verification_status',
      'review_project',
      'run_engine',
      'engine_runs',
      'engine_result',
      'cancel_engine',
      'apply_engine',
      'create_part',
      'edit_sketch',
      'modify_feature',
      'set_parameter',
      'update_enclosure',
      'create_enclosure',
      'create_mounting_structure',
      'align_part_to_pcb',
      'create_connector_cutout',
      'set_outline',
      'preview_changes',
      'check_assembly',
      'motion_study',
      'apply_changes',
    ].includes(name)
  )
    throw Error('独立工程库连接工作台须同时指定 WONDERFEB_PORT')
  const result = await client.callTool({ name, arguments: args })
  if (name === 'wonderfeb_workbench' && !result.isError) {
    // A shell client has no parent MCP App host. Never claim that a CLI
    // tool call has displayed UI or expose the private UI grant.
    const { id, workspace } = result.structuredContent ?? {}
    return {
      rendered: false,
      tool: name,
      arguments: id ? { ...args, id } : args,
      globalAppUrl: id ? appLink(id, workspace) : undefined,
      hint: '请在当前会话直接调用 MCP 工具 wonderfeb_workbench。全局应用链接有自己的对话。',
    }
  }
  const value = result.content.map((c) => c.text).join('\n')
  if (result.isError) throw Error(value)
  if (name === 'export_project' && args.format !== 'json') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}
async function request(path, body) {
  if (!/^projects\/[a-f0-9-]+\/(?:runs|chat|memory)(?:\/|\?|$)/.test(path) || path.includes('..'))
    throw Error('无效工作台路径')
  if (process.env.WONDERFEB_HOME && !process.env.WONDERFEB_PORT)
    throw Error('独立工程库启动计算或会话时请同时指定专用 WONDERFEB_PORT')
  ready ??= call('open_workbench')
  const base = new URL((await ready).url)
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1') throw Error('仅访问本机工作台')
  const r = await fetch(new URL('/api/' + path, base), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-WonderFeb': '1', 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  })
  const value = await r.json()
  if (!r.ok) throw Error(value.error || '工作台请求失败')
  return value
}
function parse(arg) {
  if (arg === undefined) return {}
  if (arg.startsWith('@') || arg === '-') {
    const path = arg === '-' ? 0 : arg.slice(1)
    if (path && (!statSync(path).isFile() || statSync(path).size > 16_500_000))
      throw Error('参数文件须为 16.5 MB 以内的普通文件')
    arg = readFileSync(path, 'utf8')
  }
  if (Buffer.byteLength(arg) > 16_500_000) throw Error('参数过大')
  return JSON.parse(arg.replace(/^\uFEFF/, ''))
}
function schemaOf(cmd) {
  return z.toJSONSchema(cmd.schema, { io: 'input', unrepresentable: 'any' })
}
async function main() {
  const argv = process.argv.slice(2)
  if (argv[0] === '--version') {
    console.log(version)
    return
  }
  let out
  if (argv.length >= 3 && argv.at(-2) === '--out') {
    out = argv.pop()
    argv.pop()
  }
  if (argv.length > 2) throw Error('请将参数放入一个 JSON 对象。可使用 - 从标准输入读取。')
  const [name, arg] = argv
  if (!name || name === '--help' || (name === 'help' && !arg)) {
    console.log(
      'WonderFeb ' +
        version +
        '\nwonderfeb <命令> [JSON | @文件 | -] [--out 新文件]\nwonderfeb <命令> --help    查看参数\nwonderfeb catalog          枚举 CLI 和 MCP 能力\n',
    )
    for (const [group, commands] of Object.entries(groups)) {
      console.log('[' + group + ']')
      for (const [k, c] of Object.entries(commands)) console.log('  ' + k.padEnd(24) + c.summary)
    }
    console.log('[MCP]\n  ' + [...(await connect()).keys()].join('\n  '))
    return
  }
  if (out !== undefined) {
    destination = out
    fd = openSync(out, 'wx', 0o600)
  }
  const key = name === 'help' ? arg : name
  let value
  if (key === 'catalog') {
    const actions = [...local].map(([name, c]) => ({
      name,
      provider: 'cli',
      group: c.group,
      summary: c.summary,
    }))
    for (const t of (await connect()).values())
      actions.push({ name: t.name, provider: 'mcp', summary: t.description })
    value = { version, commands: actions }
  } else if (name === 'help' || arg === '--help') {
    const cmd = local.get(key)
    value = cmd
      ? { name: key, description: cmd.summary, ...schemaOf(cmd) }
      : (await connect()).get(key)?.inputSchema
    if (!value) throw Error('未找到命令 ' + key)
  } else {
    const cmd = local.get(name),
      args = parse(arg)
    if (cmd) {
      const parsed = cmd.schema.safeParse(args)
      if (!parsed.success)
        throw Error(
          name +
            ' 参数错误 · ' +
            parsed.error.issues
              .slice(0, 4)
              .map((i) => i.path.join('.') + ' ' + i.message)
              .join(' / ') +
            '。查看 wonderfeb ' +
            name +
            ' --help',
        )
      value = await cmd.run(parsed.data, { store, call, request, dist })
    } else value = await call(name, args)
  }
  if (name === 'doctor' && value?.ok === false) process.exitCode = 2
  const data = typeof value === 'string' ? value : JSON.stringify(value)
  if (out) {
    try {
      writeFileSync(fd, data)
    } catch (e) {
      throw Error('命令已执行，写入结果失败。请核对项目版本后再决定是否重试。' + e.message)
    }
    console.log(JSON.stringify({ path: out, bytes: Buffer.byteLength(data) }))
  } else console.log(data)
}
main()
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
    if (fd !== undefined)
      try {
        const f = fstatSync(fd),
          dest = lstatSync(destination)
        if (f.size === 0 && f.ino === dest.ino && f.dev === dest.dev) unlinkSync(destination)
      } catch {}
  })
  .finally(async () => {
    if (fd !== undefined) closeSync(fd)
    database?.close()
    await client?.close()
  })
