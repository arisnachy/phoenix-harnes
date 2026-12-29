import { createPublicKey, randomBytes, randomUUID, verify, type KeyObject } from 'node:crypto'
import { isIPv4 } from 'node:net'

/**
 * Reject public IPv4 addresses and allow CGNAT only with explicit private-overlay mode.
 * @param ip - candidate IPv4 address.
 * @param overlay - owner-selected private overlay mode.
 * @returns whether the address may be used by the private mobile gateway.
 */
export function privateAddress(ip: string, overlay = false): boolean {
  if (!isIPv4(ip)) return false
  const [a, b = -1] = ip.split('.').map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
    || (overlay && a === 100 && b >= 64 && b <= 127)
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Mobile request rejected')
}

function record(value: unknown): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
}

export interface VoiceFrame { kind: 'voice.frame' | 'voice.note'; stream: string; sequence: number; pcm: string; end: boolean }
type Command = { kind: 'session.stop' | 'session.read' | 'voice.cancel' | 'voice.start' | 'voice.end' } | { kind:'voice.next'; expected?:number } | { kind: 'chat.send'; text: string } | VoiceFrame | { kind:'voice.speak'; seq:number }
  | { kind:'attachment.read'; id:string; offset:number }
  | { kind:'chat.photo'; jpeg:string; text:string }
export function parseCommand(value: unknown): Command {
  record(value)
  const { kind, text } = value
  if(kind==='voice.next' && 'expected' in value){
    const expected=value.expected
    check(Object.keys(value).length===2 && typeof expected==='number' && Number.isSafeInteger(expected) && expected>=0)
    return { kind,expected }
  }
  if (kind === 'chat.photo') {
    const jpeg = value.jpeg
    check(Object.keys(value).length === 3 && typeof text === 'string' && text.trim() && text.length <= 500)
    check(typeof jpeg === 'string' && jpeg.length <= 54614 && /^[a-zA-Z0-9_-]+$/u.test(jpeg))
    const bytes = Buffer.from(jpeg, 'base64url')
    check(bytes.length <= 40960 && bytes.toString('base64url') === jpeg && bytes.length >= 20)
    check(bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9)
    return { kind, jpeg, text }
  }
  if (kind === 'chat.send') {
    check(Object.keys(value).length === 2 && typeof text === 'string' && text.trim() && text.length <= 16000)
    return { kind, text }
  }
  if (kind === 'voice.speak') {
    const { seq }=value
    check(Object.keys(value).length===2&&typeof seq==='number'&&Number.isSafeInteger(seq)&&seq>0)
    return { kind,seq }
  }
  if (kind === 'attachment.read') {
    const { id,offset }=value
    check(Object.keys(value).length===3&&typeof id==='string'&&/^sha256:[0-9a-f]{64}$/u.test(id)&&
      typeof offset==='number'&&Number.isSafeInteger(offset)&&offset>=0&&offset<32*1024*1024)
    return { kind,id,offset }
  }
  if (kind === 'voice.frame' || kind === 'voice.note') {
    const { stream, sequence, pcm, end } = value
    check(Object.keys(value).length === 5 && typeof stream === 'string' && /^[A-Za-z0-9_-]{8,64}$/u.test(stream)
      && typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 0 && sequence < 1500
      && typeof pcm === 'string' && pcm.length <= 4268 && typeof end === 'boolean')
    const bytes = Buffer.from(pcm, 'base64')
    check(bytes.length >= 2 && bytes.length <= 3200 && bytes.length % 2 === 0 && bytes.toString('base64') === pcm)
    return { kind, stream, sequence, pcm, end }
  }
  check((kind === 'session.stop' || kind === 'session.read' || kind === 'voice.cancel' || kind === 'voice.start' || kind === 'voice.next' || kind === 'voice.end') && Object.keys(value).length === 1)
  return { kind }
}

interface Scope {
  workspace: string
  session: string
  actions: readonly Command['kind'][]
  expires: number
}

interface Device extends Scope {
  key: KeyObject
  previous?:string
  replacement?:()=>Promise<string>
  confirmed: boolean
  counter: number
  requests: Set<string>
  reads: Set<string>
}

function signed(key: KeyObject, body: string, signature: string): boolean {
  return signature.length <= 128 && verify('sha256', Buffer.from(body), key, Buffer.from(signature, 'base64'))
}

/** One active QR per gateway. Desktop confirmation is deliberately not a wire command. */
export class Pairings {
  private readonly devices = new Map<string, Device>()
  private invitation?: { token: string; scope: Scope }
  private readonly now: () => number

  constructor(now: () => number = Date.now) { this.now = now }

  invite(workspace: string, session: string, actions: readonly Command['kind'][]): string {
    check(workspace && session && actions.length)
    const token = randomBytes(32).toString('base64url')
    this.invitation = { token, scope: { workspace, session, actions: [...actions], expires: this.now() + 60000 } }
    return token
  }

  claim(token: string, publicKey: string, proof: string): string {
    const invitation = this.invitation
    check(invitation && invitation.scope.expires > this.now() && invitation.token === token && publicKey.length <= 256)
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), type: 'spki', format: 'der' })
    check(key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' && signed(key, token, proof))
    delete this.invitation
    const id = randomUUID()
    this.devices.set(id, { ...invitation.scope, expires: this.now() + 300000, key, confirmed: false, counter: 0,
      requests: new Set(), reads: new Set() })
    return id
  }

  list() {
    const now = this.now()
    return [...this.devices].flatMap(([id, item]) => {
      if (item.expires <= now) {
        this.devices.delete(id)
        return []
      }
      return [{ id, confirmed: item.confirmed, session: item.session, expires: item.expires, actions: [...item.actions] }]
    })
  }

  clear(): void {
    delete this.invitation
    this.devices.clear()
  }

  confirm(id: string): void {
    const device = this.devices.get(id)
    check(device && !device.confirmed && device.expires > this.now())
    device.confirmed = true
    device.expires = this.now() + 86400000
  }

  deleted(session:string,createEmpty:()=>Promise<string>):string[]{
    const affected:string[]=[]
    if(this.invitation?.scope.session===session)delete this.invitation
    for(const [id,device] of this.devices){
      if(device.session!==session||device.replacement)continue
      if(!device.confirmed||device.expires<=this.now()){this.devices.delete(id);continue}
      let pending:Promise<string>|undefined
      device.replacement=()=>pending??=createEmpty()
      affected.push(id)
    }
    return affected
  }

  async replace(id:string,from:string):Promise<string>{
    const device=this.devices.get(id)
    check(device?.confirmed&&device.expires>this.now()&&device.actions.includes('session.read'))
    if(device.previous===from&&!device.replacement)return device.session
    check(device.session===from&&device.replacement)
    const next=await device.replacement()
    check(this.devices.get(id)===device&&device.expires>this.now()&&next!==from&&!!next)
    check(device.session===from||device.session===next)
    device.previous=from
    device.session=next
    delete device.replacement
    return next
  }

  revoke(id: string): void { this.devices.delete(id) }

  permits(deviceId: string, workspace: string, session: string, action: Command['kind']): boolean {
    const device = this.devices.get(deviceId)
    return !!device?.confirmed && !device.replacement && device.expires > this.now() && device.workspace === workspace &&
      device.session === session && device.actions.includes(action)
  }

  authorize(body: string, signature: string) {
    check(Buffer.byteLength(body) <= 65536)
    const input: unknown = JSON.parse(body)
    record(input)
    const { version, deviceId, workspace, session, counter, timestamp, requestId } = input
    check(Object.keys(input).length === 8 && version === 1 && typeof deviceId === 'string')
    const device = this.devices.get(deviceId)
    check(device?.confirmed && device.expires > this.now() && signed(device.key, body, signature))
    check(device.workspace === workspace && typeof session==='string')
    const replacing=!!device.replacement||device.session!==session
    check(device.session===session||device.previous===session)
    check(typeof timestamp === 'number' && Math.abs(timestamp - this.now()) <= 30000)
    check(typeof counter === 'number' && Number.isSafeInteger(counter) && counter > device.counter)
    check(typeof requestId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/u.test(requestId)
      && !device.requests.has(requestId) && !device.reads.has(requestId))
    const command = parseCommand(input.command)
    if(replacing)check(command.kind==='session.read')
    // Signed monotonic counters still reject any replay after read IDs age out.
    // Keep mutating IDs for the entire authorization lifetime.
    const read=command.kind==='session.read'||command.kind==='attachment.read'||
      (command.kind==='voice.next'&&command.expected!==undefined)
    check(device.actions.includes(command.kind) && (read||device.requests.size < 50000))
    device.counter = counter
    if(read){
      device.reads.add(requestId)
      if(device.reads.size>4096){
        const first=device.reads.values().next()
        if(!first.done)device.reads.delete(first.value)
      }
    }else device.requests.add(requestId)
    return { deviceId, workspace: device.workspace, session, command, requestId, ...(replacing?{ replacing:true }:{}) }
  }
}
