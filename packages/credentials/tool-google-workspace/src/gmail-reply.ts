/** Validate a threaded reply against the exact reviewed input and provider metadata. */
import { Buffer } from 'node:buffer'

const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u
const ADDRESS=/^[^\s<>,;:@\p{Cc}\p{Cf}]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+$/u
const MESSAGE_ID=/^<[^<>\s@\p{Cc}\p{Cf}]{1,180}@[^<>\s@\p{Cc}\p{Cf}]{1,180}>$/u
const FIELDS=new Set(['account_email','message_id','thread_id','to','subject','body'])
/** Exact account, source message, thread, recipient, subject and complete plain-text reply subject to approval.
 */
export interface GmailReplyInput {
  readonly account_email:string
  readonly message_id:string
  readonly thread_id:string
  readonly to:string
  readonly subject:string
  readonly body:string
}
function record(value:unknown):Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))throw Error('invalid Gmail reply data')
  return value as Record<string,unknown>
}
function id(value:unknown):string{
  if(typeof value!=='string'||!ID.test(value))throw Error('invalid Gmail message or thread ID')
  return value
}
function address(value:unknown,header=false):string{
  if(typeof value!=='string'||value.length>512||/[\p{Cc}\p{Cf}]/u.test(value))throw Error('invalid Gmail reply address')
  const email=(header?(value.match(/^[^<>]*<([^<>]+)>$/u)?.[1]??value):value).trim().toLowerCase()
  if(email.length>320||!ADDRESS.test(email))throw Error('Gmail reply requires one exact recipient')
  return email
}
function subject(value:unknown):string{
  if(typeof value!=='string'||value.length>240||!value.trim()||/[\p{Cc}\p{Cf}]/u.test(value))throw Error('invalid Gmail reply subject')
  return value.trim()
}
/** Validate and normalize a bounded Gmail reply request without sending it.
 * @param raw - Untrusted proposed reply fields.
 * @returns Validated exact reply input.
 */
export function parseGmailReply(raw:unknown):GmailReplyInput{
  const row=record(raw)
  if(Object.keys(row).some(key=>!FIELDS.has(key)))throw Error('unsupported Gmail reply field')
  if(typeof row.body!=='string'||!row.body.trim()||row.body.length>7500||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(row.body))
    throw Error('Gmail reply needs the complete bounded plain-text response')
  return { account_email:address(row.account_email),message_id:id(row.message_id),thread_id:id(row.thread_id),to:address(row.to),
    subject:subject(row.subject),body:row.body }
}
/** Build the complete human review preview for the exact email reply.
 * @param input - Validated reply including the full text.
 * @returns The approval preview with account, source thread, recipient and body.
 */
export function gmailReplyPreview(input:GmailReplyInput):string{
  return ['Revisa y autoriza esta respuesta exacta en el hilo de Gmail.',`Cuenta: ${input.account_email}`,
    `Mensaje original: ${input.message_id}`,`Hilo: ${input.thread_id}`,`Para: ${input.to}`,`Asunto: ${input.subject}`,
    'Texto completo (sin copias ni adjuntos):',input.body].join('\n')
}
/** Construct a metadata-only request scoped to the original account and message.
 * @param input - Validated account and reply target.
 * @returns Gmail API path selecting only verification headers.
 */
export function gmailReplyMetadataPath(input:GmailReplyInput):string{
  const params=new URLSearchParams({ format:'metadata',fields:'id,threadId,payload(headers(name,value))' })
  for(const key of ['From','Reply-To','Subject','Message-ID','References'])params.append('metadataHeaders',key)
  return `users/${encodeURIComponent(input.account_email)}/messages/${encodeURIComponent(input.message_id)}?${params}`
}
function normalizeReplySubject(value:string,fromProvider=false):string{
  // Decode bounded UTF-8 encoded words only from provider metadata, not the
  // exact human-reviewed output subject. Reject malformed encoded data.
  const encodedWords=fromProvider?value.replace(/(\?=)[ \t]+(=\?utf-8\?)/giu,''):value
  const decoded=fromProvider?encodedWords.replace(/=\?utf-8\?([bq])\?([^?]{1,900})\?=/giu,(_all,encoding:string,raw:string)=>{
    let bytes:Buffer
    if(encoding.toLowerCase()==='b'){
      if(!/^[A-Za-z0-9+/]+={0,2}$/u.test(raw)||raw.length%4!==0)throw Error('invalid encoded Gmail subject')
      bytes=Buffer.from(raw,'base64')
    }else{
      if(/=(?![a-f0-9]{2})/iu.test(raw)||/[^\x21-\x7e]/u.test(raw))throw Error('invalid encoded Gmail subject')
      bytes=Buffer.from(raw.replace(/_/gu,' ').replace(/=([a-f0-9]{2})/giu,
        (_match,hex:string)=>String.fromCharCode(Number.parseInt(hex,16))),'latin1')
    }
    return new TextDecoder('utf-8',{ fatal:true }).decode(bytes)
  }):value
  if(fromProvider&&!decoded.trim())return ''
  return subject(decoded).replace(/^(?:re:\s*)+/iu,'').trim()
}
/** Verified original Message-ID and bounded References for an in-thread reply.
 */
export interface VerifiedGmailReply { readonly inReplyTo:string;readonly references:string }
/** Revalidate the requested account's original message, thread, recipient and subject before sending.
 * @param input - Exact approved reply input.
 * @param raw - Untrusted original-message metadata from the provider.
 * @returns Verified threading headers; rejects changed or mismatched metadata.
 */
export function verifyGmailReplyMetadata(input:GmailReplyInput,raw:unknown):VerifiedGmailReply{
  const data=record(raw)
  if(data.id!==input.message_id||data.threadId!==input.thread_id)throw Error('Gmail source message or thread changed; read it again')
  const headers=record(data.payload).headers
  if(!Array.isArray(headers)||headers.length>100)throw Error('invalid Gmail source headers')
  const selected=new Map<string,string>()
  for(const row of headers){
    const header=record(row),name=typeof header.name==='string'?header.name.toLowerCase():''
    if(!['from','reply-to','subject','message-id','references'].includes(name))continue
    if(selected.has(name)||typeof header.value!=='string'||header.value.length>4000)
      throw Error('ambiguous or oversized Gmail source header')
    // Genuine RFC folding is whitespace following CRLF. Never propagate the
    // provider's raw line breaks into the new outbound headers.
    const unfolded=header.value.replace(/\r\n[ \t]+/gu,' ')
    if(/[\r\n\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(unfolded))throw Error('unsafe Gmail source header')
    selected.set(name,unfolded)
  }
  const recipient=address(selected.get('reply-to')??selected.get('from'),true)
  if(recipient!==input.to)throw Error('The reviewed reply recipient differs from the actual message Reply-To/From; request a new review')
  const original=selected.get('subject')??''
  if(normalizeReplySubject(original,true)!==normalizeReplySubject(input.subject))
    throw Error('The reviewed reply subject does not match the source thread')
  const messageId=selected.get('message-id')?.trim()
  if(messageId===undefined||!MESSAGE_ID.test(messageId))throw Error('Source lacks a safe RFC Message-ID; cannot certify a threaded reply')
  const prior=(selected.get('references')??'').trim().split(/\s+/u).filter(Boolean)
  if(prior.length>100||prior.some(value=>!MESSAGE_ID.test(value)))throw Error('invalid source References header')
  // Preserve the approved source thread chain, but generate folding ourselves
  // so an individual outbound header line never exceeds RFC's hard bound.
  const lines:string[]=[]
  let line=''
  for(const token of new Set([...prior,messageId])){
    if(line&&line.length+token.length+1>900){lines.push(line);line=token}
    else line+=(line?' ':'')+token
  }
  if(line)lines.push(line)
  return { inReplyTo:messageId,references:lines.join('\r\n ') }
}
