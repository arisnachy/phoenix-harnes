/** Isolated HTTPS gateway for the experimental multi-user domain.
 * Does NOT proxy or mount the legacy Host RPC, tools, files or credentials.
 */
import { createServer } from 'node:https'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, openSync, closeSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServerFoundation } from './phoenix-server-foundation.mjs'
import { acquireServerLock } from './phoenix-server-lock.mjs'
import { createServerAdmission } from './phoenix-server-admission.mjs'
import { createServerAgentBridge } from './phoenix-server-agent-bridge.mjs'
import { createServerLocalInference } from './phoenix-server-local-inference.mjs'
import { detectServerCapacity,startServerTelemetry } from './phoenix-server-capacity.mjs'
import { probeNvidiaMemory } from './phoenix-server-gpu.mjs'

const cookieName = '__Host-phoenix-session'
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'strict-transport-security': 'max-age=31536000',
}
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { ...headers, 'content-type': type, ...extra })
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body)
}
function readToken(req) {
  const cookies = (req.headers.cookie ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(cookieName + '='))
  return cookies.length === 1 ? cookies[0].slice(cookieName.length + 1) : undefined
}
function sessionCookie(value, seconds) {
  return cookieName + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + seconds
}
async function readJSON(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new Error('bad request')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 300_000) throw new Error('request too large')
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('bad request')
  return value
}

export function createGateway(domain, { origin, html, javascript, css, agentBridge, agentLabel='Kira', clock = Date.now }) {
  const configured = new URL(origin)
  if (configured.protocol !== 'https:' || configured.origin !== origin || configured.username || configured.password) throw new Error('HTTPS origin required')
  let minute = -1, attempts = 0, running = 0
  const perIP = new Map()
  async function authAttempt(req, fn) {
    const epoch = Math.floor(clock() / 60_000)
    if (epoch !== minute) { minute = epoch; attempts = 0; perIP.clear() }
    const ip = req.socket.remoteAddress ?? 'unknown'
    const count = perIP.get(ip) ?? 0
    if (attempts >= 40 || count >= 8 || running >= 2) return null
    attempts++; perIP.set(ip, count + 1); running++
    try { return await fn() } finally { running-- }
  }
  return async function gateway(req, res) {
    try {
      if (!req.socket.encrypted || req.headers.host !== configured.host ||
          req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== origin)) return send(res, 403, { error: 'forbidden' })
      const url = new URL(req.url, origin)
      if (url.origin !== origin) return send(res, 403, { error: 'forbidden' })
      if (req.method === 'GET') {
        if (url.pathname === '/') return send(res, 200, html, 'text/html; charset=utf-8')
        if (url.pathname === '/app.js') return send(res, 200, javascript, 'text/javascript; charset=utf-8')
        if (url.pathname === '/app.css') return send(res, 200, css, 'text/css; charset=utf-8')
        const session = readToken(req)
        if (url.pathname === '/server/me') return send(res, 200, domain.whoami(session))
        if (url.pathname === '/server/projects') return send(res, 200, domain.listProjects(session))
        if (url.pathname === '/server/accounts') return send(res, 200, domain.listAccounts(session))
        if (url.pathname === '/server/members') return send(res, 200, domain.listMembers(session,url.searchParams.get('project')))
        if (url.pathname === '/server/content') return send(res,200,domain.listContent(session,url.searchParams.get('project')))
        if (url.pathname === '/server/content/item') return send(res,200,domain.readContent(session,url.searchParams.get('project'),url.searchParams.get('id')))
        if (url.pathname === '/server/agents') {domain.whoami(session); return send(res,200,{available:!!agentBridge,label:agentBridge?agentLabel:null})}
        if (url.pathname === '/server/agent/status') {
          domain.whoami(session)
          return send(res,200,domain.agentJobStatus(session,url.searchParams.get('project'),url.searchParams.get('id')))
        }
        if (url.pathname === '/server/devices') return send(res, 200, domain.devices(session))
        if (url.pathname === '/server/messages') return send(res, 200, domain.readMessages(session, url.searchParams.get('project'), Number(url.searchParams.get('after') ?? '0')))
        return send(res, 404, { error: 'not found' })
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) return send(res, 403, { error: 'forbidden' })
      const body = await readJSON(req)
      if (url.pathname === '/server/login' || url.pathname === '/server/enroll') {
        const result = await authAttempt(req, () => url.pathname === '/server/login'
          ? domain.login(body.username, body.password, body.device)
          : domain.enroll(body.enrollment, body.password, body.device))
        if (!result) return send(res, 429, { error: 'try again later' })
        return send(res, 200, { ok: true }, undefined, { 'set-cookie': sessionCookie(result.token, Math.max(0, Math.floor((result.expires - clock()) / 1000))) })
      }
      const session = readToken(req)
      domain.whoami(session)
      let result = { ok: true }
      switch (url.pathname) {
        case '/server/logout':
          domain.logout(session)
          return send(res, 200, result, undefined, { 'set-cookie': sessionCookie('', 0) })
        case '/server/password': {
          const changed=await authAttempt(req,()=>domain.changePassword(session,body.currentPassword,body.newPassword))
          if(!changed) return send(res,429,{error:'try again later'})
          return send(res,200,changed,undefined,{'set-cookie':sessionCookie('',0)})
        }
        case '/server/content': result=domain.addContent(session,body.projectId,body.kind,body.name,body.payload); break
        case '/server/content/delete': domain.deleteContent(session,body.projectId,body.id); break
        case '/server/agent/submit':
        case '/server/agent/cancel':
          if(!agentBridge)return send(res,503,{error:'scoped agent runtime unavailable'})
          result=url.pathname.endsWith('/submit')?agentBridge.submit(session,body.projectId,body.sourceSequence):agentBridge.cancel(session,body.projectId,body.id);break
        case '/server/invite': result = domain.inviteAccount(session, body.username); break
        case '/server/renew-invitation': result = domain.renewInvitation(session,body.userId); break
        case '/server/suspend': domain.suspendAccount(session, body.userId); agentBridge?.revoke({userId:body.userId}); break
        case '/server/revoke-device': domain.revokeDevice(session, body.deviceId); break
        case '/server/projects': result = domain.createProject(session, body.title); break
        case '/server/grant': domain.grantProject(session, body.projectId, body.userId, body.role); if(body.role==='viewer') agentBridge?.revoke({projectId:body.projectId,userId:body.userId}); break
        case '/server/revoke': domain.revokeProject(session, body.projectId, body.userId); agentBridge?.revoke({projectId:body.projectId,userId:body.userId}); break
        case '/server/messages': result = domain.appendMessage(session, body.projectId, body.requestId, body.body); break
        default: return send(res, 404, { error: 'not found' })
      }
      return send(res, 200, result)
    } catch {
      if (!res.headersSent && !res.destroyed) send(res, 403, { error: 'request rejected' })
    }
  }
}

async function main() {
  const dir = process.env.PHOENIX_SERVER_DATA
  if (!dir) throw new Error('Set PHOENIX_SERVER_DATA to a dedicated private directory')
  const root = resolve(dir)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const releaseLock=acquireServerLock(join(root,'server-lock.sqlite'))
  const file = join(root, 'server.sqlite')
  try { closeSync(openSync(file, 'wx', 0o600)) } catch (e) { if (e.code !== 'EEXIST') throw e }
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;')
  const domain = createServerFoundation(db)
  if (process.argv[2] === 'bootstrap') {
    const name = process.argv[3]
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
    try { await domain.bootstrapOwner(name, password); console.log('Owner initialized') } finally { db.close(); releaseLock() }
    return
  }
  domain.interruptAgentJobs()
  const origin = process.env.PHOENIX_SERVER_ORIGIN
  const key = process.env.PHOENIX_SERVER_TLS_KEY
  const cert = process.env.PHOENIX_SERVER_TLS_CERT
  if (!origin || !key || !cert) throw new Error('HTTPS origin, certificate and key required')
  let agentBridge,admission,stopTelemetry
  const localModel=process.env.PHOENIX_SERVER_LOCAL_MODEL
  if(localModel){
    const cost=JSON.parse(process.env.PHOENIX_SERVER_LOCAL_COST||'null')
    const runtime=createServerLocalInference({model:localModel,cost})
    admission=createServerAdmission({capacity:{cpu:0,ramMiB:0,vramMiB:0},maxRunning:1})
    stopTelemetry=await startServerTelemetry(admission,async()=>{
      const gpu=await probeNvidiaMemory({uuid:process.env.PHOENIX_SERVER_GPU_UUID})
      return detectServerCapacity({availableVramMiB:gpu?.freeMiB??0})
    })
    agentBridge=createServerAgentBridge({domain,admission,runtime})
  }
  const handler = createGateway(domain, {
    agentBridge,agentLabel:'Modelo local',
    origin,
    html: readFileSync(new URL('./phoenix-server-ui.html', import.meta.url), 'utf8'),
    javascript: readFileSync(new URL('./phoenix-server-ui.js', import.meta.url), 'utf8'),
    css: readFileSync(new URL('./phoenix-server-ui.css', import.meta.url), 'utf8'),
  })
  const port = Number(new URL(origin).port || 443)
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert), minVersion: 'TLSv1.2' }, handler)
  server.requestTimeout = 30_000
  server.headersTimeout = 10_000
  server.maxHeadersCount = 64
  server.listen(port, process.env.PHOENIX_SERVER_BIND || '127.0.0.1', () => console.log('Experimental PHOENIX server listening at ' + origin))
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
    stopTelemetry?.(); admission?.close()
    // Keep the database available while abort handlers settle. An interrupted
    // journal entry is reconciled on next exclusive startup.
    server.close(() => {
      const deadline=Date.now()+5000
      const finish=()=>{
        if(admission?.snapshot().running && Date.now()<deadline){setTimeout(finish,50);return}
        if(admission?.snapshot().running){process.exit(1);return}
        db.close();releaseLock()
      }
      finish()
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exit(1) })
}
