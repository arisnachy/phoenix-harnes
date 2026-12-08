/** Optional local-only speaker for a Host-verified private Finix reply. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@phoenix-ai/cordis'

// The speaker is optional in Host compositions. Keep the structural hook
// here instead of pulling browser Remote declarations into the Host graph.
interface VoiceHost {
  conversationStatus(): Promise<{ readonly enabled?: unknown; readonly finixKokoro?: unknown }>
  conversationSpeak(request: { key: string; sequence: number; text: string; final: true }): Promise<{
    readonly accepted: boolean
    readonly provider?: string
  }>
  conversationCancel(request: { key: string }): Promise<unknown>
}

export interface FinixKokoro {
  available(): Promise<boolean>
  play(answer: string, signal: AbortSignal, stillAllowed: () => boolean): Promise<boolean>
}

function voiceHost(ctx: Context): VoiceHost | undefined {
  const candidate: unknown = ctx.get('voice')
  if (typeof candidate === 'object' && candidate !== null
    && 'conversationStatus' in candidate && typeof candidate.conversationStatus === 'function'
    && 'conversationSpeak' in candidate && typeof candidate.conversationSpeak === 'function'
    && 'conversationCancel' in candidate && typeof candidate.conversationCancel === 'function') {
    return candidate as VoiceHost
  }
}

// Read again across awaits: abort state and owner authority can change independently.
function canSpeak(signal: AbortSignal, stillAllowed: () => boolean): boolean {
  return !signal.aborted && stillAllowed()
}

async function ready(voice: VoiceHost): Promise<boolean> {
  const status = await voice.conversationStatus()
  return status.enabled === true && status.finixKokoro === true
}

/** Bind playback to the optional mounted Host voice service, never a browser fallback.
 * @param ctx - Host composition with an optionally active local voice runtime.
 * @returns A best-effort Kokoro-only capability.
 */
export function createFinixKokoro(ctx: Context): FinixKokoro {
  return {
    async available() {
      const voice = voiceHost(ctx)
      return voice !== undefined && await ready(voice)
    },
    async play(answer, signal, stillAllowed) {
      const voice = voiceHost(ctx)
      if (voice === undefined || !canSpeak(signal, stillAllowed) || !await ready(voice)
        || !canSpeak(signal, stillAllowed)) return false
      const key = 'phoenix:finix-kokoro:' + randomUUID()
      const cancel = (): void => { void voice.conversationCancel({ key }).catch(() => {}) }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const result = await voice.conversationSpeak({ key, sequence: 0, text: answer.slice(0, 2_000), final: true })
        return canSpeak(signal, stillAllowed) && result.accepted && result.provider === 'kokoro'
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    },
  }
}
