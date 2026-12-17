import { appLink } from './app-link.mjs'
import { WorkspaceStore } from './workspace-store.mjs'
import { z } from 'zod'
import { layout, workspacePreset } from '../web/viewPreset.mjs'
import { scopeInput } from './product-tools.mjs'
const id = z.string().uuid()
const key = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/)
const session = { sessionId: key },
  message = { ...session, messageId: key }
const title = z.string().trim().min(1).max(90)
const action = (name, fields = {}) => z.object({ action: z.literal(name), id, ...fields }).strict()
const chat = z.discriminatedUnion('action', [
  action('list', { q: z.string().max(200).optional() }),
  action('read', { ...session, before: key.optional() }),
  action('attachment', { ...session, fileId: key }),
  action('create', { title: title.optional() }),
  action('rename', { ...session, title }),
  action('memory', {
    requirements: z.string().max(12000).optional(),
    constraints: z.string().max(12000).optional(),
    decisions: z.string().max(12000).optional(),
  }),
  action('fork', { ...session, messageId: key.optional() }),
  action('native'),
  action('sync', session),
  action('link', { nativeId: key }),
  action('root', { root: z.string() }),
  action('native-project', { nativeProjectId: key.nullable().optional(), title: title.optional() }),
  action('send', {
    ...session,
    revision: z.number().int().positive(),
    text: z.string().min(1).max(16000),
    role: z.enum(['design', 'review']).optional(),
    scope: scopeInput,
    view: z.string().min(1).max(80).default('product'),
    refs: z.array(z.string()).optional(),
    selection: z.record(z.string(), z.unknown()).optional(),
    attachments: z
      .array(z.object({ name: z.string(), type: z.string(), data: z.string() }).strict())
      .max(8)
      .optional(),
  }),
  action('stop', session),
  action('apply', message),
])
const selector = {
  root: z.string().min(1).optional().describe('本机 Codex 项目目录。默认从当前目录向上寻找最近的关联'),
  projectId: z.string().min(1).max(128).optional().describe('Codex 项目 ID，与 WonderFeb 的 id 区分'),
}
const workspace = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('bind'),
      id,
      ...selector,
      replace: z.boolean().default(false),
      enabled: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('memory'),
      ...selector,
      key: id.optional(),
      requirements: z.string().max(12000).optional(),
      constraints: z.string().max(12000).optional(),
      decisions: z.string().max(12000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('references'),
      ...selector,
      key: id.optional(),
      batch: z.string().regex(/^[a-f0-9]{24}$/),
    })
    .strict(),
  ...['status', 'app', 'open', 'context', 'enable', 'disable', 'unbind'].map((name) =>
    z.object({ action: z.literal(name), ...selector, key: id.optional() }).strict(),
  ),
])
export const commands = {
  workspace: {
    summary:
      'workspace app 提供原生 MCP App 调用参数和全局深链，open 提供本机网页。按目录关联与恢复工作区',
    schema: workspace,
    async run(a, { store, call, request }) {
      const db = store(),
        ws = new WorkspaceStore(db)
      if (a.action === 'bind') return { bound: true, ...ws.bind(a) }
      if (a.key && (a.root || a.projectId)) throw Error('使用关联 key 时不能同时指定 root 或 projectId')
      const binding = a.key ? ws.lookup(a.key) : ws.resolve(a)
      if (!binding) {
        if (a.action === 'status') return { bound: false }
        throw Error('当前 Codex 项目未关联 WonderFeb，请先使用 workspace bind 关联项目')
      }
      const { id, key } = binding
      if (a.action === 'references') return ws.referenceBatch(id, a.batch)
      if (a.action === 'memory') {
        const fields = Object.fromEntries(
          ['requirements', 'constraints', 'decisions'].flatMap((k) =>
            a[k] === undefined ? [] : [[k, a[k]]],
          ),
        )
        if (!Object.keys(fields).length) return ws.context(id).memory
        return request('projects/' + id + '/memory', fields)
      }
      if (a.action === 'unbind') return ws.unbind(key)
      if (['enable', 'disable'].includes(a.action))
        return { bound: true, ...ws.setEnabled(key, a.action === 'enable') }
      const archived = !!db.db.prepare('SELECT 1 FROM archive WHERE id=?').get(id)
      if (a.action === 'status') {
        const { name, revision, memory, activeTasks, verification } = ws.context(id)
        const { state, version, updatedAt } = ws.read(id)
        const workspace = {
          version,
          updatedAt,
          active: state?.active ?? null,
          openDocs: state?.tabs.map((t) => t.id) ?? [],
        }
        return {
          bound: true,
          ...binding,
          archived,
          name,
          revision,
          workspace,
          memory,
          activeTasks,
          verification,
        }
      }
      if (a.action === 'context') return { bound: true, ...binding, archived, ...ws.context(id) }
      if (archived) throw Error('请先将项目移出归档')
      if (!binding.enabled) throw Error('此项目的工作台已关闭，可用 workspace enable 重新开启')
      if (a.action === 'app') {
        return {
          id,
          tool: 'wonderfeb_workbench',
          arguments: { id },
          globalAppUrl: appLink(id, key),
          scope: '全局入口使用独立对话。当前会话请直接调用 MCP 工具。',
        }
      }
      const url = new URL((await call('open_workbench', { id })).url)
      url.searchParams.set('workspace', key)
      return {
        bound: true,
        ...binding,
        url: url.href,
        version: ws.read(id).version,
        surface: 'browser',
        nativeTool: 'wonderfeb_workbench',
        nativeArguments: { id },
      }
    },
  },
  workspace_view: {
    summary: '生成指定多文档、分屏、选择、工具、视角、隔离、显隐和剖切状态的本机链接',
    schema: layout.extend({ id }),
    async run({ id, ...preset }, { store, call }) {
      if (
        store()
          .list()
          .some((project) => project.id === id && project.archived)
      )
        throw Error('请先将项目移出归档')
      const p = store().readProduct(id)
      const layout = workspacePreset(p, preset)
      const url = new URL((await call('open_workbench', { id })).url)
      url.searchParams.set('layout', JSON.stringify(preset))
      if (url.href.length > 14000) throw Error('视图链接过长，请减少标签或隐藏项')
      return { url: url.href, revision: p.revision, active: layout.active, pair: layout.pair }
    },
  },
  session: {
    summary: '兼容旧版会话与分支、附件和提案。新对话使用 Codex 原生输入框，项目记忆使用 workspace memory',
    schema: chat,
    run({ id, action, ...body }, { request }) {
      const path = 'projects/' + id + '/chat'
      if (action === 'list' || action === 'read' || action === 'attachment' || action === 'native') {
        const route = { read: '/session', attachment: '/attachment', native: '/native', list: '' }[action]
        const q = new URLSearchParams(body).toString()
        return request(path + route + (q ? '?' + q : ''))
      }
      return request(path + '/' + action, body)
    },
  },
}
