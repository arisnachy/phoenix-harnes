/** Pure, bounded attachment receipt and MIME contract. No reads from filesystem, URLs or providers. */
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'

const MAX_BYTES = 16 * 1024 * 1024
const MAX_ATTACHMENTS = 4
const MAX_EVENTS = 8192
const MAX_INTENT_EVENTS = 512
const WEBSITE = 'application/vnd.phoenix.website+html'
const CANVAS = 'application/vnd.phoenix.canvas+html'
const SOURCE_MIMES: Readonly<Record<string, string>> = {
  '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.json': 'application/json',
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function fail(): never { throw new Error('Adjunto no verificable en esta conversación. Selecciona el archivo/artefacto exacto; no se enviará como texto.') }
function filename(title: string, extension: string): string {
  const normalized = title.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9._ -]/gu, '_').trim()
  const stem = normalized.replace(/^[. -]+|[. -]+$/gu, '').slice(0, 90) || 'PHOENIX'
  return stem.toLowerCase().endsWith(extension) ? stem : stem + extension
}

/** Exact attachment derived exclusively from a successful native receipt. */
export interface VerifiedMailAttachment {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly bytes: number
  readonly sha256: string
  readonly data: string
}

function sourceType(name: unknown, id: string, callId: string, mime: unknown, title: string): { mime: string; name: string } {
  if (name === 'phoenix_canvas' && id === `phoenix-canvas:${callId}` && (mime === WEBSITE || mime === CANVAS)
    || name === 'phoenix_website_preview' && id === `phoenix-website:${callId}` && mime === WEBSITE) {
    return { mime: 'text/html', name: filename(title, '.html') }
  }
  if (name === 'write' && id.startsWith('file:')) {
    const path = id.slice(5)
    const base = path.replace(/^.*[\\/]/u, '')
    const extension = base.slice(base.lastIndexOf('.')).toLowerCase()
    const sourceMime = Object.hasOwn(SOURCE_MIMES, extension) ? SOURCE_MIMES[extension] : undefined
    if (base !== title || sourceMime === undefined || sourceMime !== mime) fail()
    return { mime: sourceMime, name: filename(base, extension) }
  }
  return fail()
}

/** Resolve exact in-conversation native artifact identities; no latest-file guessing.
 * @param ids - explicit unique artifact IDs, not paths or content supplied by the model.
 * @param events - trusted originating Session snapshot. No other session is searched.
 * @param visibleSeqs - current model-visible surface node sequences; hidden/replaced results are not admitted.
 * @returns bounded immutable attachment descriptors containing exact UTF-8 receipt bytes.
 */
export function resolveMailAttachments(ids: unknown, events: readonly unknown[] | undefined,
  visibleSeqs: readonly number[] | undefined): readonly VerifiedMailAttachment[] {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_ATTACHMENTS
    || ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > 512 || /\p{Cc}/u.test(id))
    || new Set(ids).size !== ids.length || events === undefined || events.length > MAX_EVENTS
    || visibleSeqs === undefined || visibleSeqs.length > MAX_EVENTS) fail()
  const result: VerifiedMailAttachment[] = []
  let total = 0
  for (const id of ids as string[]) {
    let matched: VerifiedMailAttachment | undefined
    for (const raw of events) {
      const event = record(raw), data = record(event?.data), artifact = record(record(data?.meta)?.artifact)
      if (event?.type !== 'tool/result' || artifact?.id !== id) continue
      if (matched !== undefined || data?.error !== undefined || event.surfaceOp !== 'append') fail()
      const message = record(data?.message), source = record(message?.source)
      const block = Array.isArray(message?.content) ? record(message.content[0]) : undefined
      const callId = source?.callId
      const references = event.sourceEventSeqs
      if (source?.kind !== 'tool' || block?.type !== 'tool-result' || block.isError !== false || typeof callId !== 'string'
        || block.toolCallId !== callId || !Array.isArray(message?.content) || message.content.length !== 1
        || !Array.isArray(references) || references.length !== 1 || typeof references[0] !== 'number'
        || !Number.isSafeInteger(references[0]) || references[0] < 0 || typeof event.seq !== 'number'
        || references[0] >= event.seq || !visibleSeqs.includes(event.seq)) fail()
      const calls = events.filter(item => record(item)?.seq === references[0])
      if (calls.length !== 1) fail()
      const call = record(calls[0]), callData = record(call?.data)
      if (call?.type !== 'tool/call' || call.seq !== references[0] || callData?.callId !== callId
        || typeof artifact.title !== 'string' || artifact.title.length > 256
        || typeof artifact.data !== 'string' || artifact.data.length === 0 || artifact.data.length > MAX_BYTES) fail()
      const identity = sourceType(callData.name, id, callId, artifact.mime, artifact.title)
      const bytes = Buffer.byteLength(artifact.data, 'utf8')
      total += bytes
      if (total > MAX_BYTES) fail()
      matched = Object.freeze({ id, ...identity, bytes, data: artifact.data, sha256: createHash('sha256').update(artifact.data, 'utf8').digest('hex') })
    }
    if (!matched) fail()
    const candidateName = matched.name.toLowerCase()
    if (result.some(file => file.name.toLowerCase() === candidateName)) fail()
    result.push(matched)
  }
  return Object.freeze(result)
}

type AttachmentIntent = 'required' | 'cancelled' | 'followup' | 'other'
function humanText(raw: unknown): string | undefined {
  const event = record(raw), data = record(event?.data)
  if (event?.type !== 'user/message' || record(data?.source)?.kind !== 'user' || !Array.isArray(data?.content)) return undefined
  return data.content.map(part => record(part)).filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => String(part?.text)).join(' ').slice(0, 16000).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim()
}
function intent(text: string): AttachmentIntent {
  const negated = /\b(?:sin\s+adjuntos?|no\s+(?:lo\s+)?adjunt(?:es|ar)|no\s+como\s+archivo|cancela(?:lo)?|cancel)\b/iu.test(text)
    || /\b(?:no\s+(?:lo\s+)?(?:envies|mandes)|solo\s+(?:texto|un\s+mensaje)|do\s+not\s+send)\b/iu.test(text)
    || /\b(?:without\s+attachments?|no\s+attachments?|do\s+not\s+attach)\b/iu.test(text)
  if (negated) return 'cancelled'
  const attachVerb = /\b(?:adjunta(?:me|lo|la|r|ra|ras|rl[oa]s?)?|anexa(?:me|lo|la|r)?|attach(?:ing)?)\b/iu.test(text)
  const sendVerb = /\b(?:envia(?:me|lo|la|r|rl[oa]s?)?|manda(?:me|lo|la|r|rl[oa]s?)?|remite|send|email)\b/iu.test(text)
  const fileObject = /\b(?:archivos?|adjuntos?|html|paginas?|documentos?|fichero|pdf|zip|files?|website|attachment)\b/iu.test(text)
  if (attachVerb || sendVerb && fileObject || /\b(?:como\s+archivo|as\s+a\s+file)\b/iu.test(text)) return 'required'
  if (/^(?:si[, ]*|ok[, ]*|dale[, ]*)?(?:envial[oa]|mandal[oa]|enviar|send it|adelante|dale|ok|si)[.! ]*$/iu.test(text)) return 'followup'
  const recipientText = text.replace(/^(?:(?:si|ok|dale)[, ]*)?(?:(?:envial[oa]|mandal[oa])\s+)?/iu,'')
  const recipientClarification = /^(?:a|al|en|por)\s+(?:ese|este|el mismo)\s+correo[.! ]*$/iu.test(recipientText)
    || /^(?:a|al correo|en|to)\s+[^\s<>@,;]+@[^\s<>@,;]+[.! ]*$/iu.test(recipientText)
  if (recipientClarification) return 'followup'
  return 'other'
}
function sentAttachment(events: readonly unknown[], index: number): boolean {
  const event = record(events[index]), data = record(event?.data)
  if (event?.type !== 'tool/result' || event.surfaceOp !== 'append' || data?.error !== undefined) return false
  const message = record(data?.message), source = record(message?.source)
  const block = Array.isArray(message?.content) ? record(message.content[0]) : undefined
  const refs = event.sourceEventSeqs
  if (source?.kind !== 'tool' || typeof source.callId !== 'string' || block?.type !== 'tool-result' || block.isError !== false
    || block.toolCallId !== source.callId || !Array.isArray(refs) || refs.length !== 1) return false
  const start = Math.max(0, index-MAX_INTENT_EVENTS)
  for (let i=index-1;i>=start;i--) {
    const call=record(events[i]), args=record(call?.data)
    if (call?.seq !== refs[0] || call?.type !== 'tool/call' || args===undefined || args.callId !== source.callId) continue
    if (args.name!=='gmail_send' && args.name!=='phoenix_mail_send')return false
    // A text-only success never resolves the outstanding file request. The
    // exact registered call must have carried attachment IDs, and its result
    // is successful. Parse bounded call JSON only; never return body content.
    if (typeof args.arguments!=='string' || args.arguments.length>32768)return false
    try {
      const input=record(JSON.parse(args.arguments) as unknown)
      return Array.isArray(input?.attachment_artifact_ids)&&input.attachment_artifact_ids.length>0
    }catch{return false}
  }
  return false
}
/** Detect an unresolved explicit attachment request as a safety routing guard, never approval.
 * @param events - trusted originating session log; ignores all nonhuman sources.
 * @returns whether body-only email would contradict the current request.
 */
export function attachmentRequested(events: readonly unknown[] | undefined): boolean {
  if (!events) return false
  const floor = Math.max(0, events.length - MAX_INTENT_EVENTS)
  let awaitingPrevious = false
  for (let i = events.length - 1; i >= floor; i--) {
    const event = record(events[i])
    if (!awaitingPrevious && (event?.type === 'turn/start' || event?.type === 'turn/end')) return false
    if (awaitingPrevious && sentAttachment(events,i)) return false
    const text = humanText(event)
    if (text === undefined) continue
    const kind = intent(text)
    if (kind === 'required') return true
    if (kind !== 'followup') return false
    awaitingPrevious = true
  }
  return false
}

function base64Lines(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64').match(/.{1,76}/gu)?.join('\r\n') ?? ''
}
/** Encode a complete MIME multipart message from previously validated attachment receipts.
 * @param headers - existing validated recipient/subject headers, without MIME headers.
 * @param body - exact approved body, separately encoded from files.
 * @param html - whether the approved body uses HTML, not whether the attachment does.
 * @param attachments - validated immutable receipt descriptors.
 * @param boundary - optional deterministic fixture boundary; production uses randomUUID.
 * @returns full MIME message, with files emitted only as attachment parts.
 */
export function buildAttachmentMime(headers: readonly string[], body: string, html: boolean, attachments: readonly VerifiedMailAttachment[],
  boundary = `phoenix-${randomUUID()}`): string {
  if (!/^[A-Za-z0-9-]{1,70}$/u.test(boundary) || attachments.length === 0) fail()
  const parts = [
    ...headers, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, `Content-Type: ${html ? 'text/html' : 'text/plain'}; charset=UTF-8`,
    'Content-Transfer-Encoding: base64', '', base64Lines(body),
  ]
  for (const file of attachments) parts.push(`--${boundary}`, `Content-Type: ${file.mime}; name="${file.name}"`,
    'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${file.name}"`, '', base64Lines(file.data))
  parts.push(`--${boundary}--`, '')
  return parts.join('\r\n')
}
