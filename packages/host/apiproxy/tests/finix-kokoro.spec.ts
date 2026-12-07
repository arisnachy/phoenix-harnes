import { Context } from '@phoenix-ai/cordis'
import { expect, it, vi } from 'vitest'
import VoiceRuntime from '../../../voice/voice/src/index.ts'
import type { VoiceSynthesisRequest } from '../../../voice/voice/src/index.ts'
import { createFinixKokoro } from '../src/finix-kokoro.ts'

it('requires Kokoro, never using a different mounted provider', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(VoiceRuntime, { enabled: true })
    const natural = vi.fn(async () => {})
    ctx.voice.registerTextToSpeechProvider({ id: 'phoenix-natural', priority: 1000, available: () => true, speak: natural })
    const playback = createFinixKokoro(ctx)
    const signal = new AbortController().signal
    expect(await playback.available()).toBe(false)
    expect(await playback.play('Solo local', signal, () => true)).toBe(false)
    const kokoro = vi.fn(async () => { throw new Error('Synthetic Kokoro failure') })
    ctx.voice.registerTextToSpeechProvider({ id: 'kokoro', priority: 1, available: () => true, speak: kokoro })
    expect(await playback.available()).toBe(true)
    expect(await playback.play('Solo local', signal, () => false)).toBe(false)
    expect(kokoro).not.toHaveBeenCalled()
    expect(await playback.play('Solo local', signal, () => true)).toBe(false)
    expect(kokoro).toHaveBeenCalledOnce()
    expect(natural).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('cancels the exact Kokoro playback when the private request closes', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(VoiceRuntime, { enabled: true })
    const began = Promise.withResolvers<AbortSignal | undefined>()
    ctx.voice.registerTextToSpeechProvider({
      id: 'kokoro', priority: 1, available: () => true,
      async speak({ signal }: VoiceSynthesisRequest) {
        began.resolve(signal)
        if (signal !== undefined) {
          await new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }) })
        }
      },
    })
    const controller = new AbortController()
    const pending = createFinixKokoro(ctx).play('Prueba breve', controller.signal, () => true)
    const providerSignal = await began.promise
    controller.abort()
    expect(await pending).toBe(false)
    expect(providerSignal?.aborted).toBe(true)
  } finally {
    await ctx.fiber.dispose()
  }
})
