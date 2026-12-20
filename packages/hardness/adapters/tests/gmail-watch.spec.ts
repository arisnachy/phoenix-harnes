import { expect, it } from 'vitest'
import { gmailWatchDecision } from '../src/proactivity-runtime.ts'

it('verifies Gmail matches without leaking private data', () => {
  const found = gmailWatchDecision({ ok: true, truncated: false, data: { messages: [{ id: 'secret' }] } })
  expect(found.met).toBe(true)
  expect(JSON.stringify(found)).not.toContain('secret')
  expect(gmailWatchDecision({ ok: true, truncated: false, data: { resultSizeEstimate: 0 } }).met).toBe(false)
  expect(() => gmailWatchDecision({ ok: false })).toThrow()
  expect(() => gmailWatchDecision({ ok: true, truncated: true, data: { messages: [{ id: 'x' }] } })).toThrow()
  expect(() => gmailWatchDecision({ ok: true, truncated: false, data: { resultSizeEstimate: 2 } })).toThrow()
})
