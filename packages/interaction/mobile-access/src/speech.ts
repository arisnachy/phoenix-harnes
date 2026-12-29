import { VoiceFrames } from './frames.ts'
import type { VoiceFrame } from './protocol.ts'

export type Recognize = (pcm: Buffer, signal: AbortSignal) => Promise<string>
type Submit = (text: string, pcm: Buffer) => Promise<{ status: string }>

/** Per-device speech admission. Revocation or cancellation discards the result. */
export class MobileSpeech {
  private readonly frames = new VoiceFrames()
  private readonly jobs = new Map<string, AbortController>()
  private readonly recognize: Recognize

  constructor(recognize: Recognize) { this.recognize = recognize }

  async accept(device: string, frame: VoiceFrame, authorized: () => boolean, submit: Submit) {
    if (!authorized() || this.jobs.has(device) || this.jobs.size >= 2) throw new Error('Voice unavailable')
    const pcm = this.frames.accept(device, frame)
    if (!pcm) return { status:'receiving' }
    const controller = new AbortController()
    this.jobs.set(device,controller)
    try {
      const text = (await this.recognize(pcm,controller.signal)).trim()
      controller.signal.throwIfAborted()
      if (!authorized()) throw new Error('Voice access revoked')
      if (!text) return { status:'silent' }
      if (text.length > 16000) throw new Error('Voice transcript too long')
      return { ...await submit(text,pcm), text }
    } finally {
      pcm.fill(0)
      if (this.jobs.get(device) === controller) this.jobs.delete(device)
    }
  }

  cancel(device: string): void {
    this.frames.cancel(device)
    this.jobs.get(device)?.abort()
  }

  close(): void {
    this.frames.clear()
    for (const job of this.jobs.values()) job.abort()
    this.jobs.clear()
  }
}
