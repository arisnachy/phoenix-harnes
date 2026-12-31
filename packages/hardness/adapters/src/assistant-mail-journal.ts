/** Authorized, deduplicated durable mail jobs. */
import { createHash, randomUUID } from 'node:crypto'
import { SessionId } from '@phoenix-ai/dsh-session'
import { MailMessageId, MailThreadId, MailJobId } from './assistant-mail-types.ts'
import type { MailAccount, MailAuthorization, MailJob, MailMessage, MailReply } from './assistant-mail-types.ts'
import { MailFile, mailAddress, mailRecord, mailString } from './assistant-mail-store.ts'

function parseMessage(value: unknown): MailMessage {
  const row = mailRecord(value)
  if (typeof row.authenticated !== 'boolean' || typeof row.automatic !== 'boolean') throw new Error('invalid mail authentication metadata')
  return { inboxId: mailAddress(mailString(row.inboxId)),
    messageId: MailMessageId(mailString(row.messageId)),
    threadId: MailThreadId(mailString(row.threadId)),
    from: mailAddress(mailString(row.from)),
    subject: mailString(row.subject),
    text: mailString(row.text,
      64_000),
    authenticated: row.authenticated,
    automatic: row.automatic }
}
/** Provider-authenticated identity is separate from the owner's grant.
 * @param message - Authenticated incoming message metadata.
 * @param account - Current enrolled mail identity and authorized contacts.
 * @returns Owner-bound authorization or undefined for unrecognized or automatic senders.
 */
export function classifyMailSender(message: MailMessage, account: MailAccount): MailAuthorization | undefined {
  if (account.state !== 'ready' || !account.ownerEmail || account.inboxId !== message.inboxId
    || !message.authenticated || message.automatic || message.from === message.inboxId) return undefined
  if (message.from === account.ownerEmail) return { ownerEmail: account.ownerEmail, role: 'owner' }
  return account.contacts.includes(message.from) ? { ownerEmail: account.ownerEmail, role: 'contact' } : undefined
}

/** Never transfer a queued or resumed mission to a different owner, inbox or role.
 * @param job - Queued or resumed mail job and original authorization.
 * @param account - Current enrolled mail identity.
 * @returns Current authorization only if it still matches the original owner and role.
 */
export function mailJobAuthorization(job: MailJob, account: MailAccount): MailAuthorization | undefined {
  const current = classifyMailSender(job.message, account)
  if (current === undefined) return undefined
  if (job.authorization === undefined) {
    // Old records did not bind a contact to the enrolling owner. Only an
    // authenticated current-owner request may continue; a legacy contact needs review.
    return current.role === 'owner' ? current : undefined
  }
  return current.ownerEmail === job.authorization.ownerEmail && current.role === job.authorization.role ? current : undefined
}

/** A delayed automatic reply remains tied to the verified job and original owner.
 * @param reply - Pending reply receipt to validate.
 * @param job - Original mail job, if still present.
 * @param account - Current enrolled mail identity.
 * @returns Whether the reply is still tied to the authorized original job.
 */
export function ownsAutomaticMailReply(reply: MailReply, job: MailJob | undefined, account: MailAccount): boolean {
  return job !== undefined && job.state === 'reply-pending' && mailJobAuthorization(job, account) !== undefined
    && reply.idempotencyKey === `phoenix-mail-${job.id}` && reply.inboxId === job.message.inboxId
    && reply.messageId === job.message.messageId && reply.to === job.message.from && reply.text === job.summary
}

function parseAuthorization(value: unknown): MailAuthorization {
  const row = mailRecord(value)
  if (row.role !== 'owner' && row.role !== 'contact') throw Error('invalid mail sender role')
  return { ownerEmail: mailAddress(mailString(row.ownerEmail)), role: row.role }
}
function parseJobs(value: unknown): MailJob[] {
  if (!Array.isArray(value)) throw new Error('invalid mail job ledger')
  return value.map((value) => {
    const row = mailRecord(value)
    if (!['received', 'pending', 'running', 'verifying', 'reply-pending', 'replied', 'blocked'].includes(String(row.state))) throw new Error('invalid mail job state')
    return { id: MailJobId(mailString(row.id)), updatedAt: mailString(row.updatedAt), message: parseMessage(row.message), state: row.state as MailJob['state'],
      ...(row.authorization === undefined ? {} : { authorization: parseAuthorization(row.authorization) }),
      ...(row.sessionId === undefined ? {} : { sessionId: SessionId(mailString(row.sessionId)) }),
      ...(row.outcome === undefined ? {} : { outcome: row.outcome === 'completed' ? 'completed' as const : row.outcome === 'blocked' ? 'blocked' as const : (() => { throw new Error('invalid mail outcome') })() }),
      ...(row.summary === undefined ? {} : { summary: mailString(row.summary, 16_000) }),
      ...(row.evidence === undefined ? {} : { evidence: mailString(row.evidence, 16_000) }),
      ...(row.error === undefined ? {} : { error: mailString(row.error, 2048) }),
    }
  })
}
/** Serializes receipt and state changes before execution or reply. */
export class MailJournal {
  private readonly file: MailFile<MailJob[]>
  constructor(path: string) { this.file = new MailFile(path, () => [], parseJobs) }
  /** Read durable job snapshots.
   * @returns Jobs in receipt order.
   */
  list(): Promise<MailJob[]> { return this.file.read() }
  /** Admit only authenticated mail from owner-authorized senders.
   * @param message Provider-validated candidate.
   * @param account Verified owner and explicit contacts.
   * @returns Existing/new job, or undefined for denied mail.
   */
  async accept(message: MailMessage, account: MailAccount): Promise<MailJob | undefined> {
    const authorization = classifyMailSender(message, account)
    if (authorization === undefined) return undefined
    const id = MailJobId(createHash('sha256').update(JSON.stringify([message.inboxId, message.messageId])).digest('hex'))
    const jobs = await this.file.change(rows => rows.some(job => job.id === id) ? rows : [...rows, { id, updatedAt: new Date().toISOString(), message, authorization, state: 'pending', sessionId: SessionId(randomUUID()) }])
    return jobs.find(job => job.id === id)
  }
  /** Persist a job checkpoint; caller must own execution of that job.
   * @param id Durable job identity.
   * @param state New work state.
   * @param patch Verified output or failure context.
   * @returns Updated job.
   */
  async transition(id: MailJobId, state: MailJob['state'], patch: Pick<Partial<MailJob>, 'summary' | 'evidence' | 'error' | 'outcome'> = {}): Promise<MailJob> {
    const jobs = await this.file.change((rows) => {
      if (!rows.some(job => job.id === id)) throw new Error('unknown mail job')
      return rows.map(job => job.id === id ? { ...job, ...patch, state, updatedAt: new Date().toISOString() } : job)
    })
    const updated = jobs.find(job => job.id === id)
    if (updated === undefined) throw new Error('mail job disappeared during transition')
    return updated
  }
}
