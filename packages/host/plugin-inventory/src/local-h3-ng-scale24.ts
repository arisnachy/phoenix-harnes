/** Explicit one-shot, host-owned six-part qualification. No production default. */
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const hex=/^[a-f0-9]{64}$/u,uuid=/^[a-f0-9-]{36}$/u
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
const paths=['ng-split24-worker.mjs','split24-phase-runner.mjs','split24-fresh-plan.mjs','split24-admission.mjs','ng-scale-contract.mjs','exact_media.py','model-assets-sha256-v1.json','models.yaml','scale24-split16-proof.json','scale24-review16.json',...['__init__.py','window_graph.py','condition_graph.py','condition_nodes.py','condition_packet.py','scale24_plan_node.py'].map(f=>'comfy/custom_nodes/PHOENIX-NG-Split24/'+f)]
export interface Split24Marker {
  version:1
  purpose:'split24-candidate-only'
  qualificationId:string
  profileSha:string
  assetProofSha:string
  proofSha:string
  qaSha:string
  modelConfigSha:string
  files:Record<string,string>
}
async function checked(path:string,max:number):Promise<Buffer>{const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.size>max||!same(await realpath(path),path))throw Error('Archivo de calificacion de 24s no autorizado.');return await readFile(path)}
export async function readNgSplit24(root:string,marker:string):Promise<Split24Marker|undefined>{
  const st=await lstat(marker).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!st)return undefined
  const m=JSON.parse((await checked(marker,16384)).toString('utf8')) as Split24Marker
  if(m.version!==1||m.purpose!=='split24-candidate-only'||!uuid.test(m.qualificationId)
    ||![m.profileSha,m.assetProofSha,m.proofSha,m.qaSha,m.modelConfigSha].every(v=>typeof v==='string'&&hex.test(v))
    ||!m.files||Object.keys(m.files).length!==paths.length||!paths.every(p=>hex.test(m.files[p]??'')))throw Error('Marcador de 24s incompleto.')
  if(m.files['model-assets-sha256-v1.json']!==m.assetProofSha||m.files['models.yaml']!==m.modelConfigSha
    ||m.files['scale24-split16-proof.json']!==m.proofSha||m.files['scale24-review16.json']!==m.qaSha)throw Error('Identidad de prueba inconsistente.')
  for(const p of paths)if(sha(await checked(join(root,p),2*1024*1024))!==m.files[p])throw Error('Version de calificacion de 24s cambio.')
  const proof=JSON.parse((await checked(join(root,'scale24-split16-proof.json'),2*1024*1024)).toString('utf8')) as {
    state:string
    profileSha:string
    assetProofSha:string
    exactMasterSha:string
    rawMasterSha:string
    rawMaster:string
    exactMaster:string
    latentParity:{ exactTensorEquality:boolean }
  }
  const qa=JSON.parse((await checked(join(root,'scale24-review16.json'),65536)).toString('utf8')) as {
    candidateSha:string
    rawCandidateSha:string
    receiptSha:string
    independentAudio:boolean
    independentVisual:boolean
    visualVerdict:string
    confirmedVisualMismatch:boolean
    confirmedLipMismatch:boolean
    confirmedSeamMismatch:boolean
    rawPixelsAndPCMEquivalent:boolean
    noUnplannedVoice:boolean
    seamsVerified:boolean
    tailSpeechSafe:boolean }
  if(proof.state!=='split4-candidate'||proof.profileSha!==m.profileSha||proof.assetProofSha!==m.assetProofSha||proof.latentParity?.exactTensorEquality!==true
    ||proof.exactMasterSha!==qa.candidateSha||proof.rawMasterSha!==qa.rawCandidateSha||!hex.test(qa.receiptSha)
    ||qa.independentAudio!==true||qa.independentVisual!==true||!['not-certified','approved'].includes(qa.visualVerdict)
    ||qa.confirmedVisualMismatch!==false||qa.confirmedLipMismatch!==false||qa.confirmedSeamMismatch!==false
    ||qa.rawPixelsAndPCMEquivalent!==true||qa.noUnplannedVoice!==true||qa.seamsVerified!==true||qa.tailSpeechSafe!==true)throw Error('Falta revision independiente de la calificacion de 16s.')
  for(const [p,d] of [[proof.rawMaster,proof.rawMasterSha],[proof.exactMaster,proof.exactMasterSha]] as const){
    const rel=relative(join(root,'jobs'),p)
    if(!rel||rel.startsWith('..')||isAbsolute(rel)||sha(await checked(p,128*1024*1024))!==d)throw Error('Prueba audiovisual anterior cambio.')
  }
  return m
}
export function split24WorkerEnv(m:Split24Marker,python:string):Record<string,string>{
  if(!isAbsolute(python))throw Error('Python local no autorizado.')
  return { PHOENIX_NG_SCALE24_QUALIFIED:'host-opt-in',PHOENIX_NG_SCALE24_PYTHON:python,PHOENIX_NG_PROFILE_SHA:m.profileSha,
    PHOENIX_NG_ASSET_PROOF_SHA:m.assetProofSha,PHOENIX_NG_SCALE24_PROOF_SHA:m.proofSha,PHOENIX_NG_SCALE24_QA_SHA:m.qaSha,
    PHOENIX_NG_SCALE24_MODEL_CONFIG_SHA:m.modelConfigSha }
}
export async function claimSplit24(root:string,m:Split24Marker,requestId:string,signal:AbortSignal):Promise<void>{
  if(!hex.test(requestId))throw Error('Identidad de pedido invalida.')
  await writeFile(join(root,'host-requests','split24-attempt-'+m.qualificationId+'.json'),JSON.stringify({ requestId,qualificationId:m.qualificationId,at:Date.now() }),{ flag:'wx',signal })
}
export async function verifySplit24Receipt(root:string,value:unknown,m:Split24Marker):Promise<void>{
  if(!value||typeof value!=='object')throw Error('Falta recibo de 24s.')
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
  if(r.state!=='split24-candidate'||r.verifiedMaster!==false||r.requiresIndependentQA!==true||r.profileSha!==m.profileSha||r.assetProofSha!==m.assetProofSha
    ||!hex.test(r.fullReceiptSha)||r.technical?.videoFrames!==576||r.technical.audioSamples!==768000
    ||r.rawTechnical?.videoFrames!==583||r.rawTechnical.audioSamples!==777333)throw Error('Recibo de 24s no coincide con la prueba candidata.')
  const rel=relative(join(root,'jobs'),r.job)
  if(!uuid.test(rel)||!same(await realpath(r.job),r.job))throw Error('Trabajo de 24s no autorizado.')
  const full=await checked(join(r.job,'receipt.json'),2*1024*1024)
  if(sha(full)!==r.fullReceiptSha)throw Error('Recibo detallado alterado.')
  const f=JSON.parse(full.toString('utf8')) as { phases:{ kind:string;phaseId:string;receiptSha:string;pid:number;startedAt:number;exitedAt:number }[];witnesses:{ index:number;upstreamKey:string;latentSha256:string;tensorVerified:boolean }[];exactMasterSha:string;rawMasterSha:string }
  if(f.exactMasterSha!==r.exactMasterSha||f.rawMasterSha!==r.rawMasterSha||f.phases?.length!==14||f.witnesses?.length!==6)throw Error('Prueba de etapas incompleta.')
  const ids=['planner',...Array.from({ length:6 },(_,i)=>['encoder-'+i,'sampler-'+i]).flat(),'collector']
  if(f.phases.some((p,i)=>p.phaseId!==ids[i]||!hex.test(p.receiptSha)||i>0&&(f.phases[i-1]?.exitedAt??Infinity)>=p.startedAt)||new Set(f.phases.map(p=>p.pid)).size!==14)throw Error('Etapas no aisladas.')
  for(const p of f.phases)if(sha(await checked(join(r.job,p.phaseId,'phase-receipt.json'),2*1024*1024))!==p.receiptSha)throw Error('Recibo de etapa alterado.')
  for(const [i,w] of f.witnesses.entries())if(w.index!==i||!(/^[a-f0-9]{32}$/u.test(w.upstreamKey))||w.tensorVerified!==true||sha(await checked(join(r.job,'output','h3-director-resume',w.upstreamKey+'.pt'),128*1024*1024))!==w.latentSha256)throw Error('Cache AV de 24s alterado.')
  for(const [p,d] of [[r.master,r.exactMasterSha],[r.rawMaster,r.rawMasterSha]] as const){const rel=relative(join(r.job,'output'),p);if(!rel||rel.startsWith('..')||isAbsolute(rel)||sha(await checked(p,128*1024*1024))!==d)throw Error('Salida de 24s alterada.')}
}
