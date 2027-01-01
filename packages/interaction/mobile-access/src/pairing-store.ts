import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'
import { chmodSync, lstatSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { privateAddress, type NavigationState, type PairingStore, type PersistedPairing } from './protocol.ts'

export interface RememberedGateway { address:string; overlay:boolean; cert:string; key:string; transport?:'embedded' }
export interface PendingGatewayMigration { offer:string; source:string; target:RememberedGateway & { transport:'embedded' }; proven:string[] }
type DeviceRecord = Omit<PersistedPairing,'requests'|'reads'> & { requestCount:number; readCount:number }
function check(value:unknown):asserts value { if(!value)throw Error('Mobile persistence rejected') }
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)}
const pidPattern=/^[a-f0-9-]{36}$/u
const ridPattern=/^[a-zA-Z0-9_-]{8,80}$/u

/** Owner-protected key is supplied by the Host. Only encrypted metadata and signed request IDs leave memory. */
export class EncryptedPairingStore implements PairingStore {
  private readonly db:DatabaseSync
  private readonly key:Buffer
  constructor(file:string,key:Buffer){
    check(key.length===32)
    this.key=Buffer.from(key)
    try{const info=lstatSync(file);check(info.isFile()&&!info.isSymbolicLink())}catch(error){
      if(!record(error)||error.code!=='ENOENT')throw error
    }
    const sqlite=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
    this.db=new sqlite.DatabaseSync(file,{ timeout:3000 })
    try{
      if(process.platform!=='win32')chmodSync(file,0o600)
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;')
      this.db.exec('CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,sealed TEXT NOT NULL);'+
        'CREATE TABLE IF NOT EXISTS receipts(seq INTEGER PRIMARY KEY,device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,'+
        'request TEXT NOT NULL,read INTEGER NOT NULL,mac TEXT NOT NULL,UNIQUE(device,request));'+
        'CREATE INDEX IF NOT EXISTS receipts_device_read ON receipts(device,read,seq);'+
        'CREATE TABLE IF NOT EXISTS gateway(id INTEGER PRIMARY KEY CHECK(id=1),sealed TEXT NOT NULL);'+
        'CREATE TABLE IF NOT EXISTS gateway_migration(id INTEGER PRIMARY KEY CHECK(id=1),sealed TEXT NOT NULL);'+
        'CREATE TABLE IF NOT EXISTS device_navigation(device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,sealed TEXT NOT NULL);')
    }catch(error){this.db.close();this.key.fill(0);throw error}
  }
  close():void{this.db.close();this.key.fill(0)}
  private seal(value:unknown,aad:string):string{
    const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,nonce)
    cipher.setAAD(Buffer.from(aad))
    const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()])
    return Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64')
  }
  private open(sealed:unknown,aad:string):unknown{
    check(typeof sealed==='string'&&sealed.length<=500_000)
    const bytes=Buffer.from(sealed,'base64');check(bytes.length>28)
    const decipher=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12))
    decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(12,28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8')) as unknown
  }
  private mac(id:string,request:string,read:boolean):string{
    return createHmac('sha256',this.key).update(JSON.stringify(['phoenix-request-v1',id,request,read])).digest('hex')
  }
  private transact<T>(fn:()=>T):T{
    this.db.exec('BEGIN IMMEDIATE')
    try{const result=fn();this.db.exec('COMMIT');return result}catch(error){
      this.db.exec('ROLLBACK');throw error
    }
  }
  private get(id:string):DeviceRecord{
    check(pidPattern.test(id))
    const row=this.db.prepare('SELECT sealed FROM devices WHERE id=?').get(id)
    check(row)
    const value=this.open(row.sealed,'pairing:'+id)
    check(record(value)&&value.id===id&&typeof value.counter==='number'&&Number.isSafeInteger(value.counter)&&value.counter>=0)
    check(typeof value.requestCount==='number'&&Number.isSafeInteger(value.requestCount)&&value.requestCount>=0&&value.requestCount<=50000)
    check(typeof value.readCount==='number'&&Number.isSafeInteger(value.readCount)&&value.readCount>=0&&value.readCount<=4096)
    return value as unknown as DeviceRecord
  }
  private receipt(id:string,request:string,read:boolean):void{
    check(ridPattern.test(request))
    this.db.prepare('INSERT INTO receipts(device,request,read,mac) VALUES(?,?,?,?)').run(id,request,read?1:0,this.mac(id,request,read))
  }
  load():readonly PersistedPairing[]{
    return this.transact(()=>{
      const ids=this.db.prepare('SELECT id FROM devices LIMIT 33').all();check(ids.length<=32)
      return ids.map(({ id })=>{
        check(typeof id==='string')
        const value=this.get(id)
        const rows=this.db.prepare('SELECT request,read,mac FROM receipts WHERE device=? ORDER BY seq LIMIT 54097').all(id)
        check(rows.length===value.requestCount+value.readCount)
        const requests:string[]=[],reads:string[]=[]
        for(const row of rows){
          check(typeof row.request==='string'&&ridPattern.test(row.request)&&(row.read===0||row.read===1)&&typeof row.mac==='string'&&/^[0-9a-f]{64}$/u.test(row.mac))
          const read=row.read===1
          check(timingSafeEqual(Buffer.from(row.mac,'hex'),Buffer.from(this.mac(id,row.request,read),'hex')))
          ;(read?reads:requests).push(row.request)
        }
        check(requests.length===value.requestCount&&reads.length===value.readCount)
        const { requestCount:_,readCount:__,...device }=value
        return { ...device,requests,reads }
      })
    })
  }
  put(row:PersistedPairing):void{
    check(pidPattern.test(row.id)&&row.requests.length<=50000&&row.reads.length<=4096)
    const { requests,reads,...device }=row
    const value:DeviceRecord={ ...device,requestCount:requests.length,readCount:reads.length }
    this.transact(()=>{
      this.db.prepare('INSERT INTO devices(id,sealed) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed').run(row.id,this.seal(value,'pairing:'+row.id))
      this.db.prepare('DELETE FROM receipts WHERE device=?').run(row.id)
      for(const request of requests)this.receipt(row.id,request,false)
      for(const request of reads)this.receipt(row.id,request,true)
    })
  }
  advance(id:string,counter:number,requestId:string,read:boolean):void{
    this.transact(()=>{
      const value=this.get(id)
      check(Number.isSafeInteger(counter)&&counter>value.counter&&(read||value.requestCount<50000))
      this.receipt(id,requestId,read)
      value.counter=counter
      if(read){
        if(value.readCount===4096){
          this.db.prepare('DELETE FROM receipts WHERE seq=(SELECT seq FROM receipts WHERE device=? AND read=1 ORDER BY seq LIMIT 1)').run(id)
        }else value.readCount++
      }else value.requestCount++
      this.db.prepare('UPDATE devices SET sealed=? WHERE id=?').run(this.seal(value,'pairing:'+id),id)
    })
  }
  remove(id:string):void{this.db.prepare('DELETE FROM devices WHERE id=?').run(id)}
  clear():void{this.db.exec('DELETE FROM devices')}
  loadNavigation(id:string):NavigationState|undefined{
    const row=this.db.prepare('SELECT sealed FROM device_navigation WHERE device=?').get(id)
    if(!row)return undefined
    const value=this.open(row.sealed,'navigation:'+id)
    const part=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=256
    check(record(value)&&typeof value.allowed==='boolean'&&(value.switchedFrom===undefined||part(value.switchedFrom)))
    check(value.pending===undefined||(value.allowed&&record(value.pending)&&part(value.pending.from)&&part(value.pending.target)&&typeof value.pending.create==='boolean'))
    return value as unknown as NavigationState
  }
  saveNavigation(id:string,state:NavigationState):void{
    this.transact(()=>{this.get(id);this.writeNavigation(id,state)})
  }
  private writeNavigation(id:string,state:NavigationState):void{
    this.db.prepare('INSERT INTO device_navigation(device,sealed) VALUES(?,?) ON CONFLICT(device) DO UPDATE SET sealed=excluded.sealed').run(id,this.seal(state,'navigation:'+id))
  }
  switchNavigation(id:string,from:string,to:string,state:NavigationState):void{
    this.transact(()=>{
      const value=this.get(id),navigation=this.loadNavigation(id)
      check(value.session===from&&navigation?.allowed&&navigation.pending?.from===from&&navigation.pending.target===to)
      this.db.prepare('UPDATE devices SET sealed=? WHERE id=?').run(this.seal({ ...value,session:to,previous:from },'pairing:'+id),id)
      this.writeNavigation(id,state)
    })
  }
  gateway():RememberedGateway|undefined{
    const row=this.db.prepare('SELECT sealed FROM gateway WHERE id=1').get()
    if(!row)return undefined
    const value=this.open(row.sealed,'gateway-v1')
    check(record(value)&&typeof value.address==='string'&&typeof value.overlay==='boolean'&&typeof value.cert==='string'&&typeof value.key==='string')
    check(value.transport===undefined||(value.transport==='embedded'&&value.overlay===true&&privateAddress(value.address,true)&&!privateAddress(value.address,false)))
    return { address:value.address,overlay:value.overlay,cert:value.cert,key:value.key,...(value.transport==='embedded'?{ transport:'embedded' as const }:{}) }
  }
  setGateway(value:RememberedGateway):void{
    check(value.transport===undefined||(value.transport==='embedded'&&value.overlay===true&&privateAddress(value.address,true)&&!privateAddress(value.address,false)))
    this.transact(()=>this.writeGateway(value))
  }
  private writeGateway(value:RememberedGateway):void{
    this.db.prepare('INSERT INTO gateway(id,sealed) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed').run(this.seal(value,'gateway-v1'))
    this.db.exec('DELETE FROM gateway_migration')
  }
  private gatewayFingerprint(gateway:RememberedGateway):string{
    return createHash('sha256').update(JSON.stringify([gateway.address,gateway.overlay,gateway.cert,gateway.transport??'legacy'])).digest('hex')
  }
  private checkEmbedded(value:unknown):asserts value is RememberedGateway & { transport:'embedded' }{
    check(record(value)&&value.transport==='embedded'&&value.overlay===true&&typeof value.address==='string'
      &&privateAddress(value.address,true)&&!privateAddress(value.address,false)
      &&typeof value.cert==='string'&&value.cert.length>0&&value.cert.length<=16000
      &&typeof value.key==='string'&&value.key.length>0&&value.key.length<=16000)
  }
  /** Encrypted, source-bound migration state; never contains a new pairing or changes a grant. */
  pendingMigration():PendingGatewayMigration|undefined{
    const current=this.gateway()
    if(!current||current.transport==='embedded')return undefined
    const row=this.db.prepare('SELECT sealed FROM gateway_migration WHERE id=1').get()
    if(!row)return undefined
    const value=this.open(row.sealed,'gateway-migration-v1')
    check(record(value)&&typeof value.source==='string'&&typeof value.offer==='string'&&/^[a-zA-Z0-9_-]{43}$/u.test(value.offer))
    if(value.source!==this.gatewayFingerprint(current))return undefined
    this.checkEmbedded(value.target)
    check(value.target.address!==current.address&&Array.isArray(value.proven)&&value.proven.length<=32
      &&value.proven.every((id:unknown)=>typeof id==='string'&&pidPattern.test(id))&&new Set(value.proven).size===value.proven.length)
    return { offer:value.offer,source:value.source,target:value.target,proven:value.proven as string[] }
  }
  private putMigration(value:PendingGatewayMigration):void{
    this.db.prepare('INSERT INTO gateway_migration(id,sealed) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed')
      .run(this.seal(value,'gateway-migration-v1'))
  }
  /** Owner explicitly opted into migration. The old endpoint remains authoritative until a signed probe succeeds. */
  prepareMigration(target:RememberedGateway):PendingGatewayMigration{
    this.checkEmbedded(target)
    return this.transact(()=>{
      const source=this.gateway()
      check(source&&source.transport===undefined&&source.address!==target.address)
      const prior=this.pendingMigration()
      if(prior){
        check(prior.target.address===target.address&&prior.target.cert===target.cert&&prior.target.key===target.key)
        return prior
      }
      const next={ offer:randomBytes(32).toString('base64url'),source:this.gatewayFingerprint(source),target:{ ...target },proven:[] }
      this.putMigration(next)
      return next
    })
  }
  /** Only call after the same remembered device has authenticated through the new route. */
  proveMigration(id:string,offer:string):void{
    this.transact(()=>this.recordMigrationProof(id,offer))
  }
  private recordMigrationProof(id:string,offer:string):PendingGatewayMigration{
    const prior=this.pendingMigration(),device=this.get(id)
    check(prior&&prior.offer===offer&&device.expires>Date.now()&&Array.isArray(device.actions)&&device.actions.includes('session.read'))
    if(prior.proven.includes(id))return prior
    check(prior.proven.length<32)
    const next={ ...prior,proven:[...prior.proven,id] }
    this.putMigration(next)
    return next
  }
  /** Commit the new remembered endpoint only when every required device proves it.
   * Include persisted grants as well as the live registry (which may be replacing a session).
   * Proof and promotion share one transaction, without altering device keys or receipts.
   */
  acknowledgeMigration(id:string,offer:string,confirmed:readonly string[]):RememberedGateway|undefined{
    check(confirmed.length<=32&&confirmed.every(value=>pidPattern.test(value)))
    return this.transact(()=>this.completeMigration(this.recordMigrationProof(id,offer),confirmed))
  }
  /** After revocation or an empty remembered gateway, an ACK may no longer be
   * necessary. Only the already prepared and attached route can be promoted by the Host.
   */
  completeMigrationIfReady(offer:string,confirmed:readonly string[]):RememberedGateway|undefined{
    check(confirmed.length<=32&&confirmed.every(value=>pidPattern.test(value)))
    return this.transact(()=>{
      const state=this.pendingMigration()
      if(state?.offer!==offer)return
      return this.completeMigration(state,confirmed)
    })
  }
  private completeMigration(state:PendingGatewayMigration,confirmed:readonly string[]):RememberedGateway|undefined{
    const required=new Set(confirmed)
    const rows=this.db.prepare('SELECT id FROM devices LIMIT 33').all()
    check(rows.length<=32)
    for(const row of rows){
      check(typeof row.id==='string')
      if(this.get(row.id).expires>Date.now())required.add(row.id)
    }
    check(required.size<=32)
    if(![...required].every(device=>state.proven.includes(device)))return
    this.writeGateway(state.target)
    return state.target
  }
  clearMigration():void{this.db.exec('DELETE FROM gateway_migration')}
  clearGateway():void{this.transact(()=>{this.db.exec('DELETE FROM gateway_migration;DELETE FROM gateway;DELETE FROM devices')})}
}
