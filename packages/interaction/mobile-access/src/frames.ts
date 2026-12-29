import type { VoiceFrame } from './protocol.ts'

interface Pending {
  kind: VoiceFrame['kind']
  stream: string
  sequence: number
  chunks: Buffer[]
  size: number
  started: number
  updated: number
}

/** Ephemeral, device-scoped 16 kHz PCM16 assembly. Never write audio to disk. */
export class VoiceFrames {
  private readonly pending = new Map<string, Pending>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) { this.now = now }

  accept(device: string, frame: VoiceFrame): Buffer | undefined {
    const now = this.now()
    for (const [key, value] of this.pending) {
      if (now - value.updated >= 10000 || now - value.started >= 35000) this.pending.delete(key)
    }
    let state = this.pending.get(device)
    if (frame.sequence === 0) {
      if (state || this.pending.size >= 16) throw new Error('Voice stream rejected')
      state = { kind:frame.kind, stream: frame.stream, sequence: 0, chunks: [], size: 0, started: now, updated: now }
      this.pending.set(device, state)
    }
    if (!state || state.kind !== frame.kind || state.stream !== frame.stream || state.sequence !== frame.sequence) throw new Error('Voice frame rejected')
    const pcm = Buffer.from(frame.pcm, 'base64')
    if (state.size + pcm.length > 960000) {
      this.cancel(device)
      throw new Error('Voice duration limit')
    }
    state.chunks.push(pcm)
    state.size += pcm.length
    state.sequence++
    state.updated = now
    if (!frame.end) return undefined
    this.pending.delete(device)
    if (state.size < 640) throw new Error('Voice utterance too short')
    return Buffer.concat(state.chunks, state.size)
  }

  cancel(device: string): void { this.pending.delete(device) }
  clear(): void { this.pending.clear() }
}
