import { createHash } from 'node:crypto'
import { lstat,readFile,realpath } from 'node:fs/promises'
import { isAbsolute,join,relative,sep } from 'node:path'
import type { LocalModelRuntimeManager } from '../local-model/manager.ts'
import type { ExpertId,ExpertModality } from './contracts.ts'
import { ecgLeadOrder } from './ecg-contract.ts'
import { probeExpertGpu } from './hardware.ts'
import { LocalExpertHost,type HostExpertCall,type HostExpertResult } from './host.ts'
import { runAceOriginalLocal,verifyAceRuntime } from './music.ts'
import { runEcgLocal,runSegmentationLocal } from './python-adapters.ts'
import type { ExpertTreeSpawner } from './python-worker.ts'
import { expertFingerprint } from './qualification.ts'
import { expertCatalog } from './registry.ts'

type Config={ root:string;scriptsRoot:string;manager:Promise<LocalModelRuntimeManager>;spawner:()=>ExpertTreeSpawner|undefined }
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
function within(root:string,path:string):boolean{
  const r=relative(root,path)
  return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)
}
async function ownedArtifact(root:string,file:string,max:number,signal?:AbortSignal):Promise<Buffer>{
  const base=await realpath(root)
  const info=await lstat(file)
  if(!info.isFile()||info.isSymbolicLink()||info.size<=0||info.size>max||!within(base,await realpath(file))) throw Error('expert-invalid-artifact')
  return await readFile(file,{ signal })
}
async function identity(config:Config,id:ExpertId,signal:AbortSignal) {
  const files:string[]=[]
  switch(id){
    case 'medgemma-fast':case 'medgemma-image':throw Error('expert-retired')
    case 'music-original':
      files.push(join(config.root,'runtime','ace-step','publisher-win64-20261217','download-receipt.json'),
        join(config.root,'runtime','ace-step','cuda13.5','bin','runtime-receipt.json'));break
    case 'anatomy-segment':
      files.push(join(config.root,'runtime','totalseg-2.18.0','requirements.lock.txt'),
        join(config.root,'TotalSegmentator','models','extraction-receipt.json'));break
    case 'ecg-signal':
      files.push(join(config.root,'runtime','ecg-fm','requirements.lock.txt'),join(config.root,'runtime','ecg-fm','source-manifest.json'))
      break
  }
  const hashes:string[]=[]
  for(const f of files) hashes.push(sha(await ownedArtifact(config.root,f,2*1024**2,signal)))
  if(id==='ecg-signal'||id==='anatomy-segment') {
    const script=join(config.scriptsRoot,id==='ecg-signal'?'phoenix-local-expert-ecg.py':'phoenix-local-expert-segment.py')
    hashes.push(sha(await ownedArtifact(config.scriptsRoot,script,128*1024,signal)))
  }
  const spec=expertCatalog.find(s=>s.id===id)
  if(!spec) throw Error('expert-unknown-profile')
  return expertFingerprint(JSON.stringify(spec),...hashes)
}
const fixtureHashes={
  'qualify-ct.nii.gz':'fc25bbc916bccb25a9753672931a37d2495e807003994ada993fd98dd171c0d3',
  'qualify-mr.nii.gz':'b586fb2ba7bbf32f28feddc2ccfa7dc483c04dc8934d4816f7e23e21491385d4',
} as const
async function publicFixture(root:string,file:keyof typeof fixtureHashes) {
  const data=await ownedArtifact(root,join(root,'fixtures',file),16*1024**2)
  if(sha(data)!==fixtureHashes[file]) throw Error('expert-fixture-integrity')
  return data
}
/** No patient-supplied data is ever used to create an installation qualification receipt. */
async function qualificationFixture(root:string,id:ExpertId,modality:ExpertModality):Promise<HostExpertCall|undefined>{
  const common={ expertId:id,modality,locale:'es-DO' } as const
  if(id==='anatomy-segment'&&(modality==='ct-volume'||modality==='mr-volume')) return {
    request:{ ...common,intent:'segment',attachments:[{ ref:'fixture-public-volume',kind:modality }] },
    payload:{ kind:'segment',volume:await publicFixture(root,modality==='ct-volume'?'qualify-ct.nii.gz':'qualify-mr.nii.gz') },
  }
  if(id==='ecg-signal'&&modality==='ecg-signal') return {
    request:{ ...common,intent:'analyze',attachments:[{ ref:'fixture-synthetic-ecg',kind:'ecg-signal' }] },
    payload:{ kind:'ecg',digital:{ sampleRateHz:500,unit:'mV',
      leads:ecgLeadOrder.map((name,j)=>({ name,samples:Array.from({ length:2500 },(_,i)=>Math.sin(i/50+j)) })) } },
  }
  if(id==='music-original'&&modality==='text') return { request:{ ...common,intent:'generate-original',attachments:[] },
    payload:{ kind:'music',description:'Original calm abstract instrumental, gently brushed percussion, warm marimba and evolving soft pads; no vocals or reference song.',
      seconds:15,seed:42 } }
  return undefined
}

export function createLocalExpertHost(config:Config):LocalExpertHost {
  return new LocalExpertHost({
    root:config.root,manager:()=>config.manager,gpu:probeExpertGpu,
    owner:async()=>{
      const manager=await config.manager
      const snapshot=manager.snapshot()
      const meta=manager.selectedModelMetadata?.()
      if(meta?.backend!=='strata'||meta.id!==snapshot.selectedModelId||!meta.profileHash||snapshot.mode==='off') return undefined
      return { id:meta.id,profileHash:meta.profileHash.toLowerCase(),running:snapshot.phase==='running' }
    },
    identity:(id,signal)=>identity(config,id,signal),
    fixture:(id,modality)=>qualificationFixture(config.root,id,modality),
    prepare:async(call,signal)=>{
      const r=call.request,p=call.payload
      if(p.kind==='segment'&&(r.modality==='ct-volume'||r.modality==='mr-volume')){
        const spawner=config.spawner()
        if(!spawner) throw Error('expert-process-tree-service-unavailable')
        const modality=r.modality
        return { inputHash:sha(p.volume),execute:async(s:AbortSignal):Promise<HostExpertResult>=>{
          const value=await runSegmentationLocal({ ...config,spawner },modality,p.volume,s)
          return { kind:'segment',mask:value.mask,receipt:value.receipt,outputHash:value.receipt.outputHash }
        } }
      }
      if(p.kind==='ecg'){
        const spawner=config.spawner()
        if(!spawner) throw Error('expert-process-tree-service-unavailable')
        return { inputHash:expertFingerprint(JSON.stringify(p.digital)),execute:async(s:AbortSignal):Promise<HostExpertResult>=>{
          const value=await runEcgLocal({ ...config,spawner },p.digital,s)
          return { kind:'ecg',...value }
        } }
      }
      if(p.kind==='music'){
        const paths=await verifyAceRuntime(config.root,signal)
        return { inputHash:expertFingerprint(JSON.stringify(p)),execute:async(s:AbortSignal):Promise<HostExpertResult>=>{
          const value=await runAceOriginalLocal(paths,p,s)
          const audio=await ownedArtifact(config.root,value.file,80*1024**2,s)
          if(sha(audio)!==value.receipt.sha256) throw Error('expert-music-file-integrity')
          return { kind:'music',audio,receipt:value.receipt,outputHash:value.receipt.sha256 }
        } }
      }
      throw Error('expert-invalid-adapter')
    },
  })
}
