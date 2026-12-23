/** Separate host-owned single native 15-second candidate qualification. */
import { createHash } from 'node:crypto'
import { lstat,readFile,realpath } from 'node:fs/promises'
import { isAbsolute,join,relative } from 'node:path'
import type { Plan } from './local-h3-production.js'
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')
const hex=/^[a-f0-9]{64}$/u,uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const digest=(v:unknown):v is string=>typeof v==='string'&&hex.test(v)
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
export const single15Files=['ng-single15-worker.mjs','single15-phase-runner.mjs','single15-fresh-plan.mjs','single15-admission.mjs',
  'exact_media15.py','model-assets-sha256-v1.json','models.yaml','scale60-split16-proof.json','scale60-review16.json',
  'scale60-split24-proof.json','scale60-review24.json','scale60-review24-evidence.json','single15-cpu-proof.json',
  ...['__init__.py','condition_graph.py','condition_nodes.py','condition_packet.py','single15_plan_node.py','window_graph.py'].map(f=>'comfy/custom_nodes/PHOENIX-NG-Single15/'+f)]
export const single15MultiFiles=[...single15Files.filter(f=>!['ng-single15-worker.mjs','single15-fresh-plan.mjs','single15-cpu-proof.json'].includes(f)),
  'ng-single15-multi-worker.mjs','single15-multi-adapter.mjs','single15-multi-cpu-proof.json','single15-multi-preview.json']
export interface Single15Marker {
  version:1
  purpose:'single15-candidate-only'|'single15-multi-candidate-only'
  qualificationId:string
  profileSha:string
  assetProofSha:string
  modelConfigSha:string
  sourceRequestId:string
  sourceRequestSha:string
  referenceSha:string
  files:Record<string,string>
}
export async function checkedSingle15(path:string,max:number):Promise<Buffer>{
  const s=await lstat(path)
  if(!s.isFile()||s.isSymbolicLink()||s.size>max||!same(await realpath(path),path))throw Error('Archivo single15 fuera de la autorizacion.')
  return await readFile(path)
}
export function parseSingle15Marker(raw:unknown,multi=false):Single15Marker{
  const m=raw as Single15Marker,files=multi?single15MultiFiles:single15Files
  if(!m||m.version!==1||m.purpose!==(multi?'single15-multi-candidate-only':'single15-candidate-only')||!uuid.test(m.qualificationId)
    ||![m.profileSha,m.assetProofSha,m.modelConfigSha,m.sourceRequestId,m.sourceRequestSha,m.referenceSha].every(digest)
    ||!m.files||Object.keys(m.files).length!==files.length||!files.every(f=>digest(m.files[f]))
    ||m.files['model-assets-sha256-v1.json']!==m.assetProofSha||m.files['models.yaml']!==m.modelConfigSha)
    throw Error('Marcador single15 incompleto.')
  return m
}
export function assertSingle15Plan(plan:Plan):void{
  if(plan.standaloneSingle15!==true||plan.durationSeconds!==15||plan.scenes.length!==1||!plan.scenes[0]?.trim()
    ||!plan.nativeAudio||!plan.nativeAudio.language.trim()||plan.series||plan.guideWav||plan.standaloneRepair||plan.standaloneReview
    ||plan.standaloneMemoryQualification||plan.standalonePreencoderResume||plan.characterReferences?.length
    ||plan.dialogue&&plan.dialogue.length!==1)throw Error('La toma single15 requiere forma exacta independiente y audio nativo.')
  if(plan.standaloneSingle15Multi===true){
    if(plan.dialogue!==undefined||!Array.isArray(plan.dialogueTurns)||plan.dialogueTurns.length<2||plan.dialogueTurns.length>3
      ||!Array.isArray(plan.requiredDialogueLiterals)||!Array.isArray(plan.dialogueBeats)||plan.dialogueBeats.length!==plan.dialogueTurns.length*2+1)throw Error('La conversacion single15 requiere intervenciones tipadas y literales preservados.')
  }else if(plan.dialogueTurns!==undefined||plan.dialogueBeats!==undefined||plan.requiredDialogueLiterals!==undefined)throw Error('No hay autorizacion para dialogo multiple single15.')
}
const identity=(n:string)=>n.normalize('NFKC').trim().toLowerCase()
/** A preserved reference cannot silently be reinterpreted as a different medium. */
export function assertSingle15ReferenceStyle(oldStyle:string|undefined,nextStyle:string|undefined):void{
  const family=(v:string|undefined)=>{const s=(v??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    const anime=/\b(?:anime|2d animation|hand-drawn|2d animacion|animacion 2d)\b/u.test(s)
    const realism=/\b(?:live-action|live action|photorealistic|photo-realistic|realismo fotografico|accion real)\b/u.test(s)
    return anime&&realism?'conflicting':anime?'anime':realism?'live-action':undefined}
  const a=family(oldStyle),b=family(nextStyle)
  if(a==='conflicting'||b==='conflicting'||a&&b&&a!==b)throw Error('El estilo solicitado contradice la referencia aprobada; conserva su medio o solicita una referencia nueva sin sustituirlo silenciosamente.')
}

/** Host checks the pinned native CPU witness before permitting a new GPU claim.
 * Inline grammar is compiled by the adapter, never passed directly by Qwen. */
export function assertSingle15MultiNativeProof(value:unknown,graphPrompt:unknown):void{
  const native=value as {
    ok?:boolean
    total_frames?:number
    issues?:unknown[]
    chunks?:{ sampled_frames:number;head_frames:number;mode:string;shots:{ text:string;spoken:unknown[] }[];prompt:string }[]
  }|null
  const c=native?.chunks?.[0],shot=c?.shots?.[0]
  const fail=()=>{throw Error('Falta prueba CPU nativa de intervenciones ordenadas single15.')}
  if(native?.ok!==true||native.total_frames!==362||native.chunks?.length!==1||native.issues?.length!==0||!c||!shot
    ||c.sampled_frames!==362||c.head_frames!==0||c.mode!=='ref2va'||c.shots.length!==1||!Array.isArray(shot.spoken)
    ||shot.spoken.length!==0||typeof shot.text!=='string'||typeof c.prompt!=='string'||c.prompt!==graphPrompt) return fail()
  const lines=shot.text.split('\n')
  const closing=lines.filter(line=>line.startsWith('After second '))
  const events=lines.flatMap((line,i)=>{
    const match=/^@voice\(([^()\r\n]+)\) \[([^\]\r\n]+)\] (asks|says|whispers|shouts): (.+)$/u.exec(line)
    return match?[{ match,anchor:lines[i-1]?.match(/^During seconds [\d.]+ to [\d.]+,/u)?.[0] }]:[]
  })
  if(events.length<2||events.length>3||closing.length!==1||new Set(events.map(e=>e.match[1])).size<2
    ||(c.prompt.match(/<d>/gu)??[]).length!==events.length) return fail()
  const ids=new Map<string,number>()
  let last=-1
  for(const [i,event] of events.entries()){
    const [,voice,language,delivery,literal]=event.match
    if(!voice||!language||!delivery||!literal||!event.anchor) return fail()
    if(!ids.has(voice))ids.set(voice,ids.size+1)
    const position=c.prompt.indexOf(voice+' (S'+ids.get(voice)+') '+delivery+', <d>['+language+'] '+literal+'</d>')
    const anchor=c.prompt.indexOf(event.anchor),next=c.prompt.indexOf(events[i+1]?.anchor??'After second ')
    if(anchor<=last||position<=anchor||next<=position||c.prompt.split(literal).length!==2) return fail()
    last=position
  }
}

export async function readSingle15(root:string,marker:string,plan:Plan){
  assertSingle15Plan(plan)
  const multi=plan.standaloneSingle15Multi===true
  const m=parseSingle15Marker(JSON.parse((await checkedSingle15(marker,16384)).toString('utf8')),multi)
  for(const f of (multi?single15MultiFiles:single15Files))if(sha(await checkedSingle15(join(root,f),2*1024*1024))!==m.files[f])throw Error('Version single15 cambio.')
  const cpu=JSON.parse((await checkedSingle15(join(root,multi?'single15-multi-cpu-proof.json':'single15-cpu-proof.json'),2*1024*1024)).toString('utf8')) as {
    state:string
    records:{
      index:number
      sampledFrames:number
      storyStartFrame:number
      storyEndFrame:number
      headFrames:number
      upstreamKey:string
      prompt:string
    }[]
    graphProof:{ encoderClasses:string[];samplerClasses:string[];collectorClasses:string[] }
  }
  const r=cpu.records?.[0]
  if(cpu.state!=='planned-only'||cpu.records?.length!==1||r?.index!==0||r.sampledFrames!==362||r.storyStartFrame!==0||r.storyEndFrame!==362
    ||r.headFrames!==0||!(/^[a-f0-9]{32}$/u.test(r.upstreamKey))||!cpu.graphProof?.encoderClasses.includes('PHOENIXNG15ConditionExport')
    ||!cpu.graphProof?.samplerClasses.includes('PHOENIXNG15ConditionImport')||!cpu.graphProof?.collectorClasses.includes('NGCollectVideo'))
    throw Error('Falta prueba CPU de expansion single15.')
  if(multi){
    const native:unknown=JSON.parse((await checkedSingle15(join(root,'single15-multi-preview.json'),2*1024*1024)).toString('utf8'))
    assertSingle15MultiNativeProof(native,r.prompt)
  }
  const source=join(root,'host-requests',m.sourceRequestId),sourcePath=join(source,'request.json'),pngPath=join(source,'reference-0.png')
  const old=await checkedSingle15(sourcePath,2*1024*1024),png=await checkedSingle15(pngPath,32*1024*1024)
  if(sha(old)!==m.sourceRequestSha||sha(png)!==m.referenceSha||png.toString('hex',0,8)!=='89504e470d0a1a0a')throw Error('Referencia original single15 cambio.')
  const p=JSON.parse(old.toString('utf8')) as { plan:{
    visualStyle?:string
    imagePrompt?:string
    approvedReferences:{ path:string;id:string;name:string;description:string;groupMembers?:string[] }[]
  } }
  assertSingle15ReferenceStyle(p.plan?.visualStyle??p.plan?.imagePrompt,plan.visualStyle??plan.imagePrompt)
  const ref=p.plan?.approvedReferences?.[0]
  const cast=plan.scenes[0]?.match(/\[cast:\s*([^\]]+)\]/iu)?.[1]?.split(',').map(identity)
  const members=ref?.groupMembers??(ref?.name?[ref.name]:[])
  if(p.plan?.approvedReferences?.length!==1||!ref||ref.id!=='ref0'||!same(ref.path,pngPath)||!cast||!members.length
    ||new Set(cast).size!==cast.length||cast.length!==members.length||members.some(n=>!cast.includes(identity(n))))
    throw Error('La referencia original no coincide con el reparto explicito de esta toma.')
  const speaker=plan.scenes[0]?.match(/\[speaker:\s*([^\]]+)\]/iu)?.[1]
  if(plan.dialogue?.[0]?.trim()&&(!speaker||!cast.includes(identity(speaker))
    ||members.length>1&&!plan.speakerVoices?.some(v=>identity(v.speaker)===identity(speaker)&&v.voice.trim())))
    throw Error('La voz debe pertenecer al reparto visible y a su ficha exacta.')
  if(multi&&(!ref.groupMembers||!plan.dialogueTurns?.every(t=>cast.includes(identity(t.speakerId))
    &&plan.speakerVoices?.some(v=>identity(v.speaker)===identity(t.speakerId)&&v.voice.trim()))))
    throw Error('Cada interlocutor debe coincidir con el reparto original y su voz exacta.')
  return { marker:m,png,reference:ref }
}
export function single15Env(m:Single15Marker,python:string,requestSha:string,claimSha:string):Record<string,string>{
  if(!isAbsolute(python)||![requestSha,claimSha].every(digest))throw Error('Pedido single15 no fijado.')
  const file=(name:string)=>{const value=m.files[name];if(!digest(value))throw Error('Huella single15 ausente.');return value}
  return { PHOENIX_NG_SINGLE15_QUALIFIED:'host-opt-in',PHOENIX_NG_SINGLE15_PYTHON:python,PHOENIX_NG_PROFILE_SHA:m.profileSha,
    PHOENIX_NG_ASSET_PROOF_SHA:m.assetProofSha,PHOENIX_NG_SINGLE15_MODEL_CONFIG_SHA:m.modelConfigSha,
    PHOENIX_NG_SINGLE15_PROOF_SHA:file('scale60-split16-proof.json'),PHOENIX_NG_SINGLE15_QA_SHA:file('scale60-review16.json'),
    PHOENIX_NG_SINGLE15_PROOF24_SHA:file('scale60-split24-proof.json'),PHOENIX_NG_SINGLE15_QA24_SHA:file('scale60-review24.json'),
    PHOENIX_NG_SINGLE15_QA_EVIDENCE_SHA:file('scale60-review24-evidence.json'),PHOENIX_NG_SINGLE15_QUALIFICATION_ID:m.qualificationId,
    PHOENIX_NG_SINGLE15_REQUEST_SHA:requestSha,PHOENIX_NG_SINGLE15_REFERENCE_SHA:m.referenceSha,PHOENIX_NG_SINGLE15_CLAIM_SHA:claimSha }
}
export async function verifySingle15Receipt(root:string,raw:unknown,m:Single15Marker,requestId:string,requestSha:string,
  claimSha:string,utteranceCount?:number):Promise<string>{
  const r=raw as {
    state:string
    verifiedMaster:boolean
    requiresIndependentQA:boolean
    job:string
    modelSha:string
    profileSha:string
    assetProofSha:string
    qualificationId:string
    requestId:string
    requestSha:string
    referenceSha:string
    claimSha:string
    completed:number
    total:number
    fullReceiptSha:string
    master:string
    rawMaster:string
    dialogueMode?:string
    utteranceCount?:number
    exactMasterSha:string
    rawMasterSha:string
    plannedFrames:number
    rawPlannedFrames:number
    technical:{ videoFrames:number;fps:number;audioSamples:number;audioRms:number }
    rawTechnical:{ videoFrames:number;audioSamples:number }
  }
  if(!r||r.state!=='single15-candidate'||r.verifiedMaster!==false||r.requiresIndependentQA!==true||r.modelSha!=='2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e'
    ||r.profileSha!==m.profileSha||r.assetProofSha!==m.assetProofSha||r.qualificationId!==m.qualificationId
    ||r.requestId!==requestId||r.requestSha!==requestSha
    ||r.referenceSha!==m.referenceSha||r.claimSha!==claimSha||r.completed!==1||r.total!==1||r.plannedFrames!==360||r.rawPlannedFrames!==362
    ||r.technical?.videoFrames!==360||r.technical.fps!==24||r.technical.audioSamples!==480000||!(r.technical.audioRms>0)
    ||r.rawTechnical?.videoFrames!==362||r.rawTechnical.audioSamples!==482667
    ||!uuid.test(relative(join(root,'jobs'),r.job))||!same(await realpath(r.job),r.job))throw Error('Recibo single15 invalido.')
  if(m.purpose==='single15-multi-candidate-only'&&(r.dialogueMode!=='ordered-turns'||r.utteranceCount!==utteranceCount
    ||!utteranceCount||utteranceCount<2||utteranceCount>3))throw Error('Recibo de intervenciones multi invalido.')
  const full=await checkedSingle15(join(r.job,'receipt.json'),2*1024*1024)
  if(sha(full)!==r.fullReceiptSha)throw Error('Recibo detallado cambio.')
  const p=JSON.parse(full.toString('utf8')) as typeof r & {
    phases:{
      phaseId:string
      receiptSha:string
      pid:number
      startedAt:number
      exitedAt:number
      exitConfirmed:boolean
      peakVRAMBytes:number
      minAvailableRAMBytes:number
    }[]
    witnesses:{ index:number;upstreamKey:string;latentSha256:string;tensorVerified:boolean;sampledFrames:number }[]
  }
  const ids=['planner','encoder-0','sampler-0','collector'],w=p.witnesses?.[0]
  if(p.requestId!==requestId||p.requestSha!==requestSha||p.qualificationId!==m.qualificationId||p.claimSha!==claimSha
    ||p.referenceSha!==m.referenceSha
    ||p.exactMasterSha!==r.exactMasterSha||p.rawMasterSha!==r.rawMasterSha||p.phases?.length!==4||p.witnesses?.length!==1
    ||p.phases.some((f,i)=>f.phaseId!==ids[i]||!digest(f.receiptSha)||f.exitConfirmed!==true
      ||f.peakVRAMBytes>11.75*2**30||f.minAvailableRAMBytes<4*2**30
      ||i>0&&(p.phases[i-1]?.exitedAt??Infinity)>=f.startedAt)||new Set(p.phases.map(f=>f.pid)).size!==4
    ||!w||w.index!==0||!(/^[a-f0-9]{32}$/u.test(w.upstreamKey))||w.tensorVerified!==true||w.sampledFrames!==362)
    throw Error('Etapas single15 no aisladas.')
  for(const f of p.phases)if(sha(await checkedSingle15(join(r.job,f.phaseId,'phase-receipt.json'),2*1024*1024))!==f.receiptSha)throw Error('Etapa single15 alterada.')
  if(sha(await checkedSingle15(join(r.job,'output','h3-director-resume',w.upstreamKey+'.pt'),128*1024*1024))!==w.latentSha256)throw Error('Latente single15 alterado.')
  for(const [path,hash] of [[r.master,r.exactMasterSha],[r.rawMaster,r.rawMasterSha]] as const){
    const rel=relative(join(r.job,'output'),path)
    if(!rel||rel.startsWith('..')||isAbsolute(rel)||!digest(hash)||sha(await checkedSingle15(path,128*1024*1024))!==hash)throw Error('Salida single15 alterada.')
  }
  return r.master
}
