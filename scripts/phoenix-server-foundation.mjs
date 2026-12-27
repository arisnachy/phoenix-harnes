/**
 * Server-mode foundation (issue #2255). Internal domain service only.
 * Never mount directly as a public RPC surface. The caller owns the private
 * SQLite database and must enforce transport security, CSRF and rate limits.
 * Legacy personal-mode sessions are deliberately not exposed by this module.
 */
import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const day = 86_400_000
const token = () => randomBytes(32).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('hex')
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const fail = (message = 'access denied') => { throw new Error(message) }
const bounded = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const username = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.-]{3,64}$/.test(value)) fail('invalid username')
  return value.toLowerCase()
}
async function passwordRecord(password, salt = randomBytes(16).toString('hex')) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 1024) fail('invalid password')
  const hash = await derive(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  return { salt, hash: hash.toString('hex') }
}

export function createServerFoundation(db, { clock = Date.now } = {}) {
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS phoenix_server_users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','member')),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      salt TEXT, password_hash TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_enrollments (
      hash TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES phoenix_server_users(id),
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES phoenix_server_users(id),
      device TEXT NOT NULL, expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_projects (
      id TEXT PRIMARY KEY, title TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_members (
      project_id TEXT NOT NULL REFERENCES phoenix_server_projects(id),
      user_id TEXT NOT NULL REFERENCES phoenix_server_users(id),
      role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')),
      PRIMARY KEY(project_id,user_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_messages (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES phoenix_server_projects(id),
      author_id TEXT NOT NULL REFERENCES phoenix_server_users(id),
      request_id TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
      UNIQUE(project_id,author_id,request_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_content (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES phoenix_server_projects(id),
      author_id TEXT NOT NULL REFERENCES phoenix_server_users(id),
      kind TEXT NOT NULL CHECK(kind IN ('note','file')),
      name TEXT NOT NULL, payload TEXT NOT NULL, bytes INTEGER NOT NULL, created INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS phoenix_server_content_project ON phoenix_server_content(project_id,created,id);
    CREATE TABLE IF NOT EXISTS phoenix_server_agent_replies (
      sequence INTEGER PRIMARY KEY REFERENCES phoenix_server_messages(sequence),
      agent_id TEXT NOT NULL, agent_name TEXT NOT NULL,
      source_sequence INTEGER NOT NULL REFERENCES phoenix_server_messages(sequence)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phoenix_server_jobs (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES phoenix_server_projects(id),
      user_id TEXT NOT NULL REFERENCES phoenix_server_users(id),
      source_sequence INTEGER NOT NULL UNIQUE REFERENCES phoenix_server_messages(sequence),
      status TEXT NOT NULL CHECK(status IN ('accepted','running','completed','failed','interrupted')),
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS phoenix_server_jobs_project ON phoenix_server_jobs(project_id,updated);
    CREATE INDEX IF NOT EXISTS phoenix_server_messages_project_seq ON phoenix_server_messages(project_id,sequence);
    CREATE INDEX IF NOT EXISTS phoenix_server_sessions_user ON phoenix_server_sessions(user_id);`)
  const get = (sql, ...params) => db.prepare(sql).get(...params)
  const all = (sql, ...params) => db.prepare(sql).all(...params)
  const run = (sql, ...params) => db.prepare(sql).run(...params)
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function principal(session) {
    if (!validToken(session)) fail()
    const user = get(`SELECT u.id,u.username,u.role FROM phoenix_server_sessions s
      JOIN phoenix_server_users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND u.active=1`, digest(session), clock())
    if (!user) fail()
    return user
  }
  function admin(session) {
    const user = principal(session)
    if (user.role !== 'admin') fail()
    return user
  }
  function membership(session, projectId, roles = ['owner','editor','viewer']) {
    const user = principal(session)
    const member = get('SELECT role FROM phoenix_server_members WHERE project_id=? AND user_id=?', projectId, user.id)
    if (!member || !roles.includes(member.role)) fail()
    return user
  }
  function issueSession(userId, device) {
    if (!bounded(device, 120)) fail('invalid device')
    const secret = token()
    const expires = clock() + 30 * day
    run('INSERT INTO phoenix_server_sessions(hash,user_id,device,expires) VALUES(?,?,?,?)', digest(secret), userId, device, expires)
    return { token: secret, expires }
  }
  function requireHumanSource(session,projectId,sourceSequence){
    const user=membership(session,projectId,['owner','editor'])
    const source=get('SELECT m.sequence,m.body FROM phoenix_server_messages m LEFT JOIN phoenix_server_agent_replies a ON a.sequence=m.sequence WHERE m.sequence=? AND m.project_id=? AND m.author_id=? AND a.sequence IS NULL',sourceSequence,projectId,user.id)
    if(!source)fail()
    return {user,source}
  }
  function writeAgentReply(user,projectId,sourceSequence,eventId,agentId,agentName,body){
    if(!Number.isSafeInteger(sourceSequence)||sourceSequence<1||!bounded(eventId,100)||!bounded(agentId,128)||!bounded(agentName,80)||!bounded(body,64000))fail('invalid agent reply')
    const requestId='agent:'+sourceSequence+':'+eventId
    const old=get('SELECT m.sequence,m.body,a.agent_id,a.agent_name,a.source_sequence FROM phoenix_server_messages m JOIN phoenix_server_agent_replies a ON a.sequence=m.sequence WHERE m.project_id=? AND m.author_id=? AND m.request_id=?',projectId,user.id,requestId)
    if(old){
      if(old.body!==body||old.agent_id!==agentId||old.agent_name!==agentName||old.source_sequence!==sourceSequence)fail('idempotency conflict')
      return {sequence:old.sequence}
    }
    const inserted=run('INSERT INTO phoenix_server_messages(project_id,author_id,request_id,body,created) VALUES(?,?,?,?,?)',projectId,user.id,requestId,body,clock())
    const sequence=Number(inserted.lastInsertRowid)
    run('INSERT INTO phoenix_server_agent_replies(sequence,agent_id,agent_name,source_sequence) VALUES(?,?,?,?)',sequence,agentId,agentName,sourceSequence)
    return {sequence}
  }
  return Object.freeze({
    // Local trusted bootstrap only; no HTTP route may call this method.
    async bootstrapOwner(name, password) {
      const normalized = username(name)
      const record = await passwordRecord(password)
      return tx(() => {
        if (get('SELECT id FROM phoenix_server_users LIMIT 1')) fail('already initialized')
        const id = randomUUID()
        run('INSERT INTO phoenix_server_users(id,username,role,salt,password_hash) VALUES(?,?,?,?,?)', id, normalized, 'admin', record.salt, record.hash)
        return { id, username: normalized }
      })
    },
    inviteAccount(session, name) {
      return tx(() => {
        admin(session)
        const normalized = username(name)
        const id = randomUUID(), secret = token(), expires = clock() + day
        run('INSERT INTO phoenix_server_users(id,username,role) VALUES(?,?,?)', id, normalized, 'member')
        run('INSERT INTO phoenix_server_enrollments(hash,user_id,expires) VALUES(?,?,?)', digest(secret), id, expires)
        return { id, username: normalized, enrollment: secret, expires }
      })
    },
    async enroll(secret, password, device) {
      if (!validToken(secret)) fail()
      const record = await passwordRecord(password)
      return tx(() => {
        const row = get(`SELECT e.user_id FROM phoenix_server_enrollments e JOIN phoenix_server_users u
          ON u.id=e.user_id WHERE e.hash=? AND e.expires>? AND u.active=1 AND u.password_hash IS NULL`, digest(secret), clock())
        if (!row) fail()
        run('UPDATE phoenix_server_users SET salt=?,password_hash=? WHERE id=?', record.salt, record.hash, row.user_id)
        run('DELETE FROM phoenix_server_enrollments WHERE hash=?', digest(secret))
        return issueSession(row.user_id, device)
      })
    },
    async login(name, password, device) {
      const normalized = username(name)
      const row = get('SELECT id,salt,password_hash FROM phoenix_server_users WHERE username=? AND active=1', normalized)
      // Perform the same expensive derivation for unknown/unclaimed users.
      const record = await passwordRecord(password, row?.salt ?? '00000000000000000000000000000000')
      const expected = Buffer.from(row?.password_hash ?? '0'.repeat(128), 'hex')
      const equal = timingSafeEqual(Buffer.from(record.hash, 'hex'), expected)
      if (!row?.password_hash || !equal) fail()
      return tx(() => {
        const current = get('SELECT id FROM phoenix_server_users WHERE id=? AND active=1 AND password_hash=?', row.id, row.password_hash)
        if (!current) fail()
        return issueSession(row.id, device)
      })
    },
    async changePassword(session, currentPassword, newPassword) {
      const user=principal(session)
      const row=get('SELECT salt,password_hash FROM phoenix_server_users WHERE id=?',user.id)
      const current=await passwordRecord(currentPassword,row.salt)
      if(!timingSafeEqual(Buffer.from(current.hash,'hex'),Buffer.from(row.password_hash,'hex'))) fail()
      const next=await passwordRecord(newPassword)
      return tx(()=>{
        if(principal(session).id!==user.id) fail()
        const changed=run('UPDATE phoenix_server_users SET salt=?,password_hash=? WHERE id=? AND password_hash=?',next.salt,next.hash,user.id,row.password_hash)
        if(changed.changes!==1) fail()
        run('DELETE FROM phoenix_server_sessions WHERE user_id=?',user.id)
        return {ok:true}
      })
    },
    whoami: principal,
    addContent(session,projectId,kind,name,payload) {
      if(!['note','file'].includes(kind)||!bounded(name,180)||typeof payload!=='string') fail('invalid content')
      let bytes
      if(kind==='note'){
        bytes=Buffer.byteLength(payload)
        if(!bounded(payload,32000)||bytes>128000) fail('invalid note')
      }else{
        if(payload.length>200000||!/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload)) fail('invalid file')
        const decoded=Buffer.from(payload,'base64')
        if(!decoded.length||decoded.toString('base64')!==payload) fail('invalid file')
        bytes=decoded.length
      }
      return tx(()=>{
        const user=membership(session,projectId,['owner','editor'])
        const quota=get('SELECT COUNT(*) AS count,COALESCE(SUM(bytes),0) AS total FROM phoenix_server_content WHERE project_id=?',projectId)
        if(quota.count>=500||quota.total+bytes>20*1024*1024) fail('project content quota exceeded')
        const id=randomUUID()
        run('INSERT INTO phoenix_server_content(id,project_id,author_id,kind,name,payload,bytes,created) VALUES(?,?,?,?,?,?,?,?)',id,projectId,user.id,kind,name,payload,bytes,clock())
        return {id,kind,name,bytes}
      })
    },
    listContent(session,projectId){
      membership(session,projectId)
      return all('SELECT id,kind,name,bytes,author_id,created FROM phoenix_server_content WHERE project_id=? ORDER BY created DESC,id',projectId)
    },
    readContent(session,projectId,id){
      membership(session,projectId)
      const row=get('SELECT id,kind,name,payload,bytes FROM phoenix_server_content WHERE project_id=? AND id=?',projectId,id)
      if(!row) fail()
      return row
    },
    deleteContent(session,projectId,id){
      return tx(()=>{
        const user=membership(session,projectId,['owner','editor'])
        const row=get('SELECT author_id FROM phoenix_server_content WHERE project_id=? AND id=?',projectId,id)
        const member=get('SELECT role FROM phoenix_server_members WHERE project_id=? AND user_id=?',projectId,user.id)
        if(!row||(row.author_id!==user.id&&member.role!=='owner')) fail()
        run('DELETE FROM phoenix_server_content WHERE project_id=? AND id=?',projectId,id)
      })
    },
    authorizeProject(session, projectId, write = false) {
      return membership(session, projectId, write ? ['owner','editor'] : ['owner','editor','viewer'])
    },
    listAccounts(session) {
      admin(session)
      return all('SELECT id,username,role,active,password_hash IS NOT NULL AS enrolled FROM phoenix_server_users ORDER BY username')
    },
    listMembers(session, projectId) {
      membership(session, projectId)
      return all('SELECT u.id,u.username,m.role FROM phoenix_server_members m JOIN phoenix_server_users u ON u.id=m.user_id WHERE m.project_id=? AND u.active=1 ORDER BY u.username', projectId)
    },
    renewInvitation(session, userId) {
      return tx(() => {
        admin(session)
        if (!get("SELECT id FROM phoenix_server_users WHERE id=? AND active=1 AND password_hash IS NULL",userId)) fail()
        const secret=token(),expires=clock()+day
        run('DELETE FROM phoenix_server_enrollments WHERE user_id=?',userId)
        run('INSERT INTO phoenix_server_enrollments(hash,user_id,expires) VALUES(?,?,?)',digest(secret),userId,expires)
        return {id:userId,enrollment:secret,expires}
      })
    },
    devices(session) {
      const user = principal(session)
      return all('SELECT hash AS id,device,expires FROM phoenix_server_sessions WHERE user_id=? AND expires>?', user.id, clock())
    },
    revokeDevice(session, deviceId) {
      return tx(() => {
        const user = principal(session)
        run('DELETE FROM phoenix_server_sessions WHERE user_id=? AND hash=?', user.id, deviceId)
      })
    },
    logout(session) {
      if (validToken(session)) run('DELETE FROM phoenix_server_sessions WHERE hash=?', digest(session))
    },
    suspendAccount(session, userId) {
      return tx(() => {
        const owner = admin(session)
        if (owner.id === userId) fail()
        run("UPDATE phoenix_server_users SET active=0 WHERE id=? AND role='member'", userId)
        run('DELETE FROM phoenix_server_sessions WHERE user_id=?', userId)
        run('DELETE FROM phoenix_server_enrollments WHERE user_id=?', userId)
      })
    },
    createProject(session, title) {
      if (!bounded(title, 200)) fail('invalid title')
      return tx(() => {
        const user = principal(session), id = randomUUID()
        run('INSERT INTO phoenix_server_projects(id,title) VALUES(?,?)', id, title)
        run("INSERT INTO phoenix_server_members(project_id,user_id,role) VALUES(?,?,'owner')", id, user.id)
        return { id, title }
      })
    },
    listProjects(session) {
      const user = principal(session)
      return all('SELECT p.id,p.title,m.role FROM phoenix_server_projects p JOIN phoenix_server_members m ON m.project_id=p.id WHERE m.user_id=? ORDER BY p.title,p.id', user.id)
    },
    grantProject(session, projectId, userId, role) {
      if (!['editor','viewer'].includes(role)) fail()
      return tx(() => {
        const owner = membership(session, projectId, ['owner'])
        if (owner.id === userId || !get('SELECT id FROM phoenix_server_users WHERE id=? AND active=1 AND password_hash IS NOT NULL', userId)) fail()
        run('INSERT INTO phoenix_server_members(project_id,user_id,role) VALUES(?,?,?) ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role', projectId, userId, role)
      })
    },
    revokeProject(session, projectId, userId) {
      return tx(() => {
        const owner = membership(session, projectId, ['owner'])
        if (owner.id === userId) fail()
        run('DELETE FROM phoenix_server_members WHERE project_id=? AND user_id=?', projectId, userId)
      })
    },
    // Internal runtime methods. Never expose journal transitions to clients.
    reserveAgentJob(session,projectId,sourceSequence,id){
      if(!bounded(id,128))fail()
      return tx(()=>{
        const {user}=requireHumanSource(session,projectId,sourceSequence)
        const old=get('SELECT id,status FROM phoenix_server_jobs WHERE source_sequence=? AND project_id=?',sourceSequence,projectId)
        if(old)return {...old,created:false}
        run("INSERT INTO phoenix_server_jobs(id,project_id,user_id,source_sequence,status,created,updated) VALUES(?,?,?,?,'accepted',?,?)",id,projectId,user.id,sourceSequence,clock(),clock())
        return {id,status:'accepted',created:true}
      })
    },
    startAgentJob(session,projectId,id){
      return tx(()=>{
        const user=membership(session,projectId,['owner','editor'])
        if(run("UPDATE phoenix_server_jobs SET status='running',updated=? WHERE id=? AND project_id=? AND user_id=? AND status='accepted'",clock(),id,projectId,user.id).changes!==1)fail('job unavailable')
      })
    },
    completeAgentJob(session,projectId,id,events){
      return tx(()=>{
        const user=membership(session,projectId,['owner','editor'])
        const job=get("SELECT source_sequence FROM phoenix_server_jobs WHERE id=? AND project_id=? AND user_id=? AND status='running'",id,projectId,user.id)
        if(!job||!Array.isArray(events)||events.length<1||events.length>16)fail('job unavailable')
        for(const e of events)writeAgentReply(user,projectId,job.source_sequence,e.eventId,e.agentId,e.agentName,e.body)
        run("UPDATE phoenix_server_jobs SET status='completed',updated=? WHERE id=?",clock(),id)
      })
    },
    failAgentJob(id){
      run("UPDATE phoenix_server_jobs SET status='failed',updated=? WHERE id=? AND status IN ('accepted','running')",clock(),id)
    },
    // Invoke only at exclusive server startup, never while a worker is active.
    interruptAgentJobs(){
      return run("UPDATE phoenix_server_jobs SET status='interrupted',updated=? WHERE status IN ('accepted','running')",clock()).changes
    },
    agentJobStatus(session,projectId,id){
      membership(session,projectId)
      return get('SELECT id,status FROM phoenix_server_jobs WHERE id=? AND project_id=?',id,projectId)??{status:'unknown'}
    },
    appendAgentReply(session,projectId,sourceSequence,eventId,agentId,agentName,body){
      return tx(()=>{
        const {user}=requireHumanSource(session,projectId,sourceSequence)
        return writeAgentReply(user,projectId,sourceSequence,eventId,agentId,agentName,body)
      })
    },
    agentContext(session,projectId,sourceSequence){
      const user=membership(session,projectId,['owner','editor'])
      const source=get('SELECT m.sequence,m.body FROM phoenix_server_messages m LEFT JOIN phoenix_server_agent_replies a ON a.sequence=m.sequence WHERE m.sequence=? AND m.project_id=? AND m.author_id=? AND a.sequence IS NULL',sourceSequence,projectId,user.id)
      if(!source) fail()
      // Bound both item counts and aggregate UTF-8 payload; no host paths or secrets.
      let remaining=128000
      const take=rows=>rows.filter(row=>{
        const size=Buffer.byteLength(JSON.stringify(row))
        if(size>remaining)return false
        remaining-=size;return true
      })
      const history=take(all(`SELECT m.sequence,m.body,COALESCE(a.agent_name,u.username) AS author_name,
        CASE WHEN a.sequence IS NULL THEN 'human' ELSE 'agent' END AS author_kind
        FROM phoenix_server_messages m JOIN phoenix_server_users u ON u.id=m.author_id LEFT JOIN phoenix_server_agent_replies a ON a.sequence=m.sequence
        WHERE m.project_id=? AND m.sequence<=? ORDER BY m.sequence DESC LIMIT 30`,projectId,sourceSequence)).reverse()
      const notes=take(all("SELECT id,name,payload FROM phoenix_server_content WHERE project_id=? AND kind='note' ORDER BY created DESC LIMIT 20",projectId))
      return {projectId,requester:{id:user.id,username:user.username},source,history,notes}
    },
    appendMessage(session, projectId, requestId, body) {
      if (!bounded(requestId, 128) || requestId.startsWith('agent:') || !bounded(body, 64_000)) fail('invalid message')
      return tx(() => {
        const user = membership(session, projectId, ['owner','editor'])
        const old = get('SELECT * FROM phoenix_server_messages WHERE project_id=? AND author_id=? AND request_id=?', projectId, user.id, requestId)
        if (old) {
          if (old.body !== body) fail('idempotency conflict')
          return old
        }
        run('INSERT INTO phoenix_server_messages(project_id,author_id,request_id,body,created) VALUES(?,?,?,?,?)', projectId, user.id, requestId, body, clock())
        return get('SELECT * FROM phoenix_server_messages WHERE project_id=? AND author_id=? AND request_id=?', projectId, user.id, requestId)
      })
    },
    readMessages(session, projectId, after = 0, limit = 100) {
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) fail('invalid cursor')
      membership(session, projectId)
      return all(`SELECT m.sequence,m.project_id,COALESCE(a.agent_id,m.author_id) AS author_id,COALESCE(a.agent_name,u.username) AS author_name,m.request_id,m.body,m.created,
        CASE WHEN a.sequence IS NULL THEN 'human' ELSE 'agent' END AS author_kind,a.source_sequence
        FROM phoenix_server_messages m JOIN phoenix_server_users u ON u.id=m.author_id LEFT JOIN phoenix_server_agent_replies a ON a.sequence=m.sequence
        WHERE m.project_id=? AND m.sequence>? ORDER BY m.sequence LIMIT ?`, projectId, after, limit)
    },
  })
}
