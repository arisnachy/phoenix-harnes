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

  /** Admit synchronously, then recognize asynchronously. A scoped mobile call
   * need not keep its signed channel locked during a slow local ASR pass. */
  begin(device: string, frame: VoiceFrame, authorized: () => boolean, submit: Submit):
    { status:'receiving' } | { status:'accepted'; completion:Promise<{ status:string; text?:string }> } {
    if (!authorized() || this.jobs.has(device) || this.jobs.size >= 2) throw new Error('Voice unavailable')
    const pcm = this.frames.accept(device, frame)
    if (!pcm) return { status:'receiving' }
    const controller = new AbortController()
    this.jobs.set(device,controller)
    const completion = this.finish(device,pcm,controller,authorized,submit)
    return { status:'accepted',completion }
  }

  async accept(device: string, frame: VoiceFrame, authorized: () => boolean, submit: Submit) {
    const receipt=this.begin(device,frame,authorized,submit)
    return receipt.status==='accepted'?await receipt.completion:receipt
  }

  private async finish(device:string,pcm:Buffer,controller:AbortController,authorized:()=>boolean,submit:Submit) {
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
