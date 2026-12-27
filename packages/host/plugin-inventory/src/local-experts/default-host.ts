import { createHash } from 'node:crypto'
import { lstat,readFile,realpath } from 'node:fs/promises'
import { isAbsolute,join,relative,sep } from 'node:path'
import type { LocalModelRuntimeManager } from '../local-model/manager.ts'
import type { ExpertId,ExpertModality } from './contracts.ts'
import { prepareDigitalEcg,type DigitalEcg } from './ecg-contract.ts'
import { probeExpertGpu } from './hardware.ts'
import { LocalExpertHost,type HostExpertCall,type HostExpertResult } from './host.ts'
import { runAceOriginalLocal,verifyAceRuntime } from './music.ts'
import { convertWebpLocal,runPulseDigitalLocal,runPulseImageReportLocal,runSegmentationLocal } from './python-adapters.ts'
import type { ExpertTreeSpawner } from './python-worker.ts'
import { expertFingerprint } from './qualification.ts'
import { expertCatalog,verifyExpertAsset } from './registry.ts'
import { runPulseLocal,runPulseLocalBatch,type PulsePaths } from './pulse.ts'
import { verifyLlamaExpertRuntime } from './medgemma.ts'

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
async function pulsePaths(root:string,signal:AbortSignal):Promise<PulsePaths>{
  const executable=await verifyLlamaExpertRuntime(root,signal)
  const spec=expertCatalog.find(x=>x.id==='ecg-image')
  if(!spec||spec.assets.length!==2)throw Error('pulse-profile-not-verified')
  for(const asset of spec.assets)if((await verifyExpertAsset(root,asset,signal)).status!=='verified')throw Error('pulse-weights-not-verified')
  const model=spec.assets.find(a=>a.file==='PULSE-7B-Q5_K_M.gguf'),projector=spec.assets.find(a=>a.file==='mmproj-F16.gguf')
  if(!model||!projector)throw Error('pulse-profile-not-verified')
  return { executable,model:join(root,model.directory,model.file),projector:join(root,projector.directory,projector.file) }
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
    case 'ecg-signal':throw Error('expert-retired')
    case 'ecg-image':
      files.push(join(config.root,'runtime','ecg-fm','requirements.lock.txt'),join(config.root,'PULSE-ECG-7B','conversion-manifest.json'))
      await pulsePaths(config.root,signal)
      break
  }
  const hashes:string[]=[]
  for(const f of files) hashes.push(sha(await ownedArtifact(config.root,f,2*1024**2,signal)))
  if(id==='ecg-image'){
    for(const file of ['phoenix-local-expert-ecg-image-report.py','phoenix-local-expert-pulse-digital.py']) hashes.push(sha(await ownedArtifact(config.scriptsRoot,join(config.scriptsRoot,file),128*1024,signal)))
  }
  if(id==='anatomy-segment') {
    const script=join(config.scriptsRoot,'phoenix-local-expert-segment.py')
    hashes.push(sha(await ownedArtifact(config.scriptsRoot,script,128*1024,signal)))
  }
  const spec=expertCatalog.find(s=>s.id===id)
  if(!spec) throw Error('expert-unknown-profile')
  return expertFingerprint(JSON.stringify(spec),...hashes)
}
const fixtureHashes={
  'qualify-pulse-ecg.json':'1be3a872d5eb8a008acf3a0d4ba9ae6ce4e5739193ee7c8ee80b1036d89bc5d6',
  'qualify-pulse-ecg.png':'d234552071444ad327794df8502bdfb6dcf0ba085fa2a3ab60399f4de85e72eb',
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
  if(id==='ecg-image'&&modality==='image') return {
    request:{ ...common,intent:'analyze',attachments:[{ ref:'fixture-public-ecg',kind:'image' }] },
    payload:{ kind:'ecg-image',image:{ mime:'image/png',bytes:await publicFixture(root,'qualify-pulse-ecg.png') } },
  }
  if(id==='ecg-image'&&modality==='ecg-signal') return {
    request:{ ...common,intent:'analyze',attachments:[{ ref:'fixture-public-ecg-signal',kind:'ecg-signal' }] },
    payload:{ kind:'ecg',digital:JSON.parse((await publicFixture(root,'qualify-pulse-ecg.json')).toString('utf8')) as DigitalEcg },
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
      if(r.expertId==='ecg-image'&&(p.kind==='ecg'||p.kind==='ecg-image')){
        const spawner=config.spawner()
        if(!spawner)throw Error('expert-process-tree-service-unavailable')
        const paths=await pulsePaths(config.root,signal),ctx={ ...config,spawner }
        if(p.kind==='ecg-image'){
          const img=p.image.mime==='image/webp'?await convertWebpLocal(ctx,p.image.bytes,signal):{ mime:p.image.mime,bytes:p.image.bytes }
          return { inputHash:sha(p.image.bytes),execute:async(s:AbortSignal):Promise<HostExpertResult>=>{
            const text=await runPulseLocal(paths,img,s)
            const value=await runPulseImageReportLocal(ctx,p.image.bytes,text,s)
            return { kind:'ecg-image',...value }
          } }
        }
        const normalized=prepareDigitalEcg(p.digital)
        return { inputHash:sha(Buffer.from(JSON.stringify(normalized))),execute:async(s:AbortSignal):Promise<HostExpertResult>=>{
          const value=await runPulseDigitalLocal(ctx,p.digital,(images,workerSignal)=>runPulseLocalBatch(paths,images,workerSignal),s)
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
