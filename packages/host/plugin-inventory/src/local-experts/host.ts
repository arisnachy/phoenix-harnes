import type { LocalModelRuntimeManager } from '../local-model/manager.ts'
import type { ExpertId,ExpertModality,ExpertRequest } from './contracts.ts'
import type { DigitalEcg } from './ecg-contract.ts'
import { expertResourceProfile,type probeExpertGpu } from './hardware.ts'
import { expertFingerprint,loadQualification,saveQualification,type ExpertQualificationBinding,type ExpertQualificationReceipt } from './qualification.ts'
import { validateExpertRequest } from './registry.ts'
import { runExpertGpuTurn } from './runner.ts'

export type ExpertPayload=
  | { kind:'medical';question:string;images:readonly { mime:'image/png'|'image/jpeg'|'image/webp';bytes:Buffer }[];documentText?:string;pdf?:Buffer }
  | { kind:'segment';volume:Buffer }
  | { kind:'ecg';digital:DigitalEcg }
  | { kind:'ecg-image';image:{ mime:'image/png'|'image/jpeg'|'image/webp';bytes:Buffer } }
  | { kind:'music';description:string;seconds:number;seed:number;originalLyrics?:string;vocalLanguage?:string }
export type HostExpertCall={ request:ExpertRequest;payload:ExpertPayload }
export type HostExpertResult=
  | { kind:'medical';text:string;medicalUse:'research-support-only';outputHash:string }
  | { kind:'segment';mask:Buffer;receipt:Record<string,unknown>;outputHash:string }
  | { kind:'ecg';result:Record<string,unknown>;report:Buffer;outputHash:string }
  | { kind:'ecg-image';result:Record<string,unknown>;report:Buffer;outputHash:string }
  | { kind:'music';audio:Buffer;receipt:Record<string,unknown>;outputHash:string }

type ExpertOwner={ id:string;profileHash:string;running:boolean }
type GpuEvidence=NonNullable<Awaited<ReturnType<typeof probeExpertGpu>>>
type Prepared={ inputHash:string;execute(signal:AbortSignal):Promise<HostExpertResult> }
type PreparedPair={
  fixtureInputHash:string
  requestInputHash:string
  execute(signal:AbortSignal,checkFixture:(result:HostExpertResult)=>void):Promise<{ qualified:HostExpertResult;value:HostExpertResult }>
}
export interface LocalExpertHostDeps {
  root:string
  owner():Promise<ExpertOwner|undefined>
  gpu(signal:AbortSignal):Promise<GpuEvidence|undefined>
  identity(id:ExpertId,signal:AbortSignal):Promise<string>
  manager():Promise<Pick<LocalModelRuntimeManager,'withOwnedMemoryTurn'>>
  prepare(call:HostExpertCall,signal:AbortSignal):Promise<Prepared>
  preparePair?(fixture:HostExpertCall,request:HostExpertCall,signal:AbortSignal):Promise<PreparedPair|undefined>
  /** Fixed, Host-created fixtures only; never a model/user-provided qualification payload. */
  fixture(id:ExpertId,modality:ExpertModality):HostExpertCall|undefined|Promise<HostExpertCall|undefined>
}
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const sameOwner=(a:ExpertOwner,b:ExpertOwner|undefined):boolean=>b?.id===a.id&&b.profileHash===a.profileHash&&b.running

function readyCapability(call:HostExpertCall) {
  return [{ expertId:call.request.expertId,status:'qualified' as const,assets:[] }]
}
function assertPayload(call:HostExpertCall):void {
  const { request:r,payload:p }=call
  const admission=validateExpertRequest(r,readyCapability(call))
  if(!admission.ok) throw Error('expert-invalid-request:'+admission.reason)
  let valid=false
  switch(r.expertId) {
    case 'medgemma-fast':case 'medgemma-image':
      valid=p.kind==='medical'&&typeof p.question==='string'&&Array.isArray(p.images)
        &&((r.modality==='image'&&p.images.length===r.attachments.length&&p.documentText===undefined&&p.pdf===undefined)
          ||(r.modality==='text'&&p.images.length===0&&p.documentText===undefined&&p.pdf===undefined)
          ||(r.modality==='document'&&p.images.length===0&&r.attachments.length===1&&((typeof p.documentText==='string'&&p.pdf===undefined)||(p.documentText===undefined&&Buffer.isBuffer(p.pdf)))))
      break
    case 'anatomy-segment':valid=p.kind==='segment'&&Buffer.isBuffer(p.volume)&&r.attachments.length===1;break
    case 'ecg-signal':valid=false;break
    case 'ecg-image':valid=r.attachments.length===1&&((r.modality==='image'&&p.kind==='ecg-image'&&Buffer.isBuffer(p.image?.bytes)&&['image/png','image/jpeg','image/webp'].includes(p.image.mime))||(r.modality==='ecg-signal'&&p.kind==='ecg'));break
    case 'music-original':valid=p.kind==='music'&&r.attachments.length===0;break
  }
  if(!valid) throw Error('expert-invalid-payload')
}

function configHash(id:ExpertId):string {
  const options=expertResourceProfile(id)
  // Bump the adapter contract identity when any fixed launch/quality policy changes.
  return expertFingerprint(id==='music-original'?'local-experts-music-clock-v2':'local-experts-adapter-contract-v1',id,JSON.stringify(options))
}
const capabilityPairs:readonly [ExpertId,ExpertModality][]=[
  ['anatomy-segment','ct-volume'],['anatomy-segment','mr-volume'],['ecg-image','image'],['ecg-image','ecg-signal'],['music-original','text'],
]

/** Host-owned non-RPC service. The language model cannot set qualification or choose a remote adapter. */
export class LocalExpertHost {
  private readonly deps:LocalExpertHostDeps
  private readonly pendingQualification=new Map<string,Promise<ExpertQualificationReceipt>>()
  constructor(deps:LocalExpertHostDeps) {this.deps=deps}
  private async binding(id:ExpertId,modality:ExpertModality,signal:AbortSignal) {
    signal.throwIfAborted()
    const owner=await this.deps.owner()
    const gpu=await this.deps.gpu(signal)
    if(!owner?.running||!hash(owner.profileHash)) throw Error('expert-base-profile-not-ready')
    if(!gpu) throw Error('expert-hardware-not-verified')
    const runtimeHash=await this.deps.identity(id,signal)
    if(!hash(runtimeHash)) throw Error('expert-runtime-not-verified')
    const binding:ExpertQualificationBinding={ expertId:id,modality,runtimeHash,configHash:configHash(id),
      hardwareHash:gpu.hardwareHash,baseProfileHash:expertFingerprint(owner.id,owner.profileHash) }
    return { binding,owner,gpu }
  }

  async status(signal:AbortSignal) {
    const result:{ expertId:ExpertId;modality:ExpertModality;qualification:'unqualified'|'gpu-worker'|'desktop' }[]=[]
    const owner=await this.deps.owner().catch(()=>undefined)
    const gpu=await this.deps.gpu(signal).catch(()=>undefined)
    const identities=new Map<ExpertId,string>()
    for(const [expertId,modality] of capabilityPairs){
      signal.throwIfAborted()
      try{
        if(!owner||!hash(owner.profileHash)||!gpu)throw Error('expert-runtime-not-ready')
        let runtimeHash=identities.get(expertId)
        if(runtimeHash===undefined){
          runtimeHash=await this.deps.identity(expertId,signal)
          identities.set(expertId,runtimeHash)
        }
        if(!hash(runtimeHash))throw Error('expert-runtime-not-verified')
        const binding:ExpertQualificationBinding={ expertId,modality,runtimeHash,configHash:configHash(expertId),
          hardwareHash:gpu.hardwareHash,baseProfileHash:expertFingerprint(owner.id,owner.profileHash) }
        const receipt=await loadQualification(this.deps.root,binding,'gpu-worker')
        result.push({ expertId,modality,qualification:receipt?.level??'unqualified' })
      }catch{signal.throwIfAborted();result.push({ expertId,modality,qualification:'unqualified' })}
    }
    return result
  }

  async execute(call:HostExpertCall,signal:AbortSignal):Promise<HostExpertResult> {
    assertPayload(call)
    const { binding,owner,gpu }=await this.binding(call.request.expertId,call.request.modality,signal)
    if(!await loadQualification(this.deps.root,binding,'gpu-worker')) throw Error('expert-not-qualified')
    const { value }=await this.run(call,binding,owner,gpu,signal)
    return value
  }

  /** Only an explicitly authorized local task can initiate qualification. The
   * first run uses the fixed public/numerical fixture, never the user's data.
   */
  async executeForAuthorizedRequest(call:HostExpertCall,signal:AbortSignal):Promise<HostExpertResult> {
    assertPayload(call)
    const { binding,owner,gpu }=await this.binding(call.request.expertId,call.request.modality,signal)
    if(await loadQualification(this.deps.root,binding,'gpu-worker')) {
      return (await this.run(call,binding,owner,gpu,signal)).value
    }
    const key=JSON.stringify(binding)
    let pending=this.pendingQualification.get(key)
    if(!pending){
      const first=this.qualifyAndExecuteFirst(call,binding,owner,gpu,signal)
      pending=first.then(result=>result.receipt)
      this.pendingQualification.set(key,pending)
      const current=pending
      void pending.finally(()=>{if(this.pendingQualification.get(key)===current)this.pendingQualification.delete(key)}).catch(()=>{})
      return (await first).value
    }
    // A second caller may cancel waiting without terminating another caller's fixture.
    const abort=Promise.withResolvers<never>()
    const cancel=()=>{abort.reject(signal.reason)}
    signal.addEventListener('abort',cancel,{ once:true })
    try {
      if(signal.aborted)cancel()
      await Promise.race([pending,abort.promise])
      signal.throwIfAborted()
    }finally{signal.removeEventListener('abort',cancel)}
    return await this.execute(call,signal)
  }

  /** Qualify the fixed fixture before executing the authorized request, without
   * restoring and releasing the base twice. The receipt remains unpublished
   * until the entire owned turn has settled and the exact base is running. */
  private async qualifyAndExecuteFirst(
    call:HostExpertCall,binding:ExpertQualificationBinding,owner:ExpertOwner,gpu:GpuEvidence,signal:AbortSignal,
  ) {
    const started=performance.now()
    const fixture=await this.deps.fixture(binding.expertId,binding.modality)
    if(!fixture||fixture.request.expertId!==binding.expertId||fixture.request.modality!==binding.modality) throw Error('expert-fixture-not-supported')
    assertPayload(fixture)
    const preparedPair=await this.deps.preparePair?.(fixture,call,signal)
    const first=preparedPair?undefined:await this.deps.prepare(fixture,signal)
    const second=preparedPair?undefined:await this.deps.prepare(call,signal)
    const fixtureInputHash=preparedPair?.fixtureInputHash??first?.inputHash
    const requestInputHash=preparedPair?.requestInputHash??second?.inputHash
    if(!hash(fixtureInputHash)||!hash(requestInputHash)) throw Error('expert-invalid-input-receipt')
    if(!sameOwner(owner,await this.deps.owner())) throw Error('expert-base-profile-changed')
    if(await this.deps.identity(binding.expertId,signal)!==binding.runtimeHash) throw Error('expert-runtime-changed')
    const pair=await runExpertGpuTurn(await this.deps.manager(),call.request,readyCapability(call),{
      ...expertResourceProfile(binding.expertId),
      measureGpuBytes:async (s)=>{
        const current=await this.deps.gpu(s)
        return current?.hardwareHash===gpu.hardwareHash?current.freeBytes:undefined
      },
      execute:async (s)=>{
        let checkedHash:string|undefined
        const checkFixture=(qualified:HostExpertResult)=>{
          if(qualified.kind!==fixture.payload.kind||!hash(qualified.outputHash)) throw Error('expert-fixture-output-invalid')
          s.throwIfAborted()
          if(checkedHash!==undefined)throw Error('expert-fixture-replayed')
          checkedHash=qualified.outputHash
        }
        if(preparedPair){
          const result=await preparedPair.execute(s,checkFixture)
          if(checkedHash===undefined||result.qualified.outputHash!==checkedHash)throw Error('expert-fixture-not-confirmed')
          return result
        }
        if(!first||!second)throw Error('expert-invalid-preparation')
        const qualified=await first.execute(s).catch((error:unknown)=>{
          s.throwIfAborted()
          if(binding.expertId==='music-original'&&error instanceof Error&&error.message.startsWith('music-duration-mismatch'))
            throw Error('ACE-Step: falló la prueba interna de duración de 15 s; no se inició la pista solicitada. '+error.message,{ cause:error })
          throw error
        })
        checkFixture(qualified)
        const value=await second.execute(s)
        return { qualified,value }
      },
      verifyOutput:async result=>result.value.kind===call.payload.kind&&hash(result.value.outputHash),
    },signal)
    if(!sameOwner(owner,await this.deps.owner())) throw Error('expert-base-restore-unconfirmed')
    signal.throwIfAborted()
    const receipt:ExpertQualificationReceipt={ schema:1,binding,level:'gpu-worker',fixtureHash:fixtureInputHash,
      outputHash:pair.qualified.outputHash,elapsedMs:Math.max(1,performance.now()-started),
      restored:true,qualifiedAt:new Date().toISOString() }
    await saveQualification(this.deps.root,receipt)
    return { value:pair.value,receipt }
  }
  /** Internal qualification entrypoint for a safe local operator harness, never registered as an LLM tool. */
  async qualifyGpu(id:ExpertId,modality:ExpertModality,signal:AbortSignal):Promise<ExpertQualificationReceipt> {
    const call=await this.deps.fixture(id,modality)
    if(!call||call.request.expertId!==id||call.request.modality!==modality) throw Error('expert-fixture-not-supported')
    assertPayload(call)
    const { binding,owner,gpu }=await this.binding(id,modality,signal)
    const { value,inputHash,elapsedMs }=await this.run(call,binding,owner,gpu,signal)
    const receipt:ExpertQualificationReceipt={ schema:1,binding,level:'gpu-worker',fixtureHash:inputHash,outputHash:value.outputHash,
      elapsedMs:Math.max(1,elapsedMs),restored:true,qualifiedAt:new Date().toISOString() }
    await saveQualification(this.deps.root,receipt)
    return receipt
  }

  private async run(call:HostExpertCall,binding:ExpertQualificationBinding,owner:ExpertOwner,gpu:GpuEvidence,signal:AbortSignal) {
    const started=performance.now()
    const prepared=await this.deps.prepare(call,signal)
    if(!hash(prepared.inputHash)) throw Error('expert-invalid-input-receipt')
    if(!sameOwner(owner,await this.deps.owner())) throw Error('expert-base-profile-changed')
    if(await this.deps.identity(call.request.expertId,signal)!==binding.runtimeHash) throw Error('expert-runtime-changed')
    const value=await runExpertGpuTurn(await this.deps.manager(),call.request,readyCapability(call),{
      ...expertResourceProfile(call.request.expertId),
      measureGpuBytes:async (s)=>{
        const current=await this.deps.gpu(s)
        if(current?.hardwareHash!==gpu.hardwareHash) return undefined
        return current.freeBytes
      },
      execute:prepared.execute,
      verifyOutput:async result=>result.kind===call.payload.kind&&hash(result.outputHash),
    },signal)
    if(!sameOwner(owner,await this.deps.owner())) throw Error('expert-base-restore-unconfirmed')
    signal.throwIfAborted()
    return { value,inputHash:prepared.inputHash,elapsedMs:performance.now()-started }
  }
}
