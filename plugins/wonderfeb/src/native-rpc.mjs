// The app-server stdio protocol uses one JSON-RPC message per line. Each
// adapter operation owns its own child; cancelling a run never interrupts
// another client or a turn started by another window.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { commandLocation } from './engines/locations.mjs'

const disabled = [
  'shell_tool',
  'unified_exec',
  'shell_snapshot',
  'view_image',
  'image_generation',
  'browser_use',
  'plugins',
  'remote_plugin',
  'apps',
  'hooks',
  'memories',
  'goals',
  'code_mode_host',
]
const baseArgs = [
  'app-server',
  '--stdio',
  '-c',
  'web_search="disabled"',
  '-c',
  'project_doc_max_bytes=0',
  ...disabled.flatMap((f) => ['--disable', f]),
]

export function nativeError(message, status = 409) {
  return Object.assign(Error(message), { status })
}
export const cancelled = () => Object.assign(nativeError('已停止执行'), { name: 'AbortError' })
export function failureText(message = '') {
  // Do not propagate provider error bodies, config values, credentials or
  // arbitrary tool output across the local web boundary.
  if (
    /unauthori[sz]ed|invalid.?api.?key|authenticat|log.?in|sign.?in|401\b|token expired|token has been/i.test(
      message,
    )
  )
    return 'Codex 登录不可用，请在本机完成 Codex 登录后重试。'
  if (/quota|rate.limit|429\b|usage.limit|credits/i.test(message))
    return 'Codex 当前额度或速率受限，请稍后重试。'
  if (/provider.*mismatch|model provider|model.*not available|model.*not supported/i.test(message))
    return '请在 Codex 检查当前模型与会话的提供方设置。'
  if (
    /network|connection refused|stream disconnected|failed to connect|error sending request|timed out/i.test(
      message,
    )
  )
    return '连接 Codex 模型服务失败，请检查网络或提供方配置。'
  if (/context length|context.window|too many tokens|exceeds.*context|too large/i.test(message))
    return '上下文过长，请减少引用和附件，或新建会话。'
  if (/turn.*progress|already.*active|is busy/i.test(message))
    return '原生会话仍在执行，请稍后同步再发送。'
  return ''
}

function rpcError(method, error) {
  if (error.code === -32601 || /experimental api|experimentalApi/i.test(error.message))
    return nativeError('本机 Codex 不支持 ' + method + '，请检查 CLI 版本。', 501)
  if (/thread not found|no rollout found|not found|no saved thread/i.test(error.message))
    return nativeError('没有找到对应的原生记录，请先在 Codex 中确认会话及项目。', 404)
  return nativeError(
    failureText(error.message) || 'Codex 未能完成 ' + method + '（' + String(error.code) + '）。',
  )
}

export class CodexRpc {
  constructor(cwd, { command = commandLocation('codex').file, env = process.env } = {}) {
    this.pending = new Map()
    this.next = 1
    this.cwd = cwd
    this.child = spawn(command, baseArgs, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    this.child.once('error', () =>
      this.stop(nativeError('无法启动 Codex CLI，请检查本机安装和工作目录。', 503)),
    )
    this.child.once('close', () => this.stop(nativeError('Codex 本地连接已关闭。', 503)))
    this.child.stdin.on('error', () => this.stop(nativeError('无法连接 Codex 本地服务。', 503)))
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    this.lines.on('line', (line) => {
      if (this.closed) return
      try {
        const obj = JSON.parse(line)
        if (obj.method != null) {
          if (obj.id != null) {
            // An app-server request for an approval, external tool or
            // additional input must never be accepted by this transport.
            this.send({
              id: obj.id,
              error: { code: -32601, message: 'Unavailable in WonderFeb preview mode' },
            })
          } else this.onEvent?.(obj.method, obj.params || {})
          return
        }
        const request = this.pending.get(obj.id)
        if (!request) return
        if (obj.error) request.done(rpcError(request.method, obj.error))
        else request.done(null, obj.result)
      } catch (e) {
        this.stop(e?.status ? e : nativeError('Codex 本地事件格式不受支持。', 502))
      }
    })
  }
  send(data) {
    if (this.closed) throw this.closed
    this.child.stdin.write(JSON.stringify(data) + '\n')
  }
  request(method, params = {}, timeout = 30000) {
    if (this.closed) return Promise.reject(this.closed)
    return new Promise((resolve, reject) => {
      const id = this.next++
      const done = (error, result) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (error) reject(error)
        else resolve(result)
      }
      const timer = setTimeout(
        () => done(nativeError('Codex ' + method + ' 等待超时，请同步后再试。', 504)),
        timeout,
      )
      this.pending.set(id, { method, done })
      try {
        this.send({ method, id, params })
      } catch (e) {
        done(e)
      }
    })
  }
  async initialize() {
    const info = await this.request(
      'initialize',
      {
        clientInfo: { name: 'wonderfeb', title: 'WonderFeb', version: '0.6.0' },
        capabilities: { experimentalApi: true },
      },
      12000,
    )
    this.send({ method: 'initialized', params: {} })
    this.version = info.userAgent?.match(/\/(\d+\.\d+\.\d+[^\s;]*)/)?.[1]
  }
  async precautions() {
    // The CLI merges per-user and project config tables. An empty table
    // would leave existing MCP servers enabled. Override each server by
    // name in the current thread only; never log or persist config values.
    const { config } = await this.request('config/read', { cwd: this.cwd, includeLayers: false })
    if (config.web_search !== 'disabled' || disabled.some((k) => config.features?.[k] !== false)) {
      throw nativeError('本机配置不支持隔离的设计预览，请检查 Codex CLI 的工具限制。', 503)
    }
    const mcp_servers = Object.fromEntries(
      Object.keys(config.mcp_servers || {}).map((k) => [k, { enabled: false }]),
    )
    return { cwd: this.cwd, approvalPolicy: 'never', sandbox: 'read-only', config: { mcp_servers } }
  }
  async verifyTools(result) {
    if (result.sandbox?.type !== 'readOnly' || result.sandbox.networkAccess !== false)
      throw nativeError('Codex 未确认只读隔离，未发送请求。')
    let cursor
    do {
      const response = await this.request('mcpServerStatus/list', {
        threadId: result.thread.id,
        detail: 'toolsAndAuthOnly',
        cursor,
      })
      if (response.data.some((s) => s.runtimeStatus !== 'disabled' || Object.keys(s.tools || {}).length))
        throw nativeError('原生会话仍有外部工具可用，未发送请求。')
      cursor = response.nextCursor
    } while (cursor)
  }
  stop(reason = nativeError('Codex 连接已结束。')) {
    if (this.closed) return
    this.closed = reason
    this.lines.close()
    for (const p of this.pending.values()) p.done(reason)
    this.onStop?.(reason)
    this.child.stdin.end()
    // Graceful EOF allows app-server to flush native history.
    const timeout = setTimeout(() => this.child.kill('SIGTERM'), 1500)
    const hard = setTimeout(() => this.child.kill('SIGKILL'), 4000)
    timeout.unref()
    hard.unref()
    this.child.once('close', () => {
      clearTimeout(timeout)
      clearTimeout(hard)
    })
  }
}
