import { expect, it, vi } from 'vitest'
import { verifyLocalH3Dialogue } from '../src/local-h3-dialogue.js'

const speech = vi.hoisted(() => ({ primary: 'La Luna ilumina el jardín.', fallback: undefined as string | undefined, calls: [] as number[] }))

vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, args: string[], opts: { timeout: number }, done: (error: null, result: string) => void) => {
    speech.calls.push(opts.timeout)
    return {
    stdin: {
      on: vi.fn(),
      end: () => done(null, JSON.stringify(args.includes('large-v3') ? speech.fallback ?? null : args.includes('speech') ? speech.primary : 'la Luna y Lumina el jardín.')),
    },
    }
  },
}))

it('checks continuous speech without VAD splits and still rejects extra words and unsolicited dialogue', async () => {
  const clip = Buffer.from('0000ftypisom')
  const check = (line: string) => verifyLocalH3Dialogue(clip, line, 'Spanish', new AbortController().signal)
  expect(await check('La luna ilumina el jardín.')).toBe(true)
  expect(await check('La luna ilumina.')).toBe(false)
  expect(await check('')).toBe(false)
})


it('holds a name-only disagreement and never ignores extra words', async () => {
  const clip = Buffer.from('0000ftypisom')
  const check = () => verifyLocalH3Dialogue(clip, '¡Bienvenidos al show de Ken!', 'Spanish', AbortSignal.timeout(5000), 'Ken')
  try {
    speech.calls.length = 0
    speech.primary = 'Bienvenidos al Show de King.'
    expect(await check()).toBe('review')
    expect(speech.calls).toEqual([75_000, 20_000])
    speech.fallback = 'Bienvenidos al show de Ken.'
    expect(await check()).toBe(true)
    speech.primary = 'Bienvenidos al show de King, amigos.'
    expect(await check()).toBe(false)
    speech.primary = 'Bienvenidos al show para Ken.'
    expect(await check()).toBe(false)
  } finally { speech.primary = 'La Luna ilumina el jardín.'; speech.fallback = undefined; speech.calls.length = 0 }
})
