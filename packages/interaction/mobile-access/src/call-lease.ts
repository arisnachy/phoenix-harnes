export interface MobileCallState {
  readonly session: string
  readonly lease: string | undefined
  after: number
  spoken: number
  voiceInput?: { id:string; status:'transcribing'|'queued'|'silent'|'failed'|'cancelled' }
}

/** A call lease is bound to the authenticated device and conversation. A
 * stale in-flight ASR result or hang-up cannot mutate the next call. */
export class MobileCallRegistry {
  private readonly calls = new Map<string, MobileCallState>()

  get size(): number { return this.calls.size }
  get(device: string): MobileCallState | undefined { return this.calls.get(device) }

  start(device: string, session: string, lease: string | undefined, after: number): MobileCallState {
    const existing = this.get(device)
    if (existing?.lease !== undefined && lease === undefined) throw Error('Call lease required')
    if (lease !== undefined && existing?.lease === lease) {
      if (existing.session !== session) throw Error('Call session mismatch')
      return existing
    }
    const current = { session, lease, after, spoken: after }
    this.calls.set(device, current)
    return current
  }

  require(device: string, session: string, lease: string | undefined): MobileCallState {
    const call = this.get(device)
    if (!call || call.session !== session || call.lease !== lease) throw Error('Call lease unavailable')
    return call
  }

  isCurrent(device: string, call: MobileCallState): boolean { return this.get(device) === call }

  end(device: string, session: string, lease: string | undefined): boolean {
    if (!this.get(device) && lease === undefined) return false
    this.require(device, session, lease)
    return this.calls.delete(device)
  }

  delete(device: string): void { this.calls.delete(device) }
  clear(): void { this.calls.clear() }
}
