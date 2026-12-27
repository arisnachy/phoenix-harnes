/** Native Strata session state for the current media lease only. No prompt text,
 * external destination, or cross-profile restoration. */
import { createHash,randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat,realpath,rm } from 'node:fs/promises'
import { isAbsolute,join,relative,sep } from 'node:path'

type Owner={ id:string;hash:string }
type Endpoint='/slots'|'/slots/0?action=save'|'/slots/0?action=restore'
type RelayIo=(endpoint:Endpoint,filename?:string)=>Promise<unknown>
export type StrataRelayCheckpoint={
  root:string
  filename:string
  owner:Owner
  tokens:number
  bytes:number
  sha256:string
  saveMs:number
}
const rec=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{}
const validOwner=(v:Owner)=>typeof v.id==='string'&&v.id.startsWith('strata:')&&/^[0-9a-f]{64}$/.test(v.hash)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const validName=(v:string)=>/^phoenix-relay-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bin$/.test(v)
function localBase(base:string) {
  const url=new URL(base)
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||!url.port||url.pathname!=='/v1'||url.search||url.hash) {
    throw Error('strata-relay-non-loopback')
  }
  return url
}
function nativeIo(base:string,signal:AbortSignal):RelayIo{
  const origin=localBase(base)
  return async(endpoint,filename)=>{
    const result=await fetch(new URL(endpoint,origin),{ redirect:'error',
      ...(filename===undefined?{}:{ method:'POST',headers:{ 'content-type':'application/json' },body:JSON.stringify({ filename }) }),
      signal:AbortSignal.any([signal,AbortSignal.timeout(60_000)]) })
    if(!result.ok)throw Error('strata-relay-http-'+result.status)
    const text=await result.text()
    if(text.length>16384)throw Error('strata-relay-response-too-large')
    return JSON.parse(text) as unknown
  }
}
async function safeRoot(root:string):Promise<string>{
  if(!isAbsolute(root))throw Error('strata-relay-invalid-directory')
  const info=await lstat(root)
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('strata-relay-invalid-directory')
  return await realpath(root)
}
function within(root:string,path:string):boolean{
  const rel=relative(root,path)
  return rel!==''&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel)
}
async function verifiedFile(root:string,filename:string,bytes:number,signal:AbortSignal){
  if(!validName(filename)||!positive(bytes))throw Error('strata-relay-invalid-receipt')
  const file=join(root,filename),info=await lstat(file)
  if(!info.isFile()||info.isSymbolicLink()||info.size!==bytes||!within(root,await realpath(file)))throw Error('strata-relay-invalid-file')
  const digest=createHash('sha256')
  for await(const chunk of createReadStream(file,{ signal })) {signal.throwIfAborted();digest.update(chunk)}
  return digest.digest('hex')
}
export async function saveRelayCheckpoint(
  root:string,base:string,owner:Owner,signal:AbortSignal,io?:RelayIo,
):Promise<StrataRelayCheckpoint|undefined>{
  signal.throwIfAborted()
  localBase(base)
  if(!validOwner(owner))throw Error('strata-relay-invalid-profile')
  const actualRoot=await safeRoot(root)
  const ask=io??nativeIo(base,signal)
  const slots=await ask('/slots')
  const slot=Array.isArray(slots)&&slots.length===1?rec(slots[0]):{}
  if(slot['id']!==0||slot['is_processing']!==false||!positive(slot['n_prompt_tokens'])||slot['n_prompt_tokens']<1024)return undefined
  const filename='phoenix-relay-'+randomUUID()+'.bin'
  const started=performance.now()
  const returned=rec(await ask('/slots/0?action=save',filename))
  if(returned['id_slot']!==0||returned['filename']!==filename||!positive(returned['n_saved'])||returned['n_saved']<1024||!positive(returned['n_written'])) {
    throw Error('strata-relay-invalid-save')
  }
  const bytes=returned['n_written'],tokens=returned['n_saved']
  const sha256=await verifiedFile(actualRoot,filename,bytes,signal)
  signal.throwIfAborted()
  return { root:actualRoot,filename,owner:{ ...owner },tokens,bytes,sha256,saveMs:performance.now()-started }
}
export async function restoreRelayCheckpoint(
  checkpoint:StrataRelayCheckpoint,base:string,owner:Owner,signal:AbortSignal,io?:RelayIo,
):Promise<number>{
  signal.throwIfAborted()
  localBase(base)
  if(!validOwner(owner)||owner.id!==checkpoint.owner.id||owner.hash!==checkpoint.owner.hash)throw Error('strata-relay-profile-changed')
  const root=await safeRoot(checkpoint.root)
  if(await verifiedFile(root,checkpoint.filename,checkpoint.bytes,signal)!==checkpoint.sha256)throw Error('strata-relay-file-changed')
  const ask=io??nativeIo(base,signal)
  const started=performance.now()
  const result=rec(await ask('/slots/0?action=restore',checkpoint.filename))
  if(result['id_slot']!==0||result['filename']!==checkpoint.filename||result['n_restored']!==checkpoint.tokens||result['n_read']!==checkpoint.bytes) {
    throw Error('strata-relay-invalid-restore')
  }
  signal.throwIfAborted()
  return performance.now()-started
}
export async function discardRelayCheckpoint(checkpoint:StrataRelayCheckpoint):Promise<void>{
  if(!validName(checkpoint.filename))throw Error('strata-relay-invalid-receipt')
  const root=await safeRoot(checkpoint.root),file=join(root,checkpoint.filename)
  const info=await lstat(file).catch((error)=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error})
  if(!info)return
  if(!info.isFile()||info.isSymbolicLink()||!within(root,await realpath(file)))throw Error('strata-relay-invalid-file')
  await rm(file)
}

type RelayHooks={
  stop():Promise<unknown>
  resume():Promise<unknown>
  current():{ baseUrl:string;owner:Owner }|undefined
  save(current:{ baseUrl:string;owner:Owner },signal:AbortSignal):Promise<StrataRelayCheckpoint|undefined>
  restore(checkpoint:StrataRelayCheckpoint,current:{ baseUrl:string;owner:Owner },signal:AbortSignal):Promise<unknown>
  discard(checkpoint:StrataRelayCheckpoint):Promise<void>
  notice?(phase:'save-failed'|'restore-failed'|'cleanup-failed'|'profile-changed'):void
}
/** A cache failure is an explicit cold-prefill fallback, never an alternate
 * profile. The existing owned lease remains held through recovery and cleanup. */
export function wrapRelayCheckpointHooks(hooks:RelayHooks,signal:AbortSignal){
  let checkpoint:StrataRelayCheckpoint|undefined
  const discard=async()=>{
    if(!checkpoint)return
    const previous=checkpoint;checkpoint=undefined
    try{await hooks.discard(previous)}catch{hooks.notice?.('cleanup-failed')}
  }
  return {
    stop:async()=>{
      const current=hooks.current()
      if(current){
        try{checkpoint=await hooks.save(current,signal)}catch{signal.throwIfAborted();hooks.notice?.('save-failed')}
      }
      try{signal.throwIfAborted();await hooks.stop()}catch(error){await discard();throw error}
    },
    resume:async()=>{
      try{
        await hooks.resume()
        if(!checkpoint)return
        const current=hooks.current()
        if(!current||current.owner.id!==checkpoint.owner.id||current.owner.hash!==checkpoint.owner.hash){
          hooks.notice?.('profile-changed');return
        }
        try{await hooks.restore(checkpoint,current,AbortSignal.timeout(90_000))}catch{hooks.notice?.('restore-failed')}
      }finally{await discard()}
    },
  }
}
