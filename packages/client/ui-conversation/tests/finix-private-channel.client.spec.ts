import { describe, expect, it, vi } from 'vitest'
import {
  connectPrivateFinix, parsePrivateFinixFeed,
} from '../src/client/input/finix-private-channel.ts'

const workspaceId = '7adc8a0b-a371-4775-a321-178bd80bb3ab'
const attempt = 'c'.repeat(32)
const row = { id: 'message-1', text: 'Consult the fixture', status: 'completed', answer: 'Verified fixture' }
const signal = new AbortController().signal

describe('dedicated Finix browser contract', () => {
  it('scopes availability, feed and exact admission retries to the chosen workspace', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { available: true } })
      .mockResolvedValueOnce({ ok: true, value: { rows: [row], truncated: false } })
      .mockRejectedValueOnce(new Error('Response lost'))
      .mockResolvedValueOnce({ ok: true, value: { accepted: true, messageId: row.id } })
    const chat = connectPrivateFinix(() => ({ rpc: { call: rpc } }))
    await expect(chat.available(workspaceId, signal)).resolves.toBe(true)
    await expect(chat.feed(workspaceId, signal)).resolves.toEqual({ rows: [row], truncated: false })
    await expect(chat.send(workspaceId, row.text, attempt, signal)).rejects.toThrow()
    await expect(chat.send(workspaceId, row.text, attempt, signal)).resolves.toBe(row.id)
    expect(rpc.mock.calls).toEqual([
      ['/finix', 'availability', { workspaceId }, signal],
      ['/finix', 'feed', { workspaceId }, signal],
      ['/finix', 'send', { workspaceId, text: row.text, attempt }, signal],
      ['/finix', 'send', { workspaceId, text: row.text, attempt }, signal],
    ])
  })

  it('only shows capability from a precise response and never routes an invalid target', async () => {
    const rpc = vi.fn().mockResolvedValue({ ok: true, value: { available: true, unexpected: true } })
    const chat = connectPrivateFinix(() => ({ rpc: { call: rpc } }))
    await expect(chat.available('kira-session', signal)).resolves.toBe(false)
    await expect(chat.send(workspaceId, row.text, 'malformed', signal)).rejects.toThrow()
    expect(rpc).not.toHaveBeenCalled()
    await expect(chat.available(workspaceId, signal)).resolves.toBe(false)
  })

  it('rejects partial, oversized, or unrelated data instead of promoting a stale receipt', async () => {
    for (const value of [
      { rows: [row, row], truncated: false },
      { rows: [{ ...row, sessionId: 'other' }], truncated: false },
      { rows: [{ ...row, answer: undefined }], truncated: false },
      { rows: [{ ...row, status: 'queued' }], truncated: false },
      { rows: [{ ...row, text: 'x'.repeat(6001) }], truncated: false },
    ]) expect(() => parsePrivateFinixFeed(value)).toThrow()
    const rpc = vi.fn().mockResolvedValue({ ok: true, value: { accepted: true, messageId: '' } })
    await expect(connectPrivateFinix(() => ({ rpc: { call: rpc } }))
      .send(workspaceId, row.text, attempt, signal)).rejects.toThrow('confirmó')
  })
})
