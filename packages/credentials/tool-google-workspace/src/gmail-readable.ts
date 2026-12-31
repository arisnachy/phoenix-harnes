/** Bounded, inert email projection shared by the Google REST and Gog responses. */
import { Buffer } from 'node:buffer'
import type { JsonValue } from '@phoenix-ai/dsh-tools'

const BODY_LIMIT = 12_000
const DECODE_LIMIT = 64_000
const MAX_PARTS = 256

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function text(value: unknown, max = 1000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function header(part: Record<string, unknown> | undefined, key: string): string {
  const rows = Array.isArray(part?.headers) ? part.headers.slice(0, 150) : []
  for (const row of rows) {
    const item = record(row)
    if (typeof item?.name === 'string' && item.name.toLowerCase() === key) return text(item.value, 1000)
  }
  return ''
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü',
}

function entities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z]{2,12});/gu, (full: string, name: string) => {
    if (!name.startsWith('#')) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] ?? full : full
    const number = name.startsWith('#x') ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
    if (!Number.isInteger(number) || number <= 0 || number > 0x10ffff || (number >= 0xd800 && number <= 0xdfff)) return full
    return String.fromCodePoint(number)
  })
}

/** Convert to inert text only, never render, run or fetch HTML. Attribute values
 * are discarded; this is deliberately not a browser or HTML sanitizer API. */
function htmlText(value: string): string {
  return entities(value
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, '')
    .replace(/<(head|script|style|template|noscript|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, '')
    .replace(/<\/?(?:p|div|br|li|tr|h[1-6]|blockquote|section)\b[^>]*>/giu, '\n')
    .replace(/<[^>]*>/gu, ''))
    .replace(/[\t\r ]+/gu, ' ')
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n')
}

interface Decoded {
  readonly value: string
  readonly source: 'plain' | 'html_text'
  readonly incomplete: boolean
}

function decode(part: Record<string, unknown>, html: boolean): Decoded | undefined {
  const body = record(part.body)
  if (typeof body?.data !== 'string' || !body.data) return undefined
  const input = body.data
  // Gmail carries RFC message part bytes as base64url (padding optional).
  if (!/^[A-Za-z0-9_-]+={0,2}$/u.test(input) || input.replace(/=+$/u, '').length % 4 === 1) return undefined
  const truncated = input.length > DECODE_LIMIT
  const encoded = truncated ? input.slice(0, DECODE_LIMIT - DECODE_LIMIT % 4) : input
  const contentType = header(part, 'content-type')
  const charset = /(?:^|;)\s*charset\s*=\s*["']?([\w.-]{1,32})/iu.exec(contentType)?.[1] ?? 'utf-8'
  try {
    const decoder = new TextDecoder(charset, { fatal: !truncated })
    const raw = decoder.decode(Buffer.from(encoded, 'base64url'))
    const value = (html ? htmlText(raw) : raw.replace(/\r\n?/gu, '\n'))
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').trim()
    return { value, source: html ? 'html_text' : 'plain', incomplete: truncated }
  } catch {
    return undefined
  }
}

interface WalkBudget { count: number; limited: boolean }
interface Attachment { filename: string; mimeType: string; size?: number }

function mime(part: Record<string, unknown>): string { return text(part.mimeType, 120).toLowerCase() }
function isAttachment(part: Record<string, unknown>): boolean {
  return !!text(part.filename).trim() || /^attachment(?:\s*;|\s*$)/iu.test(header(part, 'content-disposition'))
    || mime(part) === 'message/rfc822'
}

function walk(part: Record<string, unknown>, budget: WalkBudget, depth = 0): Decoded | undefined {
  if (depth > 16 || ++budget.count > MAX_PARTS) { budget.limited = true; return undefined }
  if (isAttachment(part)) return undefined
  const type = mime(part)
  if (type === 'text/plain' || type === 'text/html') {
    const decoded = decode(part, type === 'text/html')
    if (decoded !== undefined) return decoded
    const body = record(part.body)
    return { value: '', source: type === 'text/html' ? 'html_text' : 'plain',
      incomplete: typeof body?.attachmentId === 'string' || typeof body?.data === 'string' && body.data.length > 0
        || typeof body?.size === 'number' && body.size > 0 }
  }
  if (!type.startsWith('multipart/')) return undefined
  const children = Array.isArray(part.parts) ? part.parts : []
  const results: Decoded[] = []
  for (const child of children) {
    if (budget.count >= MAX_PARTS) { budget.limited = true; break }
    const row = record(child)
    const decoded = row === undefined ? undefined : walk(row, budget, depth + 1)
    if (decoded !== undefined) results.push(decoded)
  }
  if (type === 'multipart/alternative') {
    return results.find(result => result.source === 'plain' && result.value) ?? results.find(result => result.value) ?? results[0]
  }
  if (results.length === 0) return undefined
  const joined = results.map(result => result.value).filter(Boolean).join('\n\n')
  return { value: joined.slice(0, BODY_LIMIT), source: results.some(result => result.source === 'html_text') ? 'html_text' : 'plain',
    incomplete: joined.length > BODY_LIMIT || results.some(result => result.incomplete) }
}

function attachmentMetadata(payload: Record<string, unknown> | undefined): { items: Attachment[]; limited: boolean } {
  const items: Attachment[] = []
  const pending = payload === undefined ? [] : [payload]
  let visits = 0
  let limited = false
  while (pending.length && visits++ < MAX_PARTS) {
    const part = pending.pop()
    if (part === undefined) continue
    const filename = text(part.filename, 240)
    if (filename || isAttachment(part)) {
      const size = record(part.body)?.size
      if (items.length >= 24) return { items, limited: true }
      items.push({ filename, mimeType: mime(part), ...(typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 ? { size } : {}) })
      continue
    }
    if (Array.isArray(part.parts)) {
      if (part.parts.length > MAX_PARTS) limited = true
      for (const child of part.parts.slice(0, MAX_PARTS).reverse()) {
        const row = record(child)
        if (row !== undefined) pending.push(row)
      }
    }
  }
  return { items, limited: limited || pending.length > 0 }
}

/** Project exactly the requested message. Attachments, raw headers and HTML
 * bytes are not returned to the model; content is explicitly untrusted.
 * @param value - Untrusted provider response for the requested message.
 * @param expectedId - Exact message ID authorized for this read.
 * @returns Bounded readable text projection and a truncation flag.
 */
export function readableGmailMessage(value: JsonValue, expectedId: string): { data: JsonValue; truncated: boolean } {
  const envelope = record(value)
  const message = record(envelope?.message) ?? envelope
  if (message?.id !== expectedId) throw new Error('Invalid Gmail message response: expected requested message identity.')
  const payload = record(message.payload)
  const budget: WalkBudget = { count: 0, limited: false }
  const decoded = payload === undefined ? undefined : walk(payload, budget)
  const provider = envelope === message ? '' : text(envelope?.body, BODY_LIMIT + 1).trim()
  const snippet = text(message.snippet, BODY_LIMIT + 1)
  const fallback = decoded?.value ? '' : provider || snippet
  const body = decoded?.value || fallback
  const bodySource = decoded?.value ? decoded.source : provider ? 'provider_text' : snippet ? 'snippet' : 'unavailable'
  const bodyTruncated = body.length > BODY_LIMIT || decoded?.incomplete === true || budget.limited
    || bodySource === 'provider_text' || bodySource === 'snippet' || bodySource === 'unavailable'
  const attachment = attachmentMetadata(payload)
  const headers = record(envelope?.headers)
  const field = (key: string): string => header(payload, key) || text(headers?.[key])
  return {
    data: {
      id: expectedId, threadId: text(message.threadId, 200),
      from: field('from'), to: field('to'), subject: field('subject'), date: field('date'),
      ...(field('reply-to') === '' ? {} : { replyTo: field('reply-to') }),
      internalDate: text(message.internalDate, 40), body: body.slice(0, BODY_LIMIT), bodySource, bodyTruncated,
      attachments: attachment.items.map(item => ({ ...item })), attachmentsTruncated: attachment.limited, untrusted: true,
    },
    truncated: bodyTruncated || attachment.limited,
  }
}
