import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { VisualFrame } from './local-h3-visual-review.ts'

function requireDefined<T>(value:T|undefined|null):T {
  if(value===undefined||value===null)throw Error('Missing required H3 state.')
  return value
}


const sha=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex')
const hex=/^[a-f0-9]{64}$/u
const stable=/^e[1-9][0-9]{0,5}$/u
const fresh=/^new-[1-9][0-9]{0,2}$/u
type Visibility='visible'|'occluded'|'out-of-frame'|'absent'|'unknown'
type Role='principal'|'extra'|'prop'
type FrameEvidence={ frame:number;sha:string }
type Location={ space:string;zone:string;landmark:string;grid:readonly [number,number,number]|null }
type Entity={ id:string
  role:Role
  identity:string
  visibility:Visibility
  visibilityReason:string
  appearance:string
  location:Location|null
  screen:readonly [number,number]|null
  pose:string
  action:string
  motion:string
  destination:string
  holder:string }
type Camera={ view:string;axis:string;mapping:string;change:'cut'|'continuous'|'unknown';framing?:'wide'|'medium'|'close'|'unknown';lighting?:string }
type Sample={ frame:number;camera:Camera;entities:Entity[] }
export interface H3WorldObservationInput {
  readonly candidateSha:string
  readonly ordinal:number
  readonly startFrame:number
  readonly endFrame:number // exclusive
  readonly decodedFrames:number
  readonly frames:readonly VisualFrame[]
  readonly previous?:H3WorldReceipt
  /** Explicit host fallback after an earlier observation failed. Never a continuous chain. */
  readonly allowIndependentObservation?:true
}
export interface H3WorldReceipt {
  readonly version:1
  readonly candidateSha:string
  readonly ordinal:number
  readonly startFrame:number
  readonly endFrame:number
  readonly decodedFrames:number
  readonly previousReceiptSha:string|null
  /** Earliest actually observed ordinal of this uninterrupted segment. Absent for legacy chain from 1. */
  readonly chainStartOrdinal?:number
  readonly evidence:readonly FrameEvidence[]
  readonly samples:readonly Sample[]
  readonly lastKnown:readonly { candidateSha:string;frame:number;entity:Entity }[]
  readonly complete:boolean
  readonly transitions:readonly { entity:string;from:number;to:number;kind:'motion'|'action'|'handoff';evidence:string }[]
  readonly findings:readonly { kind:'contradiction'|'unclear';entity:string;from:number;to:number;reason:string }[]
  readonly receiptSha:string
}
type Draft=Omit<H3WorldReceipt,'receiptSha'>
const unknown='unknown'
const visibleStates=['visible','occluded','out-of-frame','absent','unknown']
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)
const phrase=(x:unknown,max=120):x is string=>typeof x==='string'&&x.trim().length>0&&x.length<=max&&!/[\r\n]/u.test(x)
const tuple=(v:unknown,n:number):v is number[]=>Array.isArray(v)&&v.length===n&&v.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1)
const key=(s:string)=>s.trim().toLowerCase().normalize('NFKC')
const known=(s:string)=>key(s)!==unknown
const sampleOrdinals=(first:number,end:number)=>[first,Math.floor((first+end-1)/2),end-1]

function parseLocation(value:unknown):Location|null|undefined {
  if(value===null)return null
  if(!record(value)||!phrase(value.space)||!phrase(value.zone)||!phrase(value.landmark)
    ||!(value.grid===null||tuple(value.grid,3)))return undefined
  // Grid is approximate scene-relative (not metric 3D); a landmark is essential.
  if(value.grid!==null&&(!known(value.space)||!known(value.zone)||!known(value.landmark)))return undefined
  return { space:value.space,zone:value.zone,landmark:value.landmark,grid:value.grid as Location['grid'] }
}
type EntitySchemaField='entity'|'id'|'role'|'identity'|'visibility'|'visibilityReason'|'appearance'|'pose'|'action'|'motion'|'destination'|'holder'|'screen'|'location'|'location.space'|'location.zone'|'location.landmark'|'location.grid'
type EntitySchemaViolation='not-object'|'invalid-id'|'invalid-enum'|'invalid-text'|'invalid-holder-id'|'invalid-coordinate-pair'|'invalid-coordinate-triple'|'grid-without-landmarks'|'hidden-must-be-null'|'hidden-must-be-unknown'|'visible-requires-screen'|'absence-needs-evidence'
export interface H3WorldEntitySchemaIssue { field:EntitySchemaField;violation:EntitySchemaViolation }
/** Diagnostic only: never change an observation, guess a coordinate, or persist raw model text. */
export function diagnoseH3WorldEntity(value:unknown):H3WorldEntitySchemaIssue[]{
  const issues:H3WorldEntitySchemaIssue[]=[]
  const add=(field:EntitySchemaField,violation:EntitySchemaViolation)=>{if(issues.length<12)issues.push({ field,violation })}
  if(!record(value)){add('entity','not-object');return issues}
  if(!phrase(value.id,16)||!(stable.test(value.id)||fresh.test(value.id)))add('id','invalid-id')
  if(!['principal','extra','prop'].includes(String(value.role)))add('role','invalid-enum')
  if(!visibleStates.includes(String(value.visibility)))add('visibility','invalid-enum')
  const descriptions=['identity','visibilityReason','appearance','pose','action','motion','destination'] as const
  for(const field of descriptions)if(!phrase(value[field]))add(field,'invalid-text')
  if(!phrase(value.holder,16)||!(value.holder==='unknown'||value.holder==='none'||stable.test(value.holder)||fresh.test(value.holder)))add('holder','invalid-holder-id')
  if(value.screen!==null&&!tuple(value.screen,2))add('screen','invalid-coordinate-pair')
  if(value.location!==null){
    if(!record(value.location))add('location','not-object')
    else{
      const loc=value.location
      const names=['space','zone','landmark'] as const
      for(const name of names)if(!phrase(loc[name]))add(('location.'+name) as EntitySchemaField,'invalid-text')
      if(loc.grid!==null&&!tuple(loc.grid,3))add('location.grid','invalid-coordinate-triple')
      else if(loc.grid!==null&&names.some((n)=>{ const field=loc[n];return !phrase(field)||!known(field) }))add('location.grid','grid-without-landmarks')
    }
  }
  if(value.visibility!=='visible'&&visibleStates.includes(String(value.visibility))){
    if(value.screen!==null)add('screen','hidden-must-be-null')
    if(value.location!==null)add('location','hidden-must-be-null')
    for(const field of ['appearance','pose','action','motion','destination','holder'] as const)
      if(value[field]!==unknown)add(field,'hidden-must-be-unknown')
  }
  if(value.visibility==='visible'&&value.screen===null)add('screen','visible-requires-screen')
  if(value.visibility==='absent'&&(!phrase(value.identity)||!known(value.identity)||!phrase(value.visibilityReason)||!known(value.visibilityReason)))
    add('visibilityReason','absence-needs-evidence')
  return issues
}
function parseEntity(value:unknown):Entity|undefined {
  if(!record(value)||!phrase(value.id,16)||!(stable.test(value.id)||fresh.test(value.id))
    ||!['principal','extra','prop'].includes(String(value.role))||!phrase(value.identity)
    ||!visibleStates.includes(String(value.visibility))||!phrase(value.visibilityReason)||!phrase(value.appearance)||!phrase(value.pose)
    ||!phrase(value.action)||!phrase(value.motion)||!phrase(value.destination)||!phrase(value.holder,16)
    ||!(value.holder==='unknown'||value.holder==='none'||stable.test(value.holder)||fresh.test(value.holder))
    ||!(value.screen===null||tuple(value.screen,2)))return undefined
  const location=parseLocation(value.location)
  if(location===undefined)return undefined
  // Nothing that is hidden can provide a new visible pose, exact position, owner or screen coordinate.
  if(value.visibility!=='visible'&&(value.screen!==null||location!==null
    ||[value.appearance,value.pose,value.action,value.motion,value.destination,value.holder].some(x=>x!==unknown)))return undefined
  if(value.visibility==='visible'&&value.screen===null)return undefined
  // Absence is a distinct claim and must have negative evidence, not merely out of frame.
  if(value.visibility==='absent'&&(value.identity===unknown||!known(value.visibilityReason)))return undefined
  return { id:value.id,role:value.role as Role,identity:value.identity,visibility:value.visibility as Visibility,
    visibilityReason:value.visibilityReason,appearance:value.appearance,location,screen:value.screen as Entity['screen'],pose:value.pose,action:value.action,
    motion:value.motion,destination:value.destination,holder:value.holder }
}
function parseCamera(value:unknown):Camera|undefined {
  if(!record(value)||!phrase(value.view)||!phrase(value.axis)||!phrase(value.mapping)
    ||!['cut','continuous','unknown'].includes(String(value.change)))return undefined
  if(value.framing!==undefined&&!['wide','medium','close','unknown'].includes(String(value.framing)))return undefined
  if(value.lighting!==undefined&&!phrase(value.lighting))return undefined
  return { view:value.view,axis:value.axis,mapping:value.mapping,change:value.change as Camera['change'],
    ...(value.framing===undefined?{}:{ framing:value.framing as NonNullable<Camera['framing']> }),
    ...(value.lighting===undefined?{}:{ lighting:value.lighting }) }
}
function unknownEntity(entity:Entity):Entity {
  return { ...entity,visibility:'unknown',visibilityReason:'Not identified in these samples',appearance:unknown,location:null,screen:null,pose:unknown,action:unknown,
    motion:unknown,destination:unknown,holder:unknown }
}
function validPrevious(receipt:H3WorldReceipt|undefined,input:H3WorldObservationInput):boolean {
  if(!receipt)return input.ordinal===1||input.allowIndependentObservation===true
  const { receiptSha,...draft }=receipt
  return receipt.version===1&&receipt.ordinal===input.ordinal-1&&receipt.candidateSha===input.candidateSha
    &&receipt.endFrame===input.startFrame&&receipt.decodedFrames===input.decodedFrames
    &&receiptSha===sha(JSON.stringify(draft))
}
function previousEntities(previous?:H3WorldReceipt):Map<string,Entity> {
  return new Map(previous?.samples.at(-1)?.entities.map(e=>[e.id,e])??[])
}
function compare(a:Sample,b:Sample):Draft['findings'] {
  const findings:Draft['findings'][number][]=[]
  const against=new Map(a.entities.map(e=>[e.id,e]))
  const put=(kind:'contradiction'|'unclear',entity:string,reason:string)=>findings.push({ kind,entity,from:a.frame,to:b.frame,reason })
  for(const current of b.entities){
    const prior=against.get(current.id)
    if(!prior||prior.visibility!=='visible')continue
    if(current.visibility==='absent'){
      put('unclear',current.id,'Previously visible entity reported absent; require witnessed exit or an unobstructed matching view.')
      continue
    }
    if(current.visibility!=='visible')continue // occlusion/out-of-frame is not disappearance
    if(known(prior.appearance)&&known(current.appearance)&&key(prior.appearance)!==key(current.appearance))
      put('unclear',current.id,'Appearance changed between observations; verify actual wardrobe/prop change, not alternate framing.')
    if(prior.location&&current.location){
      const from=prior.location,to=current.location
      if(known(from.space)&&known(to.space)&&key(from.space)!==key(to.space)){
        const moving=known(prior.motion)&&known(prior.destination)&&key(prior.destination)===key(to.space)
        put(moving?'unclear':'contradiction',current.id,moving?'Destination reached without sampled crossing; verify physical transition.':
          'Unexplained change of physical space; camera cut alone cannot account for an interior/exterior jump.')
      }else if(known(from.zone)&&known(to.zone)&&key(from.zone)!==key(to.zone)
        &&!known(prior.motion)&&!known(current.motion))
        put('unclear',current.id,'Zone changed but no motion evidence explains the displacement.')
    }
    if(known(prior.holder)&&known(current.holder)&&prior.holder!==current.holder)
      put('unclear',current.id,'Prop ownership changed; require observed release, pickup or handoff.')
    // Do not compare normalized screen coordinates after a camera cut: they are not world coordinates.
    if(b.camera.change==='continuous'&&prior.screen&&current.screen&&prior.location&&current.location
      &&key(prior.location.landmark)===key(current.location.landmark)
      &&Math.hypot(prior.screen[0]-current.screen[0],prior.screen[1]-current.screen[1])>.7
      &&!known(prior.motion)&&!known(current.motion))
      put('unclear',current.id,'Large screen displacement without known motion or camera cut.')
  }
  return findings
}

export type H3WorldFailureCode='invalid-boundary'|'invalid-predecessor'|'invalid-images'|'invalid-shape'|'invalid-sample'|'invalid-camera'|'invalid-entity'|'unrecognized-identity'|'duplicate-identity'|'invalid-holder'|'entity-limit'
export interface H3WorldValidationIssue {
  code:H3WorldFailureCode
  sample?:number
  entity?:number
  details?:readonly H3WorldEntitySchemaIssue[]
}
export const h3WorldSchemaCorrection=(issue:H3WorldValidationIssue):string=>{
  const location=issue.sample===undefined?'': ' Muestra '+(issue.sample+1)+(issue.entity===undefined?'':', entidad '+(issue.entity+1))+'.'
  const guide:Record<H3WorldFailureCode,string>={
    'invalid-boundary':'Ventana de origen invalida.',
    'invalid-predecessor':'El predecesor no pertenece a esta ventana.',
    'invalid-images':'Las imagenes de entrada no corresponden a la ventana.',
    'invalid-shape':'complete boolean, samples exactamente tres elementos.',
    'invalid-sample':'frame debe ser el numero real indicado y entities un array de hasta 12.',
    'invalid-camera':'camera exige view, axis, mapping (texto o unknown) y change cut/continuous/unknown.',
    'invalid-entity':'Cada entidad requiere todos los campos; screen visible [x,y], grid null o [x,y,z], coordenadas 0..1; estado oculto exige unknown y null. Usa textos cortos.',
    'unrecognized-identity':'Usa new-N solo para una identidad nueva realmente visible; conserva el ID y texto identity exactos de entidades ya reconocidas.',
    'duplicate-identity':'No repitas ID en una muestra.',
    'invalid-holder':'holder debe ser un ID observado o none/unknown.',
    'entity-limit':'Maximo 36 identidades observadas en la ventana; no inventes ni dupliques.',
  }
  const direction:Record<EntitySchemaViolation,string>={
    'not-object':'usa un objeto JSON o null solo si permitido',
    'invalid-id':'usa eN conocido o new-N visible nuevo',
    'invalid-enum':'usa solo los valores del esquema',
    'invalid-text':'texto no vacio de hasta 120 caracteres sin saltos; unknown si no se observa',
    'invalid-holder-id':'usa eN/new-N observado, none o unknown',
    'invalid-coordinate-pair':'null si no visible; si visible, [x,y] normalizados reales, no pixeles',
    'invalid-coordinate-triple':'null si no se puede medir; si se mide, exactamente tres numeros 0..1',
    'grid-without-landmarks':'grid null si espacio, zona o landmark no son reconocibles',
    'hidden-must-be-null':'null: no hay posicion observable',
    'hidden-must-be-unknown':'unknown: no atribuyas accion/ropa/pose/propiedad a una figura oculta',
    'visible-requires-screen':'[x,y] normalizados si se ve realmente; si no puedes localizarlo marca visibilidad incierta',
    'absence-needs-evidence':'no declares absent sin vista inequívoca; usa out-of-frame/occluded/unknown si corresponde',
  }
  const details=issue.details?.map(d=>d.field+': '+direction[d.violation]).join('; ')
  return guide[issue.code]+location+(details?' Campos concretos: '+details+'.':'')
}
/** Host-side validation only. Plans are intentionally absent: they can never be evidence. */
export function buildH3WorldReceipt(
  input:H3WorldObservationInput,raw:unknown,onInvalid?:(issue:H3WorldValidationIssue)=>void,
):H3WorldReceipt|undefined {
  const { candidateSha,ordinal,startFrame,endFrame,decodedFrames,frames,previous }=input
  const invalid=(code:H3WorldFailureCode,sample?:number,entity?:number,details?:readonly H3WorldEntitySchemaIssue[])=>{
    onInvalid?.({ code,...(sample===undefined?{}:{ sample }),...(entity===undefined?{}:{ entity }),
      ...(details?.length?{ details }:{}) });return undefined
  }
  if(!hex.test(candidateSha)||![ordinal,startFrame,endFrame,decodedFrames].every(Number.isSafeInteger)
    ||ordinal<1||startFrame<0||endFrame-startFrame<3||endFrame>decodedFrames||(decodedFrames>362&&decodedFrames!==384&&decodedFrames!==576)
  )return invalid('invalid-boundary')
  if(!validPrevious(previous,input))return invalid('invalid-predecessor')
  if(frames.length!==3)return invalid('invalid-images')
  if(!record(raw)||typeof raw.complete!=='boolean'||!Array.isArray(raw.samples)||raw.samples.length!==3)return invalid('invalid-shape')
  const wanted=sampleOrdinals(startFrame,endFrame)
  if(frames.some((f,i)=>f.frame!==wanted[i]||!Buffer.isBuffer(f.png)||f.png.length<24
    ||f.png.length>300_000||f.png.toString('hex',0,8)!=='89504e470d0a1a0a'))return invalid('invalid-images')
  const identities=previousEntities(previous)
  let sequence=Math.max(0,...[...identities.keys()].map(id=>Number(id.slice(1))))
  const aliases=new Map<string,string>()
  const samples:Sample[]=[]
  for(const [i,value] of raw.samples.entries()){
    if(!record(value)||value.frame!==wanted[i]||!Array.isArray(value.entities)||value.entities.length>12)return invalid('invalid-sample',i)
    const camera=parseCamera(value.camera)
    if(!camera)return invalid('invalid-camera',i)
    const entities:Entity[]=[]
    for(const [j,e] of value.entities.entries()){
      const entity=parseEntity(e)
      if(!entity)return invalid('invalid-entity',i,j,diagnoseH3WorldEntity(e))
      if(stable.test(entity.id)){
        const knownEntity=identities.get(entity.id)
        if(!knownEntity||knownEntity.role!==entity.role||key(knownEntity.identity)!==key(entity.identity))return invalid('unrecognized-identity',i,j)
      }else{
        if(!aliases.has(entity.id)){
          if(entity.visibility!=='visible'||!known(entity.identity))return invalid('unrecognized-identity',i,j)
          aliases.set(entity.id,'e'+(++sequence))
        }
        entity.id=requireDefined(aliases.get(entity.id))
        const knownEntity=identities.get(entity.id)
        if(knownEntity&&(knownEntity.role!==entity.role||key(knownEntity.identity)!==key(entity.identity)))return undefined
      }
      if(entities.some(e=>e.id===entity.id))return invalid('duplicate-identity',i,j)
      identities.set(entity.id,entity)
      entities.push(entity)
    }
    samples.push({ frame: requireDefined(wanted[i]),camera,entities })
  }
  if(identities.size>36)return invalid('entity-limit')
  // Missing IDs are unknown, never absent. Keep them even when not visible after a camera cut.
  for(const [i,sample] of samples.entries()){
    for(const [j,entity] of sample.entities.entries()){
      if(entity.holder!=='none'&&entity.holder!=='unknown'){
        entity.holder=aliases.get(entity.holder)??entity.holder
        if(!identities.has(entity.holder))return invalid('invalid-holder',i,j)
      }
    }
    for(const knownEntity of identities.values()){
      if(!sample.entities.some(e=>e.id===knownEntity.id))sample.entities.push(unknownEntity(knownEntity))
    }
    sample.entities.sort((a,b)=>Number(a.id.slice(1))-Number(b.id.slice(1)))
  }
  const findings:Draft['findings'][number][]=[]
  const transitions:Draft['transitions'][number][]=[]
  const prev=previous?.samples.at(-1)
  if(prev)findings.push(...compare(prev,requireDefined(samples[0])))
  for(let i=1;i<samples.length;i++){
    const a=requireDefined(samples[i-1]),b=requireDefined(samples[i])
    findings.push(...compare(a,b))
    for(const after of b.entities){
      const before=a.entities.find(e=>e.id===after.id)
      if(!before||before.visibility!=='visible'||after.visibility!=='visible')continue
      if(before.location&&after.location&&known(before.motion)&&known(before.destination)
        &&[after.location.space,after.location.zone].some(v=>key(v)===key(before.destination))
        &&(key(before.location.space)!==key(after.location.space)||key(before.location.zone)!==key(after.location.zone))
        &&b.camera.change==='continuous')
        transitions.push({ entity:after.id,from:a.frame,to:b.frame,kind:'motion',
          evidence:'Visible motion '+before.motion+'; observed arrival at '+before.destination+'.' })
      if(known(before.action)&&known(after.action)&&key(before.action)!==key(after.action))
        transitions.push({ entity:after.id,from:a.frame,to:b.frame,kind:'action',
          evidence:'Observed action change: '+before.action+' -> '+after.action+'.' })
      if(before.role==='prop'&&known(before.holder)&&known(after.holder)&&before.holder!==after.holder)
        transitions.push({ entity:after.id,from:a.frame,to:b.frame,kind:'handoff',
          evidence:'Observed holder change; exact transfer remains unverified.' })
    }
  }
  // Current visibility and the last visible state are different facts. Preserve actual
  // historic location/action after a cut hides an extra; do not treat them as current.
  const lastKnown=new Map((previous?.lastKnown??[]).map(row=>[row.entity.id,row]))
  for(const sample of samples){
    for(const entity of sample.entities)if(entity.visibility==='visible')
      lastKnown.set(entity.id,{ candidateSha,frame:sample.frame,entity:{ ...entity } })
  }
  const draft:Draft={ version:1,candidateSha,ordinal,startFrame,endFrame,decodedFrames,
    previousReceiptSha:previous?.receiptSha??null,
    ...(previous?.chainStartOrdinal?{ chainStartOrdinal:previous.chainStartOrdinal }
      :!previous&&ordinal>1?{ chainStartOrdinal:ordinal }:{}),
    evidence:frames.map(f=>({ frame:f.frame,sha:sha(f.png) })),
    samples,lastKnown:[...lastKnown.values()],complete:raw.complete,transitions,findings }
  return { ...draft,receiptSha:sha(JSON.stringify(draft)) }
}

/** Exact candidate bytes must be verified before immutable checkpoint publication. */
export async function saveH3WorldReceipt(path:string,master:string,receipt:H3WorldReceipt,signal:AbortSignal):Promise<void>{
  if(sha(await readFile(master,{ signal }))!==receipt.candidateSha)throw Error('Observed world state belongs to different media.')
  const { receiptSha,...draft }=receipt
  if(sha(JSON.stringify(draft))!==receiptSha)throw Error('Observed world state receipt integrity failed.')
  await writeFile(path,JSON.stringify(receipt),{ flag:'wx',signal })
}

/** Only actual observations go into the next generation context, never future plan text. */
export function h3WorldContinuityContext(receipt:H3WorldReceipt):string {
  const { receiptSha,...draft }=receipt
  if(sha(JSON.stringify(draft))!==receiptSha)throw Error('Observed world receipt integrity failed.')
  const state=receipt.samples.at(-1)
  return JSON.stringify({ source:'observed',receiptSha,ordinal:receipt.ordinal,complete:receipt.complete,chainStartOrdinal:receipt.chainStartOrdinal??1,
    lastFrame:state?.frame,camera:state?.camera,entities:state?.entities,lastKnown:receipt.lastKnown,
    transitions:receipt.transitions,findings:receipt.findings })
}

/** Resume only from the exact host-owned checkpoint and master. A future plan
 * cannot substitute for evidence or a different saved candidate. */
export async function loadH3WorldReceipt(path:string,master:string,expected:{
  candidateSha:string
  ordinal:number
  startFrame:number
  endFrame:number
  previousReceiptSha:string|null
},signal:AbortSignal):Promise<H3WorldReceipt>{
  const data=await readFile(path,{ signal })
  if(data.length>512_000)throw Error('Observed world checkpoint is too large.')
  const receipt=JSON.parse(data.toString('utf8')) as H3WorldReceipt
  const { receiptSha,...draft }=receipt
  if(receipt.version!==1||sha(JSON.stringify(draft))!==receiptSha
    ||receipt.candidateSha!==expected.candidateSha||receipt.ordinal!==expected.ordinal
    ||receipt.startFrame!==expected.startFrame||receipt.endFrame!==expected.endFrame
    ||receipt.previousReceiptSha!==expected.previousReceiptSha
    ||sha(await readFile(master,{ signal }))!==expected.candidateSha)
    throw Error('Observed world checkpoint does not match this exact candidate and boundary.')
  return receipt
}
