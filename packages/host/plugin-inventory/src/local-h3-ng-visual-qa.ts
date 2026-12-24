import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { createH3LocalVisionVerifier, findH3SpeakerCrop } from './local-h3-local-vision.js'
import { composeH3FaceContactSheet, extractH3VisualFrames, type VisualInput, type VisualFrame } from './local-h3-visual-review.js'

function requireDefined<T>(value:T|undefined|null):T {
  if(value===undefined||value===null)throw Error('Missing required H3 state.')
  return value
}


type Check = ReturnType<typeof createH3LocalVisionVerifier>
type Verdict = Awaited<ReturnType<Check>>
type Route = Parameters<typeof createH3LocalVisionVerifier>[0]
type Shot = { ordinal:number; scene:string; anchor:string; cast:readonly string[] }
type Kind = 'shot'|'seam'|'editorial'|'assembly'|'visible-cut-candidate'
interface VisibleCutWindow { readonly frame:number; readonly first:number; readonly last:number; readonly samples:readonly number[] }
interface VisibleCutEvidence {
  readonly candidateSha:string
  readonly status:'measured'|'unavailable'
  readonly approval:'not-issued'
  readonly schema?:number
  readonly windows:readonly VisibleCutWindow[]
  readonly candidateCount?:number
  readonly unreviewedCandidateFrames?:readonly number[]
}
type VisibleCutCoverage='measured'|'unavailable'|'partial'
export interface NgVisualReviewInput {
  readonly candidateSha:string
  readonly frames:number
  readonly shots:readonly Shot[]
  readonly dialogue?:readonly string[]
  /** Master-relative, independently measured speech bounds indexed by editorial shot. */
  readonly speechBounds?:readonly (VisualInput['speech']|undefined)[]
  readonly visualStyle?:string
  readonly references:VisualInput['references']
  /** Host-validated worker receipt; start_s is the first delivered frame of the physical chunk. */
  readonly chunks:readonly { start:number; end:number }[]
}
export interface NgVisualReviewRecord {
  readonly kind:Kind
  readonly ordinal:number
  readonly verdict:Verdict
}
type NgVisualState = 'consistent-samples'|'visual-mismatch'|'not-certified'
export interface NgVisualReviewReceipt {
  readonly candidateSha:string
  readonly status:NgVisualState
  readonly lipSyncVerified:false
  readonly mouthStatus:'not-applicable'|'pending'|'consistent-samples'|'speaker-mismatch'
  readonly records:readonly NgVisualReviewRecord[]
  readonly visibleCutCoverage?:VisibleCutCoverage
  readonly speechTiming?:readonly { ordinal:number; status:'missing-bounds'|'identity-pending'|'timed'; bounds?:NonNullable<VisualInput['speech']> }[]
  readonly reason?:string
}
type ReviewDeps = {
  check:Check
  extract:(frames:readonly number[],signal:AbortSignal)=>Promise<readonly VisualFrame[]>
  visibleCuts?:VisibleCutEvidence
  progress?:(kind:Kind,ordinal:number)=>Promise<void>
}

const digest=(png:Buffer)=>createHash('sha256').update(png).digest('hex')
const keys=['cast','props','style','continuity','narrative']
/** The previous verifier marks missing speech bounds as not certified. Keep this
 * distinct from visual evidence: actual lipsync is never certified by stills. */
function pictureState(v:Verdict):NgVisualState {
  if(v.status==='visual-mismatch')return v.status
  if(!('findings' in v)||!v.findings||(v.findings.length!==keys.length&&v.findings.length!==keys.length+1)
    ||keys.some(key=>!v.findings.some(f=>f.check===key&&f.decision==='match')))return 'not-certified'
  return 'consistent-samples'
}
export interface NgShotWindow { readonly first:number;readonly endExclusive:number }
export function ngShotWindows(input:Pick<NgVisualReviewInput,'shots'|'frames'|'chunks'>):NgShotWindow[]|undefined {
  if(![2,3,4,6].includes(input.shots.length)||input.frames!==input.shots.length*96
    ||input.chunks.length!==input.shots.length||input.shots.some((s,i)=>s.ordinal!==i+1))return undefined
  const starts=input.chunks.map(c=>Math.round(c.start*24))
  const ends=input.chunks.map(c=>Math.round(c.end*24))
  if(starts[0]!==0||input.chunks.some((c,i)=>!Number.isFinite(c.start)||!Number.isFinite(c.end)
    ||c.end<=c.start||Math.abs(c.start*24-requireDefined(starts[i]))>.05||Math.abs(c.end*24-requireDefined(ends[i]))>.05
    ||(i>0&&(requireDefined(starts[i])!==ends[i-1]||requireDefined(starts[i])>=input.frames-2))))return undefined
  const rawEnd=ends.at(-1)
  if(rawEnd===undefined||rawEnd<input.frames||rawEnd>input.frames+24)return undefined
  const windows=starts.map((first,i)=>({ first,endExclusive:Math.min(input.frames,requireDefined(ends[i])) }))
  return windows.every(w=>w.endExclusive-w.first>=5)?windows:undefined
}
export function ngShotWindowSamples(window:NgShotWindow):readonly number[] {
  return [window.first,Math.floor((window.first+window.endExclusive-1)/2),window.endExclusive-1]
}
export function ngPhysicalSeams(input:NgVisualReviewInput):number[]|undefined {
  return ngShotWindows(input)?.slice(1).map(w=>w.first)
}

/** Recover reviews from the exact delivered master; no new rendering, remote tools,
 * scene substitution or fake approval. Every planned shot and physical seam plus
 * the assembly must provide complete local visual evidence. */
export async function reviewNgVisualEvidence(input:NgVisualReviewInput,deps:ReviewDeps,signal:AbortSignal):Promise<NgVisualReviewReceipt>{
  signal.throwIfAborted()
  const records:NgVisualReviewRecord[]=[]
  const speechTiming:NonNullable<NgVisualReviewReceipt['speechTiming']>[number][]=[]
  let visibleCutCoverage:VisibleCutCoverage='unavailable'
  const base={ candidateSha:input.candidateSha,lipSyncVerified:false as const }
  const mouthStatus=():NgVisualReviewReceipt['mouthStatus']=>{
    const speaking=input.shots.filter((_s,i)=>!!input.dialogue?.[i]?.trim())
    if(!speaking.length)return 'not-applicable'
    const mouths=speaking.map((s)=>{
      const verdict=records.find(r=>r.kind==='shot'&&r.ordinal===s.ordinal)?.verdict
      return verdict&&'findings' in verdict?verdict.findings?.find(f=>f.check==='mouth'):undefined
    })
    if(mouths.some(m=>m?.decision==='mismatch'))return 'speaker-mismatch'
    return mouths.every(m=>m?.decision==='match')?'consistent-samples':'pending'
  }
  const unavailable=(reason:string):NgVisualReviewReceipt=>({ ...base,status:records.some(r=>r.verdict.status==='visual-mismatch')?'visual-mismatch':'not-certified',records,mouthStatus:mouthStatus(),speechTiming,visibleCutCoverage,reason })
  const windows=ngShotWindows(input)
  if(!windows||!input.references.length||input.references.length>3)return unavailable('Falta evidencia autorizada de tomas, empalmes o referencias.')
  const seams=windows.slice(1).map(w=>w.first)
  const check=async(kind:Kind,ordinal:number,storyBoard:string,first:number,last:number,
    timeline:NonNullable<VisualInput['timeline']>,refs:VisualInput['references'],
    speechExpected:boolean,sampleOrdinals?:readonly number[],speech?:VisualInput['speech'],boundaryFrame?:number,speechIdentityPending?:true)=>{
    await deps.progress?.(kind,ordinal)
    signal.throwIfAborted()
    const review:VisualInput={ candidateSha:input.candidateSha,storyBoard,timeline,references:refs,
      rawFrames:input.frames,trimHead:first,trimTail:input.frames-last-1,
      ...(kind==='shot'?{ speechExpected,...(speechIdentityPending?{ speechIdentityPending }:{}) }:{ visualOnly:true }),
      ...(sampleOrdinals?{ sampleOrdinals }:{}),...(speech?{ speech }:{}),
      ...(boundaryFrame!==undefined?{ boundaryFrame }:{}) }
    let verdict:Verdict
    try{
      verdict=await deps.check(review,signal)
      // Retry once only if frame decoding/host evidence could not be materialized.
      if(verdict.status==='not-certified'&&!('findings' in verdict)
        &&/Faltan fotogramas reales|respuesta visual no incluye evidencia/u.test(verdict.reason))
        verdict=await deps.check(review,signal)
    }catch{
      signal.throwIfAborted()
      verdict={ candidateSha:input.candidateSha,lipSyncVerified:false,status:'not-certified',
        reason:'No se obtuvo evidencia valida para esta revision independiente.' }
    }
    records.push({ kind,ordinal,verdict })
  }
  try {
    for(const [i,shot] of input.shots.entries()){
      const window=requireDefined(windows[i]),first=window.first,last=window.endExclusive-1
      let refs=input.references
      if(i>0){
        let frame:VisualFrame|undefined
        try{frame=(await deps.extract([first-1],signal))[0]}catch{signal.throwIfAborted()}
        if(!frame||frame.frame!==first-1){
          records.push({ kind:'shot',ordinal:shot.ordinal,verdict:{ candidateSha:input.candidateSha,lipSyncVerified:false,
            status:'not-certified',reason:'Falta el final real de la toma anterior.' } })
          continue
        }
        refs=[...refs,{ label:'Final real toma anterior (candidato)',png:frame.png,sha:digest(frame.png) }]
      }
      const speechExpected=!!input.dialogue?.[i]?.trim()
      const measured=input.speechBounds?.[i]
      // No guessed identity or clipped/shifted speech windows. The old verifier requires
      // an actual group reference and an explicitly named canonical speaker.
      const timing=speechExpected&&measured&&Number.isSafeInteger(measured.startFrame)&&Number.isSafeInteger(measured.endFrame)
        &&measured.startFrame>=first&&measured.startFrame+1<measured.endFrame&&measured.endFrame<=last+1
        &&(!shot.cast.length||shot.cast.includes(measured.speaker))
        &&measured.speaker!=='group'?measured:undefined
      const speech=timing&&refs.filter(r=>r.label==='group').length===1&&refs.filter(r=>r.label===timing.speaker).length===1?timing:undefined
      if(speechExpected)speechTiming.push({ ordinal:shot.ordinal,status:!timing?'missing-bounds':speech?'timed':'identity-pending',...(timing?{ bounds:timing }:{}) })
      await check('shot',shot.ordinal,shot.scene,first,last,{
        ordinal:shot.ordinal,...(i?{ previousScene:requireDefined(input.shots[i-1]).scene }:{}),
        futureScenes:input.shots.slice(i+1).map(s=>s.scene),
        ...(input.visualStyle?{ visualStyle:input.visualStyle }:{}),
        ...(shot.cast.length?{ visibleCast:shot.cast }:{}),
        ...(shot.anchor?{ openingAnchor:shot.anchor }:{}),
      },refs,speechExpected,undefined,speech,undefined,timing&&!speech?true:undefined)
    }
    const boundaries=[
      ...seams.map((seam,i)=>({ seam,kind:'seam' as const,ordinal:i+1 })),
      ...input.shots.slice(1).map((_s,i)=>({ seam:(i+1)*96,kind:'editorial' as const,ordinal:i+1 }))
        .filter(b=>!seams.includes(b.seam)),
    ]
    for(const { seam,kind,ordinal } of boundaries){
      const start=seam-2,end=seam+2
      const before=requireDefined(input.shots[ordinal-1])
      const after=requireDefined(input.shots[ordinal])
      const board='Empalme '+kind+' de fotogramas '+(seam-1)+' y '+seam
        +(kind==='editorial'?'. Limite nominal, no prueba que haya corte real ni exige una accion exacta en este fotograma. ':'')
        +'. PRIMERO contrasta el estado fisico observado: en cada lado separa postura, posicion, mirada, manos, apoyo corporal y objetos que toca cada persona. '
        +'Nombra que accion intermedia se ve realmente y que falta. Un corte de camara no justifica saltar una accion causal: '
        +'si cambia el apoyo, el contacto con un objeto o la posicion sin que se vea la transicion necesaria, marca mismatch en continuidad/narrativa. '
        +'Es obligatorio no inferir una accion porque el guion la pide; si no se puede determinar por los fotogramas, marca unclear. '
        +'Compara el final real anterior con el inicio real siguiente, no solo ropa o identidad. '
        +'Contexto previsto anterior: '+before.scene.slice(0,300)+' / Contexto previsto siguiente: '+after.scene.slice(0,300)
      await check(kind,ordinal,board,start,end,{ ordinal:after.ordinal,futureScenes:[],
        previousScene:before.scene.slice(0,1600),
        ...(input.visualStyle?{ visualStyle:input.visualStyle }:{}) },input.references,
      false,[start,seam-1,seam,seam+1,end],undefined,seam)
    }
    // Visible scene changes may precede or follow both nominal and latent seams.
    // The CPU probe only proposes measurement locations; visual semantics decide.
    const visible=deps.visibleCuts
    if(visible?.status==='measured'&&visible.schema===1&&visible.candidateSha===input.candidateSha&&visible.approval==='not-issued'
      &&Array.isArray(visible.windows)&&visible.windows.length<=6&&Array.isArray(visible.unreviewedCandidateFrames)
      &&visible.candidateCount===visible.windows.length+visible.unreviewedCandidateFrames.length){
      const expected=new Set(boundaries.map(b=>b.seam))
      const allFrames=[...visible.windows.map(w=>w.frame),...visible.unreviewedCandidateFrames]
      const validFrame=(f:number)=>Number.isSafeInteger(f)&&f>0&&f<input.frames&&!expected.has(f)
      const valid=allFrames.every(validFrame)&&new Set(allFrames).size===allFrames.length&&visible.windows.every(w=>
        w.first===Math.max(0,w.frame-2)&&w.last===Math.min(input.frames-1,w.frame+2)&&Array.isArray(w.samples)
        &&w.samples.length===w.last-w.first+1&&w.samples.every((sample:number,i:number)=>sample===w.first+i))
      if(valid){
        visibleCutCoverage=visible.unreviewedCandidateFrames.length?'partial':'measured'
        for(const [index,w] of visible.windows.entries()){
          // Use the nearest editorial boundary within one second to supply both planned contexts,
          // even when the actual edit falls within the previous nominal time range.
          const nearest=boundaries.slice().sort((a,b)=>Math.abs(a.seam-w.frame)-Math.abs(b.seam-w.frame))[0]
          const shot=Math.max(0,windows.findIndex(v=>w.frame>=v.first&&w.frame<v.endExclusive))
          const transition=nearest&&Math.abs(nearest.seam-w.frame)<=24?nearest.ordinal:undefined
          const before=requireDefined(input.shots[transition===undefined?shot:transition-1])
          const after=requireDefined(input.shots[transition??shot])
          const board='Corte visual candidato entre fotogramas reales '+(w.frame-1)+' y '+w.frame
            +'. No es un defecto por si solo. Contrasta exactamente postura, posicion, mirada, manos, apoyo corporal, objetos, vestuario, fondo y estilo antes y despues. '
            +'Busca una accion causal faltante, salto espacial o sustitucion injustificada; no inferir acciones del guion. '
            +'Un corte deliberado coherente es valido. Si las muestras no permiten decidir, marca unclear. '
            +'Contexto previsto anterior: '+before.scene.slice(0,400)+' / Contexto previsto siguiente: '+after.scene.slice(0,400)
          await check('visible-cut-candidate',index+1,board,w.first,w.last,{ ordinal:after.ordinal,
            previousScene:before.scene.slice(0,1600),futureScenes:[],
            ...(input.visualStyle?{ visualStyle:input.visualStyle }:{}) },
          input.references,false,w.samples,undefined,w.frame)
        }
      }
    }
    await check('assembly',1,('Montaje completo. Orden de acciones: '+input.shots.map(s=>s.ordinal+': '+s.scene).join(' / ')).slice(0,1600),
      0,input.frames-1,{ ordinal:1,futureScenes:[],...(input.visualStyle?{ visualStyle:input.visualStyle }:{}) },
      input.references,false,[0,Math.floor(input.frames/2),input.frames-1])
  }catch{
    signal.throwIfAborted()
    return unavailable('No se pudo completar la revision visual local.')
  }
  const states=records.map(r=>pictureState(r.verdict))
  const status:NgVisualState=states.includes('visual-mismatch')?'visual-mismatch':
    visibleCutCoverage==='measured'&&states.every(s=>s==='consistent-samples')?'consistent-samples':'not-certified'
  return { ...base,status,records,mouthStatus:mouthStatus(),speechTiming,visibleCutCoverage,...(status==='not-certified'?{ reason:visibleCutCoverage==='measured'?'Una o mas revisiones no tienen evidencia visual concluyente.':'Revision de cortes visibles no disponible o parcial; se conserva el candidato sin certificar.' }:{}) }
}

/** Production adapter binds existing Host extractor and existing pinned local-only verifier. */
export async function reviewNgVisualMaster(input:NgVisualReviewInput,options:{
  python:string
  workspace:string
  path:string
  baseURL:string
  manager:Route['manager']
  mediaLeaseReleased:Route['mediaLeaseReleased']
  progress?:ReviewDeps['progress']
},signal:AbortSignal):Promise<NgVisualReviewReceipt>{
  const unbound=():NgVisualReviewReceipt=>({ candidateSha:input.candidateSha,status:'not-certified',lipSyncVerified:false,
    records:[],visibleCutCoverage:'unavailable',mouthStatus:input.dialogue?.some(l=>l.trim())?'pending':'not-applicable',reason:'El archivo revisado no coincide con el candidato guardado.' })
  if(digest(await readFile(options.path,{ signal }))!==input.candidateSha)return unbound()
  const extract=(frames:readonly number[],s:AbortSignal)=>extractH3VisualFrames(options.python,options.workspace,
    options.path,input.frames,frames,s)
  const exec=promisify(execFile)
  const transform=async(png:Buffer,code:string,args:readonly number[],turn:AbortSignal)=>{
    const source=join(options.workspace,randomUUID()+'.png'),output=join(options.workspace,randomUUID()+'.png')
    try {
      await writeFile(source,png,{ flag:'wx',signal:turn })
      await exec(options.python,['-I','-c',code,source,output,...args.map(String)],{ signal:turn,windowsHide:true,timeout:20_000 })
      return await readFile(output,{ signal:turn })
    }finally{await unlink(source).catch(()=>{});await unlink(output).catch(()=>{})}
  }
  const cropPng:NonNullable<Route['cropPng']>=(png,rect,turn)=>transform(png,
    'import sys; from PIL import Image; x,y,w,h=map(int,sys.argv[3:]); Image.open(sys.argv[1]).crop((x,y,x+w,y+h)).save(sys.argv[2],format="PNG")',
    [rect.left,rect.top,rect.width,rect.height],turn)
  const resizePng:NonNullable<Route['resizePng']>=(png,width,height,turn)=>transform(png,
    'import sys; from PIL import Image; Image.open(sys.argv[1]).resize(tuple(map(int,sys.argv[3:])),Image.Resampling.LANCZOS).save(sys.argv[2],format="PNG")',
    [width,height],turn)
  // A single named opening composition can serve as the group only with a real,
  // independently confirmed face crop, as in the original Niko director.
  let reviewInput=input
  const single=input.references.length===1?input.references[0]:undefined
  if(single&&input.speechBounds?.some(b=>b?.speaker===single.label)){
    const traits=input.shots.find(s=>s.cast.includes(single.label))?.scene??''
    if(traits.trim()){
      const crop=await findH3SpeakerCrop({ png:single.png,sha:single.sha,speaker:single.label,traits:traits.slice(0,500) },
        { baseURL:options.baseURL,manager:options.manager,mediaLeaseReleased:options.mediaLeaseReleased,
          cropPng,resizePng,
          composeContactSheet:(panels,turn,maxPanel)=>composeH3FaceContactSheet(options.python,panels,turn,maxPanel) },signal)
      if(crop)reviewInput={ ...input,references:[{ ...single,label:'group' },{ label:single.label,png:crop.png,sha:crop.sha }] }
    }
  }
  let visibleCuts:VisibleCutEvidence|undefined
  const seams=ngPhysicalSeams(input)
  if(seams){
    try{
      // Fixed NG qualification enforces 4-second editorial shots at 24fps in ngPhysicalSeams.
      // Do not derive visible edits from those ranges: the exact MP4 is probed separately.
      const url=new URL('../../../../scripts/phoenix-cinema/perception/host-adapter.mjs',import.meta.url)
      const adapter=await import(url.href) as { collectVisibleCuts:(options:unknown)=>Promise<VisibleCutEvidence> }
      const expectedBoundaries=[...new Set([...seams,...input.shots.slice(1).map((_s,i)=>(i+1)*96)])].sort((a,b)=>a-b)
      visibleCuts=await adapter.collectVisibleCuts({ python:options.python,allowedRoot:options.workspace,
        candidatePath:options.path,signal,timeoutMs:30000,reviewBudget:6,
        manifest:{ candidateSha:input.candidateSha,totalFrames:input.frames,fps:24,
          shots:input.shots.map((s,i)=>({ ordinal:s.ordinal,startFrame:i*96,endFrame:(i+1)*96,dialogue:!!input.dialogue?.[i]?.trim() })),
          expectedBoundaries,existing:{},providers:{} } })
    }catch{signal.throwIfAborted()}
  }
  const review=await reviewNgVisualEvidence(reviewInput,{ check:createH3LocalVisionVerifier({ baseURL:options.baseURL,
    manager:options.manager,mediaLeaseReleased:options.mediaLeaseReleased,extract,corroborateSceneMismatch:true,sceneSchemaRecovery:true,
    extractDetail:(frames,turn)=>extractH3VisualFrames(options.python,options.workspace,options.path,input.frames,frames,turn,true),
    cropPng,resizePng,composeContactSheet:(panels,turn,maxPanel)=>composeH3FaceContactSheet(options.python,panels,turn,maxPanel) }),extract,
  ...(visibleCuts?{ visibleCuts }:{}),...(options.progress?{ progress:options.progress }:{}) },signal)
  return digest(await readFile(options.path,{ signal }))===input.candidateSha?review:unbound()
}
