/** Pure serial checkpoint reducer: synthetic records only; no IO or actual execution. */
import { validateFlowDefinition,validateFlowValues,parseFlowObject,parseFlowFields,parseFlowId,parseFlowArray,freezeFlowData,readFlowOwn as own } from './flow-validator.ts'
import type { FlowDefinition,FlowNode,FlowRecipeNode } from './flow-types.ts'
import type { FlowBinding,FlowCheckpoint,FlowCreateEvent,FlowRunEvent,FlowRunScope,FlowRunState,FlowValues } from './flow-state-types.ts'
const MAX_EVENTS=256
const DIGEST=/^[a-f0-9]{64}$/u
function fail(code:string):never{throw Error(`FLOW_STATE_${code}`)}
function required<T>(v:T|undefined,code:string):T{if(v===undefined)return fail(code);return v}
function integer(v:unknown,min:number):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min)return fail('INTEGER');return v}
function digest(v:unknown):string{if(typeof v!=='string'||!DIGEST.test(v))return fail('DIGEST');return v}
function scope(v:unknown):FlowRunScope{const x=parseFlowFields(v,['sessionId','scopeId']);return { sessionId:parseFlowId(x.sessionId),scopeId:parseFlowId(x.scopeId) }}
function equal(a:unknown,b:unknown):boolean{return canonical(a)===canonical(b)}
/** Sort object keys for structural equality only (non-cryptographic, never a receipt hash). */
function canonical(v:unknown):string{
  if(Array.isArray(v))return `[${v.map(canonical).join(',')}]`
  if(v!==null&&typeof v==='object'){const x=v as Record<string,unknown>;return `{${Object.keys(x).sort().map(k=>`${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`}
  return JSON.stringify(v)
}
function nodeAt(f:FlowDefinition,id:string):FlowNode{return required(f.nodes.find(n=>n.id===id),'NODE')}
function recipeAt(f:FlowDefinition,id:string):FlowRecipeNode{const n=nodeAt(f,id);if(n.kind!=='recipe')return fail('NODE');return n}
function parseBinding(v:unknown,f:FlowDefinition):FlowBinding{
  const x=parseFlowFields(v,['node','generation','attempt','recipe','inputs']),node=parseFlowId(x.node),n=recipeAt(f,node)
  const r=parseFlowFields(x.recipe,['id','version','digest']),recipe={ id:parseFlowId(r.id),version:integer(r.version,1),digest:digest(r.digest) }
  if(!equal(recipe,n.recipe))return fail('RECIPE_BINDING')
  return { node,generation:integer(x.generation,1),attempt:integer(x.attempt,1),recipe,inputs:validateFlowValues(n.inputSchema,x.inputs) }
}
const base=['schemaVersion','runId','scope','requestId','expectedRevision','kind']
function parseEvent(raw:unknown):FlowCreateEvent
function parseEvent(raw:unknown,definition:FlowDefinition):FlowRunEvent
function parseEvent(raw:unknown,definition?:FlowDefinition):FlowRunEvent{
  const x=parseFlowObject(raw)
  if(x.schemaVersion!==1)return fail('VERSION')
  const common={
    schemaVersion:1 as const,runId:parseFlowId(x.runId),scope:scope(x.scope),
    requestId:parseFlowId(x.requestId),expectedRevision:integer(x.expectedRevision,0),
  }
  if(x.kind==='create'){
    parseFlowFields(x,[...base,'definition','digest','inputs'])
    const plan=validateFlowDefinition(x.definition),f=plan.definition
    if(f.nodes.some(n=>n.kind!=='input'&&(n.kind!=='recipe'||n.when!==undefined)))return fail('UNSUPPORTED')
    return { ...common,kind:'create',definition:f,digest:digest(x.digest),inputs:validateFlowValues(f.inputSchema,x.inputs) }
  }
  const f=required(definition,'CREATE')
  switch(x.kind){
    case 'patch':parseFlowFields(x,[...base,'inputs']);return { ...common,kind:'patch',inputs:validateFlowValues(f.inputSchema,x.inputs,true) }
    case 'launch':case 'pause':case 'resume':case 'cancel':case 'interrupt':parseFlowFields(x,base);return { ...common,kind:x.kind }
    case 'node-start':parseFlowFields(x,[...base,'binding']);return { ...common,kind:'node-start',binding:parseBinding(x.binding,f) }
    case 'node-result':{parseFlowFields(x,[...base,'binding','outputs']);const binding=parseBinding(x.binding,f);return { ...common,kind:'node-result',binding,outputs:validateFlowValues(recipeAt(f,binding.node).outputSchema,x.outputs) }}
    case 'node-failure':{
      parseFlowFields(x,[...base,'binding','outcome','code']);if(x.outcome!=='failed'&&x.outcome!=='uncertain')return fail('OUTCOME')
      return { ...common,kind:'node-failure',binding:parseBinding(x.binding,f),outcome:x.outcome,code:parseFlowId(x.code) }
    }
    default:return fail('FIELD')
  }
}
function initialCheckpoint(n:FlowNode,inputs:FlowValues,generation:number):FlowCheckpoint{
  if(n.kind==='input')return { status:'completed',generation,attempt:0,outputs:{ value:required(own(inputs,n.key),'INPUT') } }
  return { status:'pending',generation,attempt:0 }
}
function create(e:FlowCreateEvent):FlowRunState{
  if(e.expectedRevision!==0)return fail('REVISION')
  const f=e.definition,plan=validateFlowDefinition(f)
  const nodes=Object.fromEntries(f.nodes.map(n=>[n.id,initialCheckpoint(n,e.inputs,1)]))
  return freezeFlowData({ schemaVersion:1,runId:e.runId,scope:e.scope,definition:f,digest:e.digest,revision:1,generation:1,status:'ready',inputs:e.inputs,nodes,order:plan.order,journal:[e],executionAuthorized:false,effectsExecuted:0,persistenceVerified:false })
}
/**
 * Create a reducer snapshot from a strict creation event, never a live execution.
 * @param raw - size-limited and already-parsed JSON create event.
 * @returns immutable state with initial checkpoints and an inert journal.
 */
export function createFlowRun(raw:unknown):FlowRunState{
  return create(parseEvent(raw))
}
function activeCheckpoint(s:FlowRunState):[string,Extract<FlowCheckpoint,{ status:'running' }>]|undefined{
  for(const [id,n] of Object.entries(s.nodes))if(n.status==='running')return [id,n]
  return undefined
}
function inputBinding(s:FlowRunState,n:FlowRecipeNode):FlowValues{
  return Object.fromEntries(Object.entries(n.inputs).map(([key,r])=>{
    const c=required(own(s.nodes,r.node),'DEPENDENCY');if(c.status!=='completed')return fail('DEPENDENCY')
    return [key,required(own(c.outputs,r.port),'DEPENDENCY')]
  }))
}
function checkGen(s:FlowRunState,b:FlowBinding):void{if(b.generation!==s.generation)return fail('STALE_GENERATION')}
function expectActive(s:FlowRunState,b:FlowBinding):Extract<FlowCheckpoint,{ status:'running' }>{
  checkGen(s,b);if(s.status!=='running')return fail('STATE')
  const c=required(own(s.nodes,b.node),'NODE');if(c.status!=='running'||!equal(c.binding,b))return fail('RECEIPT_BINDING')
  return c
}
function checkpoint(s:FlowRunState,node:string,next:FlowCheckpoint):Readonly<Record<string,FlowCheckpoint>>{
  return { ...s.nodes,[node]:next }
}
function completed(nodes:FlowRunState['nodes']):boolean{return Object.values(nodes).every(n=>n.status==='completed')}
function patch(s:FlowRunState,e:Extract<FlowRunEvent,{ kind:'patch' }>):Partial<FlowRunState>{
  if(s.status!=='ready'&&s.status!=='paused'&&s.status!=='failed'&&s.status!=='completed')return fail('STATE')
  const changed=new Set(Object.keys(e.inputs).filter(k=>own(s.inputs,k)!==own(e.inputs,k)))
  if(changed.size===0)return fail('NO_CHANGE')
  const gen=s.generation+1,inputs={ ...s.inputs,...e.inputs },affected=new Set<string>(),nodes={ ...s.nodes }
  for(const id of s.order){
    const n=nodeAt(s.definition,id)
    if(n.kind==='input'?changed.has(n.key):Object.values(recipeAt(s.definition,id).inputs).some(r=>affected.has(r.node))){
      affected.add(id);nodes[id]=initialCheckpoint(n,inputs,gen)
    }
  }
  const status=Object.values(nodes).some(n=>n.status==='failed')?'failed':s.status==='paused'?'paused':'ready'
  return { generation:gen,inputs,nodes,status }
}
function interrupted(s:FlowRunState,kind:'pause'|'interrupt'|'cancel'):Partial<FlowRunState>{
  const active=activeCheckpoint(s)
  if(kind==='cancel'){
    if(s.status==='completed'||s.status==='cancelled')return fail('STATE')
  }else if(s.status!=='running')return fail('STATE')
  const nodes=active?checkpoint(s,active[0],{ ...active[1],status:'uncertain',code:'interrupted' }):s.nodes
  return { nodes,status:kind==='cancel'?'cancelled':active?'uncertain':'paused' }
}
function transition(s:FlowRunState,e:FlowRunEvent):Partial<FlowRunState>{
  switch(e.kind){
    case 'create':return fail('CREATE')
    case 'patch':return patch(s,e)
    case 'launch':if(s.status!=='ready')return fail('STATE');return { status:completed(s.nodes)?'completed':'running' }
    case 'pause':case 'interrupt':case 'cancel':return interrupted(s,e.kind)
    case 'resume':{
      if(s.status!=='paused'&&s.status!=='failed')return fail('STATE')
      const nodes=Object.fromEntries(Object.entries(s.nodes).map(([k,v])=>[k,v.status==='failed'?{ status:'pending' as const,generation:s.generation,attempt:v.attempt }:v]))
      return { status:'running',nodes }
    }
    case 'node-start':{
      const b=e.binding;checkGen(s,b)
      if(s.status!=='running'||activeCheckpoint(s)!==undefined)return fail('STATE')
      const c=required(own(s.nodes,b.node),'NODE');if(c.status!=='pending')return fail('NODE_STATE')
      if(b.attempt!==c.attempt+1)return fail('ATTEMPT')
      if(!equal(inputBinding(s,recipeAt(s.definition,b.node)),b.inputs))return fail('INPUT_BINDING')
      return { nodes:checkpoint(s,b.node,{ status:'running',generation:s.generation,attempt:c.attempt+1,binding:b }) }
    }
    case 'node-result':{
      const b=e.binding,c=expectActive(s,b),nodes=checkpoint(s,b.node,{ status:'completed',generation:s.generation,attempt:c.attempt,outputs:e.outputs })
      return { nodes,status:completed(nodes)?'completed':'running' }
    }
    case 'node-failure':{
      const b=e.binding,c=expectActive(s,b),nodes=checkpoint(s,b.node,{ ...c,status:e.outcome,code:e.code })
      return { nodes,status:e.outcome }
    }
  }
}
/**
 * Accept a strict event against a reducer-created snapshot using CAS and exact payload replay.
 * @param state - immutable state produced by creation, reduction or replay; never an arbitrary client snapshot.
 * @param raw - one size-limited, already-parsed JSON event.
 * @returns the same state for exact replay, otherwise one new immutable revision.
 */
export function reduceFlowRun(state:FlowRunState,raw:unknown):FlowRunState{
  const e=parseEvent(raw,state.definition)
  if(e.runId!==state.runId||!equal(e.scope,state.scope))return fail('SCOPE')
  const previous=state.journal.find(j=>j.requestId===e.requestId)
  if(previous!==undefined){if(!equal(previous,e))return fail('REQUEST_CONFLICT');return state}
  if(e.expectedRevision!==state.revision)return fail('REVISION')
  // Reserve terminal cancel even after pause/failure; new work also reserves its checkpoint.
  const reserve=e.kind==='node-start'?4:e.kind==='launch'||e.kind==='resume'?5:e.kind==='cancel'?1:2
  if(state.journal.length+reserve>MAX_EVENTS)return fail('LIMIT')
  const update=transition(state,e)
  return freezeFlowData({ ...state,...update,revision:state.revision+1,journal:[...state.journal,e] })
}
/**
 * Rebuild inert state from a bounded, strictly ordered journal. No durability is claimed.
 * @param raw - size-limited, parsed JSON event array from a trusted journal source.
 * @returns the reconstructed immutable state; duplicate or corrupt records reject.
 */
export function replayFlowJournal(raw:unknown):FlowRunState{
  const journal=parseFlowArray(raw,MAX_EVENTS),first=journal[0];let state=createFlowRun(first)
  for(const event of journal.slice(1)){const next=reduceFlowRun(state,event);if(next===state)return fail('REPLAY');state=next}
  return state
}
