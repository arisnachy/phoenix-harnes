import { createHash, randomBytes } from 'node:crypto'
import QRCode from 'qrcode'
import { privateAddress, type Pairings } from './protocol.ts'

interface Endpoint {
  address: string
  port: number
  fingerprint: string
  overlay: boolean
  transport?: 'embedded'
}

/** Immutable, publicly downloadable signed release; never contains a pairing token. */
export async function publicReleaseQr(commit: string, sha256: string) {
  if (!/^[a-f0-9]{40}$/u.test(commit) || !/^[a-f0-9]{64}$/u.test(sha256)) throw new Error('Invalid release receipt')
  const url = 'https://raw.githubusercontent.com/arisnachy/phoenix-harnes/' + commit
    + '/packages/interaction/mobile-access/runtime/PHOENIX-Mobile.apk'
  return { url, sha256, qr: await QRCode.toDataURL(url) }
}
/** Only the packaged APK with the expected release digest can be offered. */
export class MobileDistribution {
  private ticket?: { path: string; until: number }
  private readonly apk: Buffer
  private readonly sha256: string
  private readonly endpoint: Endpoint
  private readonly pairs: Pairings
  private readonly now: () => number

  constructor(endpoint: Endpoint, pairs: Pairings, apk: Buffer, sha256: string, now: () => number = Date.now) {
    if (!privateAddress(endpoint.address, endpoint.overlay) || !/^[a-f0-9]{64}$/u.test(endpoint.fingerprint)
      || !Number.isInteger(endpoint.port) || endpoint.port < 1024 || endpoint.port > 65535 || endpoint.port === 3080
      || (endpoint.transport!==undefined&&(endpoint.transport!=='embedded'||!endpoint.overlay||privateAddress(endpoint.address,false)||endpoint.port!==29443))
      || apk.length === 0 || createHash('sha256').update(apk).digest('hex') !== sha256) throw new Error('Invalid mobile release')
    this.apk = Buffer.from(apk)
    this.sha256 = sha256
    this.endpoint = { ...endpoint }
    this.pairs = pairs
    this.now = now
  }

  async download() {
    const path = '/apk/' + randomBytes(32).toString('base64url') + '/PHOENIX.apk'
    this.ticket = { path, until: this.now() + 120000 }
    const url = 'https://' + this.endpoint.address + ':' + String(this.endpoint.port) + path
    return { url, sha256: this.sha256, qr: await QRCode.toDataURL(url) }
  }

  take(path: string): Buffer | undefined {
    if (!this.ticket || this.ticket.until <= this.now() || this.ticket.path !== path) return undefined
    delete this.ticket
    return Buffer.from(this.apk)
  }

  async pair(workspace: string, session: string, actions: Parameters<Pairings['invite']>[2]) {
    const { address, port, fingerprint, overlay, transport } = this.endpoint
    const token = this.pairs.invite(workspace, session, actions)
    const manual = JSON.stringify({ version: 1, address, port, pin: fingerprint, overlay,
      ...(transport?{ transport }:{}), workspace, session, token })
    return { manual, qr: await QRCode.toDataURL(manual, { width: 440 }) }
  }
}
