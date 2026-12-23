/** Explicit host-owned, candidate-only 15-part qualification; no default routing. */
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const hex=/^[a-f0-9]{64}$/u,uuid=/^[a-f0-9-]{36}$/u
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
const files=['ng-split60-worker.mjs','split60-phase-runner.mjs','split60-fresh-plan.mjs','split60-admission.mjs',
  'ng-scale-contract.mjs','exact_media60.py','model-assets-sha256-v1.json','models.yaml',
  'scale60-split16-proof.json','scale60-review16.json','scale60-split24-proof.json','scale60-review24.json',
  'scale60-review24-evidence.json',...['__init__.py','window_graph.py','condition_graph.py','condition_nodes.py',
    'condition_packet.py','scale60_plan_node.py'].map(f=>'comfy/custom_nodes/PHOENIX-NG-Split60/'+f)]
export interface Split60Marker {
  version:1
  purpose:'split60-candidate-only'
  qualificationId:string
  profileSha:string
  assetProofSha:string
  modelConfigSha:string
  files:Record<string,string>
}
const digest=(v:unknown):v is string=>typeof v==='string'&&hex.test(v)
const validRelative=(root:string,path:string)=>{const rel=relative(root,path);return !!rel&&!rel.startsWith('..')&&!isAbsolute(rel)}
async function checked(path:string,max:number):Promise<Buffer>{
  const s=await lstat(path)
  if(!s.isFile()||s.isSymbolicLink()||s.size>max||!same(await realpath(path),path))
    throw Error('Archivo de calificacion de 60s no autorizado.')
  return await readFile(path)
}
export function parseSplit60Marker(raw:unknown):Split60Marker {
  const m=raw as Split60Marker
  if(!m||m.version!==1||m.purpose!=='split60-candidate-only'||!uuid.test(m.qualificationId)
    ||![m.profileSha,m.assetProofSha,m.modelConfigSha].every(digest)||!m.files
    ||Object.keys(m.files).length!==files.length||!files.every(p=>digest(m.files[p]))
    ||m.files['model-assets-sha256-v1.json']!==m.assetProofSha||m.files['models.yaml']!==m.modelConfigSha)
    throw Error('Marcador de 60s incompleto.')
  return m
}
export async function readNgSplit60(root:string,marker:string):Promise<Split60Marker|undefined>{
  const st=await lstat(marker).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!st)return undefined
  const m=parseSplit60Marker(JSON.parse((await checked(marker,16384)).toString('utf8')))
  for(const f of files)if(sha(await checked(join(root,f),2*1024*1024))!==m.files[f])throw Error('Version de 60s cambio.')
  const p=JSON.parse((await checked(join(root,'scale60-split24-proof.json'),2*1024*1024)).toString('utf8')) as {
    state:string
    profileSha:string
    assetProofSha:string
    job:string
    master:string
    rawMaster:string
    exactMasterSha:string
    rawMasterSha:string
    technical:{ videoFrames:number
      audioSamples:number }
    rawTechnical:{ videoFrames:number
      audioSamples:number } }
  const q=JSON.parse((await checked(join(root,'scale60-review24.json'),65536)).toString('utf8')) as {
    schemaVersion:number
    proof24Sha:string
    candidateSha:string
    rawCandidateSha:string
    receiptSha:string
    qualificationEligible:boolean
    artisticApproved:boolean
    independentAudio:boolean
    independentVisual:boolean
    exactSpeechVerified:boolean
    visualVerdict:string
    audioVerdict:string
    scopedLipUncertainty:boolean
    confirmedVisualMismatch:boolean
    confirmedLipMismatch:boolean
    confirmedSeamMismatch:boolean
    noUnplannedVoice:boolean
    seamsVerified:boolean
    tailSpeechSafe:boolean
    audioDullingReviewed:boolean
    reviewedCandidateSha:string
    reviewedCandidatePath:string
    identicalVideoStream:boolean
    sourceSpeechPreserved:boolean
    ambientContinuityVerified:boolean
    ambientVerdict:string
    scopedAmbientUncertainty:boolean
    noConfirmedPersistentAmbientDeterioration:boolean
    assessorReplayPath:string
    assessorReplaySha:string }
  if(p.state!=='split24-candidate'||p.profileSha!==m.profileSha||p.assetProofSha!==m.assetProofSha
    ||p.technical?.videoFrames!==576||p.technical.audioSamples!==768000||p.rawTechnical?.videoFrames!==583
    ||p.rawTechnical.audioSamples!==777333||!uuid.test(relative(join(root,'jobs'),p.job))||!same(await realpath(p.job),p.job)
    ||sha(await checked(join(p.job,'receipt.json'),2*1024*1024))!==m.files['scale60-split24-proof.json']
    ||q.schemaVersion!==1||q.proof24Sha!==m.files['scale60-split24-proof.json']||q.candidateSha!==p.exactMasterSha
    ||q.rawCandidateSha!==p.rawMasterSha||q.receiptSha!==m.files['scale60-review24-evidence.json']
    ||q.qualificationEligible!==true||q.artisticApproved!==false||q.independentAudio!==true||q.independentVisual!==true
    ||q.exactSpeechVerified!==true
    ||!(q.visualVerdict==='approved'||q.visualVerdict==='not-certified'&&q.scopedLipUncertainty===true)
    ||q.confirmedVisualMismatch!==false||q.confirmedLipMismatch!==false||q.confirmedSeamMismatch!==false
    ||q.noUnplannedVoice!==true||q.seamsVerified!==true||q.tailSpeechSafe!==true||q.audioDullingReviewed!==true
    ||q.sourceSpeechPreserved!==true||q.identicalVideoStream!==true
    ||q.noConfirmedPersistentAmbientDeterioration!==true||!digest(q.assessorReplaySha)||q.reviewedCandidateSha===p.exactMasterSha
    ||!(q.audioVerdict==='approved'&&q.ambientVerdict==='approved'&&q.ambientContinuityVerified===true
      ||q.audioVerdict==='speech-approved-ambient-review'&&q.ambientVerdict==='not-certified'
        &&q.ambientContinuityVerified===false&&q.scopedAmbientUncertainty===true))
    throw Error('Falta evidencia independiente de 24s, incluida continuidad sonora.')
  if(!validRelative(join(p.job,'review'),q.assessorReplayPath)
    ||sha(await checked(q.assessorReplayPath,2*1024*1024))!==q.assessorReplaySha)throw Error('Reevaluacion ambiental ausente o alterada.')
  for(const [path,hash] of [[p.master,p.exactMasterSha],[p.rawMaster,p.rawMasterSha],
    [q.reviewedCandidatePath,q.reviewedCandidateSha]] as const){
    if(!digest(hash)||!(validRelative(join(p.job,'output'),path)
      ||path===q.reviewedCandidatePath&&validRelative(join(p.job,'review'),path))
      ||sha(await checked(path,128*1024*1024))!==hash)throw Error('Linaje de candidato de 24s cambio.')
  }
  return m
}
export function split60WorkerEnv(m:Split60Marker,python:string):Record<string,string>{
  if(!isAbsolute(python))throw Error('Python local no autorizado.')
  const file=(name:string)=>{const value=m.files[name];if(!digest(value))throw Error('Huella de 60s incompleta.');return value}
  return { PHOENIX_NG_SCALE60_QUALIFIED:'host-opt-in',PHOENIX_NG_SCALE60_PYTHON:python,
    PHOENIX_NG_PROFILE_SHA:m.profileSha,PHOENIX_NG_ASSET_PROOF_SHA:m.assetProofSha,
    PHOENIX_NG_SCALE60_MODEL_CONFIG_SHA:m.modelConfigSha,PHOENIX_NG_SCALE60_PROOF_SHA:file('scale60-split16-proof.json'),
    PHOENIX_NG_SCALE60_QA_SHA:file('scale60-review16.json'),PHOENIX_NG_SCALE60_PROOF24_SHA:file('scale60-split24-proof.json'),
    PHOENIX_NG_SCALE60_QA24_SHA:file('scale60-review24.json'),
    PHOENIX_NG_SCALE60_QA_EVIDENCE_SHA:file('scale60-review24-evidence.json') }
}
export async function claimSplit60(root:string,m:Split60Marker,requestId:string,signal:AbortSignal):Promise<void>{
  if(!digest(requestId))throw Error('Identidad de pedido invalida.')
  await writeFile(join(root,'host-requests','split60-attempt-'+m.qualificationId+'.json'),
    JSON.stringify({ requestId,qualificationId:m.qualificationId,at:Date.now() }),{ flag:'wx',signal })
}
export async function verifySplit60Receipt(root:string,value:unknown,m:Split60Marker):Promise<void>{
  const r=value as {
    state:string
    verifiedMaster:boolean
    requiresIndependentQA:boolean
    job:string
    fullReceiptSha:string
    profileSha:string
    assetProofSha:string
    master:string
    rawMaster:string
    exactMasterSha:string
    rawMasterSha:string
    technical:{ videoFrames:number;audioSamples:number }
    rawTechnical:{ videoFrames:number;audioSamples:number }
  }
  if(!r||r.state!=='split60-candidate'||r.verifiedMaster!==false||r.requiresIndependentQA!==true
    ||r.profileSha!==m.profileSha||r.assetProofSha!==m.assetProofSha
    ||!digest(r.fullReceiptSha)||r.technical?.videoFrames!==1440||r.technical.audioSamples!==1920000
    ||r.rawTechnical?.videoFrames!==1450||r.rawTechnical.audioSamples!==1933333
    ||!uuid.test(relative(join(root,'jobs'),r.job))||!same(await realpath(r.job),r.job))throw Error('Recibo de 60s invalido.')
  const full=await checked(join(r.job,'receipt.json'),2*1024*1024)
  if(sha(full)!==r.fullReceiptSha)throw Error('Recibo detallado alterado.')
  const p=JSON.parse(full.toString('utf8')) as {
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
    exactMasterSha:string
    rawMasterSha:string
  }
  const ids=['planner',...Array.from({ length:15 },(_,i)=>['encoder-'+i,'sampler-'+i]).flat(),'collector']
  if(p.exactMasterSha!==r.exactMasterSha||p.rawMasterSha!==r.rawMasterSha||p.phases?.length!==32||p.witnesses?.length!==15
    ||p.phases.some((f,i)=>f.phaseId!==ids[i]||!digest(f.receiptSha)||f.exitConfirmed!==true||f.peakVRAMBytes>11.75*2**30
      ||f.minAvailableRAMBytes<4*2**30||i>0&&(p.phases[i-1]?.exitedAt??Infinity)>=f.startedAt)
    ||new Set(p.phases.map(f=>f.pid)).size!==32)throw Error('Etapas de 60s no aisladas.')
  for(const f of p.phases)
    if(sha(await checked(join(r.job,f.phaseId,'phase-receipt.json'),2*1024*1024))!==f.receiptSha)throw Error('Recibo de etapa alterado.')
  for(const [i,w] of p.witnesses.entries())
    if(w.index!==i||!(/^[a-f0-9]{32}$/u.test(w.upstreamKey))||w.tensorVerified!==true||![107,124].includes(w.sampledFrames)
      ||sha(await checked(join(r.job,'output','h3-director-resume',w.upstreamKey+'.pt'),128*1024*1024))!==w.latentSha256)
      throw Error('Cache AV de 60s alterado.')
  for(const [path,hash] of [[r.master,r.exactMasterSha],[r.rawMaster,r.rawMasterSha]] as const)
    if(!validRelative(join(r.job,'output'),path)||sha(await checked(path,128*1024*1024))!==hash)throw Error('Salida de 60s alterada.')
}

/** Separate, explicit resume pin: the original one-shot qualification stays immutable. */
export async function readSplit60PreencoderResume(root:string,pointer:string,m:Split60Marker,requestId:string):
Promise<{ entry:string;env:Record<string,string> }|undefined>{
  const st=await lstat(pointer).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!st)return undefined
  const p=JSON.parse((await checked(pointer,8192)).toString('utf8')) as { version:number;requestId:string;qualificationId:string;manifestSha:string;workerSha:string;helperSha:string }
  if(p.requestId!==requestId)return undefined
  if(p.version!==1||p.qualificationId!==m.qualificationId||![p.manifestSha,p.workerSha,p.helperSha].every(digest))throw Error('Autorizacion de reanudacion exacta invalida.')
  const folder=join(root,'host-requests',requestId),manifest=join(folder,'preencoder-resume.json'),entry=join(root,'ng-split60-resume-worker.mjs')
  if(sha(await checked(manifest,8192))!==p.manifestSha||sha(await checked(entry,2*1024*1024))!==p.workerSha||sha(await checked(join(root,'preencoder-resume.mjs'),2*1024*1024))!==p.helperSha)throw Error('Huella de reanudacion alterada.')
  const claim=JSON.parse((await checked(join(root,'host-requests','split60-attempt-'+m.qualificationId+'.json'),8192)).toString('utf8')) as { requestId:string;qualificationId:string }
  if(claim.requestId!==requestId||claim.qualificationId!==m.qualificationId)throw Error('El intento consumido no corresponde.')
  return { entry,env:{ PHOENIX_NG_SCALE60_RESUME_PATH:manifest,PHOENIX_NG_SCALE60_RESUME_SHA:p.manifestSha } }
}
