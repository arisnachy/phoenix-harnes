/** A content-free local browser rendezvous; prevents a managed restart opening another Phoenix tab. */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname, win32 } from 'node:path'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@phoenix-ai/cordis'

const LEASE_MS=90_000
const OPENING_MS=15_000
const MAX_OBSERVED_VIEWS=128
// Hidden Chromium views may not pulse for a minute or longer across a Host handoff.
const HANDOFF_MAX_AGE_MS=10*60_000
// A browser may remain suspended overnight or through a weekend. Only a verified
// managed replacement can use this history; an explicit launcher remains fresh-only.
const SUSPENDED_WINDOW_MAX_AGE_MS=7*24*60*60_000
const HANDOFF_CLAIM_MS=90_000
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu
/** Persisted, content-free presence for one local desktop browser view. */
export interface WindowLeaseState {
  readonly primary?: string
  readonly seenAt?: number
  readonly openingUntil?: number
}
interface Store { load(): WindowLeaseState|undefined; save(value:WindowLeaseState):void }
type Decision='open'|'reused'|'opening'
type BrowserFamily='chrome'|'edge'|'other'
function browserFamily(value:unknown):BrowserFamily{return value==='chrome'||value==='edge'?value:'other'}

function validState(value:unknown,now:number,maxAge=LEASE_MS):WindowLeaseState|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const r=value as WindowLeaseState
  const primary=typeof r.primary==='string'&&ID.test(r.primary)&&typeof r.seenAt==='number'&&Number.isFinite(r.seenAt)
    &&r.seenAt<=now+5000&&now-r.seenAt<maxAge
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
  private readonly observed=new Map<string,{ seenAt:number;browser:BrowserFamily }>()
  private recovery:{ id:string; until:number }|undefined
  private historicalOpeningUntil:number|undefined
  constructor(private readonly store:Store,private readonly now:()=>number=Date.now,options:{ managedHandoff?:boolean }={}){
    const saved=store.load(), stamp=now()
    this.state=validState(saved,stamp)??{}
    const historical=options.managedHandoff===true?validState(saved,stamp,SUSPENDED_WINDOW_MAX_AGE_MS):undefined
    if(historical?.primary!==undefined)this.recovery={ id:historical.primary,until:stamp+HANDOFF_CLAIM_MS }
    // A launch can create an actual browser tab that remains suspended before
    // its first heartbeat. Preserve this bounded evidence only on managed replacement.
    const attempted=saved?.openingUntil
    if(options.managedHandoff===true&&typeof attempted==='number'&&Number.isFinite(attempted)
      &&attempted<=stamp+OPENING_MS&&stamp-attempted<SUSPENDED_WINDOW_MAX_AGE_MS)this.historicalOpeningUntil=attempted
  }
  private recovering():string|undefined{
    if(this.recovery!==undefined&&this.recovery.until<=this.now())this.recovery=undefined
    return this.recovery?.id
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
    if(!refresh&&this.recovering()!==undefined)return 'reused'
    if(!refresh&&this.historicalOpeningUntil!==undefined
      &&this.now()-this.historicalOpeningUntil<SUSPENDED_WINDOW_MAX_AGE_MS)return 'opening'
    // A deliberate shortcut click can recover an actually closed/crashed view.
    this.recovery=undefined
    this.historicalOpeningUntil=undefined
    if(state.openingUntil!==undefined)return 'opening'
    this.state={ openingUntil:this.now()+OPENING_MS };this.commit(true);return 'open'
  }
  /** Release this Host's unused opening reservation after a failed launch. */
  openFailed():void{
    if(this.current().primary===undefined){this.historicalOpeningUntil=undefined;this.state={};this.commit(true)}
  }
  private pruneObserved():void{
    const now=this.now()
    for(const [id,row] of this.observed)if(now-row.seenAt>=LEASE_MS)this.observed.delete(id)
  }
  private observe(id:string,browser:BrowserFamily):void{
    this.pruneObserved();this.observed.delete(id)
    this.observed.set(id,{ seenAt:this.now(),browser })
    if(this.observed.size>MAX_OBSERVED_VIEWS){
      for(const existing of this.observed.keys()){
        if(existing!==this.state.primary){this.observed.delete(existing);break}
      }
    }
  }
  /** Aggregate recent PHOENIX heartbeats only, never other URLs or physical windows. */
  presenceStatus():{
    schema:'phoenix.desktop-presence.v1'
    recentViews:number
    primaryViews:number
    duplicateViews:number
    byBrowser:Record<BrowserFamily,number>
    physicalWindowCount:null
    exactTotal:false
    recentSeconds:number
  }{
    this.pruneObserved()
    const primary=this.current().primary
    const primaryViews=primary!==undefined&&this.observed.has(primary)?1:0
    const byBrowser={ chrome:0,edge:0,other:0 }
    for(const row of this.observed.values())byBrowser[row.browser]++
    return { schema:'phoenix.desktop-presence.v1',recentViews:this.observed.size,primaryViews,
      duplicateViews:this.observed.size-primaryViews,byBrowser,physicalWindowCount:null,exactTotal:false,recentSeconds:LEASE_MS/1000 }
  }
  /** Renew a content-free browser heartbeat or reject a duplicate.
   * @param id - Opaque tab identity.
   * @returns Ownership and refresh tokens for the local view.
   */
  pulse(id:string,browser:BrowserFamily='other'):{ primary:boolean;generation:string;refresh:string }{
    if(!ID.test(id))throw Error('invalid browser identifier')
    this.observe(id,browserFamily(browser))
    const previous=this.current().primary
    const recovering=this.recovering()
    if(previous===undefined&&recovering!==undefined&&recovering!==id){
      return { primary:false,generation:this.generation,refresh:this.refresh }
    }
    if(previous===undefined||previous===id){
      this.recovery=undefined
      this.historicalOpeningUntil=undefined
      this.state={ primary:id,seenAt:this.now() };this.commit(previous===undefined)
      return { primary:true,generation:this.generation,refresh:this.refresh }
    }
    return { primary:false,generation:this.generation,refresh:this.refresh }
  }
  /** Release only the currently registered browser identity.
   * @param id - Opaque tab identity.
   */
  release(id:string):void{
    this.observed.delete(id)
    const previous=this.current().primary, recovering=this.recovering()
    if(recovering===id)this.recovery=undefined
    if(previous===id||(previous===undefined&&recovering===id)){this.state={};this.commit(true)}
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
    if(data.action==='status'){send(res,200,lease.presenceStatus());return}
    if(typeof data.id!=='string'||!ID.test(data.id)){send(res,400,{});return}
    if(data.action==='pulse'){send(res,200,lease.pulse(data.id,browserFamily(data.browser)));return}
    if(data.action==='release'){lease.release(data.id);send(res,200,{ ok:true });return}
    send(res,400,{})
  }catch{send(res,400,{})}
}
function record(value:unknown):Record<string,unknown>|undefined{
  return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined
}
function recentTimestamp(value:unknown,now:number,maxAge:number):value is string{
  if(typeof value!=='string')return false
  const stamp=Date.parse(value)
  return Number.isFinite(stamp)&&stamp<=now+5000&&now-stamp<maxAge
}
function runtimePath(value:unknown):string|undefined{
  return typeof value==='string'&&win32.isAbsolute(value)?win32.resolve(value).toLowerCase():undefined
}
/** A verified managed replacement, including a late browser registration after the same Host became healthy.
 * @param activeRecord - Git-private active runtime receipt.
 * @param updateState - Git-private update state.
 * @param actualRoot - Exact supervisor-provided runtime root.
 * @param now - Current clock in milliseconds.
 * @param launch - Current Host identity and startup clock, required after health attestation.
 * @returns Whether a bounded historical browser lease may be recovered.
 */
export function isManagedDesktopHandoff(activeRecord:unknown,updateState:unknown,actualRoot:string,now:number,
  launch?:{ pid:number;startedAt:number }):boolean{
  const active=record(activeRecord),state=record(updateState)
  if(active?.schema!==1||typeof active.target!=='string'||!/^[a-f0-9]{40}$/iu.test(active.target)||!state)return false
  const root=runtimePath(actualRoot),prior=runtimePath(active.previousHealthyPath)
  if(root===undefined||root!==runtimePath(active.path)||prior===undefined||prior===root
    ||!recentTimestamp(active.activatedAt,now,HANDOFF_MAX_AGE_MS)||!recentTimestamp(state.at,now,15*60_000))return false
  const restarting=state.status==='restarting'&&state.phase==='restart'&&state.target===active.target
  // The supervisor writes the initial activation record without a healthyAt key,
  // not necessarily with null. Do not mistake a missing key for a cold launch.
  if(active.healthyAt===undefined||active.healthyAt===null)return restarting
  const committed=state.status==='current'&&state.phase==='idle'&&state.current===active.target
  if((!restarting&&!committed)||!launch||!Number.isSafeInteger(launch.pid)||launch.pid<=0||active.hostPid!==launch.pid
    ||!Number.isFinite(launch.startedAt)||launch.startedAt>now+5000||!recentTimestamp(active.healthyAt,now,HANDOFF_MAX_AGE_MS)
    ||record(active.launchIdentity)?.sourceHead!==active.target)return false
  // The same Host can register after the supervisor's 60-second healthy timer.
  // Tie the activation to this exact process startup, not merely a recent update.
  const activation=Date.parse(active.activatedAt),healthy=Date.parse(active.healthyAt)
  return activation<=launch.startedAt+5000&&launch.startedAt-activation<=90_000&&healthy>=launch.startedAt-5000
}
function managedHandoff():boolean{
  const install=process.env.PHOENIX_INSTALL_ROOT,runtime=process.env.PHOENIX_RUNTIME_ROOT
  if(!install||!runtime)return false
  try{
    // Standard installations expose the Git-private control directory directly.
    // Avoid a subprocess timeout under heavy startup load; worktrees retain rev-parse.
    let common=join(install,'.git')
    if(!existsSync(join(common,'phoenix-active-runtime.json'))){
      const query=spawnSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{
        cwd:install,encoding:'utf8',windowsHide:true,timeout:1500,stdio:['ignore','pipe','ignore'],
      })
      if(query.status!==0||!query.stdout.trim())return false
      common=query.stdout.trim()
    }
    const active:unknown=JSON.parse(readFileSync(join(common,'phoenix-active-runtime.json'),'utf8'))
    const update:unknown=JSON.parse(readFileSync(join(common,'phoenix-update-state.json'),'utf8'))
    const now=Date.now()
    return isManagedDesktopHandoff(active,update,runtime,now,{ pid:process.pid,startedAt:now-Math.round(process.uptime()*1000) })
  }catch{return false}
}
/** Mount the lease only on the official local Windows supervisor and canonical port.
 * @param ctx - Host context with the bound web server.
 * @returns The registered lease or undefined outside the desktop surface.
 */
export function registerDesktopWindowLease(ctx:Context):DesktopWindowLease|undefined {
  if(process.platform!=='win32'||process.env.PHOENIX_UPDATE_SUPERVISED!=='1'
    ||ctx.webServer.port!==3080||!process.env.LOCALAPPDATA)return undefined
  const managed=managedHandoff()
  if(managed)console.log('dsh web: verified managed desktop handoff')
  const lease=new DesktopWindowLease(fileStore(join(process.env.LOCALAPPDATA,'Phoenix','desktop-window-3080.json')),Date.now,
    { managedHandoff:managed })
  const dispose=ctx.webServer.register({ kind:'exact',path:'/phoenix-desktop-window',
    handler:(req,res)=>handleDesktopWindowRequest(lease,3080,req,res) })
  ctx.effect(() => () => { dispose() }, 'web-app: single desktop window lease')
  return lease
}
