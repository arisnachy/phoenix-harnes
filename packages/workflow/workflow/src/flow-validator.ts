import { compileWorkflowGraph } from './flow-graph.ts'
import type { FlowDefinition,FlowGate,FlowNode,FlowPlan,FlowPortType,FlowRef,FlowSchema,FlowSimValue,FlowSimulation,FlowValue } from './flow-types.ts'
const MAX_NODES=64,MAX_PORTS=16,MAX_VALUE_LEN=4096
const ID=/^[a-z][a-z0-9_.-]{0,63}$/u
const UNSAFE_KEYS=new Set(['__proto__','prototype','constructor'])
type Obj=Record<string,unknown>
function fail(code:string):never{throw Error(`FLOW_${code}`)}
function required<T>(v:T|undefined,code:string):T{if(v===undefined)return fail(code);return v}
/**
 * Recursively freeze trusted, freshly normalized JSON data only.
 * @param v - normalized value owned by the caller.
 * @returns the immutable value.
 */
function freeze<T>(v:T):T{if(v!==null&&typeof v==='object'){for(const item of Object.values(v))freeze(item);Object.freeze(v)}return v}
/**
 * Reject prototype-bearing objects, symbols, hidden properties and accessors before reading.
 * @param raw - already-parsed JSON-compatible record, never a live proxy.
 * @returns the checked own-data record; not a copy.
 */
function obj(raw:unknown):Obj{
  if(raw===null||typeof raw!=='object'||Array.isArray(raw))return fail('OBJECT')
  const proto:unknown=Object.getPrototypeOf(raw)
  if(proto!==Object.prototype&&proto!==null)return fail('OBJECT')
  const descriptors=Object.getOwnPropertyDescriptors(raw)
  for(const k of Reflect.ownKeys(descriptors)){
    if(typeof k!=='string'||UNSAFE_KEYS.has(k))return fail('KEY')
    const d=descriptors[k]
    if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return fail('OBJECT')
  }
  return raw as Obj
}
/**
 * Reject unknown or missing fields in a strict JSON record.
 * @param raw - already-parsed JSON object.
 * @param required - allowed keys that must appear.
 * @param optional - additional allowed keys.
 * @returns the checked own-data record; not a copy.
 */
function fields(raw:unknown,required:readonly string[],optional:readonly string[]=[]):Obj{
  const v=obj(raw),allowed=new Set([...required,...optional])
  if(required.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>!allowed.has(k)))return fail('FIELD')
  return v
}
/**
 * Check a bounded safe identifier.
 * @param v - untrusted identifier value.
 * @returns the validated identifier.
 */
function id(v:unknown):string{if(typeof v!=='string'||!ID.test(v)||UNSAFE_KEYS.has(v))return fail('ID');return v}
function integer(v:unknown,max=Number.MAX_SAFE_INTEGER):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1||v>max)return fail('LIMIT');return v}
/**
 * Check a nonempty, bounded array of own data before reading elements.
 * @param raw - already-parsed JSON array.
 * @param max - maximum allowed number of elements.
 * @returns the checked array; not a copy.
 */
function array(raw:unknown,max:number):unknown[]{
  if(!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length<1||raw.length>max)return fail('LIMIT')
  const descriptors=Object.getOwnPropertyDescriptors(raw)
  if(Reflect.ownKeys(descriptors).length!==raw.length+1)return fail('OBJECT')
  for(let i=0;i<raw.length;i++){const d=descriptors[String(i)];if(!d||!Object.hasOwn(d,'value')||!d.enumerable)return fail('OBJECT')}
  return raw
}
function record<T>(v:unknown,parse:(v:unknown)=>T):Record<string,T>{
  const x=obj(v),keys=Object.keys(x);if(keys.length<1||keys.length>MAX_PORTS)return fail('LIMIT')
  return Object.fromEntries(keys.map(k=>[id(k),parse(x[k])]))
}
function port(v:unknown):FlowPortType{if(v!=='number'&&v!=='boolean'&&v!=='string')return fail('TYPE');return v}
function schema(v:unknown):FlowSchema{return record(v,port)}
function ref(v:unknown):FlowRef{const x=fields(v,['node','port']);return { node:id(x.node),port:id(x.port) }}
function gate(v:unknown):FlowGate{const x=fields(v,['ref','equals']);if(typeof x.equals!=='boolean')return fail('TYPE');return { ref:ref(x.ref),equals:x.equals }}
function sameKeys(a:object,b:object):boolean{
  return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k))
}
function parseNode(raw:unknown):FlowNode{
  const input=obj(raw),base=['id','kind']
  const common={ id:id(input.id),...(Object.hasOwn(input,'when')?{ when:gate(input.when) }:{}) }
  switch(input.kind){
    case 'input':{const x=fields(input,[...base,'key']);return { kind:'input',id:common.id,key:id(x.key) }}
    case 'condition':{const x=fields(input,[...base,'left','right','operator'],['when']);const op=x.operator;if(op!=='eq'&&op!=='lt'&&op!=='le'&&op!=='gt'&&op!=='ge')return fail('FIELD');return { ...common,kind:'condition',left:ref(x.left),right:ref(x.right),operator:op }}
    case 'recipe':{const x=fields(input,[...base,'recipe','inputs','inputSchema','outputSchema'],['when']);const r=fields(x.recipe,['id','version','digest']);if(typeof r.digest!=='string'||!/^[a-f0-9]{64}$/u.test(r.digest))return fail('RECIPE');const inputs=record(x.inputs,ref),inputSchema=schema(x.inputSchema);if(!sameKeys(inputs,inputSchema))return fail('FIELD');return { ...common,kind:'recipe',recipe:{ id:id(r.id),version:integer(r.version),digest:r.digest },inputs,inputSchema,outputSchema:schema(x.outputSchema) }}
    case 'join':{const x=fields(input,[...base,'sources'],['when']);const sources=array(x.sources,MAX_PORTS).map(ref);if(new Set(sources.map(r=>`${r.node}:${r.port}`)).size!==sources.length)return fail('DUPLICATE');return { ...common,kind:'join',sources }}
    default:return fail('FIELD')
  }
}
function references(n:FlowNode):FlowRef[]{
  const refs=n.when?[n.when.ref]:[]
  switch(n.kind){case 'input':return refs;case 'recipe':return refs.concat(Object.values(n.inputs));case 'condition':return refs.concat(n.left,n.right);case 'join':return refs.concat(n.sources)}
}
/**
 * Read only an own field from a validated data record.
 * @param r - checked or normalized record.
 * @param k - requested key.
 * @returns the value or undefined if absent.
 */
function own<T>(r:Readonly<Record<string,T>>,k:string):T|undefined{return Object.hasOwn(r,k)?r[k]:undefined}
/**
 * Validate and normalize bounded declarative JSON data without conferring execution authority.
 * @param raw - a flow definition already parsed from a size-limited JSON message.
 * @returns an immutable definition and deterministic topological order.
 */
export function validateFlowDefinition(raw:unknown):FlowPlan{
  const x=fields(raw,['schemaVersion','id','version','inputSchema','nodes','outputRefs','budget','trigger']);if(x.schemaVersion!==1)return fail('VERSION')
  const inputSchema=schema(x.inputSchema),nodes=array(x.nodes,MAX_NODES).map(parseNode),budget={ maxNodes:integer(fields(x.budget,['maxNodes']).maxNodes,MAX_NODES) }
  if(nodes.length>budget.maxNodes)return fail('LIMIT')
  if(fields(x.trigger,['kind']).kind!=='manual')return fail('TRIGGER')
  const outputRefs=record(x.outputRefs,ref),byId=new Map(nodes.map(n=>[n.id,n]))
  if(byId.size!==nodes.length)return fail('DUPLICATE')
  for(const r of [...nodes.flatMap(references),...Object.values(outputRefs)])if(!byId.has(r.node))return fail('REFERENCE')
  const order=compileWorkflowGraph(nodes.map(n=>({ id:n.id,dependsOn:[...new Set(references(n).map(r=>r.node))] })))
  const ports=new Map<string,FlowSchema>()
  const type=(r:FlowRef):FlowPortType=>required(own(required(ports.get(r.node),'REFERENCE'),r.port),'REFERENCE')
  for(const name of order){const n=required(byId.get(name),'REFERENCE');if(n.when&&type(n.when.ref)!=='boolean')return fail('TYPE')
    switch(n.kind){
      case 'input':{const t=required(own(inputSchema,n.key),'REFERENCE');ports.set(name,{ value:t });break}
      case 'condition':{const a=type(n.left),b=type(n.right);if(a!==b||(n.operator!=='eq'&&a!=='number'))return fail('TYPE');ports.set(name,{ value:'boolean' });break}
      case 'recipe':{for(const [k,r] of Object.entries(n.inputs))if(type(r)!==own(n.inputSchema,k))return fail('TYPE');ports.set(name,n.outputSchema);break}
      case 'join':{const t=type(required(n.sources[0],'REFERENCE'));if(n.sources.some(r=>type(r)!==t))return fail('TYPE');ports.set(name,{ value:t });break}
    }
  }
  Object.values(outputRefs).forEach(type)
  const definition:FlowDefinition={ schemaVersion:1,id:id(x.id),version:integer(x.version),inputSchema,nodes,outputRefs,budget,trigger:{ kind:'manual' } }
  return freeze({ definition,order,executionAuthorized:false })
}
const unknown:FlowSimValue=Object.freeze({ kind:'unknown' }),unreachable:FlowSimValue=Object.freeze({ kind:'unreachable' })
/**
 * Resolve a simulated port, conservatively representing absent state as unknown.
 * @param values - simulated output records keyed by node identity.
 * @param ref - requested node-port reference.
 * @returns a simulated value, or unknown for absent node/port state.
 */
export function readSimulatedFlowPort(values:ReadonlyMap<string,Readonly<Record<string,FlowSimValue>>>,ref:FlowRef):FlowSimValue{
  return own(values.get(ref.node)??{},ref.port)??unknown
}
function value(v:unknown,t:FlowPortType):FlowValue{if(typeof v!==t||(typeof v==='number'&&(!Number.isFinite(v)||Math.abs(v)>1e12))||(typeof v==='string'&&v.length>MAX_VALUE_LEN))return fail('VALUE');return Object.is(v,-0)?0:v as FlowValue}
/**
 * Simulate reachability without invoking a recipe, tool, script or model.
 * @param raw - a declarative flow definition parsed from a size-limited JSON message.
 * @param inputs - JSON-compatible scalar input values keyed by the declared input schema.
 * @returns immutable known, unknown and unreachable values; no execution receipts.
 */
export function simulateFlow(raw:unknown,inputs:unknown):FlowSimulation{
  const { definition:f,order }=validateFlowDefinition(raw)
  const initial=new Map(Object.entries(validateFlowValues(f.inputSchema,inputs)))
  const byId=new Map(f.nodes.map(n=>[n.id,n])),values=new Map<string,Record<string,FlowSimValue>>(),nodes:FlowSimulation['nodes'][number][]=[]
  const get=(r:FlowRef):FlowSimValue=>readSimulatedFlowPort(values,r)
  for(const name of order){
    const n=required(byId.get(name),'REFERENCE')
    const g=n.when?get(n.when.ref):undefined
    const gatedOff=g?.kind==='unreachable'||(g?.kind==='known'&&g.value!==n.when?.equals)
    const conditional=g?.kind==='unknown'
    let status:FlowSimulation['nodes'][number]['status']='hypothetical',output:Record<string,FlowSimValue>={ value:unknown }
    if(gatedOff){status='skipped';output={ value:unreachable };if(n.kind==='recipe')output=Object.fromEntries(Object.keys(n.outputSchema).map(k=>[k,unreachable]))}
    else if(n.kind==='input'){
      const v=required(initial.get(n.key),'VALUE')
      status='known';output={ value:{ kind:'known',value:v } }
    }
    else if(n.kind==='condition'){
      const a=get(n.left),b=get(n.right)
      if(a.kind==='unreachable'||b.kind==='unreachable'){status='skipped';output={ value:unreachable }}
      else if(!conditional&&a.kind==='known'&&b.kind==='known'){
        const x=a.value,y=b.value,op=n.operator;const result=op==='eq'?x===y:op==='lt'?Number(x)<Number(y):op==='le'?Number(x)<=Number(y):op==='gt'?Number(x)>Number(y):Number(x)>=Number(y)
        status='known';output={ value:{ kind:'known',value:result } }
      }
    }else if(n.kind==='recipe'){
      const missing=Object.values(n.inputs).some(r=>get(r).kind==='unreachable');status=missing?'skipped':'hypothetical';output=Object.fromEntries(Object.keys(n.outputSchema).map(k=>[k,missing?unreachable:unknown]))
    }else{
      const active=n.sources.map(get).filter(v=>v.kind!=='unreachable')
      if(active.length===0){status='skipped';output={ value:unreachable }}
      else if(active.length>1){status='ambiguous'}
      else if(!conditional&&active[0]?.kind==='known'){status='known';output={ value:active[0] }}
    }
    values.set(name,output);nodes.push({ id:name,status })
  }
  return freeze({
    nodes,outputs:Object.fromEntries(Object.entries(f.outputRefs).map(([k,r])=>[k,get(r)])),
    simulationOnly:true,executionAuthorized:false,effectsExecuted:0,
  })
}
/**
 * Validate and copy scalar values against a previously validated schema.
 * @param types - validated scalar field schema.
 * @param raw - already-parsed JSON data with exactly the declared fields, or a nonempty patch.
 * @param partial - permit a nonempty subset of declared keys only.
 * @returns a new immutable record of typed values.
 */
export function validateFlowValues(types:FlowSchema,raw:unknown,partial=false):Readonly<Record<string,FlowValue>>{
  const v=obj(raw),keys=Object.keys(v)
  if(partial?keys.length===0:!sameKeys(v,types))return fail('FIELD')
  return freeze(Object.fromEntries(keys.map(k=>[k,value(v[k],required(own(types,k),'FIELD'))])))
}

// Shared strict JSON ingress primitives; not an authorization service.
export {
  obj as parseFlowObject, fields as parseFlowFields, id as parseFlowId,
  array as parseFlowArray, freeze as freezeFlowData, own as readFlowOwn,
}
