import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { validateFlowDefinition, simulateFlow } from '../src/flow.ts'
const ref=(node,port='value')=>({ node,port })
const fixture=()=>({ schemaVersion:1,id:'inventory',version:1,inputSchema:{ quantity:'number',threshold:'number' },nodes:[
  { id:'quantity',kind:'input',key:'quantity' }, { id:'threshold',kind:'input',key:'threshold' },
  { id:'check',kind:'condition',left:ref('quantity'),right:ref('threshold'),operator:'ge' },
  { id:'restock',kind:'recipe',recipe:{ id:'inventory-review',version:1,digest:'a'.repeat(64) },inputs:{ quantity:ref('quantity') },inputSchema:{ quantity:'number' },outputSchema:{ value:'number' },when:{ ref:ref('check'),equals:false } },
  { id:'keep',kind:'recipe',recipe:{ id:'inventory-review',version:1,digest:'b'.repeat(64) },inputs:{ quantity:ref('quantity') },inputSchema:{ quantity:'number' },outputSchema:{ value:'number' },when:{ ref:ref('check'),equals:true } },
  { id:'report',kind:'join',sources:[ref('restock'),ref('keep')] },
],outputRefs:{ quantity:ref('quantity'),decision:ref('check'),report:ref('report') },budget:{ maxNodes:6 },trigger:{ kind:'manual' } })
function raw(){return fixture()}
test('strict contract and deterministic reachability, recipe outputs are unknown',()=>{
  const f=fixture(); const plan=validateFlowDefinition(f)
  assert.deepEqual(plan.order,['quantity','threshold','check','restock','keep','report'])
  assert.equal(plan.executionAuthorized,false)
  const s=simulateFlow(f,{ quantity:4,threshold:10 })
  assert.equal(s.nodes.find(n=>n.id==='restock')?.status,'hypothetical')
  assert.equal(s.nodes.find(n=>n.id==='keep')?.status,'skipped')
  assert.deepEqual(s.outputs.decision,{ kind:'known',value:false })
  assert.deepEqual(s.outputs.report,{ kind:'unknown' })
  assert.equal(s.effectsExecuted,0)
  assert.deepEqual(s,simulateFlow(f,{ quantity:4,threshold:10 }))
  const higher=simulateFlow(f,{ quantity:12,threshold:10 })
  assert.equal(higher.nodes.find(n=>n.id==='restock')?.status,'skipped')
  assert.equal(higher.nodes.find(n=>n.id==='keep')?.status,'hypothetical')
})
test('missing references, invalid typed ports, conditions must reference boolean',()=>{
  let f=raw(); f.nodes[2].left=ref('missing'); assert.throws(()=>validateFlowDefinition(f),/REFERENCE/)
  f=raw(); f.nodes[2].left=ref('quantity','wrong'); assert.throws(()=>validateFlowDefinition(f),/REFERENCE/)
  f=raw(); f.nodes[3].when.ref=ref('quantity'); assert.throws(()=>validateFlowDefinition(f),/TYPE/)
  f=raw(); f.nodes[4].inputSchema.quantity='boolean'; assert.throws(()=>validateFlowDefinition(f),/TYPE/)
  f=raw(); f.nodes[5].sources=[ref('quantity'),ref('check')]; assert.throws(()=>validateFlowDefinition(f),/TYPE/)
})
test('cycles, duplicate IDs, overbudget, unsupported fields fail closed',()=>{
  let f=raw(); f.nodes[3].inputs.quantity=ref('report'); assert.throws(()=>validateFlowDefinition(f),/CYCLE/)
  f=raw(); f.nodes.push(f.nodes[0]); f.budget.maxNodes=7; assert.throws(()=>validateFlowDefinition(f),/DUPLICATE/)
  f=raw(); f.budget.maxNodes=5; assert.throws(()=>validateFlowDefinition(f),/LIMIT/)
  f=raw(); f.nodes[3].script='danger'; assert.throws(()=>validateFlowDefinition(f),/FIELD/)
  f=raw(); f.trigger={ kind:'timer' }; assert.throws(()=>validateFlowDefinition(f),/FIELD|TRIGGER/)
  f=raw(); f.nodes[3].recipe.digest='wrong'; assert.throws(()=>validateFlowDefinition(f),/RECIPE/)
  f=raw(); f.nodes[5].sources=[ref('restock'),ref('restock')]; assert.throws(()=>validateFlowDefinition(f),/DUPLICATE/)
})
test('prototype pollution, accessors, oversized fields and malformed input rejected without mutation',()=>{
  let f=raw(); f.inputSchema=JSON.parse('{"__proto__":"number","quantity":"number","threshold":"number"}'); assert.throws(()=>validateFlowDefinition(f),/KEY/)
  f=raw(); Object.setPrototypeOf(f.nodes[0],{ secret:true }); assert.throws(()=>validateFlowDefinition(f),/OBJECT/)
  f=raw(); let reached=false; Object.defineProperty(f.nodes[0],'key',{ get(){reached=true; return 'quantity'},enumerable:true }); assert.throws(()=>validateFlowDefinition(f),/OBJECT/); assert.equal(reached,false)
  f=raw(); f.id='a'.repeat(200); assert.throws(()=>validateFlowDefinition(f),/ID/)
  assert.throws(()=>simulateFlow(fixture(),{ quantity:NaN,threshold:10 }),/VALUE/)
  assert.throws(()=>simulateFlow(fixture(),{ quantity:4,threshold:10,extra:true }),/FIELD/)
  assert.throws(()=>simulateFlow(fixture(),{ quantity:4 }),/FIELD/)
})

test('ambiguous join and hypothetical gate do not guess a result',()=>{
  let f=raw();delete f.nodes[3].when;delete f.nodes[4].when
  let s=simulateFlow(f,{ quantity:4,threshold:10 });assert.equal(s.nodes.find(n=>n.id==='report')?.status,'ambiguous');assert.deepEqual(s.outputs.report,{ kind:'unknown' })
  f=raw();f.nodes[3].outputSchema.value='boolean';f.nodes[4].outputSchema.value='boolean';delete f.nodes[3].when;f.nodes[4].when={ ref:ref('restock'),equals:true }
  s=simulateFlow(f,{ quantity:4,threshold:10 });assert.equal(s.nodes.find(n=>n.id==='keep')?.status,'hypothetical');assert.equal(s.effectsExecuted,0)
})
test('strict own data and caps; simulator output is immutable and input unchanged',()=>{
  const f=fixture();const before=JSON.stringify(f);const plan=validateFlowDefinition(f)
  assert.equal(Object.isFrozen(plan.definition.nodes[0]),true);assert.equal(Object.isFrozen(plan.order),true)
  const s=simulateFlow(f,{ quantity:4,threshold:10 });assert.equal(Object.isFrozen(s.outputs.report),true);
  assert.equal(JSON.stringify(f),before)
  let bad=raw();bad.nodes=Array.from({ length:65 },(_,i)=>({ id:`n${i}`,kind:'input',key:'quantity' }));assert.throws(()=>validateFlowDefinition(bad),/LIMIT/)
  bad=raw();bad.nodes[3].outputSchema=Object.fromEntries(Array.from({ length:17 },(_,i)=>[`p${i}`,'number']));assert.throws(()=>validateFlowDefinition(bad),/LIMIT/)
  bad=raw();bad.nodes[3].inputs={ quantity:ref('quantity'),extra:ref('threshold') };assert.throws(()=>validateFlowDefinition(bad),/FIELD/)
  bad=raw();bad.nodes[3].recipe.permission='all';assert.throws(()=>validateFlowDefinition(bad),/FIELD/)
  bad=raw();bad.nodes[2].right=ref('threshold');Object.defineProperty(bad.nodes[2].right,'port',{ value:'value',enumerable:false });assert.throws(()=>validateFlowDefinition(bad),/OBJECT/)
})
