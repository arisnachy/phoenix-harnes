import { strict as assert } from 'node:assert'
import { createFlowRun, reduceFlowRun, replayFlowJournal } from '../src/flow-state.ts'
const digest='a'.repeat(64),recipe={id:'calc',version:1,digest:'b'.repeat(64)}
const r=(node,port='value')=>({node,port})
const scope={sessionId:'session-1',scopeId:'project-1'}
function definition(){return {schemaVersion:1,id:'inventory',version:1,inputSchema:{quantity:'number',tax:'number'},nodes:[
  {id:'q',kind:'input',key:'quantity'},{id:'t',kind:'input',key:'tax'},
  {id:'a',kind:'recipe',recipe,inputs:{value:r('q')},inputSchema:{value:'number'},outputSchema:{value:'number'}},
  {id:'b',kind:'recipe',recipe,inputs:{value:r('a')},inputSchema:{value:'number'},outputSchema:{value:'number'}},
  {id:'c',kind:'recipe',recipe,inputs:{value:r('t')},inputSchema:{value:'number'},outputSchema:{value:'number'}}
],outputRefs:{total:r('b'),tax:r('c')},budget:{maxNodes:5},trigger:{kind:'manual'}}}
const base={schemaVersion:1,runId:'run-1',scope}
const create=()=>({...base,scope:{...scope},requestId:'create',expectedRevision:0,kind:'create',definition:definition(),digest,inputs:{quantity:4,tax:2}})
const act=(state,kind,params={},requestId=`op-${state.revision}`)=>({...base,scope:{...scope},requestId,expectedRevision:state.revision,kind,...params})
const step=(state,kind,params={},requestId)=>reduceFlowRun(state,act(state,kind,params,requestId))
const binding=(node,gen,value,attempt=1)=>({node,generation:gen,attempt,recipe,inputs:{value}})
function complete(state,node,input,output){const b=binding(node,state.generation,input,state.nodes[node].attempt+1);return step(step(state,'node-start',{binding:b}),'node-result',{binding:b,outputs:{value:output}})}
export function registerFlowStateTests(test){
  test('create, exact idempotency, stale CAS and scope rejection',()=>{
    const s=createFlowRun(create());assert.equal(s.revision,1);assert.equal(s.generation,1);assert.equal(s.nodes.q.status,'completed');assert.equal(s.nodes.a.status,'pending');assert.equal(s.executionAuthorized,false)
    assert.equal(reduceFlowRun(s,create()),s)
    const l=act(s,'launch');const s2=reduceFlowRun(s,l);assert.equal(s2.revision,2);assert.equal(reduceFlowRun(s2,l),s2)
    assert.throws(()=>reduceFlowRun(s2,{...l,kind:'pause'}),/REQUEST_CONFLICT/)
    assert.throws(()=>reduceFlowRun(s2,{...l,requestId:'another'}),/REVISION/)
    assert.throws(()=>reduceFlowRun(s2,{...act(s2,'pause'),scope:{...scope,scopeId:'another'}}),/SCOPE/)
    assert.equal(s.status,'ready');assert.equal(s.journal.length,1);assert.ok(Object.isFrozen(s2.nodes.q.outputs))
  })
  test('A complete, B fails, replay preserves A and resume only B; no effects',()=>{
    let s=step(createFlowRun(create()),'launch');s=complete(s,'a',4,8)
    const b=binding('b',1,8);s=step(s,'node-start',{binding:b});s=step(s,'node-failure',{binding:b,outcome:'failed',code:'temporary'})
    const restored=replayFlowJournal(JSON.parse(JSON.stringify(s.journal)));assert.deepEqual(restored,s);assert.equal(restored.nodes.a.status,'completed');assert.equal(restored.nodes.b.status,'failed')
    let retry=step(restored,'resume');assert.equal(retry.nodes.a.status,'completed');assert.equal(retry.nodes.b.status,'pending');assert.throws(()=>step(retry,'node-start',{binding:binding('a',1,4)}),/NODE_STATE/)
    retry=complete(retry,'b',8,16);retry=complete(retry,'c',2,3);assert.equal(retry.status,'completed');assert.equal(retry.nodes.b.attempt,2);assert.equal(retry.nodes.a.attempt,1);assert.equal(retry.effectsExecuted,0)
    assert.throws(()=>replayFlowJournal([...s.journal,s.journal[1]]),/REPLAY/)
  })
  test('patch only valid inputs invalidates descendants and rejects old generations',()=>{
    let s=step(createFlowRun(create()),'launch');s=complete(s,'a',4,8);s=complete(s,'b',8,16);s=complete(s,'c',2,3)
    assert.throws(()=>step(s,'patch',{inputs:{quantity:'bad'}}),/VALUE/)
    assert.throws(()=>step(s,'patch',{inputs:{extra:1}}),/FIELD/)
    assert.throws(()=>step(s,'patch',{inputs:{quantity:4}}),/NO_CHANGE/)
    const newer=step(s,'patch',{inputs:{quantity:9}});assert.equal(newer.generation,2);assert.equal(newer.status,'ready');assert.equal(newer.nodes.q.outputs.value,9);assert.equal(newer.nodes.a.status,'pending');assert.equal(newer.nodes.b.status,'pending');assert.deepEqual(newer.nodes.c,s.nodes.c)
    const running=step(newer,'launch');assert.throws(()=>step(running,'node-start',{binding:binding('a',1,4)}),/STALE_GENERATION/)
    assert.throws(()=>step(running,'node-start',{binding:binding('b',2,8)}),/DEPENDENCY/)
    assert.throws(()=>step(running,'node-start',{binding:binding('a',2,4)}),/INPUT_BINDING/)
    const a=step(running,'node-start',{binding:binding('a',2,9)});assert.throws(()=>step(a,'node-result',{binding:binding('a',1,4),outputs:{value:8}}),/STALE_GENERATION/)
  })
  test('pause and cancel preserve uncertainty; never blindly retry an interrupted action',()=>{
    let s=step(createFlowRun(create()),'launch');const paused=step(s,'pause');assert.equal(paused.status,'paused');s=step(paused,'resume')
    const a=binding('a',1,4);s=step(s,'node-start',{binding:a});const uncertain=step(s,'interrupt');assert.equal(uncertain.status,'uncertain');assert.equal(uncertain.nodes.a.status,'uncertain')
    assert.throws(()=>step(uncertain,'resume'),/STATE/);assert.throws(()=>step(uncertain,'patch',{inputs:{quantity:8}}),/STATE/)
    const cancelled=step(uncertain,'cancel');assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.nodes.a.status,'uncertain');assert.throws(()=>step(cancelled,'launch'),/STATE/)
    const pausedActive=step(s,'pause');assert.equal(pausedActive.status,'uncertain');assert.equal(pausedActive.nodes.a.status,'uncertain')
    const cancelledActive=step(s,'cancel');assert.equal(cancelledActive.nodes.a.status,'uncertain');assert.equal(cancelledActive.status,'cancelled')
  })
  test('strict invalid graph, binding recipe, output payload, live object rejection and corrupt replay',()=>{
    let e=create();e.definition.nodes[2].when={ref:r('q'),equals:true};assert.throws(()=>createFlowRun(e),/TYPE|UNSUPPORTED/)
    e=create();e.definition.nodes[2].kind='condition';assert.throws(()=>createFlowRun(e),/FIELD|UNSUPPORTED/)
    e=create();e.inputs={quantity:3};assert.throws(()=>createFlowRun(e),/FIELD/)
    e=create();e.digest='wrong';assert.throws(()=>createFlowRun(e),/DIGEST/)
    const s=step(createFlowRun(create()),'launch');const b=binding('a',1,4)
    assert.throws(()=>step(s,'node-start',{binding:{...b,recipe:{...recipe,version:2}}}),/RECIPE_BINDING/)
    assert.throws(()=>step(s,'node-start',{binding:{...b,recipe:{...recipe,digest:'c'.repeat(64)}}}),/RECIPE_BINDING/)
    const running=step(s,'node-start',{binding:b});assert.throws(()=>step(running,'node-result',{binding:b,outputs:{value:'wrong'}}),/VALUE/)
    assert.throws(()=>step(running,'node-result',{binding:b,outputs:{value:2,extra:3}}),/FIELD/)
    assert.throws(()=>step(running,'node-start',{binding:binding('c',1,2)}),/STATE/)
    let malicious=act(running,'pause');Object.defineProperty(malicious,'kind',{get(){throw Error('getter invoked')},enumerable:true});assert.throws(()=>reduceFlowRun(running,malicious),/OBJECT/)
    malicious=act(running,'pause');malicious.unknown=true;assert.throws(()=>reduceFlowRun(running,malicious),/FIELD/)
    assert.throws(()=>replayFlowJournal([running.journal[0],{...running.journal[1],expectedRevision:77}]),/REVISION/)
  })
  test('a result from a prior retry attempt cannot settle the current attempt',()=>{
    let s=step(createFlowRun(create()),'launch');const b=binding('a',1,4,1);s=step(s,'node-start',{binding:b});s=step(s,'node-failure',{binding:b,outcome:'failed',code:'temporary'});s=step(s,'resume')
    assert.throws(()=>step(s,'node-start',{binding:b}),/ATTEMPT/)
    const current=binding('a',1,4,2);s=step(s,'node-start',{binding:current});assert.throws(()=>step(s,'node-result',{binding:b,outputs:{value:8}}),/RECEIPT_BINDING/)
    s=step(s,'node-result',{binding:current,outputs:{value:8}});assert.equal(s.nodes.a.attempt,2)
  })
  test('patch during paused/failed state preserves unrelated failed checkpoints and recovery path',()=>{
    let s=step(createFlowRun(create()),'launch');s=complete(s,'a',4,8);const b=binding('b',1,8);s=step(s,'node-start',{binding:b});s=step(s,'node-failure',{binding:b,outcome:'failed',code:'temporary'})
    s=step(s,'patch',{inputs:{tax:9}});assert.equal(s.status,'failed');assert.equal(s.nodes.b.status,'failed');assert.equal(s.nodes.a.status,'completed');s=step(s,'resume');assert.equal(s.nodes.b.status,'pending');s=complete(s,'b',8,16);assert.equal(s.nodes.b.attempt,2)
    s=step(s,'pause');s=step(s,'patch',{inputs:{tax:10}});assert.equal(s.status,'paused');s=step(s,'resume');assert.equal(s.status,'running')
  })
  test('unsupported valid V1 DAG options, ingress and malformed create history fail closed',()=>{
    const invalid=[
      [e=>{e.schemaVersion=2},/VERSION/], [e=>{e.expectedRevision=1},/REVISION/],
      [e=>{e.expectedRevision=-1},/INTEGER/], [e=>{e.expectedRevision=1.5},/INTEGER/],
      [e=>{e.expectedRevision='0'},/INTEGER/], [e=>{e.requestId='constructor'},/ID/],
      [e=>{e.digest=1},/DIGEST/], [e=>{e.scope.bad='extra'},/FIELD/],
      [e=>{e.scope=JSON.parse('{"__proto__":{},"sessionId":"session-1","scopeId":"project-1"}')},/KEY/],
      [e=>{e.definition.nodes.push({id:'check',kind:'condition',left:r('q'),right:r('t'),operator:'lt'});e.definition.budget.maxNodes=6},/UNSUPPORTED/],
      [e=>{e.definition.nodes.push({id:'join',kind:'join',sources:[r('a'),r('b')]});e.definition.budget.maxNodes=6},/UNSUPPORTED/],
      [e=>{e.definition.nodes.push({id:'check',kind:'condition',left:r('q'),right:r('t'),operator:'eq'});e.definition.nodes[2].when={ref:r('check'),equals:true};e.definition.budget.maxNodes=6},/UNSUPPORTED/],
    ]
    for(const [mutate,expected] of invalid){const e=create();mutate(e);assert.throws(()=>createFlowRun(e),expected)}
    assert.throws(()=>createFlowRun({...base,kind:'launch',expectedRevision:0,requestId:'wrong'}),/CREATE/)
    for(const bad of [null,{},[],Array(257).fill(create())])assert.throws(()=>replayFlowJournal(bad),/LIMIT/)
    const s=createFlowRun(create());assert.throws(()=>reduceFlowRun(s,{...create(),requestId:'duplicate',expectedRevision:s.revision}),/CREATE/)
    assert.equal(reduceFlowRun(s,{...create(),inputs:{tax:2,quantity:4}}),s)
    assert.throws(()=>reduceFlowRun(s,{...act(s,'launch'),runId:'run-2'}),/SCOPE/)
  })
  test('transition matrix, uncertain failure, mismatched event binding and redo prevention',()=>{
    const ready=createFlowRun(create());assert.throws(()=>step(ready,'resume'),/STATE/);assert.throws(()=>step(ready,'pause'),/STATE/)
    assert.throws(()=>step(ready,'invalid'),/FIELD/);assert.throws(()=>step(ready,'node-start',{binding:binding('a',1,4)}),/STATE/)
    const s=step(ready,'launch');assert.throws(()=>step(s,'launch'),/STATE/);assert.throws(()=>step(s,'patch',{inputs:{tax:3}}),/STATE/)
    assert.throws(()=>step(s,'node-result',{binding:binding('a',1,4),outputs:{value:1}}),/RECEIPT_BINDING/)
    assert.throws(()=>step(s,'node-start',{binding:binding('q',1,4)}),/NODE/);assert.throws(()=>step(s,'node-start',{binding:binding('missing',1,4)}),/NODE/)
    const a=binding('a',1,4),running=step(s,'node-start',{binding:a});assert.throws(()=>step(running,'node-result',{binding:binding('a',1,6),outputs:{value:8}}),/RECEIPT_BINDING/)
    assert.throws(()=>step(running,'node-failure',{binding:a,outcome:'success',code:'x'}),/OUTCOME/)
    const recovered=replayFlowJournal(JSON.parse(JSON.stringify(running.journal)));assert.deepEqual(recovered,running)
    const uncertain=step(recovered,'node-failure',{binding:a,outcome:'uncertain',code:'network'});assert.equal(uncertain.status,'uncertain');assert.throws(()=>step(uncertain,'node-result',{binding:a,outputs:{value:8}}),/STATE/)
    const cancelled=step(uncertain,'cancel');assert.throws(()=>step(cancelled,'cancel'),/STATE/)
    let done=complete(complete(complete(s,'a',4,8),'b',8,16),'c',2,3);assert.throws(()=>step(done,'cancel'),/STATE/)
    const onlyInputs=create();onlyInputs.definition.nodes=onlyInputs.definition.nodes.slice(0,2);onlyInputs.definition.outputRefs={q:r('q')};done=step(createFlowRun(onlyInputs),'launch');assert.equal(done.status,'completed')
    assert.equal(step(s,'interrupt').status,'paused')
  })
  test('journal cap bounds replay/idempotency and patching preserves original normalized values',()=>{
    let s=createFlowRun(create());assert.throws(()=>step(s,'patch',{inputs:{}}),/FIELD/)
    const original=s;for(let i=0;i<254;i++)s=step(s,'patch',{inputs:{quantity:5+i%2}})
    assert.equal(s.revision,255);assert.equal(s.journal.length,255);assert.equal(original.inputs.quantity,4)
    assert.equal(reduceFlowRun(s,original.journal[0]),s);assert.throws(()=>step(s,'launch'),/LIMIT/)
    assert.throws(()=>step(s,'patch',{inputs:{quantity:99}}),/LIMIT/);s=step(s,'cancel');assert.equal(s.status,'cancelled');assert.equal(s.journal.length,256)
    assert.deepEqual(replayFlowJournal(s.journal),s)
  })
  test('bounded journal refuses new work before exhausting checkpoint/stop capacity',()=>{
    let s=createFlowRun(create());for(let i=0;i<252;i++)s=step(s,'patch',{inputs:{quantity:5+i%2}})
    assert.equal(s.journal.length,253);assert.throws(()=>step(s,'launch'),/LIMIT/)
    s=createFlowRun(create());for(let i=0;i<250;i++)s=step(s,'patch',{inputs:{quantity:5+i%2}})
    assert.equal(s.journal.length,251);s=step(s,'launch');s=complete(s,'a',s.inputs.quantity,8);assert.equal(s.journal.length,254)
    assert.throws(()=>step(s,'node-start',{binding:binding('b',s.generation,8)}),/LIMIT/)
    s=step(s,'pause');assert.equal(s.journal.length,255);assert.equal(s.status,'paused');s=step(s,'cancel');assert.equal(s.journal.length,256);assert.equal(s.status,'cancelled')
  })
  test('negative zero normalizes across recipe binding, idempotency and JSON replay',()=>{
    const e=create();e.inputs.quantity=-0;let s=createFlowRun(e);assert.ok(Object.is(s.inputs.quantity,0));assert.ok(Object.is(s.nodes.q.outputs.value,0))
    assert.throws(()=>step(s,'patch',{inputs:{quantity:0}}),/NO_CHANGE/);s=step(s,'launch')
    const b=binding('a',1,-0);s=step(s,'node-start',{binding:b});assert.ok(Object.is(s.nodes.a.binding.inputs.value,0))
    const result=act(s,'node-result',{binding:b,outputs:{value:-0}});s=reduceFlowRun(s,result)
    assert.ok(Object.is(s.nodes.a.outputs.value,0));assert.equal(reduceFlowRun(s,{...result,binding:binding('a',1,0),outputs:{value:0}}),s)
    assert.deepEqual(replayFlowJournal(JSON.parse(JSON.stringify(s.journal))),s)
  })
}
