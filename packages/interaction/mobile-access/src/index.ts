import type { Context } from '@phoenix-ai/cordis'
import { Pairings } from './protocol.ts'
import { MobileDistribution } from './distribution.ts'
import { certificatePin, startMobileGateway } from './gateway.ts'
import { sessionDispatch } from './session-dispatch.ts'

interface HostOptions {
  enabled: boolean
  workspace: string
  address: string
  port: number
  overlay: boolean
  cert: string
  key: string
  apk: Buffer
  sha256: string
  resolve: Parameters<typeof sessionDispatch>[1]
  message: Parameters<typeof sessionDispatch>[2]
}

interface Active {
  pairs: Pairings
  release: MobileDistribution
  close: () => void
  workspace: string
  resolve: HostOptions['resolve']
}

/** Local-only management. Never expose this object through the network handler. */
export class MobileAccess {
  private current?: Active
  private starting = false
  private generation = 0

  async start(config: HostOptions): Promise<void> {
    if (config.enabled !== true || this.current || this.starting || !config.workspace) throw new Error('Mobile access unavailable')
    this.starting = true
    const generation = this.generation
    try {
      const { workspace, cert, key, address, port, overlay, resolve, message } = config
      const pairs = new Pairings()
      const release = new MobileDistribution({ address, port, overlay, fingerprint: certificatePin(cert) },
        pairs, config.apk, config.sha256)
      const server = await startMobileGateway({
        address, port, cert, key, overlay, pairs, takeApk: path => release.take(path),
        dispatch: sessionDispatch(workspace, resolve, message),
      })
      if (generation !== this.generation) {
        server.close()
        throw new Error('Mobile access stopped')
      }
      this.current = { pairs, release, close: server.close, workspace, resolve }
    } finally { this.starting = false }
  }

  private active(): Active {
    if (!this.current) throw new Error('Mobile access is disabled')
    return this.current
  }

  status() { return { active: !!this.current, devices: this.current?.pairs.list() ?? [] } }
  download() { return this.active().release.download() }
  invite(id: string, actions: Parameters<Pairings['invite']>[2]) {
    const { workspace, resolve, release } = this.active()
    if (!id || resolve(id)?.id !== id) throw new Error('No active session')
    return release.pair(workspace, id, actions)
  }

  confirm(id: string) { this.active().pairs.confirm(id) }
  revoke(id: string) { this.active().pairs.revoke(id) }
  stop(): void {
    this.generation++
    this.current?.pairs.clear()
    this.current?.close()
    delete this.current
  }
}

declare module '@phoenix-ai/cordis' {
  interface Context {
    /** Private mobile session management. No binding until enabled explicitly. */
    mobileAccess: MobileAccess
  }
}

export const name = 'mobile-access'
export function apply(ctx: Context): void {
  const service = new MobileAccess()
  ctx.provide('mobileAccess', service)
  ctx.effect(() => () => service.stop())
}
