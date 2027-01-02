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

export interface VoiceFrame { kind: 'voice.frame' | 'voice.note'; stream: string; sequence: number; pcm: string; end: boolean; call?: string }
type Command = { kind: 'session.stop' | 'chat.activity' } | { kind: 'session.read'; copyBefore?: number; noticesOnly?: true; notificationsOnly?: true; notificationPreviewSeq?: number; includeNotificationCursor?: true; routeProbe?:string; routeAck?:string } | { kind: 'voice.cancel' | 'voice.start' | 'voice.end'; call?: string }
  | { kind:'voice.next'; expected?:number; batch?:true; call?:string } | { kind: 'chat.send'; text: string } | VoiceFrame
  | { kind:'voice.speak'; seq:number; call?:string }
  | { kind:'attachment.read'; id:string; offset:number }
  | { kind:'chat.photo'; jpeg:string; text:string }
  | { kind:'session.list';offset?:number } | { kind:'session.new' } | { kind:'session.open'; target:string }
export function parseCommand(value: unknown): Command {
  record(value)
  const { kind, text, call } = value
  const hasCall = Object.prototype.hasOwnProperty.call(value, 'call')
  if (hasCall) check(typeof call === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(call)
    && (kind === 'voice.start' || kind === 'voice.end' || kind === 'voice.cancel' || kind === 'voice.frame' || kind === 'voice.next' || kind === 'voice.speak'))
  const lease = typeof call === 'string' ? { call } : {}
  const extra = hasCall ? 1 : 0
  if(kind==='session.list'&&'offset' in value){check(Object.keys(value).length===2&&typeof value.offset==='number'&&Number.isSafeInteger(value.offset)&&value.offset>=0&&value.offset<=100000);return { kind,offset:value.offset }}
  if(kind==='session.list'||kind==='session.new') { check(Object.keys(value).length===1);return { kind } }
  if(kind==='session.open') { check(Object.keys(value).length===2&&validScopePart(value.target));return { kind,target:value.target } }
  if(kind==='voice.next' && 'expected' in value){
    const expected=value.expected
    const batch='batch' in value && value.batch===true
    check(Object.keys(value).length===(batch?3:2)+extra && typeof expected==='number' && Number.isSafeInteger(expected) && expected>=0)
    return batch?{ kind,expected,batch:true,...lease }:{ kind,expected,...lease }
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
  if(kind==='session.read'&&('routeProbe' in value||'routeAck' in value)){
    check(Object.keys(value).length===2)
    if('routeProbe' in value){
      check(typeof value.routeProbe==='string'&&/^[a-zA-Z0-9_-]{43}$/u.test(value.routeProbe))
      return { kind,routeProbe:value.routeProbe }
    }
    check(typeof value.routeAck==='string'&&/^[a-zA-Z0-9_-]{43}$/u.test(value.routeAck))
    return { kind,routeAck:value.routeAck }
  }
  if (kind === 'session.read' && 'copyBefore' in value) {
    const cursor = value.copyBefore
    check(Object.keys(value).length === 2 && typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0)
    return { kind, copyBefore: cursor }
  }
  if (kind === 'session.read' && 'notificationPreviewSeq' in value) {
    const seq = value.notificationPreviewSeq
    check(Object.keys(value).length === 2 && typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0)
    return { kind, notificationPreviewSeq: seq }
  }
  if (kind === 'session.read' && 'includeNotificationCursor' in value) {
    check(Object.keys(value).length === 2 && value.includeNotificationCursor === true)
    return { kind, includeNotificationCursor: true }
  }
  if (kind === 'session.read' && 'notificationsOnly' in value) {
    check(Object.keys(value).length === 2 && value.notificationsOnly === true)
    return { kind, notificationsOnly: true }
  }
  if (kind === 'session.read' && 'noticesOnly' in value) {
    check(Object.keys(value).length === 2 && value.noticesOnly === true)
    return { kind, noticesOnly:true }
  }
  if (kind === 'chat.activity') {
    check(Object.keys(value).length === 1)
    return { kind }
  }
  if (kind === 'chat.send') {
    check(Object.keys(value).length === 2 && typeof text === 'string' && text.trim() && text.length <= 16000)
    return { kind, text }
  }
  if (kind === 'voice.speak') {
    const { seq }=value
    check(Object.keys(value).length===2+extra&&typeof seq==='number'&&Number.isSafeInteger(seq)&&seq>0)
    return { kind,seq,...lease }
  }
  if (kind === 'attachment.read') {
    const { id,offset }=value
    check(Object.keys(value).length===3&&typeof id==='string'&&/^sha256:[0-9a-f]{64}$/u.test(id)&&
      typeof offset==='number'&&Number.isSafeInteger(offset)&&offset>=0&&offset<32*1024*1024)
    return { kind,id,offset }
  }
  if (kind === 'voice.frame' || kind === 'voice.note') {
    const { stream, sequence, pcm, end } = value
    check(Object.keys(value).length === 5+extra && typeof stream === 'string' && /^[A-Za-z0-9_-]{8,64}$/u.test(stream)
      && typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 0 && sequence < 1500
      && typeof pcm === 'string' && pcm.length <= 4268 && typeof end === 'boolean')
    const bytes = Buffer.from(pcm, 'base64')
    check(bytes.length >= 2 && bytes.length <= 3200 && bytes.length % 2 === 0 && bytes.toString('base64') === pcm)
    return { kind, stream, sequence, pcm, end, ...lease }
  }
  check((kind === 'session.stop' || kind === 'session.read' || kind === 'voice.cancel' || kind === 'voice.start' || kind === 'voice.next' || kind === 'voice.end') && Object.keys(value).length === 1+extra)
  return kind === 'session.stop' || kind === 'session.read' ? { kind } : { kind, ...lease }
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
  navigation?: NavigationState
  navigating?: Promise<string>
  confirmed: boolean
  counter: number
  requests: Set<string>
  reads: Set<string>
}

/** The durable part of a confirmed grant. Invitations and private phone keys never enter it. */
export interface PersistedPairing extends Scope {
  id: string
  publicKey: string
  previous?: string
  counter: number
  requests: readonly string[]
  reads: readonly string[]
}

/** Operations must be atomic and durable before returning; failures deny dispatch. */
export interface PairingStore {
  load(): readonly PersistedPairing[]
  put(row: PersistedPairing): void
  advance(id: string, counter: number, requestId: string, read: boolean): void
  remove(id: string): void
  clear(): void
  loadNavigation?(id:string):NavigationState|undefined
  saveNavigation?(id:string,state:NavigationState):void
  switchNavigation?(id:string,from:string,to:string,state:NavigationState):void
}

export interface NavigationState { allowed:boolean; switchedFrom?:string; pending?:{ from:string; target:string; create:boolean } }
function navigationAction(kind:Command['kind']):boolean{return kind==='session.list'||kind==='session.open'||kind==='session.new'}

const actions = new Set<Command['kind']>(['session.read','session.stop','chat.send','attachment.read','chat.photo',
  'voice.note','voice.frame','voice.start','voice.speak','voice.next','voice.cancel','voice.end'])
const requestIdPattern = /^[a-zA-Z0-9_-]{8,80}$/u
function validScopePart(value: unknown): value is string { return typeof value==='string' && value.length>0 && value.length<=256 }
function restorePairing(row: PersistedPairing): Device {
  check(row && typeof row==='object' && /^[a-f0-9-]{36}$/u.test(row.id) && validScopePart(row.workspace) && validScopePart(row.session))
  check(row.previous===undefined || (validScopePart(row.previous) && row.previous!==row.session))
  check(Number.isSafeInteger(row.expires) && Number.isSafeInteger(row.counter) && row.counter>=0)
  check(Array.isArray(row.actions) && row.actions.length>0 && row.actions.length<=actions.size && row.actions.every((a:unknown)=>typeof a==='string'&&[...actions].some(action=>action===a)))
  check(new Set(row.actions).size===row.actions.length)
  check(Array.isArray(row.requests) && row.requests.length<=50000 && row.requests.every(id=>typeof id==='string'&&requestIdPattern.test(id)))
  check(Array.isArray(row.reads) && row.reads.length<=4096 && row.reads.every(id=>typeof id==='string'&&requestIdPattern.test(id)))
  check(typeof row.publicKey==='string' && row.publicKey.length<=256)
  const key=createPublicKey({ key:Buffer.from(row.publicKey,'base64'),type:'spki',format:'der' })
  check(key.asymmetricKeyType==='ec' && key.asymmetricKeyDetails?.namedCurve==='prime256v1')
  const requests=new Set(row.requests),reads=new Set(row.reads)
  check(requests.size===row.requests.length && reads.size===row.reads.length && ![...reads].some(id=>requests.has(id)))
  return { key,workspace:row.workspace,session:row.session,actions:[...row.actions],expires:row.expires,
    ...(row.previous===undefined?{}:{ previous:row.previous }),confirmed:true,counter:row.counter,requests,reads }
}

function persistedPairing(id:string,device:Device):PersistedPairing {
  return { id,publicKey:device.key.export({ type:'spki',format:'der' }).toString('base64'),workspace:device.workspace,
    session:device.session,actions:[...device.actions],expires:device.expires,counter:device.counter,
    ...(device.previous===undefined?{}:{ previous:device.previous }),requests:[...device.requests],reads:[...device.reads] }
}

function signed(key: KeyObject, body: string, signature: string): boolean {
  return signature.length <= 128 && verify('sha256', Buffer.from(body), key, Buffer.from(signature, 'base64'))
}

/** One active QR per gateway. Desktop confirmation is deliberately not a wire command. */
export class Pairings {
  private readonly devices = new Map<string, Device>()
  private invitation?: { token: string; scope: Scope }
  private readonly now: () => number

  private readonly store: PairingStore | undefined

  constructor(now: () => number = Date.now, store?: PairingStore) {
    this.now = now
    this.store = store
    const rows=store?.load()??[]
    check(Array.isArray(rows)&&rows.length<=32)
    for(const row of rows){
      const device=restorePairing(row)
      if(device.expires<=this.now()){store?.remove(row.id);continue}
      check((device.expires===Number.MAX_SAFE_INTEGER||device.expires<=this.now()+86400000)&&!this.devices.has(row.id))
      const navigation=store?.loadNavigation?.(row.id)
      if(navigation){
        // A legacy Host may have replaced this binding during rollback.
        device.navigation={ allowed:navigation.allowed,
          ...(navigation.switchedFrom===row.previous&&navigation.switchedFrom?{ switchedFrom:navigation.switchedFrom }:{}),
          ...(navigation.pending?.from===row.session?{ pending:navigation.pending }:{}) }
        if(device.navigation.pending!==navigation.pending||device.navigation.switchedFrom!==navigation.switchedFrom){
          store?.saveNavigation?.(row.id,device.navigation)
        }
      }
      this.devices.set(row.id,device)
    }
  }

  invite(workspace: string, session: string, actions: readonly Command['kind'][]): string {
    check(workspace && session && actions.length&&actions.every(action=>!navigationAction(action)))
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

  /** A retired route must not leave a token or unconfirmed key usable for a later pairing. */
  discardUnconfirmed():void{
    delete this.invitation
    for(const [id,device] of this.devices)if(!device.confirmed)this.devices.delete(id)
  }
  list() {
    const now = this.now()
    return [...this.devices].flatMap(([id, item]) => {
      if (item.expires <= now) {
        if(item.confirmed)this.store?.remove(id)
        this.devices.delete(id)
        return []
      }
      return [{ id, confirmed: item.confirmed, session: item.session, expires: item.expires,
        actions: [...item.actions],navigation:item.navigation?.allowed===true }]
    })
  }

  clear(): void {
    delete this.invitation
    try{this.store?.clear()}finally{this.devices.clear()}
  }

  /** Process disposal is not an owner revocation. Never retain pending invitations. */
  suspend():void { delete this.invitation;this.devices.clear() }

  confirm(id: string): void {
    const device = this.devices.get(id)
    check(device && !device.confirmed && device.expires > this.now())
    check(this.devices.size<=32)
    const confirmed={ ...device,confirmed:true,expires:this.store?Number.MAX_SAFE_INTEGER:this.now()+86400000 }
    this.store?.put(persistedPairing(id,confirmed))
    this.devices.set(id,confirmed)
  }

  setNavigation(id:string,allowed:boolean):void {
    const device=this.devices.get(id)
    check(device?.confirmed&&device.expires>this.now()&&!device.replacement&&device.actions.includes('session.read'))
    if(this.store)check(this.store.saveNavigation&&this.store.switchNavigation)
    if(device.navigation?.allowed===allowed)return
    const state:NavigationState={ allowed,...(device.navigation?.switchedFrom?{ switchedFrom:device.navigation.switchedFrom }:{}) }
    this.store?.saveNavigation?.(id,state);device.navigation=state
  }

  navigationAllowed(id:string,from:string):boolean {
    const d=this.devices.get(id)
    return !!d?.confirmed&&d.expires>this.now()&&d.session===from&&!d.replacement&&d.navigation?.allowed===true
  }

  switched(id:string,from:string):boolean {return this.devices.get(id)?.navigation?.switchedFrom===from}

  pendingNavigation(id:string,from:string):boolean {return this.devices.get(id)?.navigation?.pending?.from===from}

  async navigate(id:string,from:string,requested:{ target:string;create:boolean }|undefined,
    prepare:(target:string,create:boolean)=>Promise<void>):Promise<string>{
    const d=this.devices.get(id);check(d&&this.navigationAllowed(id,from))
    if(requested&&d.navigation?.pending){
      check(requested.target===d.navigation.pending.target&&requested.create===d.navigation.pending.create)
    }
    if(d.navigating)return d.navigating
    const pending=d.navigation?.pending??(requested?{ from,...requested }:undefined)
    check(pending&&pending.from===from&&validScopePart(pending.target)&&pending.target!==from)
    const state:NavigationState={ ...d.navigation,allowed:true,pending }
    this.store?.saveNavigation?.(id,state);d.navigation=state
    const work=(async()=>{
      await prepare(pending.target,pending.create)
      check(this.devices.get(id)===d&&d.navigation===state&&this.navigationAllowed(id,from))
      const next:NavigationState={ allowed:true,switchedFrom:from }
      this.store?.switchNavigation?.(id,from,pending.target,next)
      d.previous=from;d.session=pending.target;d.navigation=next
      return pending.target
    })()
    d.navigating=work
    try{return await work}catch(error){
      // Keep a pending creation across transient failures/restarts so a retry cannot create twice.
      if(!pending.create&&d.navigation===state){
        const next:NavigationState={ allowed:true,...(state.switchedFrom?{ switchedFrom:state.switchedFrom }:{}) }
        this.store?.saveNavigation?.(id,next);d.navigation=next
      }
      throw error
    }finally{delete d.navigating}
  }

  deleted(session:string,createEmpty:()=>Promise<string>):string[]{
    const affected:string[]=[]
    if(this.invitation?.scope.session===session)delete this.invitation
    for(const [id,device] of this.devices){
      if(device.session!==session||device.replacement)continue
      if(!device.confirmed||device.expires<=this.now()){this.devices.delete(id);this.store?.remove(id);continue}
      // Until replacement succeeds, no obsolete session grant may survive a restart.
      this.store?.remove(id)
      if(device.navigation)device.navigation={ allowed:device.navigation.allowed }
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
    const replaced={ ...device,previous:from,session:next }
    delete replaced.replacement
    this.store?.put(persistedPairing(id,replaced))
    if(device.navigation)this.store?.saveNavigation?.(id,device.navigation)
    device.previous=from
    device.session=next
    delete device.replacement
    return next
  }

  revoke(id: string): void { try{this.store?.remove(id)}finally{this.devices.delete(id)} }

  permits(deviceId: string, workspace: string, session: string, action: Command['kind']): boolean {
    const device = this.devices.get(deviceId)
    return !!device?.confirmed && !device.replacement && device.expires > this.now() && device.workspace === workspace &&
      device.session === session && (!device.navigation?.pending||action==='session.read') && device.actions.includes(action==='chat.activity'?'chat.send':action)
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
    // A typing pulse only matters now; never defer an old pulse into later work.
    if(command.kind==='chat.activity')check(Math.abs(timestamp-this.now())<=4000)
    // Signed monotonic counters still reject any replay after read IDs age out.
    // Keep mutating IDs for the entire authorization lifetime.
    // Non-final microphone frames cannot submit a turn. The persistent signed
    // counter still covers each frame, while only final submissions need durable IDs.
    const read=(command.kind==='voice.frame'&&!command.end)||command.kind==='session.read'||command.kind==='session.list'||command.kind==='attachment.read'||command.kind==='chat.activity'||
      (command.kind==='voice.next'&&command.expected!==undefined)
    check((navigationAction(command.kind)?this.navigationAllowed(deviceId,session):device.actions.includes(command.kind==='chat.activity'?'chat.send':command.kind)) && (read||device.requests.size < 50000))
    if(device.navigation?.pending)check(command.kind==='session.read'||navigationAction(command.kind))
    if(!device.replacement)this.store?.advance(deviceId,counter,requestId,read)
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
