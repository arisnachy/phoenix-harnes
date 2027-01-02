/** Versioned AgentMail attachment payload validation, shared by durable outbox and provider. */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import type { VerifiedMailAttachment } from '@phoenix-ai/dsh-tools'
import { mailAddress, mailRecord, mailString } from './assistant-mail-store.ts'

/** Private native-tool composition seam; not a general Cordis/model-facing method. */
export const ownerAttachmentSend = Symbol('phoenix.ownerAttachmentSend')

/** Private exact approved outbound attachment request. The grant itself has no fields. */
export interface OwnerAttachmentPayload {
  readonly inboxId:string
  readonly to:string
  readonly subject:string
  readonly text:string
  readonly key:string
  readonly sessionId:string
  readonly callId:string
  readonly token:symbol
  readonly signal:AbortSignal
  readonly attachments:readonly VerifiedMailAttachment[]
}
const grants = new WeakMap<object,OwnerAttachmentPayload>()

/** Mint one opaque in-process grant inside the native tool after explicit approval and current receipt recheck.
 * @param payload - exact approved snapshot, with real ToolRuntime token and signal supplied by trusted composition.
 * @returns opaque one-time handle, never exposed to model, tool result or durable storage.
 */
export function mintOwnerAttachmentGrant(payload:OwnerAttachmentPayload):object {
  payload.signal.throwIfAborted()
  if (typeof payload.token!=='symbol' || !payload.sessionId || !payload.callId
    || payload.key!==`phoenix-chat-mail-${payload.sessionId}-${payload.callId}`) throw Error('invalid live attachment invocation')
  const attachments=parseAgentMailAttachments(payload.attachments)
  buildAgentMailSendBody(payload.to,payload.subject,payload.text,attachments)
  const grant=Object.freeze({})
  grants.set(grant,Object.freeze({ ...payload,attachments }))
  return grant
}

/** Consume the exact one-time private grant. A shape supplied by a caller cannot create authority.
 * @param grant - opaque original handle.
 * @returns exact snapshot for durable admission, or throws on invalid/replayed/aborted handles.
 */
export function consumeOwnerAttachmentGrant(grant:object):OwnerAttachmentPayload {
  const payload=grants.get(grant)
  grants.delete(grant)
  if (!payload) throw Error('attachment approval grant absent or already consumed')
  payload.signal.throwIfAborted()
  return payload
}

const MAX_PROVIDER_BYTES = 6_000_000
const MAX_RAW_BYTES = 4_500_000
const TOO_LARGE = 'Adjunto demasiado grande: AgentMail admite una solicitud completa de hasta 6 MB. No se envio nada. Usa Gmail conectado solo con autorizacion explicita del remitente, o prepara una exportacion optimizada con aprobacion del usuario; conserva el original.'
const MIME_BY_EXTENSION: Readonly<Record<string,string>> = {
  '.html':'text/html', '.htm':'text/html', '.css':'text/css', '.js':'text/javascript', '.mjs':'text/javascript',
  '.cjs':'text/javascript', '.json':'application/json',
}

/** Validate immutable attachment bytes and identities after reading a private versioned outbox.
 * @param value - unknown persisted or in-memory attachment data.
 * @returns canonical, bounded exact records; never omits invalid attachments.
 */
export function parseAgentMailAttachments(value:unknown):readonly VerifiedMailAttachment[] {
  if (!Array.isArray(value) || value.length<1 || value.length>4) throw Error('invalid AgentMail attachments')
  const results:VerifiedMailAttachment[]=[]
  let total=0
  for (const entry of value) {
    const item=mailRecord(entry)
    if (Object.keys(item).length!==6 || !['id','name','mime','bytes','sha256','data'].every(key=>Object.hasOwn(item,key))) throw Error('invalid attachment record')
    const id=mailString(item.id,512), name=mailString(item.name,100), mime=mailString(item.mime,60), sha256=mailString(item.sha256,64)
    if (typeof item.data==='string'&&item.data.length>MAX_RAW_BYTES) throw Error(TOO_LARGE)
    const data=mailString(item.data,MAX_RAW_BYTES)
    const extension=name.slice(name.lastIndexOf('.')).toLowerCase()
    if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/u.test(name) || !Object.hasOwn(MIME_BY_EXTENSION,extension)
      || MIME_BY_EXTENSION[extension]!==mime || !/^[a-f0-9]{64}$/u.test(sha256) || /\p{Cc}/u.test(id)
      || results.some(prior=>prior.id===id||prior.name.toLowerCase()===name.toLowerCase())) throw Error('invalid attachment identity')
    const bytes=Buffer.byteLength(data,'utf8')
    total+=bytes
    if (total>MAX_RAW_BYTES) throw Error(TOO_LARGE)
    if (item.bytes!==bytes || createHash('sha256').update(data,'utf8').digest('hex')!==sha256) throw Error('attachment bytes/hash mismatch')
    results.push(Object.freeze({ id,name,mime,bytes,sha256,data }))
  }
  return Object.freeze(results)
}

/** Materialize the exact AgentMail v0 send request; no external URL or upload fallback.
 * @param to - authorized exact recipient.
 * @param subject - exact reviewed subject.
 * @param text - exact reviewed body.
 * @param attachments - immutable optional attachment receipt records.
 * @returns provider request, bounded against complete serialized inline size when files are present.
 */
export function buildAgentMailSendBody(to:string, subject:string, text:string, attachments?:readonly VerifiedMailAttachment[]) {
  const base={ to:[mailAddress(to)],subject:mailString(subject,1024),text:mailString(text,64_000),headers:{ 'Auto-Submitted':'auto-generated' } }
  if (attachments===undefined) return base
  const files=parseAgentMailAttachments(attachments)
  const body={ ...base,attachments:files.map(file=>({ filename:file.name,content_type:file.mime,content:Buffer.from(file.data,'utf8').toString('base64') })) }
  if (Buffer.byteLength(JSON.stringify(body),'utf8')>MAX_PROVIDER_BYTES) throw Error(TOO_LARGE)
  return body
}
