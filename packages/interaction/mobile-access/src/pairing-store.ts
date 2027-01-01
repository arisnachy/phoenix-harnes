import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'
import { chmodSync, lstatSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { privateAddress, type PairingStore, type PersistedPairing } from './protocol.ts'

export interface RememberedGateway { address:string; overlay:boolean; cert:string; key:string; transport?:'embedded' }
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
        'CREATE TABLE IF NOT EXISTS gateway(id INTEGER PRIMARY KEY CHECK(id=1),sealed TEXT NOT NULL);')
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
    this.db.prepare('INSERT INTO gateway(id,sealed) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed').run(this.seal(value,'gateway-v1'))
  }
  clearGateway():void{this.transact(()=>{this.db.exec('DELETE FROM gateway;DELETE FROM devices')})}
}
