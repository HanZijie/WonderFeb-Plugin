import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const engineHome = resolve(
  process.env.WONDERFEB_ENGINES || join(homedir(), '.wonderfeb-plugin', 'engines'),
)
export const enginesDir =
  typeof __dirname === 'string'
    ? join(__dirname, '../src/engines')
    : dirname(fileURLToPath(import.meta.url))

// Keep provider credentials, project configuration and arbitrary key material
// out of external engineering processes. Individual workers set their scratch
// directories explicitly. Codex chat transport handles its own authentication.
const toolVariables =
  /^(?:path|pathext|systemroot|windir|comspec|userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|home|homedrive|homepath|temp|tmp|tmpdir|lang|lc_[A-Z_]+|tz|xdg_(?:cache|config|data|runtime)_home|xdg_runtime_dir|ld_library_path|dyld_library_path|dyld_fallback_library_path|omp_num_threads|openblas_num_threads|pythonnousersite|pythondontwritebytecode|freecad_user_home|mplconfigdir|codex_home)$/i
export function toolEnvironment(overrides = {}, inherited = process.env) {
  const safe = Object.fromEntries(Object.entries(inherited).filter(([name]) => toolVariables.test(name)))
  return { ...safe, ...overrides }
}

// Engines run in their own process group. A timeout also stops grandchildren
// such as the JVM or a CAD worker, before the per-run directory is removed.
export function execute(
  file,
  args = [],
  { cwd, timeout = 15000, signal, env = {}, allow = [0], maxBuffer = 4 * 1024 * 1024 } = {},
) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const grouped = process.platform !== 'win32'
    const child = spawn(file, args, {
      cwd,
      env: toolEnvironment(env),
      shell: false,
      detached: grouped,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const output = [[], []]
    let received = 0,
      reason = null,
      spawnCode,
      hard
    function stop(message) {
      if (reason) return
      reason = message
      const kill = (sig) => {
        try {
          if (grouped && child.pid) process.kill(-child.pid, sig)
          else child.kill(sig)
        } catch {}
      }
      kill('SIGTERM')
      hard = setTimeout(() => kill('SIGKILL'), 1200)
    }
    const abort = () => stop('已取消运行')
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => stop('引擎运行超时，已停止进程'), timeout)
    ;[child.stdout, child.stderr].forEach((stream, index) =>
      stream.on('data', (chunk) => {
        received += chunk.length
        if (received > maxBuffer) stop('引擎输出超出限制')
        else output[index].push(chunk)
      }),
    )
    child.once('error', (error) => {
      spawnCode = error.code
      reason = error.message
    })
    child.once('close', (code, sig) => {
      clearTimeout(timer)
      clearTimeout(hard)
      signal?.removeEventListener('abort', abort)
      const [stdout, stderr] = output.map((o) => Buffer.concat(o).toString('utf8'))
      if (reason || !allow.includes(code)) {
        const message =
          reason || '进程退出 ' + (code ?? sig) + ' · ' + (stderr || stdout).trim().slice(-1200)
        return reject(Object.assign(Error(message), { code: spawnCode ?? code, stdout, stderr }))
      }
      resolve({ stdout, stderr, code })
    })
  })
}
export const context = (dir, signal) => ({
  dir,
  signal,
  exec: (file, args, opts) => execute(file, args, { cwd: dir, ...opts, signal }),
})

// Tool diagnostics cross the MCP boundary. Never forward arbitrary process
// output, interpreter errors, credentials or installation paths.
export function probeFailure(error, detail) {
  const reason =
    {
      ENOENT: 'not_found',
      EACCES: 'not_executable',
      EPERM: 'not_executable',
      INVALID_PATH: 'invalid_path',
    }[error?.code] ?? (error?.message?.includes('超时') ? 'timeout' : 'probe_failed')
  return { available: false, version: '', reason, detail }
}
