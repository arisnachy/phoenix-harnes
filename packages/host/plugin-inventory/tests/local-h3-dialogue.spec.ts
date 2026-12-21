import { expect, it, vi } from 'vitest'
import { verifyLocalH3Dialogue } from '../src/local-h3-dialogue.js'

vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, args: string[], _opts: unknown, done: (error: null, result: string) => void) => ({
    stdin: {
      on: vi.fn(),
      end: () => done(null, JSON.stringify(args.at(-1) === 'speech' ? 'La Luna ilumina el jardín.' : 'la Luna y Lumina el jardín.')),
    },
  }),
}))

it('checks continuous speech without VAD splits and still rejects extra words and unsolicited dialogue', async () => {
  const clip = Buffer.from('0000ftypisom')
  const check = (line: string) => verifyLocalH3Dialogue(clip, line, 'Spanish', new AbortController().signal)
  expect(await check('La luna ilumina el jardín.')).toBe(true)
  expect(await check('La luna ilumina.')).toBe(false)
  expect(await check('')).toBe(false)
})
