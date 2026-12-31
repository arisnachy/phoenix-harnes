import { MailMessageId, MailThreadId } from '../src/assistant-mail-types.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MailJournal, mailJobAuthorization, ownsAutomaticMailReply } from '../src/assistant-mail-journal.ts'
import type { MailMessage } from '../src/assistant-mail-types.ts'
const message: MailMessage = { inboxId: 'kira@agentmail.to', messageId: MailMessageId('incoming'), threadId: MailThreadId('thread'), from: 'owner@example.com', subject: 'Review', text: 'Review this task', authenticated: true, automatic: false }
const account = { state: 'ready', ownerEmail: 'owner@example.com', inboxId: 'kira@agentmail.to', contacts: [] } as const

describe('mail job journal', () => {
  it('accepts a message once across concurrent receipt and restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-'))
    try {
      const path = join(directory, 'jobs.json')
      const journal = new MailJournal(path)
      const [a, b] = await Promise.all([journal.accept(message, account), journal.accept(message, account)])
      expect(a?.id).toBe(b?.id)
      expect(await new MailJournal(path).list()).toHaveLength(1)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
  it('denies forged, unknown, unverified, own and automatic mail before work is queued', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-'))
    try {
      const journal = new MailJournal(join(directory, 'jobs.json'))
      expect(await journal.accept({ ...message, authenticated: false }, account)).toBeUndefined()
      expect(await journal.accept({ ...message, from: 'unknown@example.com' }, account)).toBeUndefined()
      expect(await journal.accept(message, { ...account, state: 'pending-verification' })).toBeUndefined()
      expect(await journal.accept({ ...message, automatic: true }, account)).toBeUndefined()
      expect(await journal.accept({ ...message, from: message.inboxId }, account)).toBeUndefined()
      expect(await journal.list()).toEqual([])
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
})

it('persists the authenticated owner versus authorized contact role across restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-role-'))
  try {
    const path = join(directory, 'jobs.json')
    const journal = new MailJournal(path)
    const contact = 'colleague@example.com'
    const configured = { ...account, contacts: [contact] }
    expect((await journal.accept(message, configured))?.authorization).toEqual({ role: 'owner', ownerEmail: message.from })
    const accepted = await journal.accept({ ...message, messageId: MailMessageId('contact'), from: contact }, configured)
    expect(accepted?.authorization).toEqual({ role: 'contact', ownerEmail: message.from })
    expect((await new MailJournal(path).list()).map(job => job.authorization?.role)).toEqual(['owner', 'contact'])
  } finally { await rm(directory, { recursive: true, force: true }) }
})
it('revalidates the delayed reply against the exact durable source, sender, content and owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-reply-role-'))
  try {
    const journal = new MailJournal(join(directory, 'jobs.json'))
    const accepted = await journal.accept(message, account)
    if (!accepted) throw Error('fixture not accepted')
    const job = await journal.transition(accepted.id, 'reply-pending', { summary: 'Verified response', evidence: 'Verified' })
    const reply = { inboxId: message.inboxId, messageId: message.messageId, to: message.from,
      text: 'Verified response', idempotencyKey: `phoenix-mail-${job.id}` }
    expect(ownsAutomaticMailReply(reply, job, account)).toBe(true)
    expect(ownsAutomaticMailReply({ ...reply, text: 'different' }, job, account)).toBe(false)
    expect(ownsAutomaticMailReply({ ...reply, messageId: MailMessageId('other') }, job, account)).toBe(false)
    expect(ownsAutomaticMailReply(reply, job, { ...account, ownerEmail: 'other@example.com', contacts: [message.from] })).toBe(false)
    expect(ownsAutomaticMailReply(reply, job, { ...account, inboxId: 'other@agentmail.to' })).toBe(false)
    expect(ownsAutomaticMailReply(reply, { ...job, state: 'blocked' }, account)).toBe(false)
    const { authorization: _legacy, ...legacy } = job
    expect(mailJobAuthorization(legacy, account)?.role).toBe('owner')
    expect(mailJobAuthorization(legacy, { ...account, ownerEmail: 'other@example.com', contacts: [message.from] })).toBeUndefined()
  } finally { await rm(directory, { recursive: true, force: true }) }
})
