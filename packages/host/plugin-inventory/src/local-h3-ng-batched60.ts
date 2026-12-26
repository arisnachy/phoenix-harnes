import { createHash } from 'node:crypto'
import { assessNgBoundaryPlan, buildNgSpeechSchedule, canonicalizeNgAuthoredEndpoints, validateNgStateContract } from './local-h3-ng-continuity.js'
type Plan=Parameters<typeof assessNgBoundaryPlan>[0]
type Options=Parameters<typeof assessNgBoundaryPlan>[1]
type Assessment=Awaited<ReturnType<typeof assessNgBoundaryPlan>>
/** Five bounded semantic requests, overlap one immutable shot; every global
 * boundary belongs to exactly one batch; canonicalization needs verified endpoint evidence. */
export async function assessNgBoundaryPlan60(plan:Plan,options:Options,signal:AbortSignal,
  assess=assessNgBoundaryPlan){
  if(plan.durationSeconds!==60||plan.scenes.length!==15)throw Error('Se requieren quince tomas de cuatro segundos.')
  validateNgStateContract(plan.scenes,false)
  const original=JSON.stringify(plan),sceneSha=createHash('sha256').update(original).digest('hex')
  const batches: { offset:number;assessment:Assessment }[]=[]
  const boundaries:Assessment['boundaries']=[]
  for(const offset of [0,3,6,9,12]){
    signal.throwIfAborted()
    const scenes=plan.scenes.slice(offset,offset+4)
    const local:Plan={ ...plan,scenes,durationSeconds:scenes.length*4,
      ...(plan.dialogue?{ dialogue:plan.dialogue.slice(offset,offset+4) }:{}) }
    const assessment=await assess(local,{ ...options,inspectAuthoredEndpoints:true,optionalGraphRecovery:true },signal)
    if(assessment.boundaries.length!==scenes.length-1)throw Error('Faltan transiciones en el lote.')
    for(const [i,b] of assessment.boundaries.entries()){
      if(b.from!==i+1||b.to!==i+2)throw Error('Indices de transicion alterados.')
      boundaries.push({ ...b,from:b.from+offset,to:b.to+offset,
        narrativeDependencies:b.narrativeDependencies.map(n=>n+offset),visualDependencies:b.visualDependencies.map(n=>n+offset) })
    }
    batches.push({ offset,assessment })
    if(JSON.stringify(plan)!==original)throw Error('El plan original cambio.')
  }
  if(boundaries.length!==14||boundaries.some((b,i)=>b.from!==i+1||b.to!==i+2))
    throw Error('Falta continuidad global de las quince tomas.')
  const canonicalScenes=canonicalizeNgAuthoredEndpoints(plan.scenes,boundaries)
  validateNgStateContract(canonicalScenes)
  const pendingSemanticBoundaries=boundaries.filter(b=>b.semanticDisposition==='authored-contract-only').map(b=>({ from:b.from,to:b.to }))
  return { canonicalScenes,boundaries,pendingSemanticBoundaries,semanticCertification:pendingSemanticBoundaries.length?'authored-contract-only' as const:'semantic-plan-checked' as const,memory:{ source:'planned-not-observed' as const,boundaries },
    dependencies:[{ ordinal:1,narrative:[],visual:[] },...boundaries.map(b=>({
      ordinal:b.to,narrative:b.narrativeDependencies,visual:b.visualDependencies }))],
    speechSchedule:buildNgSpeechSchedule(plan),batches,sceneSha }
}
