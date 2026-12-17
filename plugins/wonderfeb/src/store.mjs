import { verifyNativeProduct } from './native-source.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { validate } from './validate.mjs'
import { makeProject } from './projects.mjs'
import {
  collections,
  toProduct,
  validateProduct,
  projectView,
  mergeView,
  editProduct,
  enforceProductLocks,
} from './product.mjs'
import { requireBoard } from './scope.mjs'

const home = () => process.env.WONDERFEB_HOME || join(homedir(), '.wonderfeb-plugin')
const conflict = () => {
  throw Object.assign(Error('已有新版本，已保留本地编辑。请载入最新版本或另存为副本。'), { status: 409 })
}
function documents(product) {
  return new Map(collections.flatMap((kind) => product[kind].map((doc) => [doc.id, { kind, doc }])))
}
// Version numbers are assigned by the store. Restoring, deleting and
// reintroducing a definition must never reuse an old version number.
function stamp(product, before, heads, changed) {
  const previous = before && documents(before)
  for (const [id, { kind, doc }] of documents(product)) {
    const prev = previous?.get(id)?.doc,
      last = heads.get(id)
    if (last && last.kind !== kind) throw Error('不能更改已有设计的类型 · ' + id)
    if (prev && isDeepStrictEqual({ ...doc, revision: prev.revision }, prev)) {
      doc.revision = prev.revision
      continue
    }
    doc.revision = (last?.revision || 0) + 1
    heads.set(id, { kind, revision: doc.revision })
    changed(id, kind, doc.revision)
  }
}
function projectData(product) {
  const { id, revision, updatedAt, note, author, ...data } = product
  return data
}
export class Store {
  constructor(dir = home()) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const db = (this.db = new DatabaseSync(join(dir, 'projects.sqlite')))
    db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS versions (
      id TEXT NOT NULL, revision INTEGER NOT NULL, updatedAt TEXT NOT NULL,
      author TEXT NOT NULL, note TEXT NOT NULL, design TEXT NOT NULL,
      PRIMARY KEY (id,revision));
    CREATE TABLE IF NOT EXISTS archive(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS design_versions(
      id TEXT NOT NULL, doc TEXT NOT NULL, kind TEXT NOT NULL,
      revision INTEGER NOT NULL, projectRevision INTEGER NOT NULL,
      PRIMARY KEY (id,doc,revision));`)
    this.transaction(() => {
      if (!db.prepare('SELECT 1 FROM versions LIMIT 1').get())
        this.write(randomUUID(), 1, makeProject(), 'WonderFeb', '创建示例')
    })
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  list() {
    return this.db
      .prepare(
        `SELECT v.id, v.revision, v.updatedAt, v.author,
      json_extract(v.design,'$.name') AS name,
      coalesce(json_extract(v.design,'$.boards[0].board.width'),json_extract(v.design,'$.board.width')) AS width,
      coalesce(json_extract(v.design,'$.boards[0].board.depth'),json_extract(v.design,'$.board.depth')) AS depth,
      coalesce(json_array_length(v.design,'$.boards[0].components'),json_array_length(v.design,'$.components'),0) AS count,
      coalesce(json_array_length(v.design,'$.boards'),1) AS boardCount,
      coalesce(json_array_length(v.design,'$.enclosures'),1) AS enclosureCount,
      coalesce(json_array_length(v.design,'$.parts'),json_array_length(v.design,'$.mechanical.parts'),0) AS partCount,
      coalesce(json_array_length(v.design,'$.assemblies'),1) AS assemblyCount,
      EXISTS(SELECT 1 FROM archive WHERE id=v.id) AS archived
    FROM versions v JOIN (SELECT id, MAX(revision) rev FROM versions GROUP BY id) t
    ON t.id=v.id AND t.rev=v.revision ORDER BY v.updatedAt DESC`,
      )
      .all()
  }
  row(id, revision = null) {
    const row = this.db
      .prepare(
        'SELECT * FROM versions WHERE id=? AND (revision=? OR ? IS NULL) ORDER BY revision DESC LIMIT 1',
      )
      .get(id, revision, revision)
    if (!row) throw Object.assign(Error('找不到项目或版本'), { status: 404 })
    return row
  }
  // 0.4 snapshots remain byte-for-byte intact, including engine digests.
  // Synthesize their document timeline in memory until the first v2 write.
  legacy(id, through) {
    const heads = new Map(),
      index = []
    let before
    for (const row of this.db
      .prepare('SELECT revision,design FROM versions WHERE id=? AND revision<=? ORDER BY revision')
      .iterate(id, through)) {
      const product = toProduct(JSON.parse(row.design))
      stamp(product, before, heads, (doc, kind, rev) => index.push([id, doc, kind, rev, row.revision]))
      before = product
    }
    return { product: before, index }
  }
  readProduct(id, revision = null) {
    const { design, ...meta } = this.row(id, revision)
    let product = JSON.parse(design)
    if (product.schemaVersion !== 2) product = this.legacy(id, meta.revision).product
    return { ...product, ...meta }
  }
  read(id, revision = null, scope = {}) {
    const { design, ...meta } = this.row(id, revision)
    const data = JSON.parse(design)
    const legacy = data.schemaVersion !== 2
    const product = legacy ? toProduct(data) : data
    const view = projectView(product, scope)
    const board = product.boards.find((b) => b.id === view.scope.boardId)
    return {
      ...(legacy && scope.enclosureId !== null && scope.simulationId !== null ? data : view),
      scope: view.scope,
      boardName: board?.name,
      boardCount: product.boards.length,
      sheets: product.schematics.filter((s) => s.boardId === board?.id),
      enclosureName: product.enclosures.find((e) => e.id === view.scope.enclosureId)?.name,
      simulationName: product.simulations.find((e) => e.id === view.scope.simulationId)?.name,
      ...meta,
    }
  }
  // Unscoped reads are useful to display a default board. Commands must
  // never guess which PCB the user meant in a multi-board product.
  board(id, revision = null, scope) {
    const p = requireBoard(this.read(id, revision, scope))
    if (p.boardCount > 1 && !scope?.boardId) throw Error('多板产品请用 scope.boardId 指定目标 PCB')
    return p
  }
  history(id) {
    return this.db
      .prepare('SELECT revision,author,note,updatedAt FROM versions WHERE id=? ORDER BY revision DESC')
      .all(id)
  }
  designHistory(id, doc) {
    const rows = this.db
      .prepare(
        `SELECT d.revision,d.projectRevision,d.kind,v.updatedAt,v.author,v.note FROM design_versions d
      JOIN versions v ON v.id=d.id AND v.revision=d.projectRevision
      WHERE d.id=? AND d.doc=? ORDER BY d.revision DESC`,
      )
      .all(id, doc)
    if (rows.length) return rows
    const latest = this.row(id)
    if (JSON.parse(latest.design).schemaVersion === 2) return []
    const history = this.history(id).reverse()
    return this.legacy(id, latest.revision)
      .index.filter((row) => row[1] === doc)
      .reverse()
      .map(([, , kind, revision, projectRevision]) => ({
        ...history[projectRevision - 1],
        kind,
        revision,
        projectRevision,
      }))
  }
  insert(id, revision, product, author, note, before) {
    verifyNativeProduct(product, before)
    const add = this.db.prepare('INSERT INTO design_versions VALUES(?,?,?,?,?)')
    if (
      before &&
      !this.db.prepare('SELECT 1 FROM design_versions WHERE id=? LIMIT 1').get(id) &&
      JSON.parse(this.row(id, revision - 1).design).schemaVersion !== 2
    )
      for (const row of this.legacy(id, revision - 1).index) add.run(...row)
    const heads = new Map(
      this.db
        .prepare(
          'SELECT doc,kind,max(revision) AS revision FROM design_versions WHERE id=? GROUP BY doc,kind',
        )
        .all(id)
        .map((r) => [r.doc, r]),
    )
    stamp(product, before, heads, (doc, kind, n) => add.run(id, doc, kind, n, revision))
    const design = JSON.stringify(projectData(product))
    if (Buffer.byteLength(design) > 16_000_000) throw Error('产品数据超过 16 MB')
    this.db
      .prepare('INSERT INTO versions VALUES(?,?,?,?,?,?)')
      .run(id, revision, new Date().toISOString(), author, String(note).slice(0, 180), design)
  }
  // Called under BEGIN IMMEDIATE, including from the chat proposal transaction.
  write(id, revision, project, author, note) {
    if (revision === 1) {
      const data =
        project.schemaVersion === 2 ? validateProduct(projectData(project)) : toProduct(validate(project))
      this.insert(id, 1, data, author, note)
      return this.read(id)
    }
    const before = this.readProduct(id)
    if (before.revision !== revision - 1) conflict()
    if (
      !project.scope?.boardId &&
      (before.boards.length > 1 || before.enclosures.length > 1 || before.simulations.length > 1)
    )
      throw Error('多设计项目需指定编辑目标，请重新打开对应设计')
    const scope = { ...project.scope }
    const next = mergeView(projectData(before), validate(requireBoard(project)), scope)
    if (project.editSheetId) {
      const sheet = next.schematics.find(
        (s) => s.id === project.editSheetId && s.boardId === scope.boardId,
      )
      const old = before.boards.find((b) => b.id === scope.boardId)
      if (sheet && old) {
        const previous = new Set(old.components.map((c) => c.ref))
        for (const c of project.components)
          if (!previous.has(c.ref) && !sheet.refs.includes(c.ref)) sheet.refs.push(c.ref)
      }
    }
    if (project.editSheetId) enforceProductLocks(before, next)
    if (next.enclosures.length > before.enclosures.length) scope.enclosureId = next.enclosures[0].id
    if (next.simulations.length > before.simulations.length) scope.simulationId = next.simulations[0].id
    this.insert(id, revision, next, author, note, before)
    return this.read(id, revision, scope)
  }
  create(project, author = '工作台') {
    return this.transaction(() => this.write(randomUUID(), 1, project, author, '新建项目'))
  }
  save(id, revision, project, author = '工作台', note = '更新设计') {
    if (!Number.isSafeInteger(revision) || revision < 1) conflict()
    return this.transaction(() => this.write(id, revision + 1, project, author, note))
  }
  updateProduct(id, revision, transform, author, note) {
    return this.transaction(() => {
      const before = this.readProduct(id)
      if (before.revision !== revision) conflict()
      const next = validateProduct(transform(structuredClone(projectData(before))))
      enforceProductLocks(before, next)
      this.insert(id, revision + 1, next, author, note, before)
      return this.readProduct(id)
    })
  }
  editProduct(id, revision, ops, author = '工作台', note = '编辑产品结构') {
    return this.updateProduct(id, revision, (p) => editProduct(p, ops), author, note)
  }
  restore(id, revision, restore, author = '工作台', doc = null) {
    if (!Number.isSafeInteger(restore) || restore < 1) throw Error('请选择有效的历史版本')
    return this.updateProduct(
      id,
      revision,
      (p) => {
        if (!doc) return projectData(this.readProduct(id, restore))
        const target = this.designHistory(id, doc).find((v) => v.revision === restore)
        if (!target) throw Error('找不到该设计版本')
        const { kind, projectRevision } = target
        const item = this.readProduct(id, projectRevision)[kind].find((d) => d.id === doc)
        const idx = p[kind].findIndex((d) => d.id === doc)
        if (idx < 0) p[kind].push(item)
        else p[kind][idx] = item
        return p
      },
      author,
      '恢复' + (doc ? '设计 ' + doc : '整机') + ' v' + restore,
    )
  }
  archive(id, archived) {
    this.row(id)
    this.db
      .prepare(archived ? 'INSERT OR IGNORE INTO archive VALUES(?)' : 'DELETE FROM archive WHERE id=?')
      .run(id)
    return { id, archived }
  }
  close() {
    this.db.close()
  }
}
