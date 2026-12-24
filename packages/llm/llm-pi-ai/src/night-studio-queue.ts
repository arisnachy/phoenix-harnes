/** Durable opt-in production queue. No timers, model calls, or alternate GPU
 * engine: drive one verified episode checkpoint through the existing renderer. */
import { createHash,randomUUID } from 'node:crypto'
import { lstat,mkdir,readFile,realpath } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { withFileLock,writeFileAtomic } from '@phoenix-ai/dsh-atomic-write'
import { advanceStoredEpisode,readStoredEpisodeCheckpoint,type EpisodeKey,type EpisodeRenderJob } from './video-episode-ledger.js'

const hex=/^[a-f0-9]{64}$/u,slug=/^[a-z0-9][a-z0-9_-]{0,63}$/u
const absent=(e:unknown)=>(e as NodeJS.ErrnoException|undefined)?.code==='ENOENT'
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)

export interface NightStudioWindow { timeZone:string;start:string;end:string }
export interface NightStudioConfig { window:NightStudioWindow;enabled:boolean }
export interface NightStudioEntry extends EpisodeKey {
  id:string
  planSha:string
  state:'ready'|'blocked'|'complete'
  completed:number
  total:number
  reason?:'plan-changed'|'checkpoint-invalid'|'render-failed'|'no-progress'|'master-review-required'
}
interface Claim { id:string;entryId:string;pid:number }
export interface NightStudioQueue extends NightStudioConfig {
  version:1
  owner:string
  entries:NightStudioEntry[]
  claim?:Claim
}

function minutes(value:string):number {
  if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/u.test(value))throw Error('Horario de estudio inválido.')
  return Number(value.slice(0,2))*60+Number(value.slice(3))
}
function windowClock(w:NightStudioWindow){
  const start=minutes(w.start),end=minutes(w.end)
  if(start===end||typeof w.timeZone!=='string'||!w.timeZone||w.timeZone.length>100)throw Error('Ventana del estudio inválida.')
  const formatter=new Intl.DateTimeFormat('en-GB',{ timeZone:w.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23' })
  return (at:number)=>{
    const parts=formatter.formatToParts(new Date(at))
    const m=Number(parts.find(p=>p.type==='hour')?.value)*60+Number(parts.find(p=>p.type==='minute')?.value)
    return start<end?m>=start&&m<end:m>=start||m<end
  }
}
/** Resolve real instants in the configured IANA zone, including midnight,
 * skipped DST minutes and repeated local hours, without scheduling a timer.
 * @param window - Local half-open time window.
 * @param now - Epoch milliseconds.
 * @returns Current admission and the next real eligible instant.
 */
export function nightStudioWindowState(window:NightStudioWindow,now:number):{ open:boolean;nextEligibleAt:number }{
  if(!Number.isFinite(now))throw Error('Reloj inválido.')
  const open=windowClock(window)
  if(open(now))return { open:true,nextEligibleAt:now }
  const first=(Math.floor(now/60000)+1)*60000
  // Scan actual instants rather than guessing offsets; even a skipped day
  // resolves within this bounded interval.
  for(let at=first;at<=first+3*86400000;at+=60000)if(open(at))return { open:false,nextEligibleAt:at }
  throw Error('No se pudo resolver el siguiente horario local.')
}

function ownerHash(owner:string):string {
  if(typeof owner!=='string'||!owner.trim()||owner.length>256||owner.includes('\0'))throw Error('Dueño de cola inválido.')
  return digest(owner)
}
function idFor(key:EpisodeKey,planSha:string):string { return digest(JSON.stringify([key.seriesId,key.episode,planSha])) }
function validKey(key:EpisodeKey):boolean { return typeof key.seriesId==='string'&&slug.test(key.seriesId)&&Number.isSafeInteger(key.episode)&&key.episode>0 }
async function queueFile(workspace:string,owner:string,create:boolean):Promise<string|undefined>{
  let root=await realpath(resolve(workspace))
  for(const part of ['.artifacts','series','night-studio-v1']){
    const path=join(root,part)
    if(create)await mkdir(path,{ mode:0o700 }).catch((e:unknown)=>{if((e as NodeJS.ErrnoException|undefined)?.code!=='EEXIST')throw e})
    const st=await lstat(path).catch((e:unknown)=>{if(!create&&absent(e))return undefined;throw e})
    if(!st)return undefined
    if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path)throw Error('Ruta de estudio insegura.')
    root=path
  }
  return join(root,ownerHash(owner)+'.json')
}
function configOk(c:NightStudioConfig):void {
  if(typeof c.enabled!=='boolean'||!object(c.window))throw Error('Configuración de estudio inválida.')
  windowClock(c.window)
}
async function readQueue(file:string,owner:string):Promise<NightStudioQueue|undefined>{
  const st=await lstat(file).catch((e:unknown)=>{if(absent(e))return undefined;throw e})
  if(!st)return undefined
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>512*1024||await realpath(file)!==file)throw Error('Cola de estudio insegura.')
  const v:unknown=JSON.parse(await readFile(file,'utf8'))
  if(!object(v)||v.version!==1||v.owner!==ownerHash(owner)||!Array.isArray(v.entries)||v.entries.length>256)
    throw Error('Cola de estudio inválida.')
  const q=v as unknown as NightStudioQueue
  configOk(q)
  if(q.entries.some(e=>!object(e)||!validKey(e)||typeof e.planSha!=='string'||!hex.test(e.planSha)||e.id!==idFor(e,e.planSha)
    ||!['ready','blocked','complete'].includes(e.state)||!Number.isSafeInteger(e.completed)||!Number.isSafeInteger(e.total)
    ||e.total<1||e.total>240||e.completed<0||e.completed>e.total||(e.state==='complete'&&e.completed!==e.total)
    ||(e.state==='blocked')!==(e.reason!==undefined)
    ||e.reason!==undefined&&!['plan-changed','checkpoint-invalid','render-failed','no-progress','master-review-required'].includes(e.reason))
    ||new Set(q.entries.map(e=>e.id)).size!==q.entries.length)throw Error('Entradas de estudio inválidas.')
  if(q.claim!==undefined&&(!object(q.claim)||typeof q.claim.id!=='string'||!Number.isSafeInteger(q.claim.pid)
    ||q.claim.pid<1||!q.entries.some(e=>e.id===q.claim?.entryId&&e.state==='ready')))throw Error('Reserva de estudio inválida.')
  return q
}
async function save(file:string,q:NightStudioQueue):Promise<void>{
  await writeFileAtomic(file,JSON.stringify(q),{ mode:0o600,dirMode:0o700 })
}
async function requireFile(workspace:string,owner:string):Promise<string>{
  const path=await queueFile(workspace,owner,false)
  if(!path)throw Error('Configura primero el estudio.')
  return path
}
async function requireQueue(file:string,owner:string):Promise<NightStudioQueue>{
  const q=await readQueue(file,owner)
  if(!q)throw Error('Configura primero el estudio.')
  return q
}

/** Read the owner-scoped queue without creating a file or accepting work.
 * @param workspace - Authorized workspace.
 * @param owner - Exact caller/session owner.
 * @returns Persisted queue, or absent.
 */
export async function readNightStudioQueue(workspace:string,owner:string):Promise<NightStudioQueue|undefined>{
  const file=await queueFile(workspace,owner,false)
  return file?await readQueue(file,owner):undefined
}

/** Commit a host-authorized configuration. Disabling stops admission of the
 * next checkpoint; it never kills an active native shot.
 * @param workspace - Authorized workspace.
 * @param owner - Exact caller/session owner.
 * @param config - Explicitly approved schedule and enablement.
 * @returns Durable current queue.
 */
export async function configureNightStudio(workspace:string,owner:string,config:NightStudioConfig):Promise<NightStudioQueue>{
  configOk(config)
  const file=await queueFile(workspace,owner,true)
  if(!file)throw Error('No se pudo crear la cola.')
  return await withFileLock(file,async()=>{
    const previous=await readQueue(file,owner)
    const q:NightStudioQueue={ version:1,owner:ownerHash(owner),entries:previous?.entries??[],
      ...(previous?.claim?{ claim:previous.claim }:{}),enabled:config.enabled,window:{ ...config.window } }
    await save(file,q)
    return q
  })
}

/** Queue a saved immutable episode reference, never author a plan.
 * @param workspace - Authorized workspace.
 * @param owner - Exact caller/session owner.
 * @param key - Existing episode.
 * @returns Exact deduplicated queue entry.
 */
export async function enqueueNightStudioEpisode(workspace:string,owner:string,key:EpisodeKey):Promise<NightStudioEntry>{
  const file=await requireFile(workspace,owner)
  return await withFileLock(file,async()=>{
    const q=await requireQueue(file,owner),checkpoint=await readStoredEpisodeCheckpoint(workspace,key)
    if(!checkpoint||checkpoint.status.requiresNativeAudio||checkpoint.status.blockedShot)throw Error('Falta un plan guardado válido.')
    const { planSha,status }=checkpoint,id=idFor(key,planSha)
    const previous=q.entries.find(e=>e.id===id)
    if(previous)return previous
    if(q.entries.length>=256)throw Error('Cola de producción llena.')
    // A newer explicit revision does not replace an actively claimed one.
    if(q.entries.some(e=>e.seriesId===key.seriesId&&e.episode===key.episode&&e.id===q.claim?.entryId))
      throw Error('La revisión anterior aún está activa.')
    const entry:NightStudioEntry={ ...key,id,planSha,state:status.finishWarning?'blocked':status.state==='complete'?'complete':'ready',
      completed:status.completed,total:status.total,...(status.finishWarning?{ reason:'master-review-required' as const }:{}) }
    q.entries.push(entry)
    await save(file,q)
    return entry
  })
}
/** Resume an explicitly cleared blocker without changing the saved revision.
 * @param workspace - Authorized workspace.
 * @param owner - Exact caller/session owner.
 * @param entryId - Exact previously blocked entry.
 * @returns The same entry, refreshed from the actual saved checkpoint.
 */
export async function resumeNightStudioEpisode(workspace:string,owner:string,entryId:string):Promise<NightStudioEntry>{
  const file=await requireFile(workspace,owner)
  return await withFileLock(file,async()=>{
    const q=await requireQueue(file,owner)
    const entry=q.entries.find(e=>e.id===entryId)
    if(!entry||entry.state!=='blocked'||q.claim?.entryId===entryId)throw Error('No hay bloqueo de producción reanudable.')
    const checkpoint=await readStoredEpisodeCheckpoint(workspace,entry)
    if(!checkpoint||checkpoint.planSha!==entry.planSha||checkpoint.status.requiresNativeAudio||checkpoint.status.blockedShot
      ||checkpoint.status.finishWarning||checkpoint.status.completed<entry.completed||checkpoint.status.total!==entry.total)
      throw Error('El bloqueo requiere revisión explícita; se conserva el plan.')
    entry.completed=checkpoint.status.completed
    entry.state=checkpoint.status.state==='complete'?'complete':'ready'
    delete entry.reason
    await save(file,q)
    return entry
  })
}

type Render=(plan:EpisodeRenderJob)=>Promise<Buffer|{ completed:number;total:number;master?:string;finishWarning?:string }>
interface TickDeps {
  now:()=>number
  /** Existing admission/Guardian owner, not a model-supplied hardware override. */
  admit:()=>Promise<boolean>
  /** Existing manager-owned generateLocalH3 path. */
  render:Render
  signal:AbortSignal
  singularity?:boolean
  /** Test seam; production recovers only a definitely dead OS process. */
  definitelyDead?:(pid:number)=>boolean
}
type TickResult=
  |{ status:'paused'|'empty'|'busy'|'admission-deferred' }
  |{ status:'outside-window';nextEligibleAt:number }
  |{ status:'checkpoint'|'blocked';entry:NightStudioEntry }
function processDead(pid:number):boolean{
  if(pid===process.pid)return false
  try{process.kill(pid,0);return false}catch(e){return (e as NodeJS.ErrnoException|undefined)?.code==='ESRCH'}
}
type Selection={ claim:Claim;entry:NightStudioEntry;before:number }|TickResult

/** One production turn for the existing scheduler/job driver. No timer,
 * background task, or wake is installed. A host must authorize every drive.
 * @param workspace - Authorized workspace.
 * @param owner - Exact caller/session owner.
 * @param deps - Trusted clock, existing GPU admission and native episode renderer.
 * @returns Verified checkpoint, blocked reason, or deferred admission.
 */
export async function advanceNightStudioTick(workspace:string,owner:string,deps:TickDeps):Promise<TickResult>{
  deps.signal.throwIfAborted()
  const file=await requireFile(workspace,owner)
  const selected=await withFileLock(file,async():Promise<Selection>=>{
    const q=await requireQueue(file,owner)
    if(q.claim){
      if(!(deps.definitelyDead??processDead)(q.claim.pid))return { status:'busy' }
      // Recover only after proving the prior owner is gone. The actual native
      // admission still runs before any new render, including orphan protection.
      delete q.claim
      await save(file,q)
    }
    if(!q.enabled)return { status:'paused' }
    const w=nightStudioWindowState(q.window,deps.now())
    if(!w.open)return { status:'outside-window',nextEligibleAt:w.nextEligibleAt }
    const entry=q.entries.find(e=>e.state==='ready')
    if(!entry)return { status:'empty' }
    let checkpoint
    try{checkpoint=await readStoredEpisodeCheckpoint(workspace,entry)}catch{
      entry.state='blocked';entry.reason='checkpoint-invalid'
      await save(file,q)
      return { status:'blocked',entry }
    }
    if(!checkpoint||checkpoint.planSha!==entry.planSha||checkpoint.status.requiresNativeAudio||checkpoint.status.blockedShot
      ||checkpoint.status.completed<entry.completed||checkpoint.status.total!==entry.total){
      entry.state='blocked';entry.reason=checkpoint?.planSha===entry.planSha?'checkpoint-invalid':'plan-changed'
      await save(file,q)
      return { status:'blocked',entry }
    }
    entry.completed=checkpoint.status.completed
    if(checkpoint.status.state==='complete'){
      if(checkpoint.status.finishWarning){entry.state='blocked';entry.reason='master-review-required'}
      else entry.state='complete'
      await save(file,q)
      return { status:entry.state==='blocked'?'blocked':'checkpoint',entry }
    }
    const claim={ id:randomUUID(),entryId:entry.id,pid:process.pid }
    q.claim=claim
    await save(file,q)
    return { claim,entry:{ ...entry },before:entry.completed }
  })
  if('status' in selected)return selected
  const { claim,entry,before }=selected
  let result:TickResult={ status:'admission-deferred' }
  try{
    const admitted=await deps.admit()
    deps.signal.throwIfAborted()
    if(!admitted)return result
    // Pause/configuration can be committed while the current shot is active.
    // Recheck before dispatch; after this boundary, only native checkpoint or
    // explicit outer cancellation can stop the shot.
    const latest=await requireQueue(file,owner)
    if(latest.claim?.id!==claim.id)throw Error('La reserva cambió.')
    if(!latest.enabled){result={ status:'paused' };return result}
    const w=nightStudioWindowState(latest.window,deps.now())
    if(!w.open){result={ status:'outside-window',nextEligibleAt:w.nextEligibleAt };return result}
    await advanceStoredEpisode(workspace,entry,undefined,deps.signal,deps.render,{
      finish:false,expectedPlanSha:entry.planSha,...(deps.singularity===undefined?{}:{ singularity:deps.singularity }),
    })
    const completed=await readStoredEpisodeCheckpoint(workspace,entry)
    if(!completed||completed.planSha!==entry.planSha||completed.status.completed<before||completed.status.total!==entry.total){
      entry.state='blocked';entry.reason='checkpoint-invalid';result={ status:'blocked',entry }
    }else{
      entry.completed=completed.status.completed
      if(completed.status.finishWarning){entry.state='blocked';entry.reason='master-review-required';result={ status:'blocked',entry }}
      else if(completed.status.state==='complete'){entry.state='complete';result={ status:'checkpoint',entry }}
      else if(entry.completed>before)result={ status:'checkpoint',entry }
      else{entry.state='blocked';entry.reason='no-progress';result={ status:'blocked',entry }}
    }
  }catch{
    if(deps.signal.aborted)throw deps.signal.reason
    entry.state='blocked';entry.reason='render-failed';result={ status:'blocked',entry }
  }finally{
    await withFileLock(file,async()=>{
      const q=await requireQueue(file,owner)
      if(q.claim?.id!==claim.id)throw Error('La reserva cambió; se conserva el trabajo original.')
      if(result.status==='checkpoint'||result.status==='blocked'){
        const index=q.entries.findIndex(e=>e.id===entry.id)
        if(index<0)throw Error('No se encontró la producción guardada.')
        q.entries[index]=entry
      }
      delete q.claim
      await save(file,q)
    })
  }
  return result
}
