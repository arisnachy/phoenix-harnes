/** Durable outbound replies and new messages with the provider's 24-hour idempotency lifetime. */
import { AgentMailHttpError } from './assistant-mail-agentmail.ts'
import { MailMessageId, MailThreadId } from './assistant-mail-types.ts'
import type { MailDelivery, MailReply, MailOutgoingMessage, MailOutgoingOwnership } from './assistant-mail-types.ts'
import { MailFile, mailAddress, mailRecord, mailString } from './assistant-mail-store.ts'
import { buildAgentMailSendBody, parseAgentMailAttachments } from './assistant-mail-attachment.ts'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

interface Outgoing {
  readonly reply: MailReply | MailOutgoingMessage
  readonly state: 'pending' | 'sent' | 'ambiguous'
  readonly firstAttempt?: number
  readonly delivery?: MailDelivery
  /** Sanitized provider error, retained so chat can explain a failed send. */
  readonly lastError?: string | undefined
}
const MAX_ATTACHMENT_OUTBOX_BYTES = 32 * 1024 * 1024
const MAX_ATTACHMENT_OUTBOX_ROWS = 128
const MAX_ATTACHMENT_OUTBOX_FILE_BYTES = 48 * 1024 * 1024
function outgoing(value: unknown, mode: 'text' | 'attachments'): Outgoing[] {
  if (!Array.isArray(value) || mode === 'attachments' && value.length > MAX_ATTACHMENT_OUTBOX_ROWS) throw new Error('invalid mail outbox')
  let attachmentBytes = 0
  return value.map((raw) => {
    const row = mailRecord(raw)
    const input = mailRecord(row.reply)
    if (mode === 'attachments' && input.subject === undefined || mode === 'text' && input.attachments !== undefined)
      throw Error('mail outbox attachment mode mismatch')
    const attachments = mode === 'attachments' ? parseAgentMailAttachments(input.attachments) : undefined
    if (attachments !== undefined) {
      buildAgentMailSendBody(mailString(input.to),mailString(input.subject,1024),mailString(input.text,64_000),attachments)
      attachmentBytes += Buffer.byteLength(JSON.stringify(attachments),'utf8')
      if (attachmentBytes > MAX_ATTACHMENT_OUTBOX_BYTES) throw Error('attachment outbox retention budget exceeded; review retained deliveries')
    }
    if (!['pending', 'sent', 'ambiguous'].includes(String(row.state)) || (row.firstAttempt !== undefined && (typeof row.firstAttempt !== 'number' || !Number.isFinite(row.firstAttempt)))) throw new Error('invalid mail outbox state')
    if (input.subject !== undefined && !Number.isFinite(Date.parse(mailString(input.scheduledFor)))) throw new Error('invalid outgoing mail occurrence')
    const delivery = row.delivery === undefined ? undefined : mailRecord(row.delivery)
    if (row.state === 'sent' && delivery === undefined) throw new Error('sent mail has no provider confirmation')
    return { state: row.state as Outgoing['state'], reply: { inboxId: mailAddress(mailString(input.inboxId)), ...(input.subject === undefined ? { messageId: MailMessageId(mailString(input.messageId)) } : { subject: mailString(input.subject, 1024), taskId: mailString(input.taskId), scheduledFor: mailString(input.scheduledFor) }), to: mailAddress(mailString(input.to)), text: mailString(input.text, 64_000), idempotencyKey: mailString(input.idempotencyKey),
      ...(attachments === undefined ? {} : { attachments }) },
    ...(row.firstAttempt === undefined ? {} : { firstAttempt: row.firstAttempt }),
    ...(row.lastError === undefined ? {} : { lastError: mailString(row.lastError, 512) }),
    ...(delivery === undefined ? {} : { delivery: { messageId: MailMessageId(mailString(delivery.messageId)),
      threadId: MailThreadId(mailString(delivery.threadId)) } }),
    }
  })
}
const ATTACHMENT_RESERVATION = 'PHOENIX_ATTACHMENT_RESERVATION_V1_DO_NOT_SEND'
function attachmentReservation(message:MailOutgoingMessage):MailOutgoingMessage {
  const files=parseAgentMailAttachments(message.attachments)
  buildAgentMailSendBody(message.to,message.subject,message.text,files)
  const digest=createHash('sha256').update(JSON.stringify({ inboxId:message.inboxId,to:message.to,subject:message.subject,text:message.text,
    key:message.idempotencyKey,taskId:message.taskId,attachments:files.map(({ id,name,mime,bytes,sha256 })=>({ id,name,mime,bytes,sha256 })) })).digest('hex')
  return { inboxId:message.inboxId,to:message.to,idempotencyKey:message.idempotencyKey,scheduledFor:message.scheduledFor,
    taskId:ATTACHMENT_RESERVATION,subject:ATTACHMENT_RESERVATION,text:ATTACHMENT_RESERVATION+':'+digest }
}
function matchingReservation(rows:readonly Outgoing[], message:MailOutgoingMessage):MailOutgoingMessage|undefined {
  const found=rows.filter(row=>row.reply.idempotencyKey===message.idempotencyKey)
  if (found.length===0)return undefined
  const row=found[0]
  if (found.length!==1 || row===undefined || row.state!=='ambiguous' || row.delivery!==undefined || row.firstAttempt!==undefined
    || row.lastError!==undefined || !('subject' in row.reply)) throw Error('mail reservation conflicts with existing delivery; do not resend')
  const expected=attachmentReservation({ ...message,scheduledFor:row.reply.scheduledFor })
  const canonical=outgoing([{ state:'ambiguous',reply:expected }],'text')[0]?.reply
  if (JSON.stringify(row.reply)!==JSON.stringify(canonical)) throw Error('mail reservation conflicts with different approved content; do not resend')
  return row.reply
}

/** One serialized sender; ambiguous expired sends require owner review. */
export class MailOutbox {
  private readonly file: MailFile<Outgoing[]>
  private stopped = false
  private isStopped(): boolean { return this.stopped }
  private flushing: Promise<void> | undefined
  constructor(path: string,
    private readonly send: (reply: MailReply) => Promise<MailDelivery>,
    private readonly clock: () => number = Date.now,
    private readonly sendMessage?: (message: MailOutgoingMessage) => Promise<MailDelivery>,
    private readonly authorizeMessage?: (ownership: MailOutgoingOwnership) => Promise<boolean>,
    private readonly mode: 'text' | 'attachments' = 'text') { this.file = new MailFile(path,
    () => [],
    value => outgoing(value,mode), mode==='attachments'?MAX_ATTACHMENT_OUTBOX_FILE_BYTES:undefined) }
  /** Read provider-confirmed and pending outgoing messages.
   * @returns Outgoing records.
   */
  list(): Promise<Outgoing[]> { return this.file.read() }
  /** Reserve the key in the legacy text file before committing versioned attachments.
   * Old runtimes parse this ordinary ambiguous row but cannot send it or replace its payload.
   * @param message Exact approved attachment message.
   * @returns original reserved occurrence time after fsync/atomic rename and physical reread.
   */
  async reserveAttachment(message:MailOutgoingMessage):Promise<string> {
    if (this.mode!=='text')throw Error('attachment reservation requires legacy text outbox')
    await this.file.change((rows)=>{
      if (matchingReservation(rows,message)!==undefined)return rows
      return [...rows,{ state:'ambiguous',reply:attachmentReservation(message) }]
    },true)
    return this.assertAttachmentReservation(message)
  }
  /** Revalidate the physical legacy non-send reservation on every versioned provider attempt.
   * @param message Exact durable attachment message.
   * @returns reserved occurrence time or throws when missing or inconsistent.
   */
  async assertAttachmentReservation(message:MailOutgoingMessage):Promise<string> {
    if (this.mode!=='text')throw Error('attachment reservation requires legacy text outbox')
    const reservation=matchingReservation(await this.file.read(),message)
    if (reservation===undefined)throw Error('legacy attachment reservation missing; do not send')
    return reservation.scheduledFor
  }
  /** Commit immutable output before trying any external send.
   * @param reply Reply authorized by one verified mail job.
   */
  async enqueue(reply: MailReply): Promise<void> { await this.persist(reply) }
  /** Persist a new message without inventing an incoming reply identity.
   * @param message Authorized immutable outgoing message.
   */
  async enqueueMessage(message: MailOutgoingMessage): Promise<void> { await this.persist(message) }
  private async persist(input: MailReply | MailOutgoingMessage): Promise<void> {
    const [canonical] = outgoing([{ reply: input, state: 'pending' }],this.mode)
    if (canonical === undefined) throw new Error('mail outgoing payload is missing')
    const reply = canonical.reply
    await this.file.change((rows) => {
      const previous = rows.find(row => row.reply.idempotencyKey === reply.idempotencyKey)
      if (previous !== undefined) {
        if (JSON.stringify(previous.reply) !== JSON.stringify(reply)) throw new Error('mail outgoing identity reused with different content')
        return rows
      }
      return [...rows, { reply, state: 'pending' }]
    })
  }
  /** Retry only while the provider's deduplication guarantee remains valid. */
  flush(): Promise<void> {
    if (this.isStopped()) return Promise.resolve()
    if (this.flushing !== undefined) return this.flushing
    this.flushing = this.deliver().finally(() => { this.flushing = undefined })
    return this.flushing
  }
  /** Stop further provider attempts and await the currently owned flush. */
  async stop(): Promise<void> { this.stopped = true; await this.flushing }
  private async deliver(): Promise<void> {
    for (const row of await this.file.read()) {
      if (this.isStopped()) return
      if (row.state !== 'pending') continue
      const sendMessage = this.sendMessage
      if ('subject' in row.reply && sendMessage === undefined) throw new Error('outbox new-message sender is unavailable')
      const key = row.reply.idempotencyKey
      const now = this.clock()
      if (row.firstAttempt !== undefined && (now < row.firstAttempt || now - row.firstAttempt >= 86_400_000)) {
        await this.file.change(rows => rows.map(item => item.reply.idempotencyKey === key ? { ...item, state: 'ambiguous' } : item))
        continue
      }
      if ('subject' in row.reply && this.authorizeMessage !== undefined && !await this.authorizeMessage(row.reply)) continue
      if (this.isStopped()) return
      await this.file.change(rows => rows.map(item => item.reply.idempotencyKey === key ? { ...item,
        firstAttempt: item.firstAttempt ?? now } : item))
      let delivery: MailDelivery
      try {
        if ('subject' in row.reply) {
          if (sendMessage === undefined) throw new Error('outbox new-message sender is unavailable')
          delivery = await sendMessage(row.reply)
        } else delivery = await this.send(row.reply)
      } catch (error) {
        // Persist a sanitized validation/permission diagnosis without losing the
        // immutable payload or the provider's 24-hour deduplication identity.
        const lastError = error instanceof AgentMailHttpError ? error.message.slice(0, 512) : undefined
        if (lastError !== undefined) {
          await this.file.change(rows => rows.map(item => item.reply.idempotencyKey === key
            ? { ...item, lastError } : item))
        }
        continue
      }
      await this.file.change(rows => rows.map(item => item.reply.idempotencyKey === key
        ? { ...item, state: 'sent', delivery, lastError: undefined } : item))
    }
  }
}
