/** A content-free local browser rendezvous; prevents a managed restart opening another Phoenix tab. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@phoenix-ai/cordis'

const LEASE_MS=90_000
const OPENING_MS=15_000
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu
/** Persisted, content-free presence for one local desktop browser view. */
export interface WindowLeaseState {
  readonly primary?: string
  readonly seenAt?: number
  readonly openingUntil?: number
}
interface Store { load(): WindowLeaseState|undefined; save(value:WindowLeaseState):void }
type Decision='open'|'reused'|'opening'

function validState(value:unknown,now:number):WindowLeaseState|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const r=value as WindowLeaseState
  const primary=typeof r.primary==='string'&&ID.test(r.primary)&&typeof r.seenAt==='number'&&Number.isFinite(r.seenAt)
    &&r.seenAt<=now+5000&&now-r.seenAt<LEASE_MS
  const opening=typeof r.openingUntil==='number'&&Number.isFinite(r.openingUntil)&&r.openingUntil>now&&r.openingUntil<=now+OPENING_MS
  return { ...(primary?{ primary:r.primary,seenAt:r.seenAt }:{}),...(opening?{ openingUntil:r.openingUntil }:{}) }
}
/** Serialize launch reservations and confirm a single registered desktop browser. */
export class DesktopWindowLease {
  private state:WindowLeaseState
  private refresh=randomUUID()
  /** Unique Host lifetime; a changed generation requests a safe client reload. */
  readonly generation=randomUUID()
  private persistedAt=0
  constructor(private readonly store:Store,private readonly now:()=>number=Date.now){
    this.state=validState(store.load(),now())??{}
  }
  private current():WindowLeaseState {
    this.state=validState(this.state,this.now())??{}
    return this.state
  }
  private commit(force=false):void {
    const now=this.now()
    if(force||now-this.persistedAt>=10_000){this.store.save({ ...this.state });this.persistedAt=now}
  }
  /** Reuse the primary browser or reserve a new launch atomically.
   * @param refresh - Request refresh when the existing view is reused.
   * @returns The verified opener instruction.
   */
  requestOpen(refresh=true):Decision{
    const state=this.current()
    if(state.primary!==undefined){if(refresh)this.refresh=randomUUID();return 'reused'}
    if(state.openingUntil!==undefined)return 'opening'
    this.state={ openingUntil:this.now()+OPENING_MS };this.commit(true);return 'open'
  }
  /** Release this Host's unused opening reservation after a failed launch. */
  openFailed():void{
    if(this.current().primary===undefined){this.state={};this.commit(true)}
  }
  /** Renew a content-free browser heartbeat or reject a duplicate.
   * @param id - Opaque tab identity.
   * @returns Ownership and refresh tokens for the local view.
   */
  pulse(id:string):{ primary:boolean;generation:string;refresh:string }{
    if(!ID.test(id))throw Error('invalid browser identifier')
    const previous=this.current().primary
    if(previous===undefined||previous===id){
      this.state={ primary:id,seenAt:this.now() };this.commit(previous===undefined)
      return { primary:true,generation:this.generation,refresh:this.refresh }
    }
    return { primary:false,generation:this.generation,refresh:this.refresh }
  }
  /** Release only the currently registered browser identity.
   * @param id - Opaque tab identity.
   */
  release(id:string):void{
    if(this.current().primary===id){this.state={};this.commit(true)}
  }
}
function fileStore(path:string):Store {
  return {
    load(){
      try{return existsSync(path)?JSON.parse(readFileSync(path,'utf8')) as WindowLeaseState:undefined}catch{return undefined}
    },
    save(value){
      const temp=path+'.'+randomUUID()+'.tmp'
      try{mkdirSync(dirname(path),{ recursive:true });writeFileSync(temp,JSON.stringify(value),'utf8');renameSync(temp,path)}
      catch{try{unlinkSync(temp)}catch{/* only our own temp */}}
    },
  }
}
/** Accept only the canonical local origin with the explicit presence header.
 * @param remote - Socket peer address.
 * @param headers - Request headers.
 * @param port - Bound localhost port.
 * @returns Whether the presence request is local and same-origin.
 */
export function allowLocalWindowRequest(remote:string|undefined,headers:IncomingHttpHeaders,port:number):boolean {
  if(remote!=='127.0.0.1'&&remote!=='::1'&&remote!=='::ffff:127.0.0.1')return false
  const host=typeof headers.host==='string'?headers.host.toLowerCase():''
  if(host!=='127.0.0.1:'+String(port)&&host!=='localhost:'+String(port)&&host!=='[::1]:'+String(port))return false
  return headers.origin==='http://'+host&&headers['x-phoenix-desktop-window']==='1'
}
async function requestBody(req:IncomingMessage):Promise<Record<string,unknown>> {
  const chunks:Buffer[]=[]
  let size=0
  for await(const chunk of req as AsyncIterable<unknown>){
    let b:Buffer
    if(typeof chunk==='string')b=Buffer.from(chunk)
    else if(chunk instanceof Uint8Array)b=Buffer.from(chunk)
    else throw Error('invalid request chunk')
    size+=b.length
    if(size>512)throw Error('body too large')
    chunks.push(b)
  }
  const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid body')
  return value as Record<string,unknown>
}
function send(res:ServerResponse,status:number,value:object):void{
  res.writeHead(status,{ 'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff' })
  res.end(JSON.stringify(value))
}

/** Execute the same bounded, origin-checked HTTP protocol in Host and integration tests.
 * @param lease - Owner-local presence state.
 * @param port - Listener port.
 * @param req - Incoming HTTP request.
 * @param res - Outgoing bounded status response.
 */
export async function handleDesktopWindowRequest(lease:DesktopWindowLease,port:number,req:IncomingMessage,res:ServerResponse):Promise<void>{
  if(req.method!=='POST'||!allowLocalWindowRequest(req.socket.remoteAddress,req.headers,port)){send(res,403,{});return}
  try{
    const data=await requestBody(req)
    if(data.action==='reopen'){send(res,200,{ decision:lease.requestOpen() });return}
    if(typeof data.id!=='string'||!ID.test(data.id)){send(res,400,{});return}
    if(data.action==='pulse'){send(res,200,lease.pulse(data.id));return}
    if(data.action==='release'){lease.release(data.id);send(res,200,{ ok:true });return}
    send(res,400,{})
  }catch{send(res,400,{})}
}
/** Mount the lease only on the official local Windows supervisor and canonical port.
 * @param ctx - Host context with the bound web server.
 * @returns The registered lease or undefined outside the desktop surface.
 */
export function registerDesktopWindowLease(ctx:Context):DesktopWindowLease|undefined {
  if(process.platform!=='win32'||process.env.PHOENIX_UPDATE_SUPERVISED!=='1'
    ||ctx.webServer.port!==3080||!process.env.LOCALAPPDATA)return undefined
  const lease=new DesktopWindowLease(fileStore(join(process.env.LOCALAPPDATA,'Phoenix','desktop-window-3080.json')))
  const dispose=ctx.webServer.register({ kind:'exact',path:'/phoenix-desktop-window',
    handler:(req,res)=>handleDesktopWindowRequest(lease,3080,req,res) })
  ctx.effect(() => () => { dispose() }, 'web-app: single desktop window lease')
  return lease
}
