import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { clean, fail, key, limit, now, displayText, assistantRefs } from './chat-data.mjs'

const restartNotice = '\n会话服务已重新启动。请同步原生会话核对本次执行。'
const memoryKeys = ['requirements', 'constraints', 'decisions']
const defaultMemory = Object.fromEntries(memoryKeys.map((key) => [key, '']))
const titleOf = (s) => clean(s, 120, '会话标题')
const asPublic = ({ active, ...row }) => ({ ...row, active: !!active })
const parsePost = ({ remoteId, num, sessionId, ...post }) => ({
  ...post,
  refs: JSON.parse(post.refs),
  attachments: JSON.parse(post.attachments),
  ...(post.proposal ? { proposal: JSON.parse(post.proposal) } : { proposal: undefined }),
})

export class ChatStore {
  constructor({ store, roots }) {
    this.store = store
    this.roots = () => [
      ...new Set(roots().filter((path) => typeof path === 'string' && isAbsolute(path))),
    ]
    this.db = store.db
    this.db.exec(`CREATE TABLE IF NOT EXISTS wf_chat_projects(
      project TEXT PRIMARY KEY, root TEXT, nativeProjectId TEXT, nativeProjectTitle TEXT, memory TEXT);
      CREATE TABLE IF NOT EXISTS wf_chat_sessions(
      id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, created TEXT NOT NULL, updatedAt TEXT NOT NULL,
      root TEXT, nativeProjectId TEXT, nativeProjectTitle TEXT, nativeId TEXT UNIQUE, parentId TEXT, active TEXT);
      CREATE INDEX IF NOT EXISTS wf_chat_project_sessions ON wf_chat_sessions(project,updatedAt DESC);
      CREATE TABLE IF NOT EXISTS wf_chat_messages(
      id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, num INTEGER NOT NULL,
      role TEXT NOT NULL, text TEXT NOT NULL, created TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER,
      refs TEXT NOT NULL DEFAULT '[]', attachments TEXT NOT NULL DEFAULT '[]', turnId TEXT, remoteId TEXT, proposal TEXT);
      CREATE INDEX IF NOT EXISTS wf_chat_session_order ON wf_chat_messages(sessionId,num);
      CREATE UNIQUE INDEX IF NOT EXISTS wf_chat_remote_items ON wf_chat_messages(sessionId,remoteId) WHERE remoteId IS NOT NULL;
      CREATE TABLE IF NOT EXISTS wf_chat_tasks(
      id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, messageId TEXT NOT NULL, label TEXT NOT NULL,
      kind TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS wf_chat_session_tasks ON wf_chat_tasks(sessionId,updatedAt DESC);
      CREATE TABLE IF NOT EXISTS wf_chat_attachments(
      id TEXT PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, bytes BLOB NOT NULL);`)
  }
  recover() {
    this.store.transaction(() => {
      this.db
        .prepare("UPDATE wf_chat_messages SET status='failed',text=text||? WHERE status='running'")
        .run(restartNotice)
      this.db
        .prepare(
          "UPDATE wf_chat_tasks SET status='failed',detail='会话服务上次退出时未收到结束状态' WHERE status='running'",
        )
        .run()
      this.db.prepare('UPDATE wf_chat_sessions SET active=NULL WHERE active IS NOT NULL').run()
    })
  }
  profile(id) {
    if (!this.db.prepare('SELECT 1 FROM versions WHERE id=? LIMIT 1').get(key(id)))
      fail('找不到工程', 404)
    const row = this.db.prepare('SELECT * FROM wf_chat_projects WHERE project=?').get(id)
    const roots = this.roots()
    return {
      root: row?.root ?? roots[0] ?? null,
      roots,
      nativeProjectId: row?.nativeProjectId ?? null,
      nativeProjectTitle: row?.nativeProjectTitle ?? null,
      memory: row?.memory ? JSON.parse(row.memory) : { ...defaultMemory },
    }
  }
  setRoot(id, root) {
    const profile = this.profile(id)
    if (!profile.roots.includes(root)) fail('请从已授权的工程目录中选择', 403)
    if (
      root !== profile.root ||
      !this.db.prepare('SELECT root FROM wf_chat_projects WHERE project=?').get(id)?.root
    ) {
      this.db
        .prepare(
          `INSERT INTO wf_chat_projects(project,root) VALUES(?,?) ON CONFLICT(project)
        DO UPDATE SET root=excluded.root,nativeProjectId=NULL,nativeProjectTitle=NULL`,
        )
        .run(id, root)
    }
    return this.profile(id)
  }
  setNativeProject(id, root, project) {
    const profile = this.profile(id)
    if (profile.root !== root || !profile.roots.includes(root)) fail('工作目录已切换，请刷新项目', 409)
    const nativeId = project ? key(project.id) : null
    const title = project ? limit(project.title || project.name || 'Codex', 200) : null
    this.db
      .prepare(
        `INSERT INTO wf_chat_projects(project,root,nativeProjectId,nativeProjectTitle) VALUES(?,?,?,?) ON CONFLICT(project)
      DO UPDATE SET root=excluded.root,nativeProjectId=excluded.nativeProjectId,nativeProjectTitle=excluded.nativeProjectTitle`,
      )
      .run(id, root, nativeId, title)
    return this.profile(id)
  }
  memory(id, input) {
    const { memory } = this.profile(id)
    for (const k of memoryKeys) {
      if (!Object.hasOwn(input, k)) continue
      const value = clean(input[k], 12000, '项目记忆', true)
      if (input.expected && input.expected[k] !== memory[k] && value !== memory[k])
        fail('另一窗口已更新同一项项目记忆。请先复制本次编辑，再重新打开核对。', 409)
      memory[k] = value
    }
    this.db
      .prepare(
        'INSERT INTO wf_chat_projects(project,memory) VALUES(?,?) ON CONFLICT(project) DO UPDATE SET memory=excluded.memory',
      )
      .run(id, JSON.stringify(memory))
    return memory
  }
  list(id, search = '') {
    const profile = this.profile(id)
    const q = clean(search, 200, '搜索词', true)
    const sessions = this.db
      .prepare(
        `SELECT s.*,
      (SELECT substr(text, max(1,instr(lower(text),lower(?1))-20), 120) FROM wf_chat_messages
       WHERE sessionId=s.id AND (?1='' OR instr(lower(text),lower(?1))>0) ORDER BY num DESC LIMIT 1) AS excerpt
      FROM wf_chat_sessions s WHERE project=?2 AND
      (?1='' OR instr(lower(title),lower(?1))>0 OR EXISTS(SELECT 1 FROM wf_chat_messages
      WHERE sessionId=s.id AND instr(lower(text),lower(?1))>0))
      ORDER BY updatedAt DESC,s.rowid DESC LIMIT 300`,
      )
      .all({ '?1': q, '?2': id })
    return { ...profile, sessions: sessions.map(asPublic) }
  }
  get(id, sessionId) {
    const s = this.db
      .prepare('SELECT * FROM wf_chat_sessions WHERE project=? AND id=?')
      .get(key(id), key(sessionId))
    if (!s) fail('此项目中没有指定的会话', 404)
    return s
  }
  findNative(nativeId) {
    return this.db.prepare('SELECT * FROM wf_chat_sessions WHERE nativeId=?').get(key(nativeId))
  }
  post(sid, mid) {
    const row = this.db
      .prepare('SELECT * FROM wf_chat_messages WHERE sessionId=? AND id=?')
      .get(sid, key(mid))
    if (!row) fail('此会话没有指定的消息', 404)
    return row
  }
  create(id, { title } = {}, scope = this.profile(id), nativeId = null, parentId = null) {
    const sid = randomUUID(),
      stamp = now()
    if (nativeId && this.findNative(nativeId)) fail('此原生会话已关联', 409)
    this.db
      .prepare(
        `INSERT INTO wf_chat_sessions(id,project,title,created,updatedAt,root,nativeProjectId,nativeProjectTitle,nativeId,parentId)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        sid,
        id,
        title ? titleOf(title) : '新会话',
        stamp,
        stamp,
        scope.root ?? null,
        scope.nativeProjectId ?? null,
        scope.nativeProjectTitle ?? null,
        nativeId,
        parentId,
      )
    return { id: sid }
  }
  bind(s, threadId) {
    const current = this.get(s.project, s.id)
    if (current.nativeId && current.nativeId !== threadId) fail('原生会话标识已更改，请重新同步', 409)
    const bound = this.findNative(threadId)
    if (bound && bound.id !== s.id) fail('此原生会话已关联其它会话', 409)
    this.db.prepare('UPDATE wf_chat_sessions SET nativeId=? WHERE id=?').run(threadId, s.id)
  }
  rename(id, { sessionId, title }) {
    const s = this.get(id, sessionId)
    this.db
      .prepare('UPDATE wf_chat_sessions SET title=?,updatedAt=? WHERE id=?')
      .run(titleOf(title), now(), s.id)
    return { id: s.id }
  }
  session(id, sessionId, before = null) {
    const s = this.get(id, sessionId)
    const until = before ? this.post(s.id, before).num : Number.MAX_SAFE_INTEGER
    const messages = []
    let size = 0
    for (const row of this.db
      .prepare('SELECT * FROM wf_chat_messages WHERE sessionId=? AND num<? ORDER BY num DESC LIMIT 150')
      .iterate(s.id, until)) {
      const post = parsePost(row)
      size += Buffer.byteLength(JSON.stringify(post))
      if (size > 420000 && messages.length) break
      messages.push(post)
    }
    messages.reverse()
    const hasMore = !!(messages[0] && this.post(s.id, messages[0].id).num > 1)
    const tasks = this.db
      .prepare(
        `SELECT id,messageId,label,status,detail,kind,updatedAt FROM wf_chat_tasks
        WHERE sessionId=? ORDER BY updatedAt DESC,rowid DESC LIMIT 80`,
      )
      .all(s.id)
      .reverse()
    return { session: asPublic(s), messages, tasks, active: !!s.active, hasMore }
  }
  attachment(id, { sessionId, fileId }) {
    const s = this.get(id, sessionId)
    const file = this.db
      .prepare(
        `SELECT name,type,bytes FROM wf_chat_attachments WHERE project=? AND id=?
      AND EXISTS (SELECT 1 FROM wf_chat_messages m,json_each(m.attachments) a
        WHERE m.sessionId=? AND json_extract(a.value,'$.id')=?)`,
      )
      .get(id, key(fileId), s.id, fileId)
    if (!file) fail('附件不属于此会话', 404)
    return { name: file.name, type: file.type, data: Buffer.from(file.bytes).toString('base64') }
  }
  latest(sid) {
    return this.db
      .prepare('SELECT * FROM wf_chat_messages WHERE sessionId=? ORDER BY num DESC LIMIT 1')
      .get(sid)
  }
  branch(s, last, nativeId) {
    return this.store.transaction(() => {
      const fresh = this.get(s.project, s.id)
      if (fresh.active) fail('请等待会话完成后再创建分支', 409)
      const child = this.create(s.project, { title: limit(s.title, 90) + ' · 分支' }, s, nativeId, s.id)
      if (last) {
        const copy = this.db
          .prepare(`INSERT INTO wf_chat_messages(id,sessionId,num,role,text,created,status,revision,refs,attachments,turnId,remoteId,proposal)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        for (const m of this.db
          .prepare('SELECT * FROM wf_chat_messages WHERE sessionId=? AND num<=? ORDER BY num')
          .all(s.id, last.num)) {
          copy.run(
            randomUUID(),
            child.id,
            m.num,
            m.role,
            m.text,
            m.created,
            m.status,
            m.revision,
            m.refs,
            m.attachments,
            nativeId ? m.turnId : null,
            nativeId ? m.remoteId : null,
            m.proposal,
          )
        }
      }
      return child
    })
  }
  begin(s, { text, revision, refs, files }) {
    return this.store.transaction(() => {
      if (this.get(s.project, s.id).active) fail('此会话已有任务运行中', 409)
      if (this.store.read(s.project).revision !== revision) fail('设计已有新版本，请刷新后重试', 409)
      const at = now(),
        uid = randomUUID(),
        aid = randomUUID(),
        num = (this.latest(s.id)?.num || 0) + 1
      const meta = files.map((f) => {
        this.db
          .prepare('INSERT INTO wf_chat_attachments(id,project,name,type,bytes) VALUES(?,?,?,?,?)')
          .run(f.id, s.project, f.name, f.type, f.bytes)
        return { id: f.id, name: f.name, type: f.type, size: f.bytes.length }
      })
      const insert = this.db
        .prepare(`INSERT INTO wf_chat_messages(id,sessionId,num,role,text,created,status,revision,refs,attachments)
          VALUES(?,?,?,?,?,?,?,?,?,?)`)
      insert.run(
        uid,
        s.id,
        num,
        'user',
        text,
        at,
        'done',
        revision,
        JSON.stringify(refs),
        JSON.stringify(meta),
      )
      insert.run(aid, s.id, num + 1, 'assistant', '', at, 'running', revision, '[]', '[]')
      const title = num === 1 && s.title === '新会话' ? limit(text.replace(/\s+/g, ' '), 36) : s.title
      this.db
        .prepare('UPDATE wf_chat_sessions SET active=?,updatedAt=?,title=? WHERE id=?')
        .run(aid, at, title, s.id)
      return { uid, aid }
    })
  }
  finish(s, aid, status, { text, refs = [], proposal = null }) {
    this.store.transaction(() => {
      if (this.get(s.project, s.id).active !== aid) return
      const at = now()
      this.db
        .prepare(
          'UPDATE wf_chat_messages SET text=?,status=?,refs=?,proposal=? WHERE sessionId=? AND id=?',
        )
        .run(text, status, JSON.stringify(refs), proposal ? JSON.stringify(proposal) : null, s.id, aid)
      this.db
        .prepare(
          `UPDATE wf_chat_tasks SET status=?,detail=?,updatedAt=? WHERE messageId=? AND status='running'`,
        )
        .run(
          status === 'cancelled' ? 'cancelled' : 'failed',
          status === 'cancelled' ? '已停止' : '未收到完成事件',
          at,
          aid,
        )
      this.db.prepare('UPDATE wf_chat_sessions SET active=NULL,updatedAt=? WHERE id=?').run(at, s.id)
    })
  }
  history(sid, uid) {
    const n = this.post(sid, uid).num
    return this.db
      .prepare(
        `SELECT role,substr(text,1,1400) AS text FROM wf_chat_messages
      WHERE sessionId=? AND num<? AND status='done' ORDER BY num DESC LIMIT 10`,
      )
      .all(sid, n)
      .reverse()
  }
  sync(s, remote, before = null) {
    if (remote.id !== s.nativeId) fail('原生会话不匹配', 409)
    const project = this.store.read(s.project)
    const rows = remote.messages.filter((m) => ['user', 'assistant'].includes(m.role) && m.text)
    const added = []
    const all = this.db
      .prepare('SELECT id,role,turnId,remoteId,status FROM wf_chat_messages WHERE sessionId=?')
      .all(s.id)
    const remoteIds = new Set(all.map((m) => m.remoteId).filter(Boolean))
    const byClient = new Map(all.map((m) => [m.id, m]))
    const byTurn = new Map(
      all.filter((m) => m.turnId && !m.remoteId).map((m) => [m.turnId + '|' + m.role, m]),
    )
    // Reconcile native identities, without replacing local attachment metadata
    // or treating a historical message as permission to apply an operation.
    this.store.transaction(() => {
      for (const m of rows) {
        const remoteId = key(m.id)
        if (remoteIds.has(remoteId)) continue
        remoteIds.add(remoteId)
        const match = byClient.get(m.clientId) || byTurn.get(m.turnId + '|' + m.role)
        if (match && match.role === m.role && !match.remoteId) {
          this.db
            .prepare('UPDATE wf_chat_messages SET remoteId=?,turnId=COALESCE(turnId,?) WHERE id=?')
            .run(remoteId, m.turnId ?? null, match.id)
          if (match.role === 'assistant' && match.status === 'failed' && m.status === 'done') {
            const local = this.post(s.id, match.id)
            if (local.text.endsWith(restartNotice)) {
              const text = displayText(limit(m.text, 100000)) || '该轮已在原生会话完成，请在那里查看。'
              this.db
                .prepare("UPDATE wf_chat_messages SET text=?,status='done',refs=? WHERE id=?")
                .run(text, JSON.stringify(assistantRefs(project, text)), match.id)
            }
          }
          match.remoteId = remoteId
        } else {
          const text = m.role === 'user' ? limit(m.text, 100000) : displayText(limit(m.text, 100000))
          if (text) added.push({ ...m, text })
        }
      }
      if (!added.length) return
      let num = before ? this.post(s.id, before).num : (this.latest(s.id)?.num || 0) + 1
      if (before)
        this.db
          .prepare('UPDATE wf_chat_messages SET num=num+? WHERE sessionId=? AND num>=?')
          .run(added.length, s.id, num)
      const insert = this.db
        .prepare(`INSERT INTO wf_chat_messages(id,sessionId,num,role,text,created,status,turnId,remoteId,refs)
          VALUES(?,?,?,?,?,?,?,?,?,?)`)
      for (const m of added)
        insert.run(
          randomUUID(),
          s.id,
          num++,
          m.role,
          m.text,
          m.created || now(),
          ['done', 'cancelled', 'failed'].includes(m.status) ? m.status : 'done',
          m.turnId ?? null,
          m.id,
          JSON.stringify(assistantRefs(project, m.text)),
        )
      this.db.prepare('UPDATE wf_chat_sessions SET updatedAt=? WHERE id=?').run(now(), s.id)
    })
    return added.length
  }
}
