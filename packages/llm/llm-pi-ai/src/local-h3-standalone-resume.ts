import { isDeepStrictEqual } from 'node:util'
import { classifyH3SavedIntent, explicitH3OrdinalRepair, explicitStandaloneSplit24Request, explicitStandaloneSplit60Request, H3_PRODUCTION_LIMITS } from '@phoenix-ai/dsh-llm'
/** Native tool calls and their Host evidence are durable conversation events. */
type Event = { readonly type: string; readonly data: unknown }
type PreencoderResume = { requestId:string;referenceSha:string }
type Selection = { kind:'normal' } | { kind:'unavailable' } | { kind:'blocked'; openingRepair?:true }
  | { kind:'resume'; args:Record<string,unknown>;preencoderResume?:PreencoderResume;replayHumanQuote?:string;replayRepair?:{ ordinal:number;direction:string;replacementScene?:string } }
const record=(v:unknown):Record<string,unknown>|undefined =>
  v!==null && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : undefined

function textBlocks(blocks:unknown):string {
  return Array.isArray(blocks) ? blocks.map(record).filter(b=>b?.type==='text'&&typeof b.text==='string')
    .map(b=>b?.text).join(' ') : ''
}

function sameVideoRequest(text:string):boolean {
  const normalized=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  const request=normalized.replace(/\b(?:sin cambiar(?: nada)?|sin cambios|no (?:cambies|modifiques) nada|without changes|unchanged)\b/gu,'')
  const follows = /\b(?:continua(?:r|mos)?|sigue|retoma(?:r)?|reanuda(?:r)?|prosigue|reintenta(?:r)?|recupera(?:r)?)\b/u.test(request)
    || /\b(?:continue|resume|retry|recover)\b/u.test(request)
  const sameWork = /\b(?:mismo|ese|este|dicho|anterior|same|existing|previous)\s+(?:cortometraje|corto|video|clip|short|film)\b/u
    .test(request)
    || /\b(?:cortometraje|corto|video|clip)\s+anterior\b/u.test(request)
    || /\b(?:misma|esa|esta|dicha|anterior)\s+produccion\b/u.test(request)
  const negated = /\b(?:no (?:continua|continues|sigas|reanudes|retomes|reintentes?|recuperes?))\b/u.test(request)
    || /\b(?:not continue|do not resume|do not retry|do not recover)\b/u.test(request)
  // A generic request to fix discovered defects is quality recovery, not a
  // replacement brief. Explicit story, camera, or dialogue edits still differ.
  const genericSpanish=new RegExp(
    '\\b(?:corrige|repara|arregla|soluciona)\\s+(?:automaticamente\\s+)?(?:cualquier|los|las|todos los|todas las)\\s+'
    +'(?:defectos?|errores?|fallos?|problemas?|incoherencias)(?:\\s+que\\s+(?:encuentres|detectes|identifiques))?\\b','gu')
  let creativeRequest=request.replace(genericSpanish,'')
    .replace(/\b(?:corrige|repara|arregla|soluciona)\s+(?:(?:solo|automaticamente)\s+)?(?:la parte|la toma|el fragmento|el tramo)\s+defectuos[ao]\b/gu,'')
    .replace(/\b(?:fix|repair|correct)\s+(?:any|all|the)\s+(?:defects?|errors?|issues?|problems?)(?:\s+you\s+(?:find|detect))?\b/gu,'')
  // A reference-only quality repair is not an editorial rewrite when the human
  // explicitly requires the same script and forbids creating another plan.
  // Strip only the narrow preservation/repair clauses; any separate creative
  // change (including a new ending, dialogue or added character) still blocks reuse.
  const preservesPlan=/\b(?:conserva|preserva|manten)\s+(?:el\s+)?guion\b/u.test(request)
    && /\bno\s+(?:crees|generes|hagas|inicies)\s+(?:otro|un nuevo)\s+plan\b/u.test(request)
    && /\breferencia\s+(?:aprobada|guardada)\b|\b(?:primera|segunda|tercera|ultima)\s+referencia\b/u.test(request)
  if(preservesPlan){
    creativeRequest=creativeRequest
      .replace(/\b(?:la\s+)?reparacion\s+de\s+la\s+(?:(?:primera|segunda|tercera|ultima)\s+)?referencia\s+se\s+ha\s+actualizado\s*:?/gu,'')
      .replace(/\b(?:corrige|repara|arregla)\s+(?:la|el)\s+(?:pose|postura|encuadre|anatomia|proporcion)\s+(?:real\s+|defectuos[ao]\s+)?(?:de\s+[a-z0-9]+\s+)?(?:sin\s+cambiar\s+)?los\s+detalles\s+correctos\b/gu,'')
  }
  const changes = /\b(?:pero|but|cambi\w*|modific\w*|ajust\w*|corrig\w*|agreg\w*|edit\w*|corta\w*)\b/u.test(creativeRequest)
    || /\b(?:reemplaz\w*|sustitu\w*|change\w*|replace\w*|add)\b/u.test(creativeRequest)
    || /\b(?:repar(?!t)\w*|arregl\w*|solucion\w*|fix|repair|correct)\b/u.test(creativeRequest)
  const fresh = /\b(?:otro|otra|nuevo|nueva|new|another)\s+(?:cortometraje|corto|video|clip|short|film)\b/u
    .test(request)
  return follows && sameWork && !negated && !changes && !fresh
}

function hasDeliveredEvidence(message:Record<string,unknown>|undefined):boolean {
  if(!Array.isArray(message?.content))return false
  return message.content.map(record).some((block)=>{
    if(block?.type!=='tool-result'||block.isError===true)return false
    const text=textBlocks(block.content)
    return (text.startsWith('Tomas listas ') && text.includes('PHOENIX_H3_STANDALONE_CONTINUATION:'))
      || text.startsWith('Video local generado: ') || text.startsWith('Montaje local guardado en ')
  })
}

// Compatibility for already persisted Host evidence before the typed reference-review result.
function hasSavedReferenceEvidence(message:Record<string,unknown>|undefined):boolean {
  if(!Array.isArray(message?.content))return false
  return message.content.map(record).some((block)=>{
    if(block?.type!=='tool-result'||block.isError!==true)return false
    const value=textBlocks(block.content).trim()
    return value.length<=800 && /^(?:Error:\s*)?Referencia conservada; estado inicial no certificado: .+$/u.test(value)
  })
}
function isEditorialRevision(raw:unknown):boolean {
  if(typeof raw!=='string')return false
  try{return Object.hasOwn(record(JSON.parse(raw))??{},'standaloneRepair')}catch{return false}
}
function standaloneArguments(raw:unknown):Record<string,unknown>|undefined {
  if(typeof raw!=='string'||raw.length>2_000_000)return undefined
  let args:Record<string,unknown>|undefined
  try{args=record(JSON.parse(raw))}catch{return undefined}
  if(!args || ['seriesId','episode','cast','characters','guideWav','repairShots'].some(key=>Object.hasOwn(args,key))
    || args.resume===true||typeof args.imagePrompt!=='string'||!args.imagePrompt.trim()
    || (typeof args.videoPrompt!=='string'&&!Array.isArray(args.scenes)))return undefined
  return args
}
/** Only recompile a first opening that has never been rendered. Keep every
 * authored nonvisual field, subsequent shot, cast and spoken literal frozen.
 * Physical actions needed to reach the existing second opening belong in shot 1,
 * not in a new cut marker; the normal Host preflights still evaluate the rewrite.
 */
function safeFirstOpeningCorrection(
  prior:Record<string,unknown>|undefined,next:Record<string,unknown>|undefined,
):Record<string,unknown>|undefined {
  const priorScenes=prior?.scenes,nextScenes=next?.scenes
  if(!prior||!next||typeof prior.imagePrompt!=='string'||typeof next.imagePrompt!=='string'
    ||prior.imagePrompt.trim()===next.imagePrompt.trim()||!Array.isArray(priorScenes)||!Array.isArray(nextScenes)
    ||priorScenes.length!==nextScenes.length||typeof priorScenes[0]!=='string'||typeof nextScenes[0]!=='string'
    ||priorScenes[0]===nextScenes[0])return undefined
  if([...new Set([...Object.keys(prior),...Object.keys(next)])].some(key=>
    key!=='imagePrompt'&&key!=='scenes'&&!isDeepStrictEqual(prior[key],next[key])))return undefined
  const markers=(scene:string)=>scene.match(/\[(?:cast|speaker|cut)\b[^\]]*\]/giu)??[]
  for(let i=0;i<priorScenes.length;i++){
    const before:unknown=priorScenes[i],after:unknown=nextScenes[i]
    if(typeof before!=='string'||typeof after!=='string'||!isDeepStrictEqual(markers(before),markers(after)))return undefined
    const line:unknown=Array.isArray(prior.dialogue)?prior.dialogue[i]:undefined
    if(typeof line==='string'&&line.trim()&&before.includes(line)&&!after.includes(line))return undefined
  }
  // The proposal may accidentally restate later visuals; use ONLY the
  // authorized opening fields. Copy all other bytes from the admitted brief.
  return { ...prior,imagePrompt:next.imagePrompt,scenes:[nextScenes[0] as unknown,...(priorScenes as unknown[]).slice(1)] }
}

export function findLocalH3StandaloneResume(events:readonly Event[], currentCallId:string, repair=false):Selection {
  if (!repair) {
    const preencoder=findExplicitSplit60PreencoderResume(events,currentCallId)
    if(preencoder)return { kind:'resume',args:preencoder.args,
      preencoderResume:{ requestId:preencoder.requestId,referenceSha:preencoder.referenceSha } }
    const exactMinute=findExplicitSplit60Draft(events,currentCallId)
    if(exactMinute)return { kind:'resume',args:exactMinute }
  }
  let request=0
  let continuation=false
  let humanQuote=''
  let editorial=false
  let currentRequest:number|undefined
  let currentOrdinal:number|undefined
  type CallEvidence={
    callId:string
    masterTerminal:boolean
    humanQuote:string
    request:number
    continuation:boolean
    editorial:boolean
    args:unknown
    guideBlocked:boolean
    unclearReference?:boolean
    styleMismatch?:boolean
    openingMismatch?:boolean
    portraitBlocked:boolean
    referencePhase:boolean
    referencePlans:Set<string>
    preflightOnly:boolean
    evidence:boolean
    denied:boolean
    terminal:boolean
    rendered:boolean
    deliveredMaster:boolean
    byRevision:Map<string,{ accepted:Set<number>; rejected:Set<number>;assembled:Set<number>;candidates:Map<number,string> }>
  }
  const calls=new Map<string,CallEvidence>()
  const inspectorCalls=new Set<string>()
  const inspectedTranscripts=new Map<string,string>()
  const normalizeSpeech=(text:string)=>text.replace(/\[\d+(?:\.\d+)?s\]/gu,' ').normalize('NFD').replace(/\p{M}/gu,'')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  const inspectedVoiceDefect=(call:CallEvidence,proof:{ candidates:Map<number,string>;accepted:Set<number> },ordinal:number):boolean=>{
    const sha=proof.candidates.get(ordinal),args=standaloneArguments(call.args)
    const line:unknown=Array.isArray(args?.dialogue)?args.dialogue[ordinal-1]:undefined
    const actual=sha?inspectedTranscripts.get(sha):undefined
    if(proof.accepted.has(ordinal)||typeof line!=='string'||!line.trim()||!actual)return false
    const expected=normalizeSpeech(line),heard=normalizeSpeech(actual)
    // One further candidate may be justified by measured disagreement, never acceptance.
    return !!expected&&heard.split(' ').length>=2&&heard!==expected
  }
  const witnessedOpening=(call:CallEvidence):boolean=>!!call.openingMismatch&&!call.denied&&!call.rendered&&!call.terminal
    &&call.referencePlans.size===1&&call.byRevision.has([...call.referencePlans][0]??'')
  const correctionAlreadyUsed=(call:CallEvidence):boolean=>[...calls.values()].some(prior=>
    prior!==call&&prior.request<=call.request&&prior.request>=call.request-1
    &&(prior.request===call.request||call.continuation)&&witnessedOpening(prior)
    &&safeFirstOpeningCorrection(standaloneArguments(prior.args),standaloneArguments(call.args)))

  for(const event of events){
    const data=record(event.data)
    if(event.type==='user/message'&&record(data?.source)?.kind==='user'){
      request++
      const quote=textBlocks(data?.content)
      humanQuote=quote
      continuation=sameVideoRequest(quote)
      editorial=hasExplicitPreservationQuote(quote)
    }
    if(event.type==='tool/call'&&typeof data?.callId==='string'&&typeof data.name==='string'
      &&/^(?:mcp__(?:phoenix_browser|chrome)__)?video_media_inspect$/u.test(data.name))inspectorCalls.add(data.callId)
    if(event.type==='tool/call'&&data?.name==='local_video_generation'&&typeof data.callId==='string'){
      if(data.callId===currentCallId){
        if(!repair){
          const turn=[...calls.values()].filter(call=>call.request===request&&!call.denied)
          const unclear=turn.filter(call=>call.unclearReference)
          if(unclear.length){
            const prior=unclear[0],args=standaloneArguments(prior?.args)
            if(unclear.length===1&&prior&&args&&turn.at(-1)===prior&&!turn.some(c=>c.rendered||c.terminal))
              return { kind:'resume',args,replayHumanQuote:prior.humanQuote }
            return { kind:'blocked' }
          }
          const rejected=turn.find(call=>call.guideBlocked)
          if(rejected){
            // A changed visual brief is eligible once, before any rendered lineage.
            // All other fields, including exact dialogue and asset versions, stay frozen.
            const prior=standaloneArguments(rejected.args),next=standaloneArguments(data.arguments)
            if(turn.at(-1)===rejected&&witnessedOpening(rejected)&&!turn.some(c=>c.rendered||c.terminal)
              &&!correctionAlreadyUsed(rejected)){
              const corrected=safeFirstOpeningCorrection(prior,next)
              return corrected?{ kind:'resume',args:corrected,replayHumanQuote:rejected.humanQuote }
                :{ kind:'blocked',openingRepair:true }
            }
            const style=(value:unknown)=>typeof value==='string'?value.trim().toLowerCase().replace(/\s+/gu,' '):''
            if(!continuation&&rejected.styleMismatch&&turn.at(-1)===rejected&&
              !turn.some(c=>c.rendered||c.terminal)&&prior&&next&&
              Array.isArray(prior.actorAssets)&&prior.actorAssets.length&&
              style(prior.visualStyle)&&style(next.visualStyle)&&style(prior.visualStyle)!==style(next.visualStyle)&&
              [...new Set([...Object.keys(prior),...Object.keys(next)])].every(key=>
                key==='visualStyle'||key==='imagePrompt'||JSON.stringify(prior[key])===JSON.stringify(next[key])))
              return { kind:'normal' }
            return { kind:'blocked' }
          }
        }
        if(!repair&&continuation){
          // Retrying in a later explicit continuation may revise the failed
          // opening once, but only before any real render or competing plan.
          const recent=[...calls.values()].reverse().find(c=>!c.denied&&(c.referencePhase||c.rendered||c.terminal))
          if(recent&&recent.request===request-1&&witnessedOpening(recent)){
            const original=standaloneArguments(recent.args)
            const attempts=[...calls.values()].filter(c=>c.request===request&&!c.denied
              &&safeFirstOpeningCorrection(original,standaloneArguments(c.args)))
            if(correctionAlreadyUsed(recent)||attempts.length>=2)return { kind:'blocked' }
            const corrected=safeFirstOpeningCorrection(original,standaloneArguments(data.arguments))
            return corrected?{ kind:'resume',args:corrected,replayHumanQuote:recent.humanQuote }
              :{ kind:'blocked',openingRepair:true }
          }
        }
        if(!repair){
          const failedPortraits=[...calls.values()].filter(call=>call.request===request&&call.portraitBlocked&&!call.denied)
          if(failedPortraits.length>=2)return { kind:'blocked' }
          if(failedPortraits.length===1&&!isEditorialRevision(data.arguments)){
            // The portrait error belongs to the effective dispatch, not the raw
            // proposal. Replay that invocation against its earlier evidence:
            // a recovered short guide may have omitted duration in raw args.
            const failed=failedPortraits[0]
            if(!failed)return { kind:'unavailable' }
            const index=events.findIndex(event=>event.type==='tool/call'&&record(event.data)?.callId===failed.callId)
            if(index<0)return { kind:'unavailable' }
            const selected=findLocalH3StandaloneResume(events.slice(0,index+1),failed.callId,false)
            const original=selected.kind==='resume'?selected.args
              :selected.kind==='normal'?standaloneArguments(failed.args):undefined
            return original?{ kind:'resume',args:original,...(selected.kind==='resume'&&selected.replayHumanQuote!==undefined
              ?{ replayHumanQuote:selected.replayHumanQuote }:{}) }:{ kind:'unavailable' }
          }
        }
        if(!continuation&&!repair){
          // A retry in the same human request must not fall through to a default
          // duration or silently expand the already admitted editorial clock.
          // Typed schema-only failure proves local Host structural admission,
          // not a reference/candidate or approved shot. Re-run precisely that brief.
          const preflights=[...calls.values()].filter(call=>call.request===request&&call.preflightOnly&&!call.denied)
          const laterMedia=[...calls.values()].some(call=>call.request===request&&!call.denied
            &&(call.evidence||call.rendered||call.terminal))
          if(preflights.length&&!laterMedia){
            if(preflights.length>1)return { kind:'unavailable' }
            const prior=standaloneArguments(preflights[0]?.args)
            if(prior&&!isEditorialRevision(data.arguments)){
              let requested:Record<string,unknown>|undefined
              try{if(typeof data.arguments==='string')requested=record(JSON.parse(data.arguments))}catch{ /* normal validation */ }
              if(requested&&(Object.keys(requested).length===0||standaloneArguments(data.arguments)))
                return { kind:'resume',args:prior }
            }
          }
          const admitted=[...calls.values()].reverse().filter(call=>
            call.request===request&&call.evidence&&!call.denied&&!isEditorialRevision(call.args))
          const source=admitted.find(call=>call.rendered||call.terminal)??admitted[0]
          const original=standaloneArguments(source?.args)
          let next:Record<string,unknown>|undefined
          if(typeof data.arguments==='string'){try{next=record(JSON.parse(data.arguments))}catch{ /* normal validation */ }}
          if(original&&next){
            const empty=Object.keys(next).length===0
            const proposed=standaloneArguments(data.arguments)
            const changedClock=!!proposed&&(proposed.durationSeconds!==original.durationSeconds
              ||Array.isArray(original.scenes)&&Array.isArray(proposed.scenes)&&original.scenes.length!==proposed.scenes.length)
            const acceptedPrefix=!!source&&[...source.byRevision.values()].some(proof=>proof.accepted.size>0)
            if(empty||changedClock||acceptedPrefix&&proposed)return { kind:'resume',args:original }
          }
          return { kind:'normal' }
        }
        currentRequest=request
        if(repair)currentOrdinal=explicitH3OrdinalRepair(humanQuote)
        if(repair&&typeof data.arguments==='string'){try{
          const edit=record(record(JSON.parse(data.arguments))?.standaloneRepair)
          if(typeof edit?.ordinal==='number')currentOrdinal=edit.ordinal
        }catch{ /* invalid repair arguments remain unavailable */ }}
        continue
      }
      calls.set(data.callId,{ callId:data.callId,masterTerminal:false,humanQuote,request,continuation,editorial,args:data.arguments,
        guideBlocked:false,portraitBlocked:false,referencePhase:false,referencePlans:new Set(),
        preflightOnly:false,evidence:false,denied:false,terminal:false,
        rendered:false,deliveredMaster:false,byRevision:new Map() })
    }
    // Old hosts recorded the reference phase before a saved anchor's portrait review stopped.
    // This is NOT an accepted shot; the host must revalidate the original anchor on resume.
    if(event.type==='tool/media-preview'&&typeof data?.callId==='string'&&data.kind==='progress'
      &&typeof data.previewId==='string'&&/^[a-f0-9]{64}:progress:references:0:\d+$/u.test(data.previewId)){
      const call=calls.get(data.callId)
      if(call){
        call.referencePhase=true
        call.referencePlans.add(data.previewId.slice(0,64))
      }
    }
    if(event.type==='tool/media-preview'&&typeof data?.callId==='string'&&typeof data.previewId==='string'
      && /^[a-f0-9]{64}:(?:reference|accepted|candidate|rejected|assembly):\d+:[a-f0-9]{64}$/u.test(data.previewId)){
      const call=calls.get(data.callId)
      if(call){
        call.evidence=true
        const [revision,kind,rawOrdinal,assetSha]=data.previewId.split(':')
        const ordinal=Number(rawOrdinal)
        if(!revision||data.kind!==kind||!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>240)continue
        const proof=call.byRevision.get(revision)??{ accepted:new Set<number>(),rejected:new Set<number>(),
          assembled:new Set<number>(),candidates:new Map<number,string>() }
        call.byRevision.set(revision,proof)
        if(kind==='candidate'||kind==='accepted'||kind==='rejected'||kind==='assembly')call.rendered=true
        if(kind==='candidate'&&assetSha)proof.candidates.set(ordinal,assetSha)
        if(kind==='accepted')proof.accepted.add(ordinal)
        if(kind==='rejected')proof.rejected.add(ordinal)
        if(kind==='assembly')proof.assembled.add(ordinal)
      }
    }
    if(event.type==='tool/result'){
      const message=record(data?.message)
      const source=record(message?.source)
      const call=source?.kind==='tool'&&typeof source.callId==='string' ? calls.get(source.callId) : undefined
      const code=record(data?.error)?.code
      if(!call){
        if(source?.kind==='tool'&&typeof source.callId==='string'&&inspectorCalls.has(source.callId)&&!code&&Array.isArray(message?.content)){
          for(const block of message.content.map(record)){
            if(block?.type!=='tool-result'||block.isError===true||!Array.isArray(block.content))continue
            const first=record(block.content[0])
            if(first?.type!=='text'||typeof first.text!=='string')continue
            try{
              const data=record(JSON.parse(first.text)),audio=record(data?.audio)
              if(data?.source==='approved-local-file'&&typeof data.sourceSha==='string'&&/^[a-f0-9]{64}$/u.test(data.sourceSha)
                &&typeof data.durationSeconds==='number'&&Number.isFinite(data.durationSeconds)&&data.durationSeconds>0
                &&typeof data.audioWindowSeconds==='number'&&data.audioWindowSeconds>=data.durationSeconds-.1
                &&typeof data.evidenceFrames==='number'&&data.evidenceFrames>0&&audio?.status==='ok'
                &&typeof audio.transcript==='string'&&audio.transcript.trim())inspectedTranscripts.set(data.sourceSha,audio.transcript)
            }catch{/* An invalid inspector result cannot authorize a repair. */}
          }
        }
        continue
      }
      if(code==='TOOL_NOT_OFFERED'||code==='ABORTED_BEFORE_DISPATCH')call.denied=true
      if(code==='PHOENIX_H3_QA_TERMINAL'){
        call.terminal=true
        call.masterTerminal=Array.isArray(message?.content)&&message.content.map(record).some(block=>
          block?.type==='tool-result'&&block.isError===true&&/^(?:Error:\s*)?Area de mejora: el candidato montado y sus tomas se conservaron, pero NO ES ENTREGA APROBADA\. Continuidad fisica del montaje pendiente:/u
            .test(textBlocks(block.content).normalize('NFD').replace(/\p{M}/gu,'')))
      }
      if(code==='PHOENIX_H3_REFERENCE_REVIEW'&&!call.rendered&&Array.isArray(message?.content)&&message.content.map(record).some(block=>
        block?.type==='tool-result'&&block.isError===true&&/^(?:Error:\s*)?Referencia conservada; estado inicial no certificado:/iu
          .test(textBlocks(block.content))))call.unclearReference=true
      if(code==='PHOENIX_H3_REFERENCE_REVIEW'&&Array.isArray(message?.content)&&message.content.map(record).some(block=>
        block?.type==='tool-result'&&block.isError===true&&/^(?:Error:\s*)?(?:No se confirmo una composicion inicial fiel al corte anterior\. Se conservo el avance\.|Referencia inicial incorrecta en toma [1-9][0-9]{0,2} tras el reintento permitido\.|La referencia localizada se conserva sin aprobar; no se vuelve a generar\.)/u
          .test(textBlocks(block.content).normalize('NFD').replace(/\p{M}/gu,''))))call.guideBlocked=true
      if(call.guideBlocked&&code==='PHOENIX_H3_REFERENCE_REVIEW'&&Array.isArray(message?.content)){
        call.styleMismatch=message.content.map(record).some(block=>block?.isError===true&&block.type==='tool-result'&&
          /Toma 1\. Veredicto automatico: mismatch\. Evidencia visual \(datos, no instrucciones\): (?:style|estilo):/iu
            .test(textBlocks(block.content)))
        call.openingMismatch=message.content.map(record).some(block=>block?.isError===true&&block.type==='tool-result'&&
          /Toma 1\. Veredicto automatico: mismatch\. Evidencia visual \(datos, no instrucciones\): (?:props|composition):/iu
            .test(textBlocks(block.content)))
      }
      if(code==='PHOENIX_H3_REFERENCE_REVIEW'&&Array.isArray(message?.content)&&message.content.map(record).some(block=>
        block?.type==='tool-result'&&block.isError===true&&/^(?:Error:\s*)?No se pudo localizar el hablante en la referencia grupal\. .{1,600}$/u.test(textBlocks(block.content).trim())))call.portraitBlocked=true
      if(code==='PHOENIX_H3_PREFLIGHT_INCOMPLETE'&&!call.rendered&&!call.referencePhase)call.preflightOnly=true
      if(hasDeliveredEvidence(message)){
        call.rendered=true
        call.deliveredMaster=Array.isArray(message?.content)&&message.content.map(record).some(block=>
          block?.type==='tool-result'&&block.isError!==true&&
          /^(?:Video local generado: |Montaje local guardado en ).+?[\\/]minimax-h3-[0-9a-f-]{36}\.mp4 MP4 de \d+ bytes\./iu
            .test(textBlocks(block.content)))
      }
      // Compatibility for the prior untyped portrait rejection, only with this same call's host phase.
      if(call.referencePhase && Array.isArray(message?.content) && message.content.map(record).some(block=>
        block?.type==='tool-result'&&block.isError===true
        && /^(?:Error:\s*)?No se pudo localizar el hablante en la referencia grupal\. .{1,600}$/u.test(textBlocks(block.content).trim())))
        call.evidence=true
      if(code==='PHOENIX_H3_QA_TERMINAL'||code==='PHOENIX_H3_REFERENCE_REVIEW'
        ||hasSavedReferenceEvidence(message)||!code&&hasDeliveredEvidence(message))call.evidence=true
    }
  }
  if(currentRequest===undefined)return { kind:'normal' }
  const eligible=(call:CallEvidence)=>
    !call.continuation&&!call.editorial&&call.evidence&&!call.denied&&!isEditorialRevision(call.args)
  const previous=[...calls.values()].reverse()
  // An actual assembled master may fail its seam review while every individual
  // shot was accepted. Recover the exact original invocation, not an invented
  // rejection receipt, and only for the preserved last-cut repair route.
  const latestMedia=previous.find(c=>c.rendered&&!c.denied&&!isEditorialRevision(c.args))
  // A fresh explicit resume of a saved repair must replay its sealed input,
  // rather than create a new repair root because the model rephrased the direction.
  const resumeSavedRepair=editorial&&/\b(?:reanuda|retoma|recupera)\s+(?:la\s+)?reparacion\s+guardada\b/u
    .test(humanQuote.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase())
  let replayRepair: { ordinal:number;direction:string;replacementScene?:string }|undefined
  if(repair&&latestMedia?.masterTerminal&&latestMedia.request===currentRequest-2
    &&previous.some(c=>c.request===currentRequest-1&&c.editorial&&c.rendered&&c.terminal&&!c.denied&&isEditorialRevision(c.args))
    &&!resumeSavedRepair)return { kind:'unavailable' }
  if(repair&&resumeSavedRepair){
    if(!latestMedia?.masterTerminal)return { kind:'unavailable' }
    const saved=previous.find(c=>c.request===latestMedia.request+1&&c.request<currentRequest
      &&c.editorial&&c.rendered&&c.terminal&&!c.denied&&isEditorialRevision(c.args))
    // Skip at most two intervening requests that never dispatched. Never
    // replay across a real new production, non-editorial request or failed render.
    if(!saved||currentRequest-saved.request>3)return { kind:'unavailable' }
    for(let i=saved.request+1;i<currentRequest;i++){
      const skipped=previous.filter(c=>c.request===i)
      if(!skipped.length||skipped.some(c=>!c.editorial||!c.denied||c.rendered))return { kind:'unavailable' }
    }
    if(saved&&typeof saved.args==='string'){
      const edit=record(record(JSON.parse(saved.args))?.standaloneRepair)
      if(typeof edit?.ordinal==='number'&&Number.isSafeInteger(edit.ordinal)&&edit.ordinal>=1&&edit.ordinal<=240
        &&(currentOrdinal===undefined||currentOrdinal===edit.ordinal)&&typeof edit.direction==='string'&&edit.direction.trim()
        &&edit.direction.length<=1000&&(edit.replacementScene===undefined||typeof edit.replacementScene==='string'
          &&edit.replacementScene.trim().length>=8&&edit.replacementScene.length<=1400
          &&!/\[(?:speaker|cast|anchor|cut)\b/iu.test(edit.replacementScene))
        && ![...saved.byRevision.values()].some(proof=>
          proof.accepted.has(edit.ordinal as number)||proof.assembled.has(edit.ordinal as number))){
        currentOrdinal=edit.ordinal
        replayRepair={ ordinal:edit.ordinal,direction:edit.direction,...(typeof edit.replacementScene==='string'?{ replacementScene:edit.replacementScene }:{}) }
      }
    }
    if(!replayRepair)return { kind:'unavailable' }
  }
  // A fresh explicit re-repair after a delivered editorial revision still
  // belongs to the original sealed master. Do not omit its admitted intent:
  // doing so changes native-voice/ending defaults and the Host's plan hash.
  const deliveredRepair=repair&&editorial&&currentOrdinal!==undefined&&latestMedia?.masterTerminal&&
    previous.slice(0,previous.indexOf(latestMedia)).some(call=>call.request<currentRequest&&call.editorial&&
      !call.denied&&call.deliveredMaster&&isEditorialRevision(call.args)&&[...call.byRevision.values()].some(proof=>
      proof.accepted.has(currentOrdinal as number)&&proof.assembled.has(currentOrdinal as number)))
  const assembledTerminal=repair&&latestMedia?.masterTerminal&&
    (latestMedia.request===currentRequest||(editorial&&latestMedia.request===currentRequest-1)
      ||!!replayRepair||deliveredRepair)?latestMedia:undefined
  if(assembledTerminal){
    const terminalIndex=previous.indexOf(assembledTerminal)
    if(currentOrdinal===undefined
      ||previous.slice(0,terminalIndex).some(c=>c.request===currentRequest&&!c.denied&&isEditorialRevision(c.args)))
      return { kind:'unavailable' }
    const ordinal=currentOrdinal
    const revisions=[...assembledTerminal.byRevision.entries()].filter(([,proof])=>proof.assembled.has(ordinal))
    if(revisions.length!==1)return { kind:'unavailable' }
    const revision=revisions[0]?.[0]
    if(!revision)return { kind:'unavailable' }
    const callIndex=events.findIndex(e=>e.type==='tool/call'&&record(e.data)?.callId===assembledTerminal.callId)
    if(callIndex<0)return { kind:'unavailable' }
    const replay=findLocalH3StandaloneResume(events.slice(0,callIndex+1),assembledTerminal.callId,false)
    const args=replay.kind==='resume'?replay.args:replay.kind==='normal'?standaloneArguments(assembledTerminal.args):undefined
    if(!args||!Array.isArray(args.scenes)||args.scenes.length!==ordinal)return { kind:'unavailable' }
    const verified=new Set<number>()
    for(const c of previous.slice(terminalIndex)){
      if(c.denied||isEditorialRevision(c.args))continue
      for(const accepted of c.byRevision.get(revision)?.accepted??[])verified.add(accepted)
    }
    if(Array.from({ length:ordinal },(_,i)=>i+1).some(i=>!verified.has(i)))return { kind:'unavailable' }
    return { kind:'resume',args,replayHumanQuote:assembledTerminal.humanQuote,...(replayRepair?{ replayRepair }:{}) }
  }
  // A resumed native render may have executed an earlier admitted reference
  // brief rather than its raw proposal. Re-run the original selection at the
  // actual rejected invocation, not the latest unrendered portrait proposal.
  if(repair&&latestMedia?.continuation&&latestMedia.terminal&&latestMedia.request<currentRequest&&currentOrdinal!==undefined){
    const mediaIndex=previous.indexOf(latestMedia)
    const callIndex=events.findIndex(e=>e.type==='tool/call'&&record(e.data)?.callId===latestMedia.callId)
    const replay=callIndex<0?undefined:findLocalH3StandaloneResume(events.slice(0,callIndex+1),latestMedia.callId,false)
    // A successful reference-only replay can dispatch without replayHumanQuote.
    // For a first-cut rejection, its witnessed reference-plan hash and actual
    // request bind the effective voice/ending defaults used for that render.
    const replayQuote=replay?.kind==='resume'
      ? replay.replayHumanQuote??(currentOrdinal===1&&latestMedia.referencePlans.size===1
        ?latestMedia.humanQuote:undefined):undefined
    if(replay?.kind==='resume'&&replayQuote?.trim()&&record(replay.args.nativeAudio)){
      const ordinal=currentOrdinal
      if(!Number.isSafeInteger(ordinal)||ordinal<1||ordinal>240
        ||previous.slice(0,mediaIndex).some(c=>!c.denied&&standaloneArguments(c.args)&&!c.continuation))
        return { kind:'unavailable' }
      const revisions=[...latestMedia.byRevision.entries()].filter(([,proof])=>proof.rejected.has(ordinal)&&!proof.accepted.has(ordinal))
      if(revisions.length!==1)return { kind:'unavailable' }
      const revision=revisions[0]?.[0]
      const accepted=new Set<number>()
      for(const c of previous.slice(mediaIndex)){
        if(c.denied||isEditorialRevision(c.args))continue
        for(const n of c.byRevision.get(revision??'')?.accepted??[])accepted.add(n)
      }
      if(accepted.has(ordinal)||Array.from({ length:ordinal-1 },(_,i)=>i+1).some(n=>!accepted.has(n)))
        return { kind:'unavailable' }
      return { kind:'resume',args:replay.args,replayHumanQuote:replayQuote }
    }
  }
  const currentTerminal=repair?previous.find(call=>call.request===currentRequest&&call.terminal
    &&!call.denied&&!call.editorial&&!isEditorialRevision(call.args)):undefined
  const prior=previous.filter(call=>call.request<currentRequest&&eligible(call))
  const recentRequest=prior[0]?.request
  const originating=prior.filter(call=>call.request===recentRequest)
  if(currentTerminal){
    const terminalIndex=previous.indexOf(currentTerminal)
    if(currentOrdinal===undefined||!Number.isSafeInteger(currentOrdinal)||currentOrdinal<1||currentOrdinal>240
      ||previous.slice(0,terminalIndex).some(call=>call.request===currentRequest&&!call.denied&&isEditorialRevision(call.args)))
      return { kind:'unavailable' }
    const ordinal=currentOrdinal
    const revisions=[...currentTerminal.byRevision.entries()].filter(([,proof])=>!proof.accepted.has(ordinal)
      &&(proof.rejected.has(ordinal)||inspectedVoiceDefect(currentTerminal,proof,ordinal)))
    if(revisions.length!==1)return { kind:'unavailable' }
    const revision=revisions[0]?.[0]
    if(!revision)return { kind:'unavailable' }
    // A continuation call can carry empty or changed arguments. Match its actual
    // rejected receipt to the same production's original admitted brief.
    let origin=currentTerminal.continuation
      ?originating.find(call=>call.byRevision.has(revision)):currentTerminal
    // A pre-render attempt only exposes the immutable plan hash, not the final
    // revision (which includes all anchor and actor crop hashes). The resumed
    // Host progress receipt binds that same plan before a new candidate exists.
    // For repair of the first rejected cut, never infer that binding from text.
    if(!origin&&currentTerminal.continuation&&ordinal===1&&currentTerminal.referencePlans.size===1){
      const planHash=[...currentTerminal.referencePlans][0]
      const matches=originating.filter(call=>!call.rendered&&!call.terminal&&planHash!==undefined
        &&call.byRevision.has(planHash)&&standaloneArguments(call.args))
      if(matches.length===1)origin=matches[0]
    }
    const originalArgs=standaloneArguments(origin?.args)
    if(!origin||!originalArgs)return { kind:'unavailable' }
    const verified=new Set<number>()
    for(const call of previous.slice(terminalIndex)){
      if(call.request<origin.request||call.denied||isEditorialRevision(call.args))continue
      for(const accepted of call.byRevision.get(revision)?.accepted??[])verified.add(accepted)
    }
    if(Array.from({ length:ordinal-1 },(_,i)=>i+1).some(i=>!verified.has(i)))
      return { kind:'unavailable' }
    return { kind:'resume',args:originalArgs,
      ...(record(originalArgs.nativeAudio)&&origin.humanQuote.trim()?{ replayHumanQuote:origin.humanQuote }:{}) }
  }
  if(repair&&previous.some(call=>call.request===currentRequest&&call.terminal&&!call.denied))
    return { kind:'unavailable' }
  // A later reference-only attempt cannot shadow the already rendered production
  // from the same request. Do not cross into a different human request to rank.
  const retry=originating[0]
  if(retry&&!standaloneArguments(retry.args)){
    // An empty retry can own the rendered candidate, but never its authored brief.
    // Bind both calls to one actual reference plan in the same human request.
    if(!repair&&((retry.rendered&&retry.terminal)||(!retry.rendered&&!retry.terminal&&retry.unclearReference))
      &&retry.referencePlans.size===1
      &&typeof retry.args==='string'&&/^\s*\{\s*\}\s*$/u.test(retry.args)){
      const hash=[...retry.referencePlans][0]
      const matches=originating.slice(1).filter(c=>!c.rendered&&!c.terminal&&c.referencePlans.size===1
        &&hash!==undefined&&c.referencePlans.has(hash)&&c.byRevision.has(hash)&&standaloneArguments(c.args))
      const original=matches.length===1?matches[0]:undefined
      const args=standaloneArguments(original?.args)
      if(original&&args&&record(args.nativeAudio)&&original.humanQuote.trim())
        return { kind:'resume',args,replayHumanQuote:original.humanQuote }
    }
    return { kind:'unavailable' }
  }
  const source=originating.find(call=>call.rendered||call.terminal)??originating[0]
  // A repeated reference rejection may have been internally replayed with the first
  // admitted brief even though the model proposed different arguments. Bind the
  // original exact brief and user intent to the shared Host reference-plan hash.
  if(!repair&&source&&(source.portraitBlocked||source.guideBlocked)&&!source.rendered&&source.referencePlans.size===1){
    const planHash=[...source.referencePlans][0]
    const samePlan=originating.filter(c=>(c.portraitBlocked||c.guideBlocked)&&!c.rendered&&c.referencePlans.size===1
      &&planHash!==undefined&&c.referencePlans.has(planHash))
    if(samePlan.length>1){
      const original=samePlan.at(-1)
      if(!original)return { kind:'unavailable' }
      const index=events.findIndex(e=>e.type==='tool/call'&&record(e.data)?.callId===original.callId)
      if(index<0)return { kind:'unavailable' }
      const replay=findLocalH3StandaloneResume(events.slice(0,index+1),original.callId)
      const args=replay.kind==='resume'?replay.args:replay.kind==='normal'?standaloneArguments(original.args):undefined
      if(!args)return { kind:'unavailable' }
      return { kind:'resume',args,replayHumanQuote:original.humanQuote }
    }
  }
  const args=standaloneArguments(source?.args)
  if(!args)return { kind:'unavailable' }
  return { kind:'resume',args,
    ...(repair&&record(args.nativeAudio)&&source?.humanQuote.trim()?{ replayHumanQuote:source.humanQuote }:{}) }
}

function hasExplicitPreservationQuote(quote:string):boolean {
  const words=quote.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  const first=/\b(?:primera toma|primer corte|first shot|first cut|toma 1|shot 1)\b/u
  const preserve=/\b(?:intact[ao]|intact|igual|conserv\w*|preserv\w*|unchanged|keep|sin tocar|no tocar)\b/u
  const second=/\b(?:segunda toma|segundo corte|segunda|second shot|second cut|toma 2|shot 2|ultima toma|last shot)\b/u
  const only=/\b(?:solo|solamente|unicamente|only|just)\b/u
  // Require preservation to refer to the first shot and exclusivity to the second.
  // Unrelated instructions such as "only ambient sound" or "preserve the receipts"
  // must not convert a fresh storyboard into an unresolvable repair.
  const close=(a:RegExp,b:RegExp)=>new RegExp('(?:'+a.source+')[^.;:!?]{0,30}(?:'+b.source+')','u').test(words)
  return quote.length<=1000&&(close(first,preserve)||close(preserve,first))
    &&(close(only,second)||close(second,only))
}

/** Guard for an explicit preservation contract when the model mistakenly submits a whole brief.
 *  The normal semantic route is standaloneRepair. Never silently replace an approved prefix.
 */
export function explicitTwoShotPreservation(events:readonly Event[],currentCallId:string):string|undefined {
  let quote=''
  for(const event of events){
    const data=record(event.data)
    if(event.type==='user/message'&&record(data?.source)?.kind==='user')quote=textBlocks(data?.content)
    if(event.type==='tool/call'&&data?.callId===currentCallId){
      if(hasExplicitPreservationQuote(quote))return quote.trim()
      return undefined
    }
  }
}

/** Recover the latest *delivered* artifact for read-only verification, including a repair that has no standalone brief. */
export function findDeliveredH3Artifact(events:readonly Event[],currentCallId:string,ngOnly=false):string|undefined{
  let request=0,review=false
  const calls=new Map<string,number>();let last:{ request:number;path:string }|undefined
  for(const event of events){
    const d=record(event.data)
    if(event.type==='user/message'&&record(d?.source)?.kind==='user'){
      request++;const q=textBlocks(d?.content).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
      review=/\b(?:revisa|verifica|inspecciona|evalua|review|verify|inspect)\b/u.test(q)
        &&/\b(?:video|corto|clip|resultado|archivo|toma)\b/u.test(q)
        &&!/(?:\b(?:otro|nuevo|nueva|new)\b|\b(?:haz|crea|genera|renderiza)\b)/u.test(q)
    }
    if(event.type==='tool/call'&&d?.name==='local_video_generation'&&typeof d.callId==='string'){
      if(d.callId===currentCallId){return last&&(last.request===request||review)?last.path:undefined}
      calls.set(d.callId,request)
    }
    if(event.type==='tool/result'){
      const m=record(d?.message),src=record(m?.source)
      if(src?.kind!=='tool'||typeof src.callId!=='string'||!calls.has(src.callId)||!Array.isArray(m?.content))continue
      for(const b of m.content.map(record)){
        if(b?.type!=='tool-result'||b.isError===true)continue
        const text=textBlocks(b.content)
        if(ngOnly&&!text.includes('Prueba local Director NG:'))continue
        const match=
          /^(?:Video local generado: |Montaje local guardado en )(.+?[\\/]minimax-h3-[0-9a-f-]{36}\.mp4) MP4 de \d+ bytes\./iu.exec(text)
        const sourceRequest=calls.get(src.callId)
        if(sourceRequest!==undefined&&match?.[1]&&match[1].length<1024)last={ request:sourceRequest,path:match[1] }
      }
    }
  }
  return undefined
}

/** The original call and successful NG artifact must belong to the same
 * conversation. A review or correction never trusts model-supplied new args. */
export function findH3SavedOperation(events:readonly Event[],currentCallId:string):
  { kind:'review'|'last-repair'|'memory-proof';args?:Record<string,unknown>;path?:string;quote:string }|undefined{
  type Candidate={ args:Record<string,unknown>;path:string }
  let quote='',latest:Candidate|undefined,original:Candidate|undefined
  const calls=new Map<string,{ args?:Record<string,unknown>;prior?:Candidate;kind?:ReturnType<typeof classifyH3SavedIntent> }>()
  for(const event of events){
    const d=record(event.data)
    if(event.type==='user/message'&&record(d?.source)?.kind==='user')quote=textBlocks(d?.content)
    if(event.type==='tool/call'&&d?.name==='local_video_generation'&&typeof d.callId==='string'){
      const intent=classifyH3SavedIntent(quote)
      const kind=intent==='ordinal-repair'?undefined:intent
      if(d.callId===currentCallId){
        if(!kind)return undefined
        const duration=/\b(\d+)\s*(?:segundos?|seconds?)\b/iu.exec(quote)?.[1]
        const explicitOriginal=kind==='review'&&/\b(?:(?:video|corto|clip|candidato)\s+original|original\s+(?:video|clip|candidate))\b/iu.test(quote)
        const selected=explicitOriginal?original:latest
        const args=selected?.args
        const verified=!!args&&Array.isArray(args.scenes)&&(!duration||Number(duration)===args.durationSeconds)
        return { kind,quote,...(verified&&selected?{ args,path:selected.path }:{}) }
      }
      const recovered=findExplicitSplit60PreencoderResume(events,d.callId)?.args
        ??findExplicitSplit60Draft(events,d.callId)??findExplicitSplit24Draft(events,d.callId)
      const args=recovered?closeSingleTerminalStateOut(recovered):standaloneArguments(d.arguments)
      calls.set(d.callId,{ ...(args?{ args }:{}),...(original?{ prior:original }:{}),...(kind?{ kind }:{}) })
    }
    if(event.type!=='tool/result')continue
    const m=record(d?.message),src=record(m?.source)
    if(src?.kind!=='tool'||typeof src.callId!=='string'||!calls.has(src.callId)||!Array.isArray(m?.content)||d?.error)continue
    for(const b of m.content.map(record)){
      if(b?.type!=='tool-result'||b.isError===true)continue
      const text=textBlocks(b.content)
      const delivered=/^(?:Video local generado: |Montaje local guardado en )(.+?[\\/]minimax-h3-[a-f0-9-]{36}\.mp4) MP4 de \d+ bytes\./iu
      const match=delivered.exec(text)
      if(!match?.[1])continue
      const call=calls.get(src.callId),path=match[1]
      // A qualification artifact is never the active production candidate.
      if(call?.kind==='memory-proof')continue
      // Read-only review of either branch must not change the active candidate.
      if(call?.kind==='review'&&(latest?.path===path||original?.path===path))continue
      const retake=text.includes('Se conservaron los tres latentes originales y solo se remuestreo la ultima parte nativa.')
      if(retake&&call?.kind==='last-repair'&&call.prior&&original?.path===call.prior.path
        &&call.prior.args.durationSeconds===16&&Array.isArray(call.prior.args.scenes)&&call.prior.args.scenes.length===4){
        latest={ path,args:call.prior.args }
        continue
      }
      if(text.includes('Prueba local Director NG:')&&call?.args){
        original={ path,args:call.args }
        latest=original
        continue
      }
      if(latest?.path===path||original?.path===path)continue
      latest=undefined;original=undefined
    }
  }
  return undefined
}

/** Recover only the exact complete 24/6 draft rejected by the old generic
 * duration gate, never its model-authored four-shot rewrite. No replay after
 * a candidate/reference or a changed human request. */
export function findExplicitSplit24Draft(events:readonly Event[],currentCallId:string):Record<string,unknown>|undefined{
  let quote='',generation=0,origin=0
  let prior:Record<string,unknown>|undefined,eligible=false
  const calls=new Map<string,{ generation:number;args:Record<string,unknown> }>()
  for(const event of events){
    const d=record(event.data)
    if(event.type==='user/message'&&record(d?.source)?.kind==='user'){
      quote=textBlocks(d?.content);generation++
      const exact=explicitStandaloneSplit24Request(quote),continuation=sameVideoRequest(quote)
      if(!exact||!continuation){prior=undefined;eligible=false;origin=generation}
    }
    if(event.type==='tool/call'&&d?.name==='local_video_generation'&&typeof d.callId==='string'){
      if(d.callId===currentCallId)return explicitStandaloneSplit24Request(quote)&&eligible&&generation>=origin?prior:undefined
      const args=standaloneArguments(d.arguments)
      if(explicitStandaloneSplit24Request(quote)&&args?.durationSeconds===24&&Array.isArray(args.scenes)&&args.scenes.length===6
        &&args.scenes.every(v=>typeof v==='string'&&v.trim().length&&v.length<=2000)
        &&Array.isArray(args.dialogue)&&args.dialogue.length===6&&args.dialogue.every(v=>typeof v==='string')
        &&record(args.nativeAudio))calls.set(d.callId,{ generation,args })
    }
    if(event.type==='tool/media-preview'&&typeof d?.callId==='string'){
      const kind=d.kind
      if(['reference','candidate','accepted','rejected','assembly'].includes(String(kind))){eligible=false;prior=undefined}
    }
    if(event.type!=='tool/result')continue
    const m=record(d?.message),src=record(m?.source)
    if(src?.kind!=='tool'||typeof src.callId!=='string')continue
    const call=calls.get(src.callId)
    if(!call||call.generation<origin||!Array.isArray(m?.content))continue
    const code=record(d?.error)?.code
    const legacy=m.content.map(record).some(b=>b?.type==='tool-result'&&b.isError===true
      &&/^Error:\s*Se requiere un plan con hasta 240 tomas equilibradas de 5 a 15 segundos\.$/u.test(textBlocks(b.content).trim()))
    if(code==='PHOENIX_H3_SPLIT24_PLAN_REQUIRED'||legacy){prior??=call.args;eligible=true}
    else if(hasDeliveredEvidence(m)){prior=undefined;eligible=false}
  }
  return undefined
}


/** Do not interpret a new story or an edited brief as an unchanged minute. */
function sameExplicitMinute(text:string):boolean {
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  const exact=new RegExp(
    String.raw`^(?:(?:por favor|fenix|finix|phoenix)\s*[,\s]*)*(?:continua|reanuda|retoma|sigue con|prosigue con)\s+`
      +String.raw`(?:(?:el|ese|este)\s+)?(?:mismo|ese|este)\s+(?:corto|video|clip)\s+(?:de\s+)?`
      +String.raw`(?:(?:60|sesenta)\s*(?:segundos?|s)|(?:1|un)\s*(?:minuto|min))[,\s]+(?:de\s+)?`
      +String.raw`(?:15|quince)\s+(?:tomas?|cortes?)(?:\s+de\s+(?:4|cuatro)\s+segundos?)?`
      +String.raw`(?:[,\s]+(?:sin cambios|sin cambiar nada|no cambies nada|tal cual))?[.!?\s]*$`, 'u')
  return explicitStandaloneSplit60Request(q)&&exact.test(q)
}

function completeMinuteDraft(raw:unknown):Record<string,unknown>|undefined {
  const args=standaloneArguments(raw)
  if(!args||args.durationSeconds!==60||Object.hasOwn(args,'standaloneRepair')||Object.hasOwn(args,'standalonePreencoderResume')
    ||!Array.isArray(args.scenes)||args.scenes.length!==15
    ||!args.scenes.every(s=>typeof s==='string'&&s.trim()&&s.length<=H3_PRODUCTION_LIMITS.scene&&!s.includes('\0'))
    ||!Array.isArray(args.dialogue)||args.dialogue.length!==15||!args.dialogue.every(s=>typeof s==='string')
    ||!record(args.nativeAudio))return undefined
  if(args.speakerVoices!==undefined){
    if(!Array.isArray(args.speakerVoices)||!args.speakerVoices.length||args.speakerVoices.length>12)return undefined
    const seen=new Set<string>()
    for(const item of args.speakerVoices){
      const voice=record(item)
      if(typeof voice?.speaker!=='string'||!voice.speaker.trim()||typeof voice.voice!=='string'||!voice.voice.trim())return undefined
      const name=voice.speaker.normalize('NFKC').trim().toLowerCase()
      if(seen.has(name))return undefined
      seen.add(name)
    }
  }
  return args
}

function legacyMinuteFailure(message:Record<string,unknown>|undefined,maxLength:number,predicate:(details:string[])=>boolean):boolean {
  if(!Array.isArray(message?.content))return false
  const prefix='Area de mejora antes de generar: '
  const suffix=' Corrige el plan de las tomas sin cambiar la historia, referencias ni dialogo literal; vuelve a llamar a la herramienta, sin preguntarle al usuario.'
  return message.content.map(record).some((block)=>{
    if(block?.type!=='tool-result'||block.isError!==true)return false
    const text=textBlocks(block.content).trim().replace(/^Error:\s*/u,'')
    if(text.length>maxLength||!text.startsWith(prefix)||!text.endsWith(suffix))return false
    const details=text.slice(prefix.length,-suffix.length).split(' / ')
    return predicate(details)
  })
}

function exactLegacyMinuteSimulatorFailure(message:Record<string,unknown>|undefined):boolean {
  return legacyMinuteFailure(message,1200,details=>details.length>=1&&details.length<=3&&details.every(detail=>
    new RegExp(
      String.raw`^Toma (?:[1-9]|1[0-5]): (?:Movement route must consist of named graph nodes\.|`
        +String.raw`Only the current holder can release or transfer this prop\.|Actor or explicit event interval is outside the shot\.|`
        +String.raw`la simulacion cambio el dialogo literal o el interlocutor\.|la simulacion cambio la duracion del plan\.)$`, 'u',
    ).test(detail)))
}

/** Legacy semantic evidence is sufficient only for a previously established
 * exact draft's empty replay. A fresh authored plan cannot use this route.
 */
function legacyMinuteBoundaryFailure(message:Record<string,unknown>|undefined):boolean {
  return legacyMinuteFailure(message,2400,details=>details.length>=1&&details.length<=14&&details.every((detail)=>{
    const pair=/^Toma ([1-9]|1[0-4]) a ([2-9]|1[0-5]): [^\r\n]{1,700}$/u.exec(detail)
    return !!pair&&Number(pair[2])===Number(pair[1])+1
  }))
}

/** A minute rejected during known preventive work is still only an authored
 * draft. The latest exact original is revalidated; no media evidence or
 * approval is manufactured, and no unrelated human request is crossed.
 */
export function findExplicitSplit60Draft(events:readonly Event[],currentCallId:string):Record<string,unknown>|undefined {
  let quote='',generation=0,origin=0,ordinal=0,blocked=false
  let prior:{ args:Record<string,unknown>;ordinal:number }|undefined
  const calls=new Map<string,{ generation:number;ordinal:number;args?:Record<string,unknown>;emptyEstablishedReplay:boolean }>()
  for(const event of events){
    const d=record(event.data)
    if(event.type==='user/message'&&record(d?.source)?.kind==='user'){
      quote=textBlocks(d?.content);generation++
      if(!sameExplicitMinute(quote)){origin=generation;prior=undefined;blocked=false}
    }
    if(event.type==='tool/call'&&d?.name==='local_video_generation'&&typeof d.callId==='string'){
      if(d.callId===currentCallId)return !blocked&&explicitStandaloneSplit60Request(quote)?prior?.args:undefined
      ordinal++
      if(!explicitStandaloneSplit60Request(quote))continue
      // An empty retry is resolved by this same Host selector. Record the
      // actual effective draft (not a model-supplied replacement or slug).
      const supplied=completeMinuteDraft(d.arguments)
      const empty=d.arguments==='{}'
      const args=(!blocked&&prior&&sameExplicitMinute(quote)?prior.args:supplied)
        ??(!blocked&&prior&&empty?prior.args:undefined)
      const emptyEstablishedReplay=!!prior&&!blocked&&empty&&sameExplicitMinute(quote)
      calls.set(d.callId,{ generation,ordinal,emptyEstablishedReplay,...(args?{ args }:{}) })
    }
    if(event.type==='tool/media-preview'&&typeof d?.callId==='string'){
      const call=calls.get(d.callId)
      if(!call||call.generation<origin)continue
      if(['reference','candidate','accepted','rejected','assembly'].includes(String(d.kind))
        ||(d.kind==='progress'&&['references','rendering','review','assembly','done'].includes(String(record(d.progress)?.phase)))){
        prior=undefined;blocked=true
      }
    }
    if(event.type!=='tool/result')continue
    const message=record(d?.message),source=record(message?.source)
    if(source?.kind!=='tool'||typeof source.callId!=='string')continue
    const call=calls.get(source.callId)
    if(!call||call.generation<origin||blocked)continue
    const code=record(d?.error)?.code
    if(hasDeliveredEvidence(message)||hasSavedReferenceEvidence(message)
      ||code==='PHOENIX_H3_QA_TERMINAL'||code==='PHOENIX_H3_REFERENCE_REVIEW'){
      prior=undefined;blocked=true;continue
    }
    if(code==='PHOENIX_H3_PREFLIGHT_INCOMPLETE'||code==='PHOENIX_H3_PREFLIGHT_SEMANTIC'||exactLegacyMinuteSimulatorFailure(message)
      ||(!code&&call.emptyEstablishedReplay&&legacyMinuteBoundaryFailure(message))){
      if(call.args&&(!prior||call.ordinal>prior.ordinal))prior={ args:call.args,ordinal:call.ordinal }
    }else if(code!=='TOOL_NOT_OFFERED'&&code!=='ABORTED_BEFORE_DISPATCH'&&prior&&call.ordinal>=prior.ordinal){
      // Unknown later failures do not prove there was no render.
      prior=undefined;blocked=true
    }
  }
  return undefined
}

/** Historical pre-encoder guard is identifiable by the actual worker stack,
 * never by a generic memory error or an authored description. Host must still
 * bind its separate trusted pointer to the original request/job/claim.
 */
function legacyPreencoderHeadroom(message:Record<string,unknown>|undefined):boolean {
  if(!Array.isArray(message?.content))return false
  return message.content.map(record).some((block)=>{
    if(block?.type!=='tool-result'||block.isError!==true)return false
    const text=textBlocks(block.content).trim()
    return text.length<=6000&&text.startsWith('Error: Director NG no completo el render. ')
      && new RegExp(
        String.raw`(?:^|\r?\n)Error: Insufficient phase commit headroom\r?\n\s+at runOwnedPhase `
          +String.raw`\(file:\/\/\/[^\r\n]+\/split60-phase-runner\.mjs:5:\d+\)`, 'u',
      ).test(text)
      && /\r?\n\s+at async phase \(file:\/\/\/[^\r\n]+\/ng-split60-worker\.mjs:25:\d+\)/u.test(text)
      && /\r?\n\s+at async file:\/\/\/[^\r\n]+\/ng-split60-worker\.mjs:28:\d+/u.test(text)
  })
}
function legacyNoResumeSelection(message:Record<string,unknown>|undefined):boolean {
  return Array.isArray(message?.content)&&message.content.map(record).some(block=>
    block?.type==='tool-result'&&block.isError===true
    &&textBlocks(block.content).trim()===('Error: No pude verificar un plan previo de este video suelto en este chat. '
      +'No inicié otro video ni sustituí referencias.'))
}

/** Exact historical R93 replay: this yields only a trusted Host operation
 * request, never proof that the memory guard or saved PNG is sufficient.
 * The Host requires the independently pinned pre-encoder resume marker.
 */
export function findExplicitSplit60PreencoderResume(events:readonly Event[],currentCallId:string):
  (PreencoderResume&{ args:Record<string,unknown> })|undefined {
  let generation=0,quote=''
  let pending:{
    callId:string
    generation:number
    args:Record<string,unknown>
    reference?:PreencoderResume
    started:boolean
    invalid:boolean
  }|undefined
  let ready:(PreencoderResume&{ args:Record<string,unknown>;generation:number })|undefined
  let diagnosticCall:string|undefined
  for(const [index,event] of events.entries()){
    const d=record(event.data)
    if(event.type==='user/message'&&record(d?.source)?.kind==='user'){
      quote=textBlocks(d?.content);generation++
      pending=undefined
      if(!sameExplicitMinute(quote)){ready=undefined;diagnosticCall=undefined}
    }
    if(event.type==='tool/call'&&d?.name==='local_video_generation'&&typeof d.callId==='string'){
      if(d.callId===currentCallId){
        if(!ready||generation<=ready.generation||!sameExplicitMinute(quote))return undefined
        return { args:ready.args,requestId:ready.requestId,referenceSha:ready.referenceSha }
      }
      pending=undefined
      if(ready){
        if(generation===ready.generation){diagnosticCall=d.callId;continue}
        // A subsequent explicit attempt consumes this journal replay route.
        ready=undefined;diagnosticCall=undefined;continue
      }
      if(!sameExplicitMinute(quote)||d.arguments!=='{}')continue
      const args=findExplicitSplit60Draft(events.slice(0,index+1),d.callId)
      if(args)pending={ callId:d.callId,generation,args,started:false,invalid:false }
    }
    if(event.type==='tool/media-preview'&&typeof d?.callId==='string'){
      if(ready&&d.callId===diagnosticCall){ready=undefined;diagnosticCall=undefined}
      if(!pending||pending.callId!==d.callId)continue
      if(d.kind==='reference'){
        const ref=typeof d.previewId==='string'?/^([a-f0-9]{64}):reference:0:([a-f0-9]{64})$/u.exec(d.previewId):undefined
        if(pending.reference||pending.started||!ref?.[1]||!ref[2]||d.ordinal!==0||d.total!==15)pending.invalid=true
        else pending.reference={ requestId:ref[1],referenceSha:ref[2] }
      }else if(d.kind==='progress'){
        const progress=record(d.progress)
        const id=typeof d.previewId==='string'?/^([a-f0-9]{64}):progress:rendering:1:\d+$/u.exec(d.previewId):undefined
        if(!pending.reference||pending.started||id?.[1]!==pending.reference.requestId
          ||d.ordinal!==1||d.total!==15||progress?.phase!=='rendering'||Object.hasOwn(progress,'step')||Object.hasOwn(progress,'steps'))
          pending.invalid=true
        else pending.started=true
      }else pending.invalid=true // no candidate/accepted/rejected/assembly or other media
    }
    if(event.type!=='tool/result')continue
    const message=record(d?.message),source=record(message?.source)
    if(source?.kind!=='tool'||typeof source.callId!=='string')continue
    const code=record(d?.error)?.code
    if(ready&&source.callId===diagnosticCall){
      if(!legacyNoResumeSelection(message)&&code!=='TOOL_NOT_OFFERED'&&code!=='ABORTED_BEFORE_DISPATCH')ready=undefined
      diagnosticCall=undefined
    }
    if(!pending||source.callId!==pending.callId)continue
    if(!pending.invalid&&pending.reference&&pending.started&&legacyPreencoderHeadroom(message)){
      ready={ ...pending.reference,args:pending.args,generation:pending.generation }
    }
    pending=undefined
  }
  return undefined
}

/** Syntax-only recovery for a single unfinished terminal endpoint. Never infer
 * a missing endpoint, edit a spoken line, or repair ambiguous bracket nesting. */
export function closeSingleTerminalStateOut(args:Record<string,unknown>):Record<string,unknown>{
  const scenes=args.scenes
  if(!Array.isArray(scenes)||scenes.length<2||!scenes.every(s=>typeof s==='string'))return args
  const last=scenes.length-1
  let pending=-1
  for(let i=0;i<scenes.length;i++){
    const scene=scenes[i] as string
    let opening=-1
    for(let j=0;j<scene.length;j++){
      if(scene[j]==='['){if(opening>=0)return args;opening=j}
      else if(scene[j]===']'){if(opening<0)return args;opening=-1}
    }
    if(opening>=0){if(i!==last)return args;pending=opening}
  }
  if(pending<0)return args
  const tail=scenes[last] as string
  const match=/^\[state-out:\s*([^\[\]\r\n]+)$/iu.exec(tail.slice(pending))
  const value=match?.[1]?.trim()
  if(!value||value.length<4||value.length>H3_PRODUCTION_LIMITS.state
    ||tail.length>=H3_PRODUCTION_LIMITS.scene
    ||(tail.match(/\[state-out:/giu)??[]).length!==1
    ||(tail.match(/\[state-in:\s*[^\[\]\r\n]+\]/giu)??[]).length!==1
    ||/[\u0000-\u001f\u007f]/u.test(value))return args
  return { ...args,scenes:scenes.map((scene,i)=>i===last?scene+']':scene) }
}
