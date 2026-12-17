// Persistent, read-only projection workers. The mutable modelling path stays
// in short-lived processes, so a failed feature cannot alter a cached shape.
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { mechanicalLocation } from './engines/locations.mjs'
import { enginesDir, toolEnvironment } from './engines/runtime.mjs'
import { sourceBytes } from './native-source.mjs'

const error = (msg, status = 400) => Object.assign(Error(msg), { status })
const busy = () => error('几何内核繁忙，请稍后重试', 429)
const closed = () => error('几何选点服务已关闭', 503)

// One immutable geometry per child. Responses are line-delimited, in order.
// At most one exchange is outstanding: an OCCT crash or timeout can never
// misattribute a partially completed query to the next point.
class FaceWorker {
  constructor(part, timeout, onExit) {
    this.timeout = timeout
    this.onExit = onExit
    this.users = 0
    this.ready = this.start(part)
    this.tail = this.ready
  }
  async start({ native, features }) {
    const dir = await mkdtemp(join(tmpdir(), 'wf-project-'))
    try {
      if (this.failure) throw this.failure
      const source = 'source.' + native.format
      await writeFile(join(dir, source), sourceBytes(native), { mode: 0o600 })
      await writeFile(join(dir, 'input.json'), JSON.stringify({ source, features }), { mode: 0o600 })
      if (this.failure) throw this.failure
      const { python } = mechanicalLocation('ocp')
      const child = spawn(
        python,
        ['-I', '-B', join(enginesDir, 'native_geometry.py'), '--project-server', 'input.json'],
        {
          cwd: dir,
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
          env: toolEnvironment({
            HOME: dir,
            TMPDIR: dir,
            XDG_CACHE_HOME: dir,
            OMP_NUM_THREADS: '2',
            OPENBLAS_NUM_THREADS: '1',
          }),
        },
      )
      this.child = child
      this.stopped = new Promise((resolve) => child.once('close', resolve))
      child.once('error', (e) =>
        this.stop(
          error(
            ['ENOENT', 'EACCES', 'EPERM'].includes(e.code)
              ? 'OCP · WONDERFEB_CADQUERY_PYTHON · wonderfeb doctor'
              : 'OCCT · ' + e.message,
          ),
        ),
      )
      child.once('close', () => this.stop(error('OCCT 选点进程意外退出，请重新选点')))
      child.stdin.on('error', () => this.stop(error('OCCT 选点服务连接已关闭')))
      child.stdout.on('error', () => this.stop(error('OCCT 选点服务读取失败')))
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', (line) => {
        try {
          const result = JSON.parse(line)
          if (!this.reply) throw Error()
          this.reply(result)
        } catch {
          this.stop(error('OCCT 选点响应无效'))
        }
      })
      const response = await this.exchange()
      if (!response.ready) throw error('原生几何载入失败')
      this.loaded = true
    } finally {
      // The child only holds OCCT faces after the handshake. No raw STEP
      // file or scratch data has to remain on disk while the worker idles.
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
  exchange(pick) {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stop(error('曲面投影超时，请重新选点', 504)), this.timeout)
      this.reply = (data) => {
        clearTimeout(timer)
        this.reply = null
        if (this.failure) reject(this.failure)
        else if (data.error) reject(error('OCCT · ' + data.error))
        else resolve(data)
      }
      if (pick) this.child.stdin.write(JSON.stringify(pick) + '\n')
    })
  }
  project(pick) {
    if (this.users >= 32) return Promise.reject(busy())
    this.users++
    const result = this.tail.then(() => this.exchange(pick))
    // Invalid coordinates fail just this exchange; a dead process rejects
    // subsequent calls via this.failure.
    this.tail = result.catch(() => {})
    return result.finally(() => this.users--)
  }
  stop(reason = closed()) {
    if (this.failure) return
    this.failure = reason
    this.reply?.({})
    this.child?.kill('SIGKILL')
    this.onExit()
  }
  async close() {
    this.stop()
    await Promise.allSettled([this.ready, this.tail, this.stopped])
  }
}

// The service is opt-in; CLI calls never leave a worker behind. Two hot
// geometries cover a split view, and source bytes are released after loading.
export class ProjectionCache {
  constructor({ idle = 180000, timeout = 48000 } = {}) {
    this.idle = idle
    this.timeout = timeout
    this.workers = new Map()
    this.stopping = new Set()
    this.starts = 0
    this.waiting = 0
  }
  worker(key, readPart, revision) {
    if (this.closed) throw closed()
    let worker = this.workers.get(key)
    if (!worker) {
      let oldest
      if (this.workers.size >= 2) {
        oldest = [...this.workers.values()].find((entry) => !entry.users)
        if (!oldest) return
      }
      const part = readPart()
      oldest?.stop()
      worker = new FaceWorker(part, this.timeout, () => {
        clearTimeout(worker.timer)
        this.workers.delete(key)
        const done = worker.close()
        this.stopping.add(done)
        done.finally(() => this.stopping.delete(done))
      })
      this.starts++
      worker.ready.catch((e) => worker.stop(e))
    } else if (worker.revision !== revision) {
      // An unrelated edit (for example an assembly transform) can advance
      // the product revision while the definition geometry is unchanged.
      // Revalidate its identity once before reusing those same OCCT faces.
      readPart()
    }
    worker.revision = revision
    this.workers.delete(key)
    this.workers.set(key, worker)
    this.touch(worker)
    return worker
  }
  touch(worker) {
    if (worker.failure) return
    clearTimeout(worker.timer)
    worker.timer = setTimeout(() => {
      if (worker.users) this.touch(worker)
      else worker.stop()
    }, this.idle)
    worker.timer.unref()
  }
  warm(key, part, revision) {
    if (this.closed) return
    this.worker(key, () => part, revision)
  }
  async query(key, readPart, pick, revision) {
    let worker = this.worker(key, readPart, revision)
    if (!worker) {
      // An assembly can span many parts. Queue clicks on a third part
      // behind active queries instead of cancelling one of those workers.
      if (this.waiting >= 32) throw busy()
      this.waiting++
      try {
        while (!worker) {
          await Promise.race([...this.workers.values()].map((w) => w.tail))
          worker = this.worker(key, readPart, revision)
        }
      } finally {
        this.waiting--
      }
    }
    try {
      return await worker.project(pick)
    } finally {
      this.touch(worker)
    }
  }
  async close() {
    this.closed = true
    for (const worker of this.workers.values()) worker.stop()
    await Promise.allSettled([...this.stopping])
  }
}
